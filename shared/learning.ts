import type { Exercise, Module } from './types.js';
import type { PersonalizationView } from './personalization.js';

export interface Curriculum {
  id: string; learnerId: string; title: string; description: string; topic: string;
  level: string; goal: string; lessonIds: string[]; createdAt: string; updatedAt: string;
  source: 'original' | 'generated';
}
export interface LearningLesson extends Module {
  curriculumId: string; status: 'planned' | 'preparing' | 'ready' | 'failed';
  revision: number; error?: string;
  /** Accepted outline that created this lesson, retained for deferred preparation. */
  sourceProposalId?: string;
}
export interface OutlineLesson { title: string; summary: string; objectives: string[]; }
export interface LearningProposal {
  id: string; title: string; description: string; topic: string; level: string; goal: string;
  kind: 'curriculum' | 'expand'; targetCurriculumId?: string; targetLessonId?: string;
  expansion?: 'enrich' | 'followup'; lessons: OutlineLesson[];
  status: 'proposed' | 'accepted' | 'dismissed'; createdAt: string; curriculumId?: string;
  revision: number; materialIds?: string[]; sourceUrls?: string[];
}
export interface MainMessage {
  id: string; role: 'user' | 'assistant'; content: string; createdAt: string;
  status: 'pending' | 'streaming' | 'complete' | 'failed'; error?: string;
  runId?: string; proposalIds?: string[]; materialIds?: string[]; curriculumId?: string;
  snapshotIds?: string[];
  proactive?: boolean; deliveredAt?: string; readAt?: string;
  /** Conversation scope: absent = home (everything), else the workspace the message belongs to. */
  workspaceId?: string;
  /** Organising cards rendered with this message (shared/library.ts OrganizeProposal). */
  organizeProposalIds?: string[];
  /** Connection prompts rendered with this message (shared/learnings.ts ConnectionPrompt). */
  connectionPromptIds?: string[];
  /** A one-line receipt for a check-in batch the agent sent (shared/agent.ts CheckIn). */
  checkInId?: string;
  /** A one-line receipt for a finished review session (shared/practice.ts SessionPlan). */
  reviewSessionId?: string;
  /** A review of the ideas carrying this topic tag, which the learner asked for in this conversation. */
  quizTag?: string;
  /** A one-line receipt for answers that came back by email or WhatsApp: the batch and the reply it came in. */
  awayReplyId?: string;
  /** The reader selection this message asks about. */
  passage?: ChatPassage;
  /** Voice recordings sent with the message; the audio stays on this computer. */
  recordingIds?: string[];
  /** What the learner said with the message: recording and phone video transcripts. */
  spoken?: string;
  /** A remark Imprint made while watching the learner's paper through the camera. */
  watched?: boolean;
}
/** Text the learner selected in a library document; page is 1-based.
 * threadId groups an Ask about this exchange; rects are the selection on the page, each [x, y, width, height] as fractions of the page box. */
export interface ChatPassage { documentId: string; page: number; text: string; threadId?: string; revision?: number; rects?: [number, number, number, number][];
  /** For EPUBs: the selection's CFI range; page is then Imprint's page for it (shared/epub.ts). */
  cfi?: string }
export interface LearnerMemory {
  content: string; revision: number; updatedAt: string; updatedBy: 'user' | 'imprint';
}
export interface LearningMaterial {
  id: string; title: string; kind: 'note' | 'link' | 'pdf'; createdAt: string;
  url?: string; text: string; filename?: string; sourceData?: string;
}
export interface LearningRun {
  activity?: 'compacting';
  id: string; requestId: string; status: 'queued' | 'running' | 'complete' | 'failed';
  kind: 'chat' | 'prepare' | 'review'; createdAt: string; updatedAt: string;
  messageId?: string; assistantMessageId?: string; lessonId?: string; proposalId?: string; assessmentId?: string; submissionId?: string; error?: string;
  context?: unknown[]; contextTokens?: number; completedText?: string; baseContextHash?: string;
}
export interface LearningEvent {
  id: string; runId: string; type: 'tool_call' | 'tool_result' | 'text' | 'compaction'; createdAt: string;
  name?: string; callId?: string; data: unknown;
}
/** Where the learner started a new home conversation. Earlier messages stay saved and searchable; the tutor's native context up to here is kept whole. */
export interface ConversationBreak { id: string; at: string; context: unknown[]; contextTokens: number; compactedAt?: string }
export interface LearningData {
  learnerId: string; curricula: Curriculum[]; lessons: LearningLesson[]; exercises: Exercise[];
  messages: MainMessage[]; proposals: LearningProposal[]; memory: LearnerMemory;
  materials: LearningMaterial[]; runs: LearningRun[]; events: LearningEvent[];
  context: unknown[]; contextTokens: number; compactedAt?: string;
  reviewedEvidenceIds: string[];
  conversationBreaks?: ConversationBreak[];
}
export interface LearningView {
  reflectionNotes: { reflectionId: string; messageId: string }[];
  personalization: PersonalizationView;
  curricula: Curriculum[]; lessons: LearningLesson[]; exercises: Exercise[];
  messages: MainMessage[]; proposals: LearningProposal[];
  /** Compatibility projection of current USER.md, never the archived memory blob. */
  memory: LearnerMemory;
  materials: Omit<LearningMaterial, 'text' | 'sourceData'>[]; runs: Omit<LearningRun, 'context' | 'contextTokens' | 'completedText'>[];
  events: Omit<LearningEvent, 'data'>[];
  unreadCount: number; provider: { configured: boolean; model: string; };
  /** Each new home conversation's start, oldest first; the home shows messages from the last one on. */
  conversations?: { id: string; at: string }[];
}
export interface MainChatRequest { id: string; message: string; workspaceId?: string; curriculumId?: string; materialIds?: string[]; images?: string[]; snapshotIds?: string[]; passage?: ChatPassage;
  recordingIds?: string[];
  /** Transcripts of phone videos sent for this message. */
  heard?: string; }
/** One frame from "watch while I work" in a conversation; the frame is never stored. comment is null when there is nothing useful to say. */
export interface LearningWatchRequest { image: string; workspaceId?: string; passage?: ChatPassage }
export interface LearningWatchReply { comment: string | null }
