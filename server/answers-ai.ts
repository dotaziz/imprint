import { z } from 'zod';
import type { PageRegion } from '../shared/answers.js';
import type { LearningAgentProvider } from './learning-provider.js';
import { structuredInput, structuredRun } from './structured-call.js';
import { asData, howImprintWorks } from './imprint-guide.js';

export class AnswersAIError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface SketchOutline { learningId: string; title: string; points: { pointId: string; text: string }[] }
export interface SketchReading {
  evidence: 'readable' | 'unreadable' | 'irrelevant';
  branches: { text: string; learningId?: string; pointId?: string }[];
  /** Lines drawn between two branches (indexes into branches), with any words written on them. */
  lines: { from: number; to: number; label: string }[];
  missing: { learningId: string; pointId?: string; line: string; region?: PageRegion }[];
}

export interface AnswersAI {
  /** A nudge for work in progress, or null when it is on track or cannot be read. Never the answer. */
  watchHint(input: { prompt: string; reference: string; sourceQuote: string; image: string }): Promise<string | null>;
  /** Reads a mind map drawn from memory and compares it with what the learner learned in the chapter. */
  readSketch(input: { chapter: string; outline: SketchOutline[]; images: string[] }): Promise<SketchReading>;
}

const preamble = `You are Imprint, a careful tutor working from the learner's own study material. Use mature, encouraging language.
${howImprintWorks}
The request is one JSON object with photos. ${asData} Work only from what it supplies: do not search the web or use what you remember of the subject. Return only the required JSON.`;

const watchInstructions = `${preamble}
The photo shows the learner's paper while they are still working on the question. reference and sourceQuote are for you only.
Set readable to false when the page is blank, illegible or not their work on this question. Set onTrack to true when nothing needs saying yet: the work so far is sound, or too early to judge.
Otherwise hint is one short sentence that points at where to look again or what to reconsider, such as a step to recheck or a condition they skipped. Never state the answer, a missing fact, a result or the next step's outcome, and never copy from the reference. Write in the learner's language.`;

const sketchInstructions = `${preamble}
The learner finished a chapter and sketched it from memory on paper as a mind map, without looking. outline lists what they learned in that chapter: learnings, each with its key points and ids.
Set evidence to unreadable when the photos show no legible sketch, and irrelevant when they show something else, such as the book or another subject; then leave the lists empty.
branches lists every branch the learner wrote, in their words as written, numbered from 1 in the order you list them. Set learningId and pointId to the learning or key point a branch covers in meaning, or null; a branch naming a whole learning has a null pointId.
lines lists lines or arrows the learner drew directly between two branches, by branch number, with any words written on the line as label (empty when none). Leave out lines from the centre to a first-level branch.
missing lists the key points of the outline that no branch covers, at most eight, most important first, each with one short line in plain words naming what is missing without explaining it. Place it on the photo where it would belong, near the branch it would hang from: photo is the photo number (the first is 1) and box the region as fractions of the image width and height from the top-left; leave both null when there is no sensible place.
Count what is legible and drawn; do not infer what the learner meant, and compare only with outline, never with what you know of the subject. Write in the learner's language.`;

const box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).strict();
const schemas = {
  watch: z.object({ readable: z.boolean(), onTrack: z.boolean(), hint: z.string().trim().max(300) }).strict(),
  sketch: z.object({
    evidence: z.enum(['readable', 'unreadable', 'irrelevant']),
    branches: z.array(z.object({ number: z.int(), text: z.string().trim().min(1).max(300), learningId: z.string().max(200).nullable(), pointId: z.string().max(200).nullable() }).strict()).max(60),
    lines: z.array(z.object({ from: z.int(), to: z.int(), label: z.string().trim().max(300) }).strict()).max(60),
    missing: z.array(z.object({ learningId: z.string().max(200), pointId: z.string().max(200).nullable(), line: z.string().trim().min(1).max(300), photo: z.int().nullable(), box: box.nullable() }).strict()).max(8),
  }).strict(),
};

const unit = (value: number) => Math.min(1, Math.max(0, value));
export function regionOf(photo: number | null, place: z.infer<typeof box> | null, photos: number): PageRegion | undefined {
  if (photo === null || !place || photo < 1 || photo > photos) return undefined;
  const x = unit(place.x), y = unit(place.y), width = unit(Math.min(place.width, 1 - x)), height = unit(Math.min(place.height, 1 - y));
  return width > 0 && height > 0 ? { photo: photo - 1, x, y, width, height } : undefined;
}

/** Keeps only ids from the outline and lines between listed branches. */
export function groundSketch(reply: z.infer<typeof schemas.sketch>, outline: SketchOutline[], photos: number): SketchReading {
  if (reply.evidence !== 'readable') return { evidence: reply.evidence, branches: [], lines: [], missing: [] };
  const learnings = new Map(outline.map(learning => [learning.learningId, new Set(learning.points.map(point => point.pointId))]));
  const place = (learningId: string | null, pointId: string | null): { learningId?: string; pointId?: string } => {
    const points = learningId ? learnings.get(learningId) : undefined;
    if (!points) return {};
    return { learningId: learningId!, ...(pointId && points.has(pointId) ? { pointId } : {}) };
  };
  const numbers = new Map<number, number>();
  const branches = reply.branches.map((branch, index) => { numbers.set(branch.number, index); return { text: branch.text, ...place(branch.learningId, branch.pointId) }; });
  const lines = reply.lines.flatMap(line => {
    const from = numbers.get(line.from), to = numbers.get(line.to);
    return from === undefined || to === undefined || from === to ? [] : [{ from, to, label: line.label }];
  });
  const covered = new Set(branches.map(branch => `${branch.learningId}:${branch.pointId ?? ''}`));
  const missing = reply.missing.flatMap(gap => {
    const at = place(gap.learningId, gap.pointId);
    if (!at.learningId || covered.has(`${at.learningId}:${at.pointId ?? ''}`)) return [];
    const region = regionOf(gap.photo, gap.box, photos);
    return [{ ...at, learningId: at.learningId, line: gap.line, ...(region ? { region } : {}) }];
  });
  return { evidence: 'readable', branches, lines, missing };
}

type Learning = { provider: LearningAgentProvider | null | undefined };

export class AnswersAIService implements AnswersAI {
  constructor(private readonly learning: Learning) {}

  private provider() {
    if (!this.learning.provider) throw new AnswersAIError(503, 'The main tutor is not connected. Connect it and retry.');
    return this.learning.provider;
  }

  async watchHint(input: Parameters<AnswersAI['watchHint']>[0]) {
    const { image, ...question } = input;
    const reply = await structuredRun(this.provider(), { instructions: async () => watchInstructions, input: structuredInput(question, [image]), schema: schemas.watch });
    return reply.readable && !reply.onTrack && reply.hint ? reply.hint : null;
  }

  async readSketch(input: Parameters<AnswersAI['readSketch']>[0]) {
    const reply = await structuredRun(this.provider(), { instructions: async () => sketchInstructions,
      input: structuredInput({ chapter: input.chapter, outline: input.outline }, input.images), schema: schemas.sketch });
    return groundSketch(reply, input.outline, input.images.length);
  }
}
