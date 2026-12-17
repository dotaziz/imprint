import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceCanvas } from '../shared/canvas.js';

/** One canvas per workspace, beside the rest of the learner's state. */
export class CanvasStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS workspace_canvases (learner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (learner_id, workspace_id));`);
  }

  canvas(workspaceId: string): WorkspaceCanvas | undefined {
    const row = this.db.prepare('SELECT payload FROM workspace_canvases WHERE learner_id = ? AND workspace_id = ?').get(this.learnerId, workspaceId) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }

  /** Writes only when the stored revision is still `expected`; returns whether it did. */
  put(canvas: WorkspaceCanvas, expected: number): boolean {
    const result = expected === 0
      ? this.db.prepare('INSERT OR IGNORE INTO workspace_canvases (learner_id, workspace_id, revision, payload) VALUES (?, ?, ?, ?)')
        .run(this.learnerId, canvas.workspaceId, canvas.revision, JSON.stringify(canvas))
      : this.db.prepare('UPDATE workspace_canvases SET revision = ?, payload = ? WHERE learner_id = ? AND workspace_id = ? AND revision = ?')
        .run(canvas.revision, JSON.stringify(canvas), this.learnerId, canvas.workspaceId, expected);
    return result.changes === 1;
  }
}
