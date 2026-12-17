import type { DatabaseSync } from 'node:sqlite';
import type { Recording } from '../shared/answers.js';

/** Spoken answers: the audio and its local transcript. Kept in the local database with the attempts that use them. */
export class VoiceStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS voice_recordings (learner_id TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT NOT NULL, mime_type TEXT NOT NULL,
      audio BLOB NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id))`);
  }

  get(id: string): Recording | undefined {
    const row = this.db.prepare('SELECT payload FROM voice_recordings WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }

  audio(id: string): { data: Buffer; mimeType: string } | undefined {
    const row = this.db.prepare('SELECT mime_type, audio FROM voice_recordings WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as { mime_type: string; audio: Uint8Array } | undefined;
    return row && { data: Buffer.from(row.audio), mimeType: row.mime_type };
  }

  put(recording: Recording, audio: Buffer, mimeType: string) {
    this.db.prepare('INSERT INTO voice_recordings (learner_id, id, created_at, mime_type, audio, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(this.learnerId, recording.id, recording.createdAt, mimeType, audio, JSON.stringify(recording));
  }
}
