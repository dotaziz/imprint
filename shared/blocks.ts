import { z } from 'zod';

/**
 * Interactive blocks a question can carry. The agent writes a spec; Imprint validates it and renders it with its own components,
 * except live code and the sandbox, which run sealed (opaque origin, no network). Every field is required (null where unused)
 * so the same schema serves model output, storage and the client.
 * Fields marked private hold the answer: they stay on the server until the attempt is committed (see publicBlock).
 */

const fraction = z.number().min(0).max(1);
const point = z.object({ x: fraction, y: fraction }).strict();
const name = z.string().trim().min(1).max(160);
const vector = z.tuple([z.number().min(-50).max(50), z.number().min(-50).max(50), z.number().min(-50).max(50)]);

export const imageBlockSchema = z.object({
  kind: z.literal('image'),
  alt: z.string().trim().min(1).max(400).describe('What the figure shows, without giving the answer away'),
  svg: z.string().trim().min(1).max(60_000).describe('The figure as one self-contained <svg> with a viewBox: shapes and text only, no scripts, links, images or fonts'),
  task: z.enum(['label', 'mark']).describe('label: the learner names the numbered spots on paper or aloud; mark: the learner marks where something is'),
  spots: z.array(point).max(12).describe('label: the numbered spots, as fractions of the width and height; empty for mark'),
  marks: z.int().min(0).max(6).describe('mark: how many marks to place; 0 for label'),
  regions: z.array(z.object({ x: fraction, y: fraction, w: fraction, h: fraction, label: name }).strict()).max(12)
    .describe('Private answer: for mark, the regions where the marks belong; for label, one region per spot, in order, with its name'),
}).strict();

export const audioBlockSchema = z.object({
  kind: z.literal('audio'),
  say: z.string().trim().min(1).max(1_200).describe('What is played aloud: a phrase, a dialogue line or a passage to answer about'),
  lang: z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/).describe('BCP 47 language of the clip, e.g. "fr-FR"'),
  rate: z.number().min(0.5).max(1.5).describe('Speaking rate; 1 is normal'),
  plays: z.int().min(1).max(5).describe('How many times the learner may play it'),
}).strict();

export const recordsBlockSchema = z.object({
  kind: z.literal('records'),
  title: name,
  columns: z.array(name).max(12).describe('Table columns; empty when the record is a document'),
  rows: z.array(z.array(z.string().max(400)).max(12)).max(60),
  document: z.string().max(12_000).nullable().describe('A document to analyse, in Markdown; null for a table'),
  source: z.string().max(300).nullable().describe('Where the record comes from, e.g. "Census of 1851"'),
}).strict();

export const codeTestSchema = z.object({ name: name, code: z.string().min(1).max(4_000) }).strict();
export const codeBlockSchema = z.object({
  kind: z.literal('code'),
  language: z.enum(['python', 'javascript']),
  starter: z.string().max(12_000).describe('The code the learner starts from: a stub to complete or code to fix'),
  tests: z.array(codeTestSchema).min(1).max(12)
    .describe('Each runs after the learner\'s code in the same scope and passes unless it raises (Python assert, JavaScript assert(cond, message) or assertEqual(actual, expected))'),
  solution: z.string().max(12_000).describe('Private: a passing solution'),
}).strict();

export const plotBlockSchema = z.object({
  kind: z.literal('plot'),
  task: z.enum(['predict', 'set']).describe('predict: draw or move what you expect before the answer is shown; set: move the sliders until a condition holds'),
  source: z.string().min(1).max(4_000).describe('imprint-plot source the learner starts from and edits'),
  reveal: z.string().max(4_000).describe('Private: imprint-plot lines added after the answer, e.g. the true curve'),
}).strict();

export const sceneShapeSchema = z.object({
  type: z.enum(['box', 'sphere', 'cylinder', 'cone', 'torus']),
  position: vector, size: vector.describe('box: width, height, depth; sphere: radius; cylinder and cone: radius, height; torus: radius, tube'),
  rotation: vector.describe('Radians about x, y, z'),
  tone: z.enum(['accent', 'success', 'danger', 'muted', 'text']),
  name: name.describe('Private: what this part is'),
}).strict();
export const sceneBlockSchema = z.object({
  kind: z.literal('scene'),
  task: z.enum(['label', 'pick', 'slice']).describe('label: name the numbered parts; pick: select the parts asked for; slice: cut the scene to show what is inside'),
  shapes: z.array(sceneShapeSchema).min(1).max(40),
  links: z.array(z.tuple([z.int().min(0), z.int().min(0)])).max(60).describe('Lines between shapes by index, e.g. bonds'),
  picks: z.array(z.int().min(0)).max(40).describe('Private: for pick, the indexes of the right parts; empty otherwise'),
}).strict();

export const sandboxBlockSchema = z.object({
  kind: z.literal('sandbox'),
  script: z.string().min(1).max(30_000).describe('Body of async function (surface, h, state, submit), run sealed with no network'),
  height: z.int().min(120).max(800),
  expected: z.string().max(2_000).describe('Private: what a right result looks like'),
}).strict();

