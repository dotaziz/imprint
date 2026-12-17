import type { ErrorMark } from './answers.js';
import type { BlockResult, BlockSpec, PublicBlock } from './blocks.js';
import type { LearningMode } from './preferences.js';

export type Grade = 'right' | 'partial' | 'wrong';
export type Confidence = 'sure' | 'unsure' | 'guess' | 'dont_know';
export type Evidence = 'readable' | 'unreadable' | 'irrelevant';
export type ItemForm =
  | 'recall' | 'define' | 'explain' | 'apply' | 'compare' | 'compare-two' | 'classify' | 'relate'
  | 'principle' | 'cloze' | 'essay' | 'problem' | 'teach-back' | 'defend' | 'sequence';
export type SourceKind = 'mark' | 'fiche' | 'exercise' | 'assessment_problem' | 'pretest';
/** pretest: tried before reading, graded for feedback only; it never moves the schedule. */
export type AttemptKind = 'markRecall' | 'scheduled' | 'early' | 'relearn' | 'weekly' | 'pretest';
/** unread: a pretest question waiting for its section to be read and marked. */
export type SuspendReason = 'not_important' | 'bad_question' | 'source_removed' | 'course_paused' | 'unread';
export type Cue = 'free' | 'cued' | 'cloze';

/** Cached fold of the attempt log; rebuildable from attempts (shared/spacing.ts). */
export interface ScheduleState {
  box: 0 | 1 | 2 | 3 | 4; dueDay: string; lastDay: string | null;
  rightInBox3: number; partials: number; lapses: number; reviews: number; missStreak: number;
  schedulerVersion: number;
  /** Set on schedules kept by the adaptive model (shared/spacing.ts), with its memory estimate; book schedules leave both out. */
  scheduler?: 'adaptive';
  memory?: { stability: number; difficulty: number; day: string };
}

export interface PracticeConcept {
  id: string; courseId: string; title: string; typeKey?: string;
  sourceKind: SourceKind; sourceId: string; documentId?: string; markId?: string;
  typeName?: string;
  /** 3 is the most important. */
  importance: 1 | 2 | 3; association: boolean; grasped: boolean;
  status: 'active' | 'suspended'; suspendReason?: SuspendReason;
  schedule: ScheduleState; createdAt: string;
  learningId?: string;
  /** Local day of the source mark, in the mark's time zone. */
  createdDay?: string;
  /** Brought back to this day at this time (a sketch left it out); replay keeps it until a later answer. */
  bringBack?: { day: string; at: string };
}

export interface Citation { label: string; courseId?: string; documentId?: string; page?: number; cfi?: string; lessonId?: string; source: 'book' | 'imprint_lesson' | 'exercise' | 'assessment'; }

/** Server-only fields: reference, sourceQuote. Never sent before an attempt on the item is committed. */
export interface PracticeItem {
  id: string; conceptId: string; form: ItemForm; phrasings: string[];
  reference: string; sourceQuote: string; citation: Citation;
  exerciseId?: string; revision: number; unverified?: boolean;
  /** The learning and indexed chunks this item is grounded in; grading retrieves them. */
  learningId?: string; chunkIds?: string[];
  /** An interactive block shown with the question (shared/blocks.ts). */
  block?: BlockSpec;
  /** The mark whose generation made this item, also when it extends an idea from an earlier mark. */
  markId?: string;
  /** The clues for this revision, weakest first; null where no clue is safe (001 R24-R26). */
  clues?: { revision: number; steps: (string | null)[] };
  /** The learning mode of its workspace when it was made (007 R25). */
  learningMode?: LearningMode;
  /** A question or exercise the book itself sets: asked in the sitting after its mark, besides one item per idea. */
  bookExercise?: boolean;
  /** Checks of Imprint's own working, oldest first; each names the revision it checked and is never rewritten once settled. */
  checks?: WorkingCheck[];
}
/** One independent solver's answer, worked from the exercise and passages alone, never from Imprint's working or the learner's answer. */
export interface Solution { model: string; answer: string; steps: string; confidence: 'high' | 'medium' | 'low' }
/** checked: usable as an answer key. wrong: corrected as the next revision. undecided: no grade against it until a dispute settles it. */
export type CheckStatus = 'pending' | 'checked' | 'wrong' | 'undecided' | 'failed';
export interface WorkingCheck {
  id: string; revision: number; reference: string; at: string; reason: 'new' | 'correction' | 'dispute'; status: CheckStatus;
  attemptId?: string; solutions?: Solution[];
  /** supportIds: passages that state or entail the answer, never the exercise text alone. */
  judge?: { model: string; reason: string; supportIds: string[]; corrected?: string };
  error?: string;
}
export type PublicItem = Omit<PracticeItem, 'reference' | 'sourceQuote' | 'citation' | 'block' | 'clues' | 'checks'> & { courseTitle: string; prompt: string; cue: Cue; block?: PublicBlock };

