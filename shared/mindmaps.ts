import type { PageRegion } from './answers.js';

export interface Chapter { title: string; fromPage: number; toPage: number }

/** A branch the learner drew, matched to a key point or learning of the chapter when it covers one. */
export interface DrawnBranch { text: string; learningId?: string; pointId?: string }

/** A part of the chapter the sketch left out, placed on the photo where it would belong when Imprint can tell. */
export interface MissingBranch { line: string; learningId: string; pointId?: string; region?: PageRegion }

/** A chapter sketched from memory on paper. */
export interface MindMap {
  id: string; documentId: string; markId: string; chapter: Chapter; createdAt: string; timeZone: string;
  snapshotIds: string[];
  status: 'pending' | 'complete' | 'failed';
  evidence?: 'readable' | 'unreadable' | 'irrelevant';
  drawn?: DrawnBranch[]; missing?: MissingBranch[];
  /** Connections made from lines drawn between branches. */
  connectionIds?: string[];
  /** Questions brought back because their part was missing. */
  broughtBack?: number;
  error?: string;
  /** When the learner first saw the result; until then it waits on Home. */
  seenAt?: string;
}

/** API contract
 * GET  /api/mindmaps/marks/:markId?timeZone=  → { chapter: Chapter | null; mindMap: MindMap | null }  (chapter is set when this mark finished one)
 * POST /api/mindmaps {id, markId, images, timeZone} → MindMap (202; read in the background)
 * GET  /api/mindmaps/:id                      → MindMap
 * POST /api/mindmaps/:id/retry                → MindMap (202)
 * GET  /api/mindmaps                          → MindMap[]  (being read, or read and not yet seen, newest first)
 * POST /api/mindmaps/:id/seen                 → MindMap
 */
