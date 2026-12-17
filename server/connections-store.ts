import type { DatabaseSync } from 'node:sqlite';
import type { Connection, ConnectionPrompt } from '../shared/learnings.js';

type Payload = { payload: string };

/** Connections, their prompts and which learnings have been checked for suggestions; tables live beside the rest of the learner's state. */
export class ConnectionsStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS connections (learner_id TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS connection_prompts (learner_id TEXT NOT NULL, id TEXT NOT NULL, connection_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS connection_prompts_connection ON connection_prompts (learner_id, connection_id);
      CREATE TABLE IF NOT EXISTS connection_checks (learner_id TEXT NOT NULL, learning_id TEXT NOT NULL, checked_at TEXT NOT NULL, PRIMARY KEY (learner_id, learning_id));
    `);
  }

  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  connections(): Connection[] {
    return (this.db.prepare('SELECT payload FROM connections WHERE learner_id = ? ORDER BY created_at, rowid').all(this.learnerId) as Payload[]).map(row => JSON.parse(row.payload));
  }
  connection(id: string): Connection | undefined {
    const row = this.db.prepare('SELECT payload FROM connections WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as Payload | undefined;
    return row && JSON.parse(row.payload);
  }
  putConnection(connection: Connection) {
    this.db.prepare(`INSERT INTO connections (learner_id, id, created_at, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, connection.id, connection.createdAt, JSON.stringify(connection));
  }
  deleteConnection(id: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM connection_prompts WHERE learner_id = ? AND connection_id = ?').run(this.learnerId, id);
      this.db.prepare('DELETE FROM connections WHERE learner_id = ? AND id = ?').run(this.learnerId, id);
    });
  }

  prompt(id: string): ConnectionPrompt | undefined {
    const row = this.db.prepare('SELECT payload FROM connection_prompts WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as Payload | undefined;
    return row && JSON.parse(row.payload);
  }
  promptsFor(connectionId: string): ConnectionPrompt[] {
    return (this.db.prepare('SELECT payload FROM connection_prompts WHERE learner_id = ? AND connection_id = ? ORDER BY created_at, rowid').all(this.learnerId, connectionId) as Payload[])
      .map(row => JSON.parse(row.payload));
  }
  putPrompt(prompt: ConnectionPrompt) {
    this.db.prepare(`INSERT INTO connection_prompts (learner_id, id, connection_id, created_at, payload) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, prompt.id, prompt.connectionId, prompt.createdAt, JSON.stringify(prompt));
  }

  checked(learningId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM connection_checks WHERE learner_id = ? AND learning_id = ?').get(this.learnerId, learningId));
  }
  markChecked(learningId: string) {
    this.db.prepare('INSERT OR IGNORE INTO connection_checks (learner_id, learning_id, checked_at) VALUES (?, ?, ?)').run(this.learnerId, learningId, new Date().toISOString());
  }
}
