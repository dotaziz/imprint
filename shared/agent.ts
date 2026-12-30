import type { AwayChannel } from './away.js';

/** What the learner is doing right now, as the app reports it. The agent sends nothing unless the learner is idle. */
export type Presence = 'idle' | 'reading' | 'studying' | 'reviewing';

/** One delivery of due questions at a usual time. An ignored batch is never sent again: its questions join the next one, which it is rolled into. */
export interface CheckIn {
  id: string; createdAt: string; day: string; timeZone: string;
  courseIds: string[]; itemIds: string[];
  workspaceIds?: string[]; conceptIds?: string[];
  /** The usual time it was for, the earliest of any merged within 30 minutes. */
  slotAt?: string;
  /** desktop: a notification as well as the card; conversation: the card only (notifications off, or the slot fell while the learner was busy). */
  channel?: 'desktop' | 'conversation';
  minutes?: number;
  openedAt?: string;
  answeredItemIds?: string[];
  /** answered once every question in it has an answer. */
  status: 'open' | 'answered' | 'rolled';
  rolledInto?: string;
  /** Set once a desktop surface has shown it, so it is shown once. */
  claimedAt?: string;
  /** The away channel that carried it, once sent by email or WhatsApp. */
  away?: AwayChannel;
}

/** Beyond single questions, raised at a natural break like a check-in and pinned until done:
 * weekly, the week in a paragraph and a summary sheet, on the learner's Friday; recall, ten minutes writing what they remember when a workspace's ideas first come back a day or more later. */
export interface AgentOffer {
  id: string; kind: 'weekly' | 'recall'; createdAt: string; day: string;
  courseIds: string[];
  /** recall: the workspace (or, unplaced, the document) whose ideas came back. Each is offered once. */
  workspaceId?: string; documentId?: string;
  /** weekly: the Monday of the week it is for. */
  weekOf?: string;
  status: 'open' | 'done' | 'expired';
  claimedAt?: string;
}

/** Asked once, the first time a workspace without its own usual time has ideas due; open until the learner chooses for it. */
export interface TimeAsk { workspaceId: string; suggested: string; createdAt: string }

/** A desktop notification never carries question content: "Questions ready", then "About N minutes.", with workspace names only behind their switch. */
export interface AgentNotification { id: string; title: string; body: string; path: string; createdAt: string }

/** Questions on the next section of a document, asked before it is read and graded for feedback only. */
export interface Pretest {
  id: string; documentId: string; courseId: string; workspaceId?: string;
  fromPage: number; toPage: number; createdAt: string;
  status: 'generating' | 'ready' | 'empty' | 'failed' | 'skipped' | 'answered' | 'read';
  sessionId: string; count: number; error?: string;
}

/** API contract (under /api/agent; JSON)
 * GET  /                                        → { checkIn: CheckIn | null; offers: AgentOffer[]; timeAsks: TimeAsk[] }   (the open batch, open offers, usual-time questions)
 * POST /presence {state: Presence, timeZone}     → 204   (a report expires after two minutes)
 * GET  /notifications                           → AgentNotification[]   (open batches and offers not yet shown)
 * POST /notifications/:id/claim                 → { claimed: boolean }   (first caller shows it)
 * POST /check-ins/:id/open                      → CheckIn   (the learner opened the batch; recorded once)
 * POST /pretests {workspaceId, timeZone}        → Pretest | null   (202 while generating; null when nothing is ahead)
 * GET  /pretests?workspaceId=                   → Pretest[]   (ready, unanswered ones)
 * POST /pretests/:id/skip                       → Pretest
 */
