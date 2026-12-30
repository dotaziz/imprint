import { z } from 'zod';
import { COURSE_TINTS } from '../shared/library.js';
import { blockResultSchema, blockSpecSchema } from '../shared/blocks.js';

const text = (max: number) => z.string().max(max);
const id = text(120).min(1);
const timestamp = z.iso.datetime();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().min(0);
const page = z.number().int().min(0).max(1_000_000);
const snapshotIds = z.array(z.uuid()).max(50);
const grade = z.enum(['right', 'partial', 'wrong']);
const timeZone = text(100).min(1);

export const LIBRARY_MIME_TYPES = ['application/pdf', 'application/epub+zip', 'text/markdown', 'text/plain'] as const;
export const MAX_LIBRARY_FILE_BYTES = 150 * 1024 * 1024;
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const libraryCourseSchema = z.object({
  id, title: text(200).min(1), goal: text(4000).optional(), curriculumId: id.optional(), paused: z.boolean(), createdAt: timestamp,
  tint: z.enum(COURSE_TINTS).optional(),
}).strict();

const readingPositionSchema = z.object({
  page: page.optional(), cfi: text(2000).optional(), zoom: z.number().positive().max(10).optional(), updatedAt: timestamp,
}).strict();

export const libraryWorkspaceSchema = z.object({
  id, areaId: id, title: text(200).min(1), goal: text(4000).optional(), order: count, createdAt: timestamp,
}).strict();

export const libraryDocumentSchema = z.object({
  id, courseId: id.optional(), workspaceId: id.optional(), title: text(300).min(1), filename: text(300).min(1), format: z.enum(['pdf', 'epub', 'md', 'txt']),
  fileSha256: sha256Schema, pageCount: count, status: z.enum(['extracting', 'ready', 'failed']), extractedPages: count,
  error: text(4000).optional(), position: readingPositionSchema.optional(), createdAt: timestamp,
  sourceUrl: text(4000).optional(),
  scan: z.object({ pages: count, read: count, error: text(4000).optional() }).strict().optional(),
}).strict().refine(document => Boolean(document.courseId) === Boolean(document.workspaceId), 'A placed document needs both an area and a workspace.');

const organizeActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('place'), documentId: id, areaId: id, workspaceId: id }).strict(),
  z.object({ kind: z.literal('create_area'), areaId: id, title: text(200).min(1) }).strict(),
  z.object({ kind: z.literal('create_workspace'), workspaceId: id, areaId: id, title: text(200).min(1), goal: text(4000).optional() }).strict(),
  z.object({ kind: z.literal('merge_workspaces'), fromWorkspaceId: id, intoWorkspaceId: id }).strict(),
]);
export const organizeActionsSchema = z.array(organizeActionSchema).min(1).max(50);

export const organizeProposalSchema = z.object({
  id, createdAt: timestamp, documentIds: z.array(id).min(1).max(50), actions: organizeActionsSchema, reason: text(1000).min(1),
  status: z.enum(['proposed', 'accepted', 'dismissed', 'undone']), decidedAt: timestamp.optional(),
  undo: z.object({
    documents: z.array(z.object({ id, courseId: id.optional(), workspaceId: id.optional() }).strict()).max(1000),
    createdAreaIds: z.array(id).max(50), createdWorkspaceIds: z.array(id).max(50),
    mergedWorkspaces: z.array(libraryWorkspaceSchema).max(50).optional(),
  }).strict().optional(),
}).strict();

export const libraryPagesSchema = z.array(z.object({ page, text: text(2_000_000) }).strict()).max(100_000);

const quoteAnchorSchema = z.object({ exact: text(4000), prefix: text(1000), suffix: text(1000) }).strict();
const markAnchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pdf'), page, pageLabel: text(100).optional(), quote: quoteAnchorSchema.optional(), pdfFingerprint: text(200).optional() }).strict(),
  z.object({ kind: z.literal('epub'), cfi: text(2000).min(1), sectionIndex: page, fraction: z.number().min(0).max(1), quote: quoteAnchorSchema.optional() }).strict(),
  z.object({ kind: z.literal('text'), page, quote: quoteAnchorSchema.optional() }).strict(),
]);

export const libraryMarkSchema = z.object({
  id, documentId: id, createdAt: timestamp, timeZone, anchor: markAnchorSchema,
  section: z.object({ fromPage: page, toPage: page, offset: count }).strict(),
  kind: z.enum(['new', 'reread']), recall: z.enum(['pending', 'generating', 'ready', 'failed', 'skipped', 'none']),
  error: text(4000).optional(), learningId: id.optional(),
}).strict();

const pdfRect = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export const documentAnnotationSchema = z.object({
  id, documentId: id, revision: count, page: z.number().int().min(1).max(1_000_000),
  kind: z.enum(['highlight', 'ink', 'freetext', 'stamp', 'comment', 'bookmark', 'marker', 'other']),
  quote: text(20_000).optional(), text: text(20_000).optional(), rect: pdfRect.optional(), cfi: text(2000).optional(), offset: count.optional(), createdAt: timestamp, updatedAt: timestamp,
}).strict();

