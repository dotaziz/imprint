import type { AttemptView, Citation, Evidence, Grade } from '../shared/practice.js';
import type { ErrorMark as DeskErrorMark } from '../shared/answers.js';
import type { PracticeApi } from './practice-routes.js';

/** Where one error is: a box on the submitted image (fractions of its width and height) or a moment in the recording. */
export interface ErrorMark { line: string; image?: number; box?: { x: number; y: number; w: number; h: number }; atSeconds?: number }

export interface AwayAnswer { attemptId: string; itemId: string; images?: string[]; answerText?: string; timeZone: string; durationMs: number }
export interface AwayGrade {
  attemptId: string; status: 'complete' | 'failed'; evidence?: Evidence; grade?: Grade;
  missing: string[]; oneFix: string; errors: ErrorMark[];
  restudyQuote?: string; sourceQuote?: string; citation?: Citation; nextDueDay?: string;
}

/** Grades one answer exactly as a desk answer would be. */
export interface AwayGrader { grade(answer: AwayAnswer): Promise<AwayGrade> }

const POLL_MS = 500;
const GIVE_UP_MS = 15 * 60_000;

/** Submits through the practice service, so the attempt, its photos and the schedule are the desk's own. */
export function practiceGrader(practice: Pick<PracticeApi, 'submitAttempt' | 'getAttempts'>, options: { pollMs?: number; giveUpMs?: number } = {}): AwayGrader {
  return {
    async grade(answer) {
      await practice.submitAttempt({ id: answer.attemptId, itemId: answer.itemId, kind: 'scheduled', confidence: 'unsure',
        ...(answer.answerText ? { answerText: answer.answerText } : {}), ...(answer.images?.length ? { images: answer.images } : {}),
        hintUsed: false, durationMs: Math.min(Math.max(0, Math.round(answer.durationMs)), 86_400_000), timeZone: answer.timeZone });
      const deadline = Date.now() + (options.giveUpMs ?? GIVE_UP_MS);
      for (;;) {
        const [attempt] = await practice.getAttempts([answer.attemptId]);
        if (attempt && attempt.status !== 'pending') return fromAttempt(attempt);
        if (Date.now() > deadline) return { attemptId: answer.attemptId, status: 'failed', missing: [], oneFix: '', errors: [] };
        await new Promise(resolve => setTimeout(resolve, options.pollMs ?? POLL_MS));
      }
    },
  };
}

/** The desk's error marks become the message's pins: a box on the answer's image, or a moment in a recording. */
export function fromAttempt(attempt: AttemptView): AwayGrade {
  return {
    attemptId: attempt.id, status: attempt.status === 'complete' ? 'complete' : 'failed',
    ...(attempt.evidence ? { evidence: attempt.evidence } : {}), ...((attempt.override?.grade ?? attempt.grade) ? { grade: attempt.override?.grade ?? attempt.grade } : {}),
    missing: attempt.missing ?? [], oneFix: attempt.oneFix ?? '', errors: (attempt.errors ?? []).map(toMark),
    ...(attempt.restudyQuote ? { restudyQuote: attempt.restudyQuote } : {}), ...(attempt.sourceQuote ? { sourceQuote: attempt.sourceQuote } : {}),
    ...(attempt.citation ? { citation: attempt.citation } : {}), ...(attempt.nextDueDay ? { nextDueDay: attempt.nextDueDay } : {}),
  };
}

function toMark(error: DeskErrorMark): ErrorMark {
  const { region, at } = error;
  return { line: error.line,
    ...(region ? { image: region.photo, box: { x: region.x, y: region.y, w: region.width, h: region.height } } : {}),
    ...(at ? { atSeconds: at.seconds } : {}) };
}