export const blockSpecSchema = z.discriminatedUnion('kind', [imageBlockSchema, audioBlockSchema, recordsBlockSchema, codeBlockSchema, plotBlockSchema, sceneBlockSchema, sandboxBlockSchema]);
export type BlockSpec = z.infer<typeof blockSpecSchema>;
export type BlockKind = BlockSpec['kind'];
export type ImageBlock = z.infer<typeof imageBlockSchema>;
export type AudioBlock = z.infer<typeof audioBlockSchema>;
export type RecordsBlock = z.infer<typeof recordsBlockSchema>;
export type CodeBlock = z.infer<typeof codeBlockSchema>;
export type PlotBlock = z.infer<typeof plotBlockSchema>;
export type SceneBlock = z.infer<typeof sceneBlockSchema>;
export type SandboxBlock = z.infer<typeof sandboxBlockSchema>;
export const BLOCK_KINDS = blockSpecSchema.options.map(option => option.shape.kind.value) as BlockKind[];

const privateFields = { image: ['regions'], audio: [], records: [], code: ['solution'], plot: ['reveal'], scene: ['picks'], sandbox: ['expected'] } as const;

/** What the learner may see before answering: the spec without its answer, and scene parts without their names. */
export type PublicBlock =
  | Omit<ImageBlock, 'regions'> | AudioBlock | RecordsBlock | Omit<CodeBlock, 'solution'> | Omit<PlotBlock, 'reveal'>
  | (Omit<SceneBlock, 'picks' | 'shapes'> & { shapes: Omit<SceneBlock['shapes'][number], 'name'>[] }) | Omit<SandboxBlock, 'expected'>;

export function publicBlock(spec: BlockSpec): PublicBlock {
  const copy: Record<string, unknown> = { ...spec };
  for (const field of privateFields[spec.kind]) delete copy[field];
  if (spec.kind === 'scene') copy.shapes = spec.shapes.map(({ name: _name, ...shape }) => shape);
  return copy as PublicBlock;
}

export const publicBlockSchema = z.discriminatedUnion('kind', [
  imageBlockSchema.omit({ regions: true }), audioBlockSchema, recordsBlockSchema, codeBlockSchema.omit({ solution: true }), plotBlockSchema.omit({ reveal: true }),
  sceneBlockSchema.omit({ picks: true }).extend({ shapes: z.array(sceneShapeSchema.omit({ name: true })).min(1).max(40) }), sandboxBlockSchema.omit({ expected: true }),
]);

const code = z.string().max(20_000);
export const blockResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), marks: z.array(point).max(12) }).strict(),
  z.object({ kind: z.literal('audio'), plays: z.int().min(0).max(20) }).strict(),
  z.object({ kind: z.literal('records') }).strict(),
  z.object({
    kind: z.literal('code'), code, ran: z.boolean(),
    tests: z.array(z.object({ name: z.string().max(160), passed: z.boolean(), message: z.string().max(1_000) }).strict()).max(12),
    output: z.string().max(4_000),
  }).strict(),
  z.object({ kind: z.literal('plot'), source: z.string().max(8_000) }).strict(),
  z.object({
    kind: z.literal('scene'), selected: z.array(z.int().min(0)).max(40), slice: z.number().min(-1).max(1).nullable(),
    view: z.object({ position: vector, target: vector }).strict(),
  }).strict(),
  z.object({ kind: z.literal('sandbox'), value: z.json().refine(value => JSON.stringify(value).length <= 4_000, 'Too large.') }).strict(),
]);
export type BlockResult = z.infer<typeof blockResultSchema>;

/** Code is the one block where typing is the skill, so a run of it is an answer on its own. */
export const answersOnItsOwn = (result: BlockResult | undefined) => result?.kind === 'code' && result.ran;

/** The learner's work matches the block they were shown. */
export const resultFits = (spec: BlockSpec | undefined, result: BlockResult | undefined) => !result || spec?.kind === result.kind;

/** Images are drawn through <img>, which never runs scripts or loads anything; this also keeps obviously hostile markup out of storage. */
export const safeSvg = (svg: string) => /^\s*<svg[\s>]/i.test(svg) && !/<\s*(?:script|foreignObject|iframe|image|use|a)\b|\bon[a-z]+\s*=|(?:href|src)\s*=|url\s*\(|@import/i.test(svg);

/** The figure as an image source: an <svg> shown through <img> renders only with the SVG namespace, which models often leave out. */
export function svgImageSource(svg: string): string {
  const standalone = /^\s*<svg\b[^>]*\bxmlns\s*=/i.test(svg) ? svg : svg.replace(/^\s*<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(standalone);
}

/** A spec the schema accepts and whose parts agree with each other, or undefined. */
export function validBlock(raw: unknown): BlockSpec | undefined {
  const parsed = blockSpecSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const spec = parsed.data;
  switch (spec.kind) {
    case 'image': return safeSvg(spec.svg) && (spec.task === 'label' ? spec.spots.length > 0 && spec.regions.length === spec.spots.length : spec.marks > 0 && spec.regions.length > 0) ? spec : undefined;
    case 'records': return (spec.columns.length > 0 && spec.rows.length > 0) || spec.document?.trim() ? spec : undefined;
    case 'scene': return spec.links.flat().every(index => index < spec.shapes.length) && spec.picks.every(index => index < spec.shapes.length)
      && (spec.task !== 'pick' || spec.picks.length > 0) ? spec : undefined;
    default: return spec;
  }
}

/** API contract
 * PracticeItem.block (server) / PublicItem.block (public, private fields removed) / AttemptView.block (revealed after commit).
 * POST /api/practice/attempts gains block?: BlockResult (must match the item's block kind; a code run answers on its own).
 * PracticeAttempt.blockResult: the stored result, replayed in feedback and passed to grading.
 * GET /api/blocks/code-frame                   → text/html  (the sealed code runner; own CSP, no network)
 * GET /api/blocks/sandbox/:itemId              → text/html  (the item's sandbox page in the plugin sandbox; own CSP, no network)
 */
