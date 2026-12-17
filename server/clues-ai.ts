import { z } from 'zod';
import type { ItemForm } from '../shared/practice.js';
import type { LearningAgentProvider } from './learning-provider.js';
import { structuredGenerate } from './structured-call.js';
import { asData, howImprintWorks } from './imprint-guide.js';

export class CluesAIError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface ClueInput {
  prompts: string[]; form: ItemForm; reference: string; sourceQuote: string;
  sources: { text: string; fromPage: number; toPage: number }[];
}
export interface CluesAI {
  /** Three clues, weakest first; null where no clue would keep the answer hidden. */
  clues(input: ClueInput): Promise<(string | null)[]>;
}

// make-it-stick.txt L973-980: a clue the learner must still complete (foot-s_ _e) strengthens memory of the target.
const instructions = `You are Imprint, a careful tutor working from the learner's own study material. Use mature, encouraging language.
${howImprintWorks}
Your role: the learner is stuck on a question (prompts are its wordings) and has asked for a clue before committing an answer. reference is the answer and is for you only.
Write three clues, weakest first, each one short sentence in the language of the question:
1. Where the idea sits in their material: the topic, situation or example around it.
2. A part of the answer that does not give it away: for a single term, its first letter and number of letters; for an answer with several parts, one part; for a problem, the kind of problem it is.
3. The answer as a sentence with its key words blanked as "____", or, for a problem, the first step without its result.
No clue may contain the answer, its key term or its key words, or leave the answer as the only possible fill. When a step has no clue that keeps the answer hidden, return null for it.
Do not name the method or use study jargon.
The request is one JSON object. ${asData} Work only from the supplied reference, sourceQuote and passages. Return only the required JSON.`;

const schema = z.object({ pointer: z.string().trim().max(400).nullable(), part: z.string().trim().max(400).nullable(), gap: z.string().trim().max(600).nullable() }).strict();

type Learning = { provider: LearningAgentProvider | null | undefined };

export class CluesAIService implements CluesAI {
  constructor(private readonly learning: Learning) {}

  async clues(input: ClueInput): Promise<(string | null)[]> {
    if (!this.learning.provider) throw new CluesAIError(503, 'Connect a model in Settings to get clues.');
    const reply = await structuredGenerate(this.learning.provider, instructions, input, schema);
    return [reply.pointer, reply.part, reply.gap];
  }
}

const functionWords = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'it', 'its', 'this', 'that', 'not',
  'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'et', 'ou', 'en', 'est']);
const words = (text: string): string[] => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const runs = (list: string[], size: number) => new Set(list.slice(0, Math.max(0, list.length - size + 1)).map((_, i) => list.slice(i, i + size).join(' ')));

/** A clue may not carry the answer: not the reference, not five of its words in a row, and not its key words beyond those every wording of the question already shows. */
export function safeClue(clue: string, reference: string, prompts: string[]): boolean {
  const said = words(clue);
  const answer = words(reference);
  if (!said.length) return false;
  if (` ${said.join(' ')} `.includes(` ${answer.join(' ')} `)) return false;
  const [first = [], ...others]: string[][] = prompts.map(words);
  const shown = new Set(first.filter(word => others.every(other => other.includes(word))));
  const key = [...new Set(answer.filter(word => word.length > 2 && !functionWords.has(word) && !shown.has(word)))];
  const named = key.filter(word => said.includes(word)).length;
  if (key.length <= 4 ? named > 0 : named * 2 > key.length) return false;
  const saidRuns = runs(said, 5);
  return ![...runs(answer, 5)].some(run => saidRuns.has(run));
}
