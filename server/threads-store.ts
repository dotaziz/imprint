import type { DatabaseSync } from 'node:sqlite';
import type { PassageThread } from '../shared/canvas.js';

/** messageIds are the learner's questions, in order; the replies are the assistant messages of the same runs. */
export type StoredThread = Omit<PassageThread, 'messageCount'> & { messageIds: string[] };
type Payload = { payload: string };

/** Passage threads, anchored to their page; the messages themselves stay in the workspace conversation. */
export class ThreadsStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS passage_threads (learner_id TEXT NOT NULL, id TEXT NOT NULL, document_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS passage_threads_document ON passage_threads (learner_id, document_id);
    `);
  }

  all(): StoredThread[] {
    return (this.db.prepare('SELECT payload FROM passage_threads WHERE learner_id = ? ORDER BY created_at, rowid').all(this.learnerId) as Payload[]).map(row => JSON.parse(row.payload));
  }
  forDocument(documentId: string): StoredThread[] {
    return (this.db.prepare('SELECT payload FROM passage_threads WHERE learner_id = ? AND document_id = ? ORDER BY created_at, rowid').all(this.learnerId, documentId) as Payload[])
      .map(row => JSON.parse(row.payload));
  }
  get(id: string): StoredThread | undefined {
    const row = this.db.prepare('SELECT payload FROM passage_threads WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as Payload | undefined;
    return row && JSON.parse(row.payload);
  }
  put(thread: StoredThread) {
    this.db.prepare(`INSERT INTO passage_threads (learner_id, id, document_id, created_at, payload) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, thread.id, thread.documentId, thread.createdAt, JSON.stringify(thread));
  }
  delete(id: string) {
    this.db.prepare('DELETE FROM passage_threads WHERE learner_id = ? AND id = ?').run(this.learnerId, id);
  }
}
