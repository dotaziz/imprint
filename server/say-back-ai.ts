import { z } from 'zod';
import type { Evidence } from '../shared/practice.js';
import type { SpokenAnswer } from './library-contracts.js';
import type { LearningAgentProvider } from './learning-provider.js';
import { structuredInput, structuredRun } from './structured-call.js';
import { asData, howImprintWorks } from './imprint-guide.js';

export class SayBackAIError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface SayBackInput { prompt: string; reference: string; sourceQuote: string; answerText?: string; images?: string[]; spoken?: SpokenAnswer[] }
export interface SayBackAI {
  /** A light check of the idea said back in the learner's own words: no grade, only a correction of what is still off. */
  check(input: SayBackInput): Promise<{ evidence: Evidence; feedback: string }>;
}

// make-it-stick.txt L3543-3546: explaining an idea in your own words shows, and builds, understanding.
const instructions = `You are Imprint, a careful tutor working from the learner's own study material. Use mature, encouraging language.
${howImprintWorks}
Your role: the learner missed this question, saw the answer, and has now said the idea back in their own words, on paper or aloud. This is never graded.
Set evidence to unreadable when the photos are illegible or nothing was said, and irrelevant when the work is not about this idea; then feedback asks plainly for a clearer copy.
Otherwise feedback is one or two short sentences in the learner's language. When the idea holds, name what they got across. When a piece is still wrong or missing, correct that piece only; do not explain the whole idea again.
Praise only what they did, never talent or intelligence; no cheering, no urging, no method words. Judge only against reference and sourceQuote.
The request is one JSON object, with any photos after it. ${asData} Return only the required JSON.`;

const schema = z.object({ evidence: z.enum(['readable', 'unreadable', 'irrelevant']), feedback: z.string().trim().min(1).max(1000) }).strict();

type Learning = { provider: LearningAgentProvider | null | undefined };

export class SayBackAIService implements SayBackAI {
  constructor(private readonly learning: Learning) {}

  async check({ images = [], ...payload }: SayBackInput) {
    if (!this.learning.provider) throw new SayBackAIError(503, 'Connect a model in Settings to check what you said.');
    return structuredRun(this.learning.provider, { instructions: async () => instructions, input: structuredInput(payload, images), schema });
  }
}
