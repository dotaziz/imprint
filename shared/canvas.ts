import type { IdeaRef, IdeaView } from './learnings.js';

/** An Ask about this exchange, kept on its page. Its messages are the workspace conversation's messages with passage.threadId = id. */
export interface PassageThread {
  id: string; documentId: string; page: number;
  /** The revision the selection was made on; the anchor is found again by quote on later revisions. */
  revision: number;
  rects: [number, number, number, number][];
  /** For EPUBs, which have no page boxes: the selection's CFI range. */
  cfi?: string;
  quote: string; messageCount: number; createdAt: string; updatedAt: string;
}

/** A free card holds a short label, or a photo of paper. */
export interface CanvasCard { text?: string; snapshotId?: string }
export interface CanvasNode { id: string; x: number; y: number; width?: number; height?: number; ref?: IdeaRef; card?: CanvasCard; groupId?: string }
export interface CanvasGroup { id: string; title: string; x: number; y: number; width: number; height: number }
/** An arrow between two idea nodes is a connection (labelled by the learner's answer); arrows touching a free card are plain. */
export interface CanvasEdge { id: string; from: string; to: string; connectionId?: string }
export interface WorkspaceCanvas { workspaceId: string; nodes: CanvasNode[]; groups: CanvasGroup[]; edges: CanvasEdge[]; revision: number; updatedAt: string }
/** An idea node's idea as shown: no title while it is due, as on the map. */
export type CanvasIdea = IdeaView & { due?: true };
/** A link (confirmed or suggested) between two idea nodes. note is withheld while either end is due. */
export interface CanvasLink { connectionId: string; from: string; to: string; status: 'confirmed' | 'suggested'; note?: string }
/** ideas is keyed by node id; an idea that no longer exists has no entry. */
export type CanvasView = WorkspaceCanvas & { ideas: Record<string, CanvasIdea>; links: CanvasLink[] };

/** Outline map (area → workspace → learning → point). label is absent for a due branch or one not yet asked about. */
export interface OutlineNode {
  id: string; kind: 'area' | 'workspace' | 'document' | 'learning' | 'point';
  label?: string; hidden?: 'due' | 'unasked';
  learningId?: string; documentId?: string; page?: number;
  children: OutlineNode[];
}

/** API contract (JSON)
 * GET  /api/library/documents/:id/threads                → PassageThread[]  (by page, then position)
 * GET  /api/library/threads/:id                          → PassageThread & { messageIds: string[] }
 * DELETE /api/library/threads/:id                        → { ok: true }  (removes the anchor; messages stay in the conversation)
 * POST /api/learning/chat with passage.threadId           → creates or continues the thread
 * GET  /api/canvas/:workspaceId?timeZone=                → CanvasView  (empty canvas at revision 0 when none yet)
 * PUT  /api/canvas/:workspaceId?timeZone= {revision, nodes, groups, edges} → CanvasView  (409 {error, canvas: CanvasView} when revision is stale)
 * POST /api/canvas/:workspaceId/photo {image}             → { snapshotId }  (a paper photo card)
 * GET  /api/learnings/outline?workspaceId=&courseId=&timeZone= → OutlineNode[]
 */
