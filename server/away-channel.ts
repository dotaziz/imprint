import type { AwayBatch, AwayChannel } from '../shared/away.js';
import type { InboundAttachment } from './away-answers.js';
import type { Composed } from './away-message.js';

/** A learner's message in a thread: its id, the ids it replies to, and what it carries. */
export interface InboundReply {
  channel: AwayChannel; messageId: string; threadRefs: string[]; from: string;
  text: string; attachments: InboundAttachment[]; receivedAt: Date;
}
export type Outgoing = Composed & { images: { filename: string; data: Buffer }[] };

/** One way of reaching the learner away from the desk. */
export interface AwayDriver {
  readonly channel: AwayChannel;
  /** Enabled and fully set up. */
  ready(): boolean;
  /** Starts, restarts or stops listening to match the current settings. */
  sync(onReply: (reply: InboundReply) => void): void;
  stop(): void;
  /** opened: false when only an invitation went out and the questions follow the learner's reply. */
  sendBatch(batch: AwayBatch, message: Composed): Promise<{ threadIds: string[]; opened: boolean }>;
  /** The questions themselves, once the learner has answered an invitation. */
  sendQuestions(batch: AwayBatch, message: Composed, to: InboundReply): Promise<string[]>;
  reply(batch: AwayBatch, to: InboundReply, message: Outgoing): Promise<string[]>;
  test(): Promise<void>;
}