export interface AttemptOverride { grade: Grade; reason: string; at: string; }
/** The question as the learner saw it at commit. Grading and the back use it even after the item is fixed or rewritten. */
export type AskedItem = Pick<PracticeItem, 'revision' | 'form' | 'reference' | 'sourceQuote' | 'citation' | 'unverified' | 'block'> & { prompt: string };
/** A grade as it stood before a re-grade or an override replaced it; at is when it was replaced. */
export interface AttemptRevision {
  at: string; evidence?: Evidence; grade?: Grade; coreMissing?: boolean; missing?: string[]; oneFix?: string;
  errors?: ErrorMark[]; override?: AttemptOverride; unchecked?: boolean;
}
/** Saying the idea back in the learner's own words after a miss: checked lightly, never scored (001 R37). */
export interface SayBack {
  at: string; answerText?: string; snapshotIds: string[]; recordingIds?: string[];
  status: 'pending' | 'complete' | 'failed'; evidence?: Evidence; feedback?: string; error?: string;
}
/** The learner and Imprint arguing over Imprint's working, turn by turn; turns are only ever appended. */
export interface DisputeTurn {
  by: 'learner' | 'imprint'; at: string; text?: string; snapshotIds?: string[]; recordingIds?: string[];
  checkId?: string; outcome?: 'held' | 'corrected' | 'undecided';
}
export interface Dispute { status: 'pending' | 'open' | 'failed' | 'settled' | 'ended'; turns: DisputeTurn[]; error?: string }
export interface PracticeAttempt {
  id: string; itemId: string; conceptId: string; sessionId?: string; createdAt: string; day: string; timeZone: string;
  kind: AttemptKind; confidence: Confidence; answerText?: string; snapshotIds: string[];
  hintUsed: boolean; durationMs: number; requestHash: string;
  status: 'pending' | 'complete' | 'failed'; error?: string;
  evidence?: Evidence; grade?: Grade; missing?: string[]; oneFix?: string;
  /** With grade 'partial': true when a core piece is missing (Again), false when only a minor detail is (Hard). 001 R20. */
  coreMissing?: boolean;
  bloomLevel?: string; nextLevel?: string; restudyQuote?: string;
  override?: AttemptOverride; model?: string; effort?: string; elapsedDays?: number;
  /** The learner's Disagree argument while a re-grade is pending. */
  argument?: string;
  /** What the learner did in the question's block. */
  blockResult?: BlockResult;
  /** Spoken answers (shared/answers.ts Recording ids), saved with the attempt. */
  recordingIds?: string[];
  /** Where each error is, on the page or in the recording. */
  errors?: ErrorMark[];
  asked?: AskedItem;
  revisions?: AttemptRevision[];
  /** Graded against Imprint's own working with no passage from the learner's sources: feedback only, no grade until checked. 001 R31. */
  unchecked?: boolean;
  /** The same-sitting retry after this missed attempt: never scored. 001 R38. */
  retryOf?: string;
  /** Pages replaced before the reveal (001 R8), or by a clearer copy of unreadable work (001 R32); kept, never graded. */
  earlierPageIds?: string[];
  earlierRecordingIds?: string[];
  /** The strongest clue shown before the commit (1-3); any clue sets hintUsed. */
  clueLevel?: number;
  /** A right answer committed Unsure or Guess: one line from the source on why it is right (001 R36). */
  why?: string;
  sayBack?: SayBack;
  /** Set when the learner's sources could not settle the question (too little, or they disagree): held back like unchecked work. */
  groundingStatus?: 'insufficient_source' | 'conflicting_sources';
  /** A later revision of Imprint's working this answer is graded against, after the one asked was found wrong. */
  key?: { revision: number; reference: string };
  dispute?: Dispute;
  /** The learning mode of its workspace at commit (007 R25). */
  learningMode?: LearningMode;
}
/** After commit, the item's reference/sourceQuote/citation are revealed with the graded attempt.
 * nextDueDay: when the idea comes back, from the schedule as it stood right after this attempt; absent until it is graded. */
export type AttemptView = PracticeAttempt & { reference?: string; sourceQuote?: string; citation?: Citation; nextDueDay?: string; block?: BlockSpec; unverified?: boolean;
  /** With Imprint's own working: where its check stands. */
  working?: CheckStatus };
/** An answer held back because Imprint's working is not settled, with its question, to come back to later. */
export interface UndecidedCard { item: PublicItem; attempt: AttemptView }

export interface SessionPlan {
  id: string; createdAt: string; day: string; courseId?: string; minutes: number;
  kind: 'practice' | 'recall' | 'weekly' | 'pretest';
  itemIds: string[]; blockSize: number;
}
export type SessionView = SessionPlan & { items: PublicItem[]; section?: { fromPage: number; toPage: number } };

export interface FreeRecall {
  id: string; markId?: string; courseId: string; createdAt: string; minimumMinutes: 0 | 10;
  answerText?: string; snapshotIds: string[];
  status: 'pending' | 'complete' | 'failed'; remembered?: string[]; forgotten?: string[];
}

