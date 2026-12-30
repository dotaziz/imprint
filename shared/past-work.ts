import type { AttemptKind, Confidence, Evidence, Grade } from './practice.js';

/** A graded answer found by search. due: its idea is due again, so it opens as a review instead of showing the answer. */
export interface PastWorkHit {
  attemptId: string; itemId: string; prompt: string; day: string;
  grade?: Grade; evidence?: Evidence;
  courseId: string; documentId?: string; due: boolean;
}

/** One answer in an area's or a workspace's history. source: the resource and page the question came from. */
export interface HistoryEntry extends PastWorkHit {
  createdAt: string; kind: AttemptKind; confidence: Confidence; status: 'pending' | 'complete' | 'failed';
  sessionId?: string; workspaceId?: string; source?: string;
  /** Answered against Imprint's own working, so it has no grade until checked. */
  unchecked?: boolean;
  /** The same-sitting retry after a miss: never scored. */
  retry?: boolean;
}
export interface HistoryTotals { answered: number; right: number; partial: number; wrong: number }
/** next: pass as before for the following page; absent on the last page. totals cover the whole scope, whatever the grade filter. */
export interface WorkHistory { entries: HistoryEntry[]; totals: HistoryTotals; next?: string }

/** API contract (under /api/work; JSON)
 * GET /?q=&timeZone=&limit=8   → { hits: PastWorkHit[] }   (graded attempts whose question, answer, idea or resource holds every word of q; newest first; limit ≤ 20)
 * GET /history?courseId=|workspaceId=&grade=&before=&timeZone=&limit=40 → WorkHistory
 *                                (every answer in that area or workspace, newest first; grade keeps one grade; before: the previous page's next; limit ≤ 100)
 */
