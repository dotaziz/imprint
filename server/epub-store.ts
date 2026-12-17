import type { DatabaseSync } from 'node:sqlite';
import type { EpubLayout } from '../shared/epub.js';

export class EpubStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS epub_layouts (learner_id TEXT NOT NULL, document_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, document_id))`);
  }
  get(documentId: string): EpubLayout | undefined {
    const row = this.db.prepare('SELECT payload FROM epub_layouts WHERE learner_id = ? AND document_id = ?').get(this.learnerId, documentId) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }
  put(layout: EpubLayout) {
    this.db.prepare(`INSERT INTO epub_layouts (learner_id, document_id, payload) VALUES (?, ?, ?)
      ON CONFLICT (learner_id, document_id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, layout.documentId, JSON.stringify(layout));
  }
  documentIds(): string[] {
    return (this.db.prepare('SELECT document_id FROM epub_layouts WHERE learner_id = ?').all(this.learnerId) as { document_id: string }[]).map(row => row.document_id);
  }
  delete(documentId: string) {
    this.db.prepare('DELETE FROM epub_layouts WHERE learner_id = ? AND document_id = ?').run(this.learnerId, documentId);
  }
}
