import type { DatabaseSync } from 'node:sqlite';
import type { PairedPhone } from '../shared/devices.js';

type PhoneRow = { id: string; name: string; secret_hash: string; paired_at: string; last_seen_at: string | null };

/** Paired phones, the notes folder and the pages already seen in it. */
export class DevicesStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS paired_phones (learner_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, secret_hash TEXT NOT NULL,
        paired_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS notes_folder (learner_id TEXT PRIMARY KEY, path TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes_folder_pages (learner_id TEXT NOT NULL, file TEXT NOT NULL, page INTEGER NOT NULL, hash TEXT NOT NULL, seen_at TEXT NOT NULL,
        PRIMARY KEY (learner_id, file, page));
    `);
  }

  phones(): PairedPhone[] {
    return (this.db.prepare('SELECT id, name, paired_at, last_seen_at FROM paired_phones WHERE learner_id = ? AND revoked_at IS NULL ORDER BY paired_at').all(this.learnerId) as PhoneRow[])
      .map(row => ({ id: row.id, name: row.name, pairedAt: row.paired_at, lastSeenAt: row.last_seen_at }));
  }
  phoneSecret(id: string): string | undefined {
    const row = this.db.prepare('SELECT secret_hash FROM paired_phones WHERE learner_id = ? AND id = ? AND revoked_at IS NULL').get(this.learnerId, id) as Pick<PhoneRow, 'secret_hash'> | undefined;
    return row?.secret_hash;
  }
  addPhone(phone: PairedPhone, secretHash: string) {
    this.db.prepare('INSERT INTO paired_phones (learner_id, id, name, secret_hash, paired_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(this.learnerId, phone.id, phone.name, secretHash, phone.pairedAt, phone.lastSeenAt);
  }
  seen(id: string, at: string) {
    this.db.prepare('UPDATE paired_phones SET last_seen_at = ? WHERE learner_id = ? AND id = ?').run(at, this.learnerId, id);
  }
  revoke(id: string, at: string): boolean {
    return Number(this.db.prepare('UPDATE paired_phones SET revoked_at = ? WHERE learner_id = ? AND id = ? AND revoked_at IS NULL').run(at, this.learnerId, id).changes) > 0;
  }

  notesFolder(): string | null {
    const row = this.db.prepare('SELECT path FROM notes_folder WHERE learner_id = ?').get(this.learnerId) as { path: string } | undefined;
    return row?.path ?? null;
  }
  setNotesFolder(path: string | null, at: string) {
    if (path === null) this.db.prepare('DELETE FROM notes_folder WHERE learner_id = ?').run(this.learnerId);
    else this.db.prepare('INSERT INTO notes_folder (learner_id, path, updated_at) VALUES (?, ?, ?) ON CONFLICT (learner_id) DO UPDATE SET path = excluded.path, updated_at = excluded.updated_at')
      .run(this.learnerId, path, at);
  }
  pageHashes(file: string): Map<number, string> {
    const rows = this.db.prepare('SELECT page, hash FROM notes_folder_pages WHERE learner_id = ? AND file = ?').all(this.learnerId, file) as { page: number; hash: string }[];
    return new Map(rows.map(row => [row.page, row.hash]));
  }
  putPageHash(file: string, page: number, hash: string, at: string) {
    this.db.prepare(`INSERT INTO notes_folder_pages (learner_id, file, page, hash, seen_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, file, page) DO UPDATE SET hash = excluded.hash, seen_at = excluded.seen_at`).run(this.learnerId, file, page, hash, at);
  }
  lastPageAt(): string | null {
    const row = this.db.prepare('SELECT MAX(seen_at) AS at FROM notes_folder_pages WHERE learner_id = ?').get(this.learnerId) as { at: string | null };
    return row.at;
  }
}
