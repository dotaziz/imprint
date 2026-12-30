/** Imprint holds AI work while the learner's plan is spent, and finishes it when the limit resets. */
export interface AiPause {
  id: string;
  provider: string;
  /** limit: a usage limit that resets; billing: no active plan or credit. */
  kind: 'limit' | 'billing';
  since: string;
  /** When the provider said it resets; null when it did not say. */
  until: string | null;
  message: string;
}
/** The AI account was refused: only the learner can sign in again. */
export interface SignInNeeded { provider: string; message: string }
export interface AiPauseView {
  pause: AiPause | null;
  signIn: SignInNeeded | null;
  /** The last pause that ended, and how much saved work was restarted. */
  resumed: { at: string; count: number; pauseId: string } | null;
}
