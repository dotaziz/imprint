import type { DatabaseSync } from 'node:sqlite';
import type { AgentOffer, CheckIn, Pretest, TimeAsk } from '../shared/agent.js';

type Payload = { payload: string };

/** The agent's check-ins (the record of every delivery), offers, pretests and usual-time questions, beside the rest of the learner's state. */
export class AgentStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_checkins (learner_id TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT NOT NULL, day TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS agent_checkins_day ON agent_checkins (learner_id, day);
      CREATE TABLE IF NOT EXISTS agent_pretests (learner_id TEXT NOT NULL, id TEXT NOT NULL, document_id TEXT NOT NULL, from_page INTEGER NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));
      CREATE UNIQUE INDEX IF NOT EXISTS agent_pretests_section ON agent_pretests (learner_id, document_id, from_page);
      CREATE TABLE IF NOT EXISTS agent_offers (learner_id TEXT NOT NULL, id TEXT NOT NULL, key TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));
      CREATE UNIQUE INDEX IF NOT EXISTS agent_offers_key ON agent_offers (learner_id, key);
      CREATE TABLE IF NOT EXISTS agent_time_asks (learner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, workspace_id));
    `);
  }

  checkIns(filter: { sinceDay?: string; status?: CheckIn['status'] } = {}): CheckIn[] {
    const where = ['learner_id = ?'], params: string[] = [this.learnerId];
    if (filter.sinceDay) { where.push('day >= ?'); params.push(filter.sinceDay); }
    if (filter.status) { where.push('status = ?'); params.push(filter.status); }
    return (this.db.prepare(`SELECT payload FROM agent_checkins WHERE ${where.join(' AND ')} ORDER BY created_at, rowid`).all(...params) as Payload[]).map(row => JSON.parse(row.payload));
  }
  latestCheckIn(): CheckIn | undefined {
    const row = this.db.prepare('SELECT payload FROM agent_checkins WHERE learner_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(this.learnerId) as Payload | undefined;
    return row && JSON.parse(row.payload);
  }
  putCheckIn(checkIn: CheckIn) {
    this.db.prepare(`INSERT INTO agent_checkins (learner_id, id, created_at, day, status, payload) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET status = excluded.status, payload = excluded.payload`)
      .run(this.learnerId, checkIn.id, checkIn.createdAt, checkIn.day, checkIn.status, JSON.stringify(checkIn));
  }
  /** Sets claimedAt once, on a check-in or an offer; false when another surface claimed it first. */
  claim(id: string, at: string): boolean {
    return ['agent_checkins', 'agent_offers'].some(table => this.db.prepare(`UPDATE ${table} SET payload = json_set(payload, '$.claimedAt', ?)
      WHERE learner_id = ? AND id = ? AND json_extract(payload, '$.claimedAt') IS NULL`).run(at, this.learnerId, id).changes > 0);
  }

  offers(filter: { status?: AgentOffer['status'] } = {}): AgentOffer[] {
    const rows = filter.status
      ? this.db.prepare('SELECT payload FROM agent_offers WHERE learner_id = ? AND status = ? ORDER BY created_at, rowid').all(this.learnerId, filter.status)
      : this.db.prepare('SELECT payload FROM agent_offers WHERE learner_id = ? ORDER BY created_at, rowid').all(this.learnerId);
    return (rows as Payload[]).map(row => JSON.parse(row.payload));
  }
  offer(id: string): AgentOffer | undefined {
    const row = this.db.prepare('SELECT payload FROM agent_offers WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as Payload | undefined;
    return row && JSON.parse(row.payload);
  }
  /** Keys raised before, open or not: each is offered once. */
  offerKeys(): Set<string> {
    return new Set((this.db.prepare('SELECT key FROM agent_offers WHERE learner_id = ?').all(this.learnerId) as { key: string }[]).map(row => row.key));
  }
  putOffer(offer: AgentOffer) {
    this.db.prepare(`INSERT INTO agent_offers (learner_id, id, key, created_at, status, payload) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET status = excluded.status, payload = excluded.payload`)
      .run(this.learnerId, offer.id, offerKey(offer), offer.createdAt, offer.status, JSON.stringify(offer));
  }

  timeAsks(): TimeAsk[] {
    return (this.db.prepare('SELECT payload FROM agent_time_asks WHERE learner_id = ? ORDER BY rowid').all(this.learnerId) as Payload[]).map(row => JSON.parse(row.payload));
  }
  /** Each workspace is asked once. */
  addTimeAsk(ask: TimeAsk) {
    this.db.prepare('INSERT OR IGNORE INTO agent_time_asks (learner_id, workspace_id, payload) VALUES (?, ?, ?)').run(this.learnerId, ask.workspaceId, JSON.stringify(ask));
  }

  pretests(filter: { documentId?: string } = {}): Pretest[] {
    const rows = filter.documentId
      ? this.db.prepare('SELECT payload FROM agent_pretests WHERE learner_id = ? AND document_id = ? ORDER BY from_page').all(this.learnerId, filter.documentId)
      : this.db.prepare('SELECT payload FROM agent_pretests WHERE learner_id = ? ORDER BY created_at').all(this.learnerId);
    return (rows as Payload[]).map(row => JSON.parse(row.payload));
  }
  pretest(id: string): Pretest | undefined {
    const row = this.db.prepare('SELECT payload FROM agent_pretests WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as Payload | undefined;
    return row && JSON.parse(row.payload);
  }
  putPretest(pretest: Pretest) {
    this.db.prepare(`INSERT INTO agent_pretests (learner_id, id, document_id, from_page, created_at, payload) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET payload = excluded.payload`)
      .run(this.learnerId, pretest.id, pretest.documentId, pretest.fromPage, pretest.createdAt, JSON.stringify(pretest));
  }
}

export const offerKey = (offer: Pick<AgentOffer, 'kind' | 'weekOf' | 'workspaceId' | 'documentId'>) =>
  offer.kind === 'weekly' ? `weekly:${offer.weekOf}` : `recall:${offer.workspaceId ?? `document:${offer.documentId}`}`;
