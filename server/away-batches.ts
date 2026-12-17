import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AwayBatch, AwayChannel } from '../shared/away.js';

/** Work that arrived away from the desk but has no attempt to keep it, such as an unreadable page or a voice note. */
export interface AwayMedia { id: string; batchId: string; messageId: string; mimeType: string; data: Buffer; createdAt: string }

/** Sent batches, the replies already handled, channel cursors and the learner's own media, beside the rest of the learner's state. */
export class AwayBatchStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS away_batches (learner_id TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS away_seen (learner_id TEXT NOT NULL, channel TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (learner_id, channel, message_id));
      CREATE TABLE IF NOT EXISTS away_state (learner_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (learner_id, key));
      CREATE TABLE IF NOT EXISTS away_media (learner_id TEXT NOT NULL, id TEXT NOT NULL, batch_id TEXT NOT NULL, message_id TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));`);
  }

  put(batch: AwayBatch) {
    this.db.prepare(`INSERT INTO away_batches (learner_id, id, created_at, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, batch.id, batch.createdAt, JSON.stringify(batch));
  }

  get(id: string): AwayBatch | undefined {
    const row = this.db.prepare('SELECT payload FROM away_batches WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }

  /** Newest first. */
  recent(limit = 50): AwayBatch[] {
    return (this.db.prepare('SELECT payload FROM away_batches WHERE learner_id = ? ORDER BY created_at DESC LIMIT ?').all(this.learnerId, limit) as { payload: string }[])
      .map(row => JSON.parse(row.payload));
  }

  byThread(channel: AwayChannel, messageIds: string[]): AwayBatch | undefined {
    const wanted = new Set(messageIds.map(normaliseId));
    return this.recent(200).find(batch => batch.channel === channel && batch.threadIds.some(id => wanted.has(normaliseId(id))));
  }

  threadIds(channel: AwayChannel): Set<string> {
    return new Set(this.recent(200).filter(batch => batch.channel === channel).flatMap(batch => batch.threadIds.map(normaliseId)));
  }

  /** Records a handled inbound message; false when it was already handled. */
  markSeen(channel: AwayChannel, messageId: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO away_seen (learner_id, channel, message_id) VALUES (?, ?, ?)').run(this.learnerId, channel, messageId).changes === 1;
  }

  state(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM away_state WHERE learner_id = ? AND key = ?').get(this.learnerId, key) as { value: string } | undefined)?.value;
  }

  setState(key: string, value: string) {
    this.db.prepare(`INSERT INTO away_state (learner_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT (learner_id, key) DO UPDATE SET value = excluded.value`).run(this.learnerId, key, value);
  }

  saveMedia(batchId: string, messageId: string, mimeType: string, data: Buffer): string {
    const id = randomUUID();
    this.db.prepare('INSERT INTO away_media (learner_id, id, batch_id, message_id, mime_type, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(this.learnerId, id, batchId, messageId, mimeType, data, new Date().toISOString());
    return id;
  }

  media(batchId: string): AwayMedia[] {
    return (this.db.prepare('SELECT id, batch_id, message_id, mime_type, data, created_at FROM away_media WHERE learner_id = ? AND batch_id = ? ORDER BY created_at').all(this.learnerId, batchId) as
      { id: string; batch_id: string; message_id: string; mime_type: string; data: Uint8Array; created_at: string }[])
      .map(row => ({ id: row.id, batchId: row.batch_id, messageId: row.message_id, mimeType: row.mime_type, data: Buffer.from(row.data), createdAt: row.created_at }));
  }
}

const normaliseId = (id: string) => id.trim().replace(/^<|>$/g, '').toLowerCase();