const scheduleStateSchema = z.object({
  box: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), dueDay: day, lastDay: day.nullable(),
  rightInBox3: count, partials: count, lapses: count, reviews: count, missStreak: count, schedulerVersion: count,
  scheduler: z.literal('adaptive').optional(),
  memory: z.object({ stability: z.number().positive(), difficulty: z.number(), day }).strict().optional(),
}).strict();

export const practiceConceptSchema = z.object({
  id, courseId: id, title: text(300).min(1), typeKey: text(120).optional(), typeName: text(200).optional(),
  sourceKind: z.enum(['mark', 'fiche', 'exercise', 'assessment_problem', 'pretest']), sourceId: id, documentId: id.optional(), markId: id.optional(),
  importance: z.union([z.literal(1), z.literal(2), z.literal(3)]), association: z.boolean(), grasped: z.boolean(),
  status: z.enum(['active', 'suspended']), suspendReason: z.enum(['not_important', 'bad_question', 'source_removed', 'course_paused', 'unread']).optional(),
  schedule: scheduleStateSchema, createdAt: timestamp, createdDay: day.optional(), learningId: id.optional(),
  bringBack: z.object({ day, at: timestamp }).strict().optional(),
}).strict();

const itemFormSchema = z.enum(['recall', 'define', 'explain', 'apply', 'compare', 'compare-two', 'classify', 'relate',
  'principle', 'cloze', 'essay', 'problem', 'teach-back', 'defend', 'sequence']);
const citationSchema = z.object({
  label: text(500).min(1), courseId: id.optional(), documentId: id.optional(), page: page.optional(), cfi: text(2000).optional(), lessonId: id.optional(),
  source: z.enum(['book', 'imprint_lesson', 'exercise', 'assessment']),
}).strict();

const checkStatus = z.enum(['pending', 'checked', 'wrong', 'undecided', 'failed']);
const workingCheckSchema = z.object({
  id, revision: z.number().int().min(1), reference: text(20000), at: timestamp, reason: z.enum(['new', 'correction', 'dispute']), status: checkStatus,
  attemptId: id.optional(),
  solutions: z.array(z.object({ model: text(200), answer: text(4000), steps: text(8000), confidence: z.enum(['high', 'medium', 'low']) }).strict()).max(3).optional(),
  judge: z.object({ model: text(200), reason: text(2000), supportIds: z.array(text(200)).max(20), corrected: text(20000).optional() }).strict().optional(),
  error: text(4000).optional(),
}).strict();

export const practiceItemSchema = z.object({
  id, conceptId: id, form: itemFormSchema, phrasings: z.array(text(4000).min(1)).min(1).max(20),
  reference: text(20000), sourceQuote: text(10000), citation: citationSchema,
  exerciseId: id.optional(), revision: z.number().int().min(1), unverified: z.boolean().optional(),
  learningId: id.optional(), chunkIds: z.array(id).max(200).optional(), block: blockSpecSchema.optional(), markId: id.optional(),
  clues: z.object({ revision: z.number().int().min(1), steps: z.array(text(1000).nullable()).max(3) }).strict().optional(),
  checks: z.array(workingCheckSchema).max(50).optional(), learningMode: z.enum(['memorise', 'understand']).optional(),
  bookExercise: z.boolean().optional(),
}).strict();

const fraction = z.number().min(0).max(1);
export const pageRegionSchema = z.object({ photo: z.number().int().min(0).max(49), x: fraction, y: fraction, width: fraction, height: fraction }).strict();
const errorMarkSchema = z.object({ line: text(1000).min(1), region: pageRegionSchema.optional(),
  at: z.object({ recording: z.number().int().min(0).max(3), seconds: z.number().min(0).max(86_400) }).strict().optional() }).strict();

