import type { Evidence, Grade } from './practice.js';

/** A graded answer found by search. due: its idea is due again, so it opens as a review instead of showing the answer. */
export interface PastWorkHit {
  attemptId: string; itemId: string; prompt: string; day: string;
  grade?: Grade; evidence?: Evidence;
  courseId: string; documentId?: string; due: boolean;
}

/** API contract (under /api/work; JSON)
 * GET /?q=&timeZone=&limit=8   → { hits: PastWorkHit[] }   (graded attempts whose question, answer, idea or resource holds every word of q; newest first; limit ≤ 20)
 */