export interface WeeklyEntry {
  id: string; courseId: string; weekOf: string;
  paragraph?: { question: string; answer?: string; snapshotIds?: string[]; comment?: string };
  summarySheet?: { snapshotIds: string[]; text?: string; missingLinks?: string[] };
  quizSessionId?: string;
  error?: string;
}

export interface PracticeOverview {
  due: number; nextDueDay: string | null;
  courses: { courseId: string; title: string; due: number; nextDueDay: string | null; delayedRecall: { right: number; total: number } }[];
  weekly: WeeklyEntry[];
}

/** remembered: recalled right a day or more after it was last seen. A later miss shows as due, never back to learned. */
export type IdeaState = 'remembered' | 'learned' | 'due';
/** Due ideas carry no title, so the map never gives an answer away. */
export interface MapIdea { id: string; courseId: string; workspaceId?: string; documentId?: string; learningId?: string; title?: string; state: IdeaState; createdDay: string }
/** An idea on the review list: where it comes from and when it is next due. Like the map, a due idea carries no title. */
export type ReviewIdea = MapIdea & { dueDay: string; pages?: { from: number; to: number } };
export interface ReviewIdeas { today: string; ideas: ReviewIdea[] }
/** Edges between map ideas (concept ids); confirmed are solid, suggested are dashed. */
export interface MapLink { id: string; a: string; b: string; status: 'confirmed' | 'suggested' }
export interface PracticeMap { ideas: MapIdea[]; links?: MapLink[] }

/** API contract (all under /api/practice; client ids are UUIDs; timeZone sent by the client)
 * GET  /?timeZone=                           → PracticeOverview
 * GET  /map?timeZone=&tag=                   → PracticeMap   (one idea per active concept; tag keeps ideas whose learning carries it)
 * GET  /ideas?timeZone=                     → ReviewIdeas   (every active idea, due first, then by due day)
 * POST /sessions {id, courseId?, tag?, conceptIds?, minutes?, timeZone, kind} → SessionView  (tag: items from every learning with that tag, across areas, mixed;
 *                                              conceptIds: just those ideas, the ones not yet due answered as early reviews)
 * GET  /marks/:markId/session?timeZone=      → SessionView with section | 202 {status} while generating
 * POST /attempts {id, itemId, sessionId?, kind, confidence, prompt?, retryOf?, answerText?, images?, earlierPages?, recordingIds?, hintUsed, clueLevel?, durationMs, timeZone}
 *                                            → AttemptView (202, the back revealed at once; grading in background; a "Don't know" is graded at once and carries nextDueDay)
 * GET  /attempts?ids=a,b,c                   → AttemptView[]   (block feedback; graded attempts carry nextDueDay)
 * POST /attempts/:id/retry                   → PracticeAttempt (202)
 * POST /attempts/:id/retry-question          → {item: PublicItem | null}  (after Again: one different question on the idea for later in the sitting)
 * POST /attempts/:id/pages {images?, recordingIds?} → AttemptView (202; unreadable or off-question work only: earlier pages kept, re-graded, still one attempt)
 * POST /attempts/:id/say-back {answerText?, images?, recordingIds?} → AttemptView (202; after a miss or Don't know, once per idea per sitting; never scored)
 * POST /items/:id/clue {level, sessionId?}   → {clue: {level, text} | null}  (before the commit: the next clue at or above level, none past the last)
 * GET  /sessions/:id/effort                  → {line: string | null}  (end of a hard sitting, 008 R13-R15)
 * POST /attempts/:id/disagree {argument}     → PracticeAttempt (202, re-grade; against Imprint's own working it opens or continues a dispute)
 * POST /attempts/:id/dispute {argument?, images?, recordingIds?} → AttemptView (202; a turn against Imprint's own working; empty retries a failed reply)
 * POST /attempts/:id/dispute/end             → AttemptView
 * GET  /undecided?courseId=                  → UndecidedCard[]  (answers held back because Imprint's working is not settled)
 * POST /attempts/:id/override {grade, reason} → AttemptView (schedule replayed)
 * PATCH /items/:id {prompt?, reference?}     → PracticeItem revision (learner fix); PublicItem until the item has an attempt
 * POST /items/:id/regenerate {complaint}     → 202 (same shape rule)
 * POST /concepts/:id/suspend {reason} | /concepts/:id/resume → PracticeConcept
 * POST /free-recall {id, markId?, courseId, minimumMinutes, answerText?, images?} → FreeRecall (202)
 *                                            called twice under one id: without an answer to start the sitting, then with it
 * GET  /free-recall/:id                      → FreeRecall
 * GET  /weekly/:courseId?timeZone=           → WeeklyEntry
 * POST /weekly/:courseId/paragraph {answer?, images?, timeZone?} | /weekly/:courseId/sheet {text?, images?, timeZone?} → WeeklyEntry (202)
 */