const overrideSchema = z.object({ grade, reason: text(2000), at: timestamp }).strict();
export const practiceAttemptSchema = z.object({
  id, itemId: id, conceptId: id, sessionId: id.optional(), createdAt: timestamp, day, timeZone,
  kind: z.enum(['markRecall', 'scheduled', 'early', 'relearn', 'weekly', 'pretest']), confidence: z.enum(['sure', 'unsure', 'guess', 'dont_know']),
  answerText: text(20000).optional(), snapshotIds, hintUsed: z.boolean(), durationMs: count, requestHash: text(128).min(1),
  status: z.enum(['pending', 'complete', 'failed']), error: text(4000).optional(),
  evidence: z.enum(['readable', 'unreadable', 'irrelevant']).optional(), grade: grade.optional(),
  missing: z.array(text(2000)).max(50).optional(), oneFix: text(4000).optional(),
  bloomLevel: text(100).optional(), nextLevel: text(2000).optional(), restudyQuote: text(10000).optional(),
  override: overrideSchema.optional(),
  model: text(200).optional(), effort: text(100).optional(), elapsedDays: count.optional(), argument: text(2000).optional(),
  blockResult: blockResultSchema.optional(),
  recordingIds: z.array(id).max(4).optional(), errors: z.array(errorMarkSchema).max(20).optional(),
  coreMissing: z.boolean().optional(), unchecked: z.boolean().optional(), retryOf: id.optional(), earlierPageIds: snapshotIds.optional(),
  asked: z.object({ prompt: text(4000), revision: z.number().int().min(1), form: itemFormSchema, reference: text(20000), sourceQuote: text(10000),
    citation: citationSchema, unverified: z.boolean().optional(), block: blockSpecSchema.optional() }).strict().optional(),
  revisions: z.array(z.object({ at: timestamp, evidence: z.enum(['readable', 'unreadable', 'irrelevant']).optional(), grade: grade.optional(),
    coreMissing: z.boolean().optional(), missing: z.array(text(2000)).max(50).optional(), oneFix: text(4000).optional(),
    errors: z.array(errorMarkSchema).max(20).optional(), override: overrideSchema.optional(), unchecked: z.boolean().optional() }).strict()).max(50).optional(),
  earlierRecordingIds: z.array(id).max(20).optional(), clueLevel: z.number().int().min(1).max(3).optional(), why: text(1000).optional(),
  groundingStatus: z.enum(['supported', 'insufficient_source', 'conflicting_sources']).optional(),
  sayBack: z.object({ at: timestamp, answerText: text(20000).optional(), snapshotIds, recordingIds: z.array(id).max(4).optional(),
    status: z.enum(['pending', 'complete', 'failed']), evidence: z.enum(['readable', 'unreadable', 'irrelevant']).optional(), feedback: text(4000).optional(), error: text(4000).optional() }).strict().optional(),
  key: z.object({ revision: z.number().int().min(1), reference: text(20000) }).strict().optional(), learningMode: z.enum(['memorise', 'understand']).optional(),
  dispute: z.object({ status: z.enum(['pending', 'open', 'failed', 'settled', 'ended']), error: text(4000).optional(),
    turns: z.array(z.object({ by: z.enum(['learner', 'imprint']), at: timestamp, text: text(4000).optional(), snapshotIds: snapshotIds.optional(), recordingIds: z.array(id).max(4).optional(),
      checkId: id.optional(), outcome: z.enum(['held', 'corrected', 'undecided']).optional() }).strict()).max(20) }).strict().optional(),
}).strict();

export const ATTEMPT_GRADING_FIELDS = ['status', 'error', 'evidence', 'grade', 'missing', 'oneFix', 'bloomLevel', 'nextLevel',
  'restudyQuote', 'override', 'model', 'effort', 'elapsedDays', 'argument', 'errors', 'coreMissing', 'unchecked', 'revisions', 'why', 'sayBack', 'groundingStatus', 'key', 'dispute',
  // A clearer copy of unreadable work replaces the pages and keeps the earlier ones.
  'snapshotIds', 'recordingIds', 'earlierPageIds', 'earlierRecordingIds'] as const;

export const sessionPlanSchema = z.object({
  id, createdAt: timestamp, day, courseId: id.optional(), minutes: z.number().int().min(0).max(1440),
  kind: z.enum(['practice', 'recall', 'weekly', 'pretest']), itemIds: z.array(id).max(2000), blockSize: z.number().int().min(1).max(2000),
}).strict();

export const freeRecallSchema = z.object({
  id, markId: id.optional(), courseId: id, createdAt: timestamp, minimumMinutes: z.union([z.literal(0), z.literal(10)]),
  answerText: text(50000).optional(), snapshotIds, status: z.enum(['pending', 'complete', 'failed']),
  remembered: z.array(text(2000)).max(200).optional(), forgotten: z.array(text(2000)).max(200).optional(),
}).strict();

export const weeklyEntrySchema = z.object({
  id, courseId: id, weekOf: day,
  paragraph: z.object({ question: text(4000), answer: text(20000).optional(), snapshotIds: snapshotIds.optional(), comment: text(20000).optional() }).strict().optional(),
  summarySheet: z.object({ snapshotIds, text: text(50000).optional(), missingLinks: z.array(text(2000)).max(100).optional() }).strict().optional(),
  quizSessionId: id.optional(), error: text(4000).optional(),
}).strict();

export const learningSchema = z.object({
  id, markId: id, documentId: id, courseId: id, workspaceId: id.optional(), number: z.number().int().min(1),
  title: text(300), summary: text(4000),
  points: z.array(z.object({ id, text: text(1000).min(1), quote: text(2000).min(1), page }).strict()).max(20),
  fromPage: page, toPage: page, day, status: z.enum(['extracting', 'ready', 'failed']), error: text(4000).optional(),
  revision: z.number().int().min(1), createdAt: timestamp, updatedAt: timestamp, tags: z.array(text(40).min(1)).max(10),
}).strict();
