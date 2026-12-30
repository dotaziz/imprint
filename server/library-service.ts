import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  courseTint, leastUsedTint, UNSORTED_AREA_ID, type DocumentAnnotation, type DocumentFormat, type DocumentRevision, type LibraryCourse, type LibraryDocument, type LibraryMark, type LibraryView, type LibraryWorkspace,
  type MarkAnchor, type OrganizeAction, type OrganizeProposal, type QuoteAnchor,
} from '../shared/library.js';
import { normalizeTags, type Learning, type LearningPoint, type TagCount } from '../shared/learnings.js';
import type { Citation } from '../shared/practice.js';
import type { LearningMode } from '../shared/preferences.js';
import type { IndexStatus } from '../shared/search.js';
import { localDay } from '../shared/spacing.js';
import { textPages } from '../shared/text-pages.js';
import type { ExtractedLearning, GeneratedItem, LibraryAI, LibraryStore, LibraryTx, OrganizeInput, OrganizeSuggestion, PageExtractor } from './library-contracts.js';
import { LibraryAIError, type LearnerThread, type LearningRequest } from './library-ai.js';
import { fetchPublicSource, MaterialError } from './learning-materials.js';
import { isPdf, normalizePageText } from './pdf-pages.js';
import { decodePage, webArticle } from './web-article.js';
import { pdfAnnotations, type PdfAnnotation } from './pdf-annotations.js';
import { locateQuote, quoteInText, quoteKey } from './quote.js';
import { safeLearningFailure } from './learning-service.js';
import { learningReveal } from './learnings-outline.js';

export class LibraryError extends Error { constructor(public status: number, message: string) { super(message); } }

export type PracticeSource = { courseId: string } | { documentId: string } | { markId: string };
/** The learning the items come from, and for each item the indexed chunks it is grounded in. */
export interface ItemGrounding { learningId: string; chunkIds: string[][] }
export interface LibraryPractice {
  addGeneratedItems(markId: string, courseId: string, documentId: string, items: GeneratedItem[], citations: Citation[], grounding?: ItemGrounding): unknown;
  suspendSource(source: PracticeSource, reason: 'course_paused' | 'source_removed'): unknown;
  resumeSource(source: PracticeSource, reason: 'course_paused'): unknown;
  deferMark(markId: string, timeZone: string): unknown;
  /** Resources changed workspace, so another exam date may apply to them. */
  documentsMoved?(moves: DocumentMove[]): unknown;
}
export interface DocumentMove { documentId: string; from?: string; to?: string }
export interface LibraryServiceOptions {
  today?: (timeZone?: string) => string;
  /** Posts a new organise proposal where the learner will see it. */
  announce?: (proposal: OrganizeProposal) => unknown;
  /** Called after a saved revision changes a document's annotations. */
  onAnnotationsChanged?: (documentId: string, annotations: DocumentAnnotation[]) => unknown;
  readAnnotations?: (bytes: Uint8Array) => Promise<PdfAnnotation[]>;
  /** How far each document's search index has got. */
  indexStatuses?: () => Map<string, IndexStatus>;
  /** The indexed chunks a mark's section covers. */
  markChunks?: (markId: string) => { id: string; kind: string; fromPage: number; toPage: number }[];
  /** The indexed chunks linked to a learning. */
  learningChunkIds?: (learningId: string) => string[];
  /** Called each time a learning is ready: first extraction and every reread revision. */
  onLearningReady?: (learning: Learning) => unknown;
  /** Splits EPUBs into pages and finds where an EPUB mark falls (server/epub-service.ts). */
  epub?: EpubPages;
  /** The learner's Ask-about-this threads on a document's pages, sent with a mark as learner signals. */
  passageThreads?: (documentId: string, fromPage: number, toPage: number) => LearnerThread[] | Promise<LearnerThread[]>;
  /** The learning mode new questions in a workspace follow (shared/preferences.ts learningModeFor). */
  learningMode?: (workspaceId?: string) => LearningMode;
  /** Fetches a public web address (server/learning-materials.ts). */
  fetchSource?: typeof fetchPublicSource;
  /** Called when a document's own text is ready, so its scanned pages can be read too. */
  onExtracted?: (documentId: string) => unknown;
  /** Called after a workspace is deleted, to forget its own settings. */
  onWorkspaceDeleted?: (workspaceId: string) => unknown;
}
export interface EpubPages {
  pages(documentId: string, data: Buffer): Promise<{ page: number; text: string }[]>;
  resolve(documentId: string, anchor: Extract<MarkAnchor, { kind: 'epub' }>): { page: number; offset: number };
}

export const CHUNK_CHARS = 200_000;
export const MAX_CONCEPTS = 8;
const CHARS_PER_CONCEPT = 5000;
const ORGANIZE_PAGES = 6;
const ORGANIZE_CHARS = 12_000;
const ORGANIZE_UNSORTED = 30;
const NO_TEXT = 'No readable text';
const MAX_POINTS = 7;
const MAX_THREAD_QUESTION = 1000, MAX_THREAD_ANSWER = 2000;
const unsentAnnotations = new Set<DocumentAnnotation['kind']>(['marker', 'bookmark']);
const learningQuerySchema = z.object({ workspaceId: z.string().min(1).max(120).optional(), documentId: z.string().min(1).max(120).optional(), courseId: z.string().min(1).max(120).optional(), tag: z.string().trim().min(1).max(40).optional(),
  timeZone: z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.').optional() }).strict();
const learningPatchSchema = z.object({ tags: z.array(z.string().max(200)).max(10) }).strict();
const INTERRUPTED = 'This request was interrupted. Retry to continue.';
const MIME: Record<string, DocumentFormat> = { 'application/pdf': 'pdf', 'application/epub+zip': 'epub', 'text/markdown': 'md', 'text/x-markdown': 'md', 'text/plain': 'txt' };

const now = () => new Date().toISOString();
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
const id = z.uuid();
const title = z.string().trim().min(1).max(200);
const goal = z.string().trim().max(2000);
const courseCreateSchema = z.object({ id, title, goal: goal.optional() }).strict();
const coursePatchSchema = z.object({ title: title.optional(), goal: goal.optional(), paused: z.boolean().optional() }).strict();
const workspaceCreateSchema = z.object({ id, areaId: id, title, goal: goal.optional() }).strict();
const workspacePatchSchema = z.object({ title: title.optional(), goal: goal.optional(), order: z.number().int().min(0).max(10_000).optional() }).strict();
const renameSchema = z.object({ title: z.string().trim().min(1).max(300) }).strict();
const placeSchema = z.union([z.object({ courseId: id, workspaceId: id }).strict(), z.object({}).strict()]);
const actionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('place'), documentId: id, areaId: id, workspaceId: id }).strict(),
  z.object({ kind: z.literal('create_area'), areaId: id, title }).strict(),
  z.object({ kind: z.literal('create_workspace'), workspaceId: id, areaId: id, title, goal: goal.optional() }).strict(),
  z.object({ kind: z.literal('merge_workspaces'), fromWorkspaceId: id, intoWorkspaceId: id }).strict(),
]);
const changeSchema = z.object({ actions: z.array(actionSchema).min(1).max(50) }).strict();
const uploadSchema = z.object({ id, title, filename: z.string().trim().min(1).max(255) });
const linkSchema = z.object({ id, url: z.string().trim().min(1).max(2000), workspaceId: id.optional() }).strict();
const LINK_LIMITS = { maxBytes: 50_000_000, timeoutMs: 60_000 };
const positionSchema = z.object({ page: z.number().int().min(1).optional(), cfi: z.string().max(2000).optional(), zoom: z.number().positive().max(10).optional() });
const quoteSchema = z.object({ exact: z.string().max(2000), prefix: z.string().max(500), suffix: z.string().max(500) }).strict();
const anchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pdf'), page: z.number().int().min(1), pageLabel: z.string().max(50).optional(), quote: quoteSchema.optional(), pdfFingerprint: z.string().max(200).optional() }).strict(),
  z.object({ kind: z.literal('epub'), cfi: z.string().min(1).max(2000), sectionIndex: z.number().int().min(0), fraction: z.number().min(0).max(1), quote: quoteSchema.optional() }).strict(),
  z.object({ kind: z.literal('text'), page: z.number().int().min(1), quote: quoteSchema.optional() }).strict(),
]);
const revisionQuerySchema = z.object({ revision: z.coerce.number().int().min(0).max(1_000_000) }).strict();
const revisionParam = z.coerce.number().int().min(0).max(1_000_000);
const markCreateSchema = z.object({ id, anchor: anchorSchema, timeZone: z.string().min(1).max(100).refine(validZone) }).strict();

type Page = { page: number; text: string };
type Position = { page: number; offset: number };
type Job = { kind: 'extract' | 'generate' | 'organize' | 'relearn'; id: string };
type Placement = { courseId: string; workspaceId: string };
type UploadTarget = { kind: 'unsorted' } | { kind: 'workspace'; workspaceId: string } | { kind: 'area'; areaId: string };
type Undo = NonNullable<OrganizeProposal['undo']>;
const setKey = (ids: string[]) => [...ids].sort().join('\n');

function normalized(text: string) {
  let norm = ''; const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) { if (norm && !norm.endsWith(' ')) { norm += ' '; map.push(i); } continue; }
    norm += text[i]; map.push(i);
  }
  return { norm, map };
}
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;

/** Character offset just after the quote in the page text, disambiguated by prefix/suffix; end of page when not found. */
export function resolveOffset(text: string, quote?: QuoteAnchor): number {
  const needle = squash(normalizePageText(quote?.exact ?? ''));
  if (!needle) return text.length;
  const { norm, map } = normalized(text);
  const prefix = squash(normalizePageText(quote?.prefix ?? '')), suffix = squash(normalizePageText(quote?.suffix ?? ''));
  let best = -1, bestScore = -1;
  for (let at = norm.indexOf(needle); at >= 0; at = norm.indexOf(needle, at + 1)) {
    const before = norm.slice(0, at).trimEnd(), after = norm.slice(at + needle.length).trimStart();
    const score = (prefix && before.endsWith(prefix) ? 1 : 0) + (suffix && after.startsWith(suffix) ? 1 : 0);
    if (score > bestScore) { best = at; bestScore = score; }
  }
  return best < 0 ? text.length : map[best + needle.length - 1] + 1;
}

const before = (a: Position, b: Position) => a.page < b.page || (a.page === b.page && a.offset < b.offset);
const positionOf = (mark: LibraryMark): Position => ({ page: mark.section.toPage, offset: mark.section.offset });
const ordered = (marks: LibraryMark[]) => marks.map((m, i) => ({ m, i })).sort((a, b) => a.m.createdAt.localeCompare(b.m.createdAt) || a.i - b.i).map(x => x.m);
function sectionStart(earlier: LibraryMark[], end: Position): Position {
  const prior = earlier.map(positionOf).filter(p => before(p, end)).sort((a, b) => before(a, b) ? 1 : -1)[0];
  return prior ?? { page: 1, offset: 0 };
}
function slicePages(pages: Page[], start: Position, end: Position): Page[] {
  return pages.map(p => ({ page: p.page, text: p.text.slice(p.page === start.page ? start.offset : 0, p.page === end.page ? end.offset : undefined) }));
}
export function chunkPages(pages: Page[], limit = CHUNK_CHARS): Page[][] {
  const chunks: Page[][] = [];
  let current: Page[] = [], size = 0;
  for (const page of pages) {
    if (current.length && size + page.text.length > limit) { chunks.push(current); current = []; size = 0; }
    current.push(page); size += page.text.length;
  }
  if (current.length) chunks.push(current);
  return chunks;
}
/** Long sections are read in parts; their learnings become one, points shared out in order. */
function mergeLearnings(parts: (ExtractedLearning | null)[]): ExtractedLearning | null {
  const found = parts.filter((p): p is ExtractedLearning => Boolean(p));
  if (found.length <= 1) return found[0] ?? null;
  const points: ExtractedLearning['points'] = [];
  for (let i = 0; points.length < MAX_POINTS && found.some(p => p.points[i]); i++) for (const part of found) if (part.points[i] && points.length < MAX_POINTS) points.push(part.points[i]);
  return { title: found[0].title, summary: found.map(p => p.summary).join(' '), points, tags: normalizeTags(found.flatMap(p => p.tags), 3) };
}
const conceptKey = (item: GeneratedItem) => item.existingConceptId ?? `title:${squash(item.conceptTitle).toLowerCase()}`;
function capConcepts(items: GeneratedItem[], max = MAX_CONCEPTS) {
  const rank = new Map<string, number>();
  for (const item of items) rank.set(conceptKey(item), Math.max(rank.get(conceptKey(item)) ?? 0, item.importance));
  const keep = new Set([...rank].map(([key, importance], order) => ({ key, importance, order })).sort((a, b) => b.importance - a.importance || a.order - b.order).slice(0, max).map(c => c.key));
  return items.filter(item => keep.has(conceptKey(item)));
}

export class LibraryService {
  private tail: Promise<void> = Promise.resolve();
  private scheduled = new Set<string>();
  private stopped = false;
  private readonly today: (timeZone?: string) => string;
  private readonly announce?: (proposal: OrganizeProposal) => unknown;
  private readonly indexStatuses?: () => Map<string, IndexStatus>;
  private readonly markChunks?: LibraryServiceOptions['markChunks'];
  private readonly learningChunkIds?: LibraryServiceOptions['learningChunkIds'];
  private readonly onLearningReady?: LibraryServiceOptions['onLearningReady'];
  private readonly epub?: EpubPages;
  private readonly passageThreads?: LibraryServiceOptions['passageThreads'];
  private readonly learningMode?: LibraryServiceOptions['learningMode'];
  private readonly onWorkspaceDeleted?: LibraryServiceOptions['onWorkspaceDeleted'];
  private readonly fetchSource: typeof fetchPublicSource;
  private readonly onExtracted?: LibraryServiceOptions['onExtracted'];
  private readonly onAnnotationsChanged?: (documentId: string, annotations: DocumentAnnotation[]) => unknown;
  private readonly readPdfAnnotations: (bytes: Uint8Array) => Promise<PdfAnnotation[]>;
  constructor(readonly store: LibraryStore, readonly extractor: PageExtractor, readonly ai: LibraryAI | null, readonly practice: LibraryPractice, options: LibraryServiceOptions = {}) {
    this.today = options.today ?? (timeZone => localDay(now(), timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone));
    this.announce = options.announce;
    this.onAnnotationsChanged = options.onAnnotationsChanged;
    this.readPdfAnnotations = options.readAnnotations ?? (bytes => pdfAnnotations(bytes));
    this.indexStatuses = options.indexStatuses;
    this.markChunks = options.markChunks;
    this.learningChunkIds = options.learningChunkIds;
    this.onLearningReady = options.onLearningReady;
    this.epub = options.epub;
    this.passageThreads = options.passageThreads;
    this.learningMode = options.learningMode;
    this.onWorkspaceDeleted = options.onWorkspaceDeleted;
    this.onExtracted = options.onExtracted;
    this.fetchSource = options.fetchSource ?? fetchPublicSource;
  }
  stop() { this.stopped = true; }
  async settle() { while (true) { const tail = this.tail; await tail; if (tail === this.tail) return; } }

  view(timeZone?: string): LibraryView {
    const { courses, documents } = this.store.readLibrary();
    const today = this.today(timeZone && validZone(timeZone) ? timeZone : undefined);
    const due = this.store.readConcepts({ status: 'active', dueOnOrBefore: today });
    const workspaceOf = new Map(documents.map(d => [d.id, d.workspaceId]));
    return {
      courses: courses.map(c => ({ ...c, tint: courseTint(c), documentCount: documents.filter(d => d.courseId === c.id).length, dueCount: due.filter(concept => concept.courseId === c.id).length })),
      workspaces: this.store.readWorkspaces().map(w => ({ ...w, documentCount: documents.filter(d => d.workspaceId === w.id).length,
        dueCount: due.filter(concept => concept.documentId && workspaceOf.get(concept.documentId) === w.id).length })),
      documents: this.withIndexStatus(documents),
      proposals: this.store.readProposals(),
    };
  }
  createCourse(raw: unknown): LibraryCourse {
    const request = courseCreateSchema.parse(raw);
    return this.store.update(tx => {
      const previous = this.findCourse(request.id, false);
      if (previous) {
        if (previous.title !== request.title || previous.goal !== request.goal) throw new LibraryError(409, 'This course ID belongs to a different request.');
        return previous;
      }
      const tint = leastUsedTint(this.store.readLibrary().courses);
      const course: LibraryCourse = { id: request.id, title: request.title, ...(request.goal ? { goal: request.goal } : {}), paused: false, createdAt: now(), tint };
      tx.putCourse(course); return course;
    });
  }
  async patchCourse(courseId: string, raw: unknown): Promise<LibraryCourse> {
    const patch = coursePatchSchema.parse(raw);
    const { previous, course } = this.store.update(tx => {
      const previous = this.findCourse(courseId);
      const course: LibraryCourse = { ...previous, ...patch };
      if (patch.goal === '') delete course.goal;
      tx.putCourse(course); return { previous, course };
    });
    if (course.paused && !previous.paused) await this.practice.suspendSource({ courseId }, 'course_paused');
    if (!course.paused && previous.paused) await this.practice.resumeSource({ courseId }, 'course_paused');
    return course;
  }
  async deleteCourse(courseId: string, keepItems: boolean) {
    const workspaces = this.store.readWorkspaces().filter(w => w.areaId === courseId);
    this.moving(tx => {
      this.findCourse(courseId);
      for (const d of this.store.readLibrary().documents.filter(d => d.courseId === courseId)) { if (keepItems) this.placeIn(tx, d, undefined); else tx.deleteDocument(d.id); }
      tx.deleteCourse(courseId);
    });
    for (const workspace of workspaces) this.onWorkspaceDeleted?.(workspace.id);
    if (!keepItems) await this.practice.suspendSource({ courseId }, 'source_removed');
    return { ok: true as const };
  }

  createWorkspace(raw: unknown): LibraryWorkspace {
    const request = workspaceCreateSchema.parse(raw);
    return this.store.update(tx => {
      const previous = this.findWorkspace(request.id, false);
      if (previous) {
        if (previous.areaId !== request.areaId || previous.title !== request.title || previous.goal !== request.goal) throw new LibraryError(409, 'This workspace ID belongs to a different request.');
        return previous;
      }
      this.findCourse(request.areaId);
      const workspace: LibraryWorkspace = { id: request.id, areaId: request.areaId, title: request.title, ...(request.goal ? { goal: request.goal } : {}), order: this.nextOrder(request.areaId), createdAt: now() };
      tx.putWorkspace(workspace); return workspace;
    });
  }
  patchWorkspace(workspaceId: string, raw: unknown): LibraryWorkspace {
    const patch = workspacePatchSchema.parse(raw);
    return this.store.update(tx => {
      const workspace: LibraryWorkspace = { ...this.findWorkspace(workspaceId), ...patch };
      if (patch.goal === '') delete workspace.goal;
      tx.putWorkspace(workspace); return workspace;
    });
  }
  deleteWorkspace(workspaceId: string) {
    this.moving(tx => {
      this.findWorkspace(workspaceId);
      for (const document of this.store.readLibrary().documents.filter(d => d.workspaceId === workspaceId)) this.placeIn(tx, document, undefined);
      tx.deleteWorkspace(workspaceId);
    });
    this.onWorkspaceDeleted?.(workspaceId);
    return { ok: true as const };
  }

  /** The learner moving a resource by hand; an empty body makes it unsorted. Open proposals about it are set aside. */
  placeDocument(documentId: string, raw: unknown): LibraryDocument {
    const request = placeSchema.parse(raw ?? {});
    return this.moving(tx => {
      const document = this.findDocument(documentId);
      const placement = 'workspaceId' in request ? this.placement(request.workspaceId, request.courseId) : undefined;
      if (document.workspaceId === placement?.workspaceId) return document;
      this.placeIn(tx, document, placement);
      for (const proposal of this.store.readProposals()) if (proposal.status === 'proposed' && proposal.documentIds.includes(documentId)) tx.putProposal({ ...proposal, status: 'dismissed', decidedAt: now() });
      return this.findDocument(documentId);
    });
  }

  acceptProposal(proposalId: string, timeZone?: string): LibraryView {
    this.moving(tx => {
      const proposal = this.findProposal(proposalId);
      if (proposal.status === 'accepted') return;
      if (proposal.status !== 'proposed') throw new LibraryError(409, 'This proposal is no longer open.');
      this.apply(tx, proposal, proposal.actions);
    });
    return this.view(timeZone);
  }
  changeProposal(proposalId: string, raw: unknown, timeZone?: string): LibraryView {
    const { actions } = changeSchema.parse(raw);
    this.moving(tx => {
      const proposal = this.findProposal(proposalId);
      if (proposal.status !== 'proposed') throw new LibraryError(409, 'This proposal is no longer open.');
      this.apply(tx, proposal, actions);
    });
    return this.view(timeZone);
  }
  dismissProposal(proposalId: string): OrganizeProposal {
    return this.moving(tx => {
      const proposal = this.findProposal(proposalId);
      if (proposal.status === 'dismissed') return proposal;
      if (proposal.status !== 'proposed') throw new LibraryError(409, 'This proposal is no longer open.');
      const dismissed: OrganizeProposal = { ...proposal, status: 'dismissed', decidedAt: now() };
      tx.putProposal(dismissed); return dismissed;
    });
  }
  undoProposal(proposalId: string, timeZone?: string): LibraryView {
    this.moving(tx => {
      const proposal = this.findProposal(proposalId);
      if (proposal.status === 'undone') return;
      if (proposal.status !== 'accepted' || !proposal.undo) throw new LibraryError(409, 'Only an accepted proposal can be undone.');
      const undo = proposal.undo;
      const touched = new Set(undo.documents.map(d => d.id));
      const later = (other: OrganizeProposal) => (other.decidedAt ?? '') > (proposal.decidedAt ?? '') || ((other.decidedAt ?? '') === (proposal.decidedAt ?? '') && other.createdAt > proposal.createdAt);
      if (this.store.readProposals().some(other => other.id !== proposal.id && other.status === 'accepted' && later(other) && other.undo?.documents.some(d => touched.has(d.id))))
        throw new LibraryError(409, 'A later change moved these resources. Undo that one first.');
      for (const workspace of undo.mergedWorkspaces ?? []) {
        if (!this.findCourse(workspace.areaId, false)) throw new LibraryError(409, 'The area this workspace came from no longer exists.');
        tx.putWorkspace(workspace);
      }
      for (const previous of undo.documents) {
        const document = this.findDocument(previous.id, false);
        if (document) this.placeIn(tx, document, previous.courseId && previous.workspaceId ? { courseId: previous.courseId, workspaceId: previous.workspaceId } : undefined);
      }
      const { documents } = this.store.readLibrary();
      for (const workspaceId of [...undo.createdWorkspaceIds].reverse()) {
        if (!this.findWorkspace(workspaceId, false)) continue;
        if (documents.some(d => d.workspaceId === workspaceId)) throw new LibraryError(409, 'Move the newer resources out of this workspace first.');
        tx.deleteWorkspace(workspaceId);
      }
      for (const areaId of [...undo.createdAreaIds].reverse()) {
        if (!this.findCourse(areaId, false)) continue;
        if (this.store.readWorkspaces().some(w => w.areaId === areaId)) throw new LibraryError(409, 'Move the newer workspaces out of this area first.');
        tx.deleteCourse(areaId);
      }
      tx.putProposal({ ...proposal, status: 'undone', decidedAt: now() });
    });
    return this.view(timeZone);
  }

  uploadUnsorted(query: unknown, body: Buffer, contentType: string): LibraryDocument {
    return this.add({ kind: 'unsorted' }, query, body, contentType);
  }
  uploadToWorkspace(workspaceId: string, query: unknown, body: Buffer, contentType: string): LibraryDocument {
    return this.add({ kind: 'workspace', workspaceId }, query, body, contentType);
  }
  /** Into the area's first workspace, created with the area's title when it has none. */
  upload(courseId: string, query: unknown, body: Buffer, contentType: string): LibraryDocument {
    return this.add({ kind: 'area', areaId: courseId }, query, body, contentType);
  }
  /** Saves a web page's article as Markdown, or the PDF or text file at the address, so it reads and marks like any other resource. */
  async addLink(raw: unknown): Promise<LibraryDocument> {
    const request = linkSchema.parse(raw);
    const previous = this.findDocument(request.id, false);
    if (previous) {
      if (!previous.sourceUrl || previous.workspaceId !== request.workspaceId) throw new LibraryError(409, 'This document ID belongs to a different upload.');
      return previous;
    }
    if (request.workspaceId) this.findWorkspace(request.workspaceId);
    const { url, bytes, type } = await this.fetchSource(/^[a-z][a-z\d+.-]*:/i.test(request.url) ? request.url : `https://${request.url}`, LINK_LIMITS);
    const target: UploadTarget = request.workspaceId ? { kind: 'workspace', workspaceId: request.workspaceId } : { kind: 'unsorted' };
    let name = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
    try { name = decodeURIComponent(name); } catch { /* keep the address as written */ }
    const save = (title: string, extension: string, body: Buffer, mimeType: string) =>
      this.add(target, { id: request.id, title: (title || url.hostname).slice(0, 200), filename: `${(title || url.hostname).replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim().slice(0, 120) || 'page'}.${extension}` }, body, mimeType, url.href);
    if (isPdf(bytes)) return save(name.replace(/\.pdf$/i, ''), 'pdf', bytes, 'application/pdf');
    if (/html/i.test(type) || !type) {
      const article = webArticle(decodePage(bytes, type));
      return save(article.title, 'md', Buffer.from(article.markdown), 'text/markdown');
    }
    if (!/^text\/(?:plain|markdown|x-markdown)\b/i.test(type)) throw new MaterialError('Imprint can add web pages, PDFs and text from a link, but not this kind of file.');
    const markdown = /markdown/i.test(type) || /\.(?:md|markdown)$/i.test(name);
    return save(name.replace(/\.(?:md|markdown|txt)$/i, ''), markdown ? 'md' : 'txt', Buffer.from(decodePage(bytes, type)), markdown ? 'text/markdown' : 'text/plain');
  }
  private add(target: UploadTarget, query: unknown, body: Buffer, contentType: string, sourceUrl?: string): LibraryDocument {
    const request = uploadSchema.parse(query);
    const mimeType = contentType.split(';')[0].trim().toLowerCase();
    const format = MIME[mimeType];
    if (!format) throw new LibraryError(415, 'Upload a PDF, EPUB, Markdown or text file.');
    if (!body.length) throw new LibraryError(400, 'The file is empty.');
    if (format === 'pdf' && !isPdf(body)) throw new LibraryError(400, 'This file is not a valid PDF.');
    if (format === 'epub' && body.subarray(0, 2).toString('latin1') !== 'PK') throw new LibraryError(400, 'This file is not a valid EPUB.');
    const fileSha256 = createHash('sha256').update(body).digest('hex');
    const document = this.store.update(tx => {
      if (target.kind === 'area') this.findCourse(target.areaId);
      if (target.kind === 'workspace') this.findWorkspace(target.workspaceId);
      const previous = this.findDocument(request.id, false);
      if (previous) {
        const samePlace = target.kind === 'unsorted' ? !previous.workspaceId : target.kind === 'workspace' ? previous.workspaceId === target.workspaceId : previous.courseId === target.areaId;
        if (!samePlace || hash([previous.title, previous.filename, previous.fileSha256]) !== hash([request.title, request.filename, fileSha256])) throw new LibraryError(409, 'This document ID belongs to a different upload.');
        return previous;
      }
      const placement = target.kind === 'unsorted' ? undefined : target.kind === 'workspace' ? this.placement(target.workspaceId) : this.areaWorkspace(tx, target.areaId);
      const stored = tx.putFile(body, mimeType);
      const document: LibraryDocument = { id: request.id, ...placement, title: request.title, filename: request.filename, format, fileSha256: stored, pageCount: 0, status: 'extracting', extractedPages: 0, createdAt: now(), ...(sourceUrl ? { sourceUrl } : {}) };
      tx.putDocument(document); return document;
    });
    if (document.status === 'extracting') this.schedule({ kind: 'extract', id: document.id });
    return document;
  }
  document(documentId: string): LibraryDocument & { marks: LibraryMark[] } {
    return { ...this.withIndexStatus([this.findDocument(documentId)])[0], marks: ordered(this.store.readMarks(documentId)) };
  }
  renameDocument(documentId: string, raw: unknown): LibraryDocument {
    const { title } = renameSchema.parse(raw);
    return this.store.update(tx => { const document = { ...this.findDocument(documentId), title }; tx.putDocument(document); return document; });
  }
  /** The latest revision: the original until an annotated copy is saved. */
  file(documentId: string) {
    const latest = this.revisions(documentId).at(-1)!;
    return this.revisionFile(documentId, latest.revision);
  }
  revisions(documentId: string): DocumentRevision[] {
    const document = this.findDocument(documentId);
    const original = this.store.readFile(document.fileSha256);
    if (!original) throw new LibraryError(404, 'The original file is unavailable.');
    return [{ documentId, revision: 0, fileSha256: document.fileSha256, createdAt: document.createdAt, bytes: original.data.length }, ...this.store.readRevisions(documentId)];
  }
  revisionFile(documentId: string, raw: unknown) {
    const revision = revisionParam.parse(raw);
    const document = this.findDocument(documentId);
    if (revision === 0) {
      const file = this.store.readFile(document.fileSha256);
      if (!file) throw new LibraryError(404, 'The original file is unavailable.');
      return { ...file, filename: document.filename };
    }
    const data = this.store.readRevisionFile(documentId, revision);
    if (!data) throw new LibraryError(404, 'This revision does not exist.');
    return { data, mimeType: 'application/pdf', filename: document.filename };
  }
  annotations(documentId: string): DocumentAnnotation[] {
    this.findDocument(documentId);
    return this.store.readAnnotations(documentId);
  }
  /** Saves annotated bytes as a new revision on top of `revision`, which must be the latest. The original is never replaced. */
  async saveRevision(documentId: string, query: unknown, body: Buffer): Promise<{ revision: DocumentRevision; annotations: DocumentAnnotation[] }> {
    const { revision: base } = revisionQuerySchema.parse(query);
    const document = this.findDocument(documentId);
    if (document.format !== 'pdf') throw new LibraryError(415, 'Only PDFs keep annotations in the file.');
    if (!body.length || !isPdf(body)) throw new LibraryError(400, 'This file is not a valid PDF.');
    const conflict = () => new LibraryError(409, 'This document was saved somewhere else. Reload to see the latest version.');
    if (this.revisions(documentId).at(-1)!.revision !== base) throw conflict();
    let read: PdfAnnotation[];
    try { read = await this.readPdfAnnotations(new Uint8Array(body)); } catch { throw new LibraryError(422, 'This PDF could not be read.'); }
    const saved = this.store.update(tx => {
      const latest = this.revisions(documentId).at(-1)!;
      if (latest.revision !== base) throw conflict();
      if (latest.fileSha256 === createHash('sha256').update(body).digest('hex')) return { revision: latest, annotations: this.store.readAnnotations(documentId), changed: false };
      const createdAt = now();
      const revision = tx.putRevision(documentId, body, createdAt);
      const previous = new Map(this.store.readAnnotations(documentId).map(annotation => [annotation.id, annotation]));
      const annotations = read.map(({ ref, createdAt: created, updatedAt: updated, ...rest }): DocumentAnnotation => {
        const before = previous.get(ref);
        const first = before?.createdAt ?? created ?? createdAt;
        const last = [first, before?.updatedAt ?? first, updated ?? first].sort().at(-1)!;
        return { id: ref, documentId, revision: revision.revision, ...rest, createdAt: first, updatedAt: last };
      });
      tx.putAnnotations(documentId, annotations);
      return { revision, annotations, changed: true };
    });
    if (saved.changed && this.onAnnotationsChanged) {
      try { await this.onAnnotationsChanged(documentId, saved.annotations); }
      catch (error) { console.warn('Annotation index update failed.', error instanceof Error ? error.message : error); }
    }
    return { revision: saved.revision, annotations: saved.annotations };
  }
  setPosition(documentId: string, raw: unknown) {
    const position = positionSchema.parse(raw);
    this.store.update(tx => { const document = this.findDocument(documentId); tx.putDocument({ ...document, position: { ...position, updatedAt: now() } }); });
    return { ok: true as const };
  }
  async deleteDocument(documentId: string, keepItems: boolean) {
    this.store.update(tx => { this.findDocument(documentId); tx.deleteDocument(documentId); });
    if (!keepItems) await this.practice.suspendSource({ documentId }, 'source_removed');
    return { ok: true as const };
  }
  retryDocument(documentId: string): LibraryDocument {
    const document = this.store.update(tx => {
      const document = this.findDocument(documentId);
      if (document.status === 'extracting') return document;
      if (document.status !== 'failed') throw new LibraryError(409, 'This document is already extracted.');
      const { error: _error, ...rest } = document;
      const next: LibraryDocument = { ...rest, status: 'extracting', extractedPages: 0 };
      tx.putDocument(next); return next;
    });
    this.schedule({ kind: 'extract', id: documentId });
    return document;
  }

  createMark(documentId: string, raw: unknown): LibraryMark {
    const request = markCreateSchema.parse(raw);
    const mark = this.store.update(tx => {
      const document = this.findDocument(documentId);
      const marks = ordered(this.store.readMarks(documentId));
      const previous = marks.find(m => m.id === request.id) ?? this.findMark(request.id, false)?.mark;
      if (previous) {
        if (previous.documentId !== documentId || hash([previous.anchor, previous.timeZone]) !== hash([request.anchor, request.timeZone])) throw new LibraryError(409, 'This mark ID belongs to a different request.');
        return previous;
      }
      if (document.status !== 'ready') throw new LibraryError(409, 'Wait for this document to finish extracting.');
      const end = this.resolve(document, request.anchor);
      const start = sectionStart(marks, end);
      const reread = marks.some(m => !before(positionOf(m), end));
      if (!reread) this.requireScanRead(document, start.page, end.page);
      const text = slicePages(this.store.readPages(documentId, start.page, end.page), start, end).map(p => p.text).join('').trim();
      const mark: LibraryMark = { id: request.id, documentId, createdAt: now(), timeZone: request.timeZone, anchor: request.anchor, section: { fromPage: start.page, toPage: end.page, offset: end.offset }, kind: reread ? 'reread' : 'new', recall: reread ? 'none' : text ? 'pending' : 'failed', ...(!reread && !text ? { error: NO_TEXT } : {}) };
      if (reread) {
        const covering = this.coveringLearning(documentId, start.page, end.page);
        if (covering?.status === 'ready') { mark.learningId = covering.id; tx.putLearning({ ...covering, status: 'extracting', updatedAt: now() }); }
      } else {
        mark.learningId = this.newLearning(tx, mark, document, text ? undefined : NO_TEXT).id;
      }
      tx.putMark(mark); return mark;
    });
    if (mark.recall === 'pending' || mark.recall === 'generating') this.schedule({ kind: 'generate', id: mark.id });
    if (mark.kind === 'reread' && mark.learningId) this.schedule({ kind: 'relearn', id: mark.learningId });
    return mark;
  }
  /** Questions need the words: a section that is mostly scanned pages waits until they are read. */
  private requireScanRead({ id, scan }: LibraryDocument, from: number, to: number) {
    if (!scan || scan.read >= scan.pages || scan.error) return;
    const read = new Set(this.store.readScan(id).map(page => page.page));
    const unread = this.store.readThinPages(id, 20).filter(page => page >= from && page <= to && !read.has(page)).length;
    if (unread * 2 > to - from + 1) throw new LibraryError(409, `Imprint is still reading these scanned pages (${scan.read} of ${scan.pages} done). Try again shortly.`);
  }
  async undoMark(markId: string) {
    const mark = this.store.update(tx => {
      const { mark } = this.findMark(markId);
      if (ordered(this.store.readMarks(mark.documentId)).at(-1)?.id !== mark.id) throw new LibraryError(409, 'Only the latest mark can be undone.');
      for (const learning of this.store.readLearnings({ documentId: mark.documentId, markId: mark.id })) tx.deleteLearning(learning.id);
      tx.deleteMark(mark.id); return mark;
    });
    if (mark.recall === 'ready' || mark.recall === 'skipped') await this.practice.suspendSource({ markId }, 'source_removed');
    return { ok: true as const };
  }
  async skipMark(markId: string): Promise<LibraryMark> {
    const { mark } = this.findMark(markId);
    if (mark.recall === 'skipped') return mark;
    if (mark.recall !== 'ready') throw new LibraryError(409, 'Wait for the questions before choosing Later.');
    await this.practice.deferMark(markId, mark.timeZone);
    return this.store.update(tx => {
      const current = this.findMark(markId).mark;
      const next: LibraryMark = { ...current, recall: 'skipped' };
      tx.putMark(next); return next;
    });
  }
  retryMark(markId: string): LibraryMark {
    const mark = this.store.update(tx => {
      const { mark } = this.findMark(markId);
      if (mark.recall === 'pending' || mark.recall === 'generating') return mark;
      if (mark.recall !== 'failed') throw new LibraryError(409, 'There is no failed recall to retry.');
      const { error: _error, ...rest } = mark;
      const next: LibraryMark = { ...rest, recall: 'pending' };
      const learning = this.store.readLearnings({ documentId: mark.documentId, markId: mark.id })[0];
      if (learning) { const { error: _learningError, ...unfailed } = learning; tx.putLearning({ ...unfailed, status: 'extracting', updatedAt: now() }); }
      tx.putMark(next); return next;
    });
    this.schedule({ kind: 'generate', id: markId });
    return mark;
  }

  learnings(raw: unknown): Learning[] {
    const { tag, timeZone, ...filter } = learningQuerySchema.parse(raw ?? {});
    const wanted = tag && normalizeTags([tag])[0];
    const learnings = this.store.readLearnings(filter).filter(l => !wanted || l.tags.includes(wanted)).reverse();
    if (!timeZone) return learnings;
    const reveal = learningReveal(this.store, learnings, localDay(new Date().toISOString(), timeZone));
    return learnings.map(learning => {
      const state = reveal.get(learning.id);
      return !state || state === 'shown' || learning.status !== 'ready' ? learning : { ...learning, title: '', summary: '', points: [], tags: [], withheld: state };
    });
  }
  /** Every tag in use, most used first. */
  tags(): TagCount[] {
    const counts = new Map<string, number>();
    for (const learning of this.store.readLearnings()) for (const tag of learning.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
  /** The learner's own tags; the content and revision stay as they are. */
  patchLearning(learningId: string, raw: unknown): Learning {
    const { tags } = learningPatchSchema.parse(raw);
    return this.store.update(tx => {
      const learning: Learning = { ...this.findLearning(learningId), tags: normalizeTags(tags), updatedAt: now() };
      tx.putLearning(learning); return learning;
    });
  }
  learning(learningId: string): Learning & { chunkIds: string[] } {
    return { ...this.findLearning(learningId), chunkIds: this.learningChunkIds?.(learningId) ?? [] };
  }
  /** A failed first extraction retries its mark; a failed reread retries the update. */
  retryLearning(learningId: string): Learning {
    const learning = this.findLearning(learningId);
    if (learning.status === 'extracting') return learning;
    if (learning.status !== 'failed') throw new LibraryError(409, 'This learning is already ready.');
    const mark = this.findMark(learning.markId, false)?.mark;
    if (mark?.recall === 'failed') { this.retryMark(mark.id); return this.findLearning(learningId); }
    const next = this.store.update(tx => {
      const { error: _error, ...rest } = this.findLearning(learningId);
      const next: Learning = { ...rest, status: 'extracting', updatedAt: now() };
      tx.putLearning(next); return next;
    });
    this.schedule({ kind: 'relearn', id: learningId });
    return next;
  }

  recover() {
    this.store.update(tx => {
      for (const document of this.store.readLibrary().documents) {
        if (document.status === 'extracting') tx.putDocument({ ...document, status: 'failed', error: INTERRUPTED });
        for (const mark of this.store.readMarks(document.id)) if (mark.recall === 'pending' || mark.recall === 'generating') tx.putMark({ ...mark, recall: 'failed', error: INTERRUPTED });
        for (const learning of this.store.readLearnings({ documentId: document.id })) if (learning.status === 'extracting') tx.putLearning({ ...learning, status: 'failed', error: INTERRUPTED, updatedAt: now() });
      }
    });
  }

  private findCourse(courseId: string): LibraryCourse;
  private findCourse(courseId: string, required: false): LibraryCourse | undefined;
  private findCourse(courseId: string, required = true) {
    const course = this.store.readLibrary().courses.find(c => c.id === courseId);
    if (!course && required) throw new LibraryError(404, 'Course not found.');
    return course;
  }
  private findWorkspace(workspaceId: string): LibraryWorkspace;
  private findWorkspace(workspaceId: string, required: false): LibraryWorkspace | undefined;
  private findWorkspace(workspaceId: string, required = true) {
    const workspace = this.store.readWorkspaces().find(w => w.id === workspaceId);
    if (!workspace && required) throw new LibraryError(404, 'Workspace not found.');
    return workspace;
  }
  private findProposal(proposalId: string) {
    const proposal = this.store.readProposals().find(p => p.id === proposalId);
    if (!proposal) throw new LibraryError(404, 'Proposal not found.');
    return proposal;
  }
  private nextOrder(areaId: string) {
    return Math.max(-1, ...this.store.readWorkspaces().filter(w => w.areaId === areaId).map(w => w.order)) + 1;
  }
  private placement(workspaceId: string, areaId?: string): Placement {
    const workspace = this.findWorkspace(workspaceId);
    if (areaId && workspace.areaId !== areaId) throw new LibraryError(400, 'This workspace belongs to a different area.');
    return { courseId: workspace.areaId, workspaceId: workspace.id };
  }
  private areaWorkspace(tx: LibraryTx, areaId: string): Placement {
    const area = this.findCourse(areaId);
    const existing = this.store.readWorkspaces().find(w => w.areaId === areaId);
    if (existing) return { courseId: areaId, workspaceId: existing.id };
    const workspace: LibraryWorkspace = { id: randomUUID(), areaId, title: area.title, ...(area.goal ? { goal: area.goal } : {}), order: 0, createdAt: now() };
    tx.putWorkspace(workspace);
    return { courseId: areaId, workspaceId: workspace.id };
  }
  /** Moves a document and re-points its concepts and citations to the new area; schedules are untouched. */
  /** An update that may move resources between workspaces; their schedules follow once it is saved. */
  private moving<T>(work: (tx: LibraryTx) => T): T {
    const before = new Map(this.store.readLibrary().documents.map(d => [d.id, d.workspaceId]));
    const result = this.store.update(work);
    const moves = this.store.readLibrary().documents.filter(d => before.has(d.id) && before.get(d.id) !== d.workspaceId)
      .map(d => ({ documentId: d.id, from: before.get(d.id), to: d.workspaceId }));
    if (moves.length) this.practice.documentsMoved?.(moves);
    return result;
  }
  private placeIn(tx: LibraryTx, document: LibraryDocument, placement: Placement | undefined) {
    const { courseId: _courseId, workspaceId: _workspaceId, ...rest } = document;
    tx.putDocument({ ...rest, ...placement });
    const areaId = placement?.courseId ?? UNSORTED_AREA_ID;
    for (const learning of this.store.readLearnings({ documentId: document.id })) {
      const { workspaceId: _workspaceId, ...rest } = learning;
      tx.putLearning({ ...rest, courseId: areaId, ...(placement ? { workspaceId: placement.workspaceId } : {}) });
    }
    const concepts = this.store.readConcepts({ documentId: document.id });
    for (const concept of concepts) if (concept.courseId !== areaId) tx.putConcept({ ...concept, courseId: areaId });
    for (const item of this.store.readItems(concepts.map(c => c.id))) {
      if (item.citation.documentId !== document.id || item.citation.courseId === placement?.courseId) continue;
      const { courseId: _citationCourse, ...citation } = item.citation;
      tx.putItem({ ...item, citation: { ...citation, ...(placement ? { courseId: placement.courseId } : {}) } });
    }
  }
  private apply(tx: LibraryTx, proposal: OrganizeProposal, actions: OrganizeAction[]) {
    const undo: Undo = { documents: [], createdAreaIds: [], createdWorkspaceIds: [], mergedWorkspaces: [] };
    const remember = (document: LibraryDocument) => {
      if (undo.documents.some(d => d.id === document.id)) return;
      undo.documents.push({ id: document.id, ...(document.courseId ? { courseId: document.courseId } : {}), ...(document.workspaceId ? { workspaceId: document.workspaceId } : {}) });
    };
    for (const action of actions) {
      if (action.kind === 'create_area') {
        if (this.findCourse(action.areaId, false)) throw new LibraryError(409, 'This area already exists.');
        tx.putCourse({ id: action.areaId, title: action.title, paused: false, createdAt: now(), tint: leastUsedTint(this.store.readLibrary().courses) });
        undo.createdAreaIds.push(action.areaId);
      } else if (action.kind === 'create_workspace') {
        if (this.findWorkspace(action.workspaceId, false)) throw new LibraryError(409, 'This workspace already exists.');
        this.findCourse(action.areaId);
        tx.putWorkspace({ id: action.workspaceId, areaId: action.areaId, title: action.title, ...(action.goal ? { goal: action.goal } : {}), order: this.nextOrder(action.areaId), createdAt: now() });
        undo.createdWorkspaceIds.push(action.workspaceId);
      } else if (action.kind === 'place') {
        if (!proposal.documentIds.includes(action.documentId)) throw new LibraryError(400, 'Only this proposal’s resources can be placed.');
        const document = this.findDocument(action.documentId);
        remember(document);
        this.placeIn(tx, document, this.placement(action.workspaceId, action.areaId));
      } else {
        if (action.fromWorkspaceId === action.intoWorkspaceId) throw new LibraryError(400, 'Choose two different workspaces.');
        const from = this.findWorkspace(action.fromWorkspaceId);
        const into = this.placement(action.intoWorkspaceId);
        for (const document of this.store.readLibrary().documents.filter(d => d.workspaceId === from.id)) { remember(document); this.placeIn(tx, document, into); }
        undo.mergedWorkspaces!.push(from);
        tx.deleteWorkspace(from.id);
      }
    }
    if (!undo.mergedWorkspaces!.length) delete undo.mergedWorkspaces;
    tx.putProposal({ ...proposal, actions, status: 'accepted', decidedAt: now(), undo });
  }
  private withIndexStatus(documents: LibraryDocument[]): LibraryDocument[] {
    const statuses = this.indexStatuses?.();
    return statuses ? documents.map(d => statuses.has(d.id) ? { ...d, indexStatus: statuses.get(d.id) } : d) : documents;
  }
  private findDocument(documentId: string): LibraryDocument;
  private findDocument(documentId: string, required: false): LibraryDocument | undefined;
  private findDocument(documentId: string, required = true) {
    const document = this.store.readLibrary().documents.find(d => d.id === documentId);
    if (!document && required) throw new LibraryError(404, 'Document not found.');
    return document;
  }
  private findMark(markId: string): { mark: LibraryMark; document: LibraryDocument };
  private findMark(markId: string, required: false): { mark: LibraryMark; document: LibraryDocument } | undefined;
  private findMark(markId: string, required = true) {
    for (const document of this.store.readLibrary().documents) {
      const mark = this.store.readMarks(document.id).find(m => m.id === markId);
      if (mark) return { mark, document };
    }
    if (required) throw new LibraryError(404, 'Mark not found.');
    return undefined;
  }
  private findLearning(learningId: string) {
    const learning = this.store.readLearnings({ id: learningId })[0];
    if (!learning) throw new LibraryError(404, 'Learning not found.');
    return learning;
  }
  /** Numbered in the document's workspace, or in the document while it is unsorted. */
  private newLearning(tx: LibraryTx, mark: LibraryMark, document: LibraryDocument, error?: string): Learning {
    const createdAt = now();
    const learning: Learning = {
      id: randomUUID(), markId: mark.id, documentId: document.id, courseId: document.courseId ?? UNSORTED_AREA_ID, ...(document.workspaceId ? { workspaceId: document.workspaceId } : {}),
      number: tx.nextLearningNumber(document.workspaceId ? `workspace:${document.workspaceId}` : `document:${document.id}`),
      title: '', summary: '', points: [], tags: [], fromPage: mark.section.fromPage, toPage: mark.section.toPage, day: localDay(mark.createdAt, mark.timeZone),
      status: error ? 'failed' : 'extracting', ...(error ? { error } : {}), revision: 1, createdAt, updatedAt: createdAt,
    };
    tx.putLearning(learning);
    return learning;
  }
  /** The learning whose pages overlap the range most; the latest on a tie. */
  private coveringLearning(documentId: string, fromPage: number, toPage: number): Learning | undefined {
    const overlap = (l: Learning) => Math.min(l.toPage, toPage) - Math.max(l.fromPage, fromPage) + 1;
    return this.store.readLearnings({ documentId }).filter(l => overlap(l) > 0).sort((a, b) => overlap(b) - overlap(a) || b.createdAt.localeCompare(a.createdAt))[0];
  }
  private resolve(document: LibraryDocument, anchor: MarkAnchor): Position {
    const expected = document.format === 'pdf' ? 'pdf' : document.format === 'epub' ? 'epub' : 'text';
    if (anchor.kind !== expected) throw new LibraryError(400, 'This mark does not match the document.');
    if (anchor.kind === 'epub') {
      if (!this.epub) throw new LibraryError(400, 'This mark does not match the document.');
      return this.epub.resolve(document.id, anchor);
    }
    if (anchor.page > document.pageCount) throw new LibraryError(400, 'This page is outside the document.');
    const text = this.store.readPages(document.id, anchor.page, anchor.page)[0]?.text ?? '';
    return { page: anchor.page, offset: resolveOffset(text, anchor.quote) };
  }

  private schedule(job: Job) {
    const key = `${job.kind}:${job.id}`;
    if (this.stopped || this.scheduled.has(key)) return;
    this.scheduled.add(key);
    this.tail = this.tail.catch(() => undefined).then(async () => {
      if (this.stopped) return;
      try { await (job.kind === 'extract' ? this.extract(job.id) : job.kind === 'generate' ? this.generate(job.id) : job.kind === 'relearn' ? this.relearn(job.id) : this.organize(job.id)); }
      catch (error) { this.fail(job, error); }
      finally { this.scheduled.delete(key); }
    }).catch(() => undefined);
  }
  private fail(job: Job, error: unknown) {
    if (job.kind === 'organize') return;
    const message = error instanceof LibraryError || error instanceof LibraryAIError ? error.message : safeLearningFailure(error);
    this.store.update(tx => {
      if (job.kind === 'extract') {
        const document = this.findDocument(job.id, false);
        if (document?.status === 'extracting') tx.putDocument({ ...document, status: 'failed', error: message });
      } else if (job.kind === 'relearn') {
        const learning = this.store.readLearnings({ id: job.id })[0];
        if (learning?.status === 'extracting') tx.putLearning({ ...learning, status: 'failed', error: message, updatedAt: now() });
      } else {
        const mark = this.findMark(job.id, false)?.mark;
        if (mark && (mark.recall === 'pending' || mark.recall === 'generating')) tx.putMark({ ...mark, recall: 'failed', error: message });
        const learning = mark && this.store.readLearnings({ documentId: mark.documentId, markId: mark.id })[0];
        if (learning?.status === 'extracting') tx.putLearning({ ...learning, status: 'failed', error: message, updatedAt: now() });
      }
    });
  }
  private progress(documentId: string, change: Partial<LibraryDocument>) {
    return this.store.update(tx => {
      const document = this.findDocument(documentId, false);
      if (document?.status !== 'extracting') return false;
      tx.putDocument({ ...document, ...change }); return true;
    });
  }
  private async pages(document: LibraryDocument): Promise<Page[]> {
    const file = this.store.readFile(document.fileSha256);
    if (!file) throw new LibraryError(409, 'The original file is unavailable.');
    if (document.format === 'epub') {
      if (!this.epub) throw new LibraryError(422, 'EPUB extraction is not yet supported.');
      return this.epub.pages(document.id, file.data);
    }
    if (document.format !== 'pdf') return textPages(new TextDecoder().decode(file.data));
    const pages = await this.extractor.pdfPages(new Uint8Array(file.data), (done, total) => { if (!this.stopped) this.progress(document.id, { extractedPages: done, pageCount: total }); });
    return pages.map(({ page, text }) => ({ page, text }));
  }
  private async extract(documentId: string) {
    const document = this.findDocument(documentId, false);
    if (document?.status !== 'extracting') return;
    const pages = await this.pages(document);
    if (this.stopped) return;
    this.store.update(tx => {
      const current = this.findDocument(documentId, false);
      if (current?.status !== 'extracting') return;
      tx.putPages(documentId, pages);
      const { error: _error, ...rest } = current;
      tx.putDocument({ ...rest, status: 'ready', pageCount: pages.length, extractedPages: pages.length });
    });
    this.onExtracted?.(documentId);
    if (!this.findDocument(documentId, false)?.workspaceId) this.schedule({ kind: 'organize', id: documentId });
  }
  private claim(markId: string) {
    return this.store.update(tx => {
      const found = this.findMark(markId, false);
      if (!found || (found.mark.recall !== 'pending' && found.mark.recall !== 'generating')) return undefined;
      const mark: LibraryMark = { ...found.mark, recall: 'generating' };
      const existing = this.store.readLearnings({ documentId: mark.documentId, markId: mark.id })[0];
      if (existing) { const { error: _error, ...rest } = existing; tx.putLearning({ ...rest, status: 'extracting', updatedAt: now() }); mark.learningId = existing.id; }
      else mark.learningId = this.newLearning(tx, mark, found.document).id;
      tx.putMark(mark); return { mark, document: found.document };
    });
  }
  private async generate(markId: string) {
    const claimed = this.claim(markId);
    if (!claimed) return;
    const { mark, document } = claimed;
    if (!this.ai) throw new LibraryError(503, 'The main tutor is not connected. Connect it and retry.');
    const course = document.courseId ? this.findCourse(document.courseId) : undefined;
    const section = this.markSection(mark);
    if (!section.length) throw new LibraryError(422, NO_TEXT);
    const concepts = this.store.readConcepts(course ? { courseId: course.id } : { documentId: document.id });
    const existingConcepts = concepts.map(c => ({ id: c.id, title: c.title }));
    const typeRegistry = [...new Map(concepts.flatMap(c => c.typeKey ? [[c.typeKey, c.typeName ?? c.typeKey] as const] : []))].map(([typeKey, name]) => ({ typeKey, name }));
    const conceptsFor = (chunk: Page[]) => Math.min(MAX_CONCEPTS, Math.max(1, Math.round(chunk.reduce((size, p) => size + p.text.length, 0) / CHARS_PER_CONCEPT)));
    const results = await this.extractLearning(document, section, conceptsFor, existingConcepts, typeRegistry);
    if (this.stopped || !this.findMark(markId, false)) return;
    const placed = this.findDocument(document.id, false);
    if (!placed) return;
    const area = placed.courseId ? this.findCourse(placed.courseId, false) : undefined;
    const known = new Set(area?.id === course?.id ? existingConcepts.map(c => c.id) : []);
    const located: { item: GeneratedItem; page: number }[] = [];
    for (const raw of results.flatMap(r => r.items)) {
      const page = raw.sourceQuote.trim() && raw.phrasings.some(p => p.trim()) ? locateQuote(raw.sourceQuote, section) : null;
      if (page === null) continue;
      const { existingConceptId, ...rest } = raw;
      located.push({ item: existingConceptId && known.has(existingConceptId) ? raw : rest, page });
    }
    const kept = new Set(capConcepts(located.map(l => l.item)));
    const accepted = located.filter(l => kept.has(l.item));
    const citations: Citation[] = accepted.map(({ page }) => ({ label: `${placed.title} · p. ${page}`, ...(area ? { courseId: area.id } : {}), documentId: document.id, page, source: 'book' }));
    const learningId = mark.learningId!;
    const pageChunks = this.pageChunks(markId);
    const chunkIds = accepted.map(({ page }) => pageChunks.filter(c => c.fromPage <= page && c.toPage >= page).map(c => c.id));
    await this.practice.addGeneratedItems(markId, area?.id ?? UNSORTED_AREA_ID, document.id, accepted.map(a => a.item), citations, { learningId, chunkIds });
    const ready = this.store.update(tx => {
      const current = this.findMark(markId, false)?.mark;
      if (current?.recall === 'generating') { const { error: _error, ...rest } = current; tx.putMark({ ...rest, recall: 'ready' }); }
      return current ? this.saveExtracted(tx, learningId, mergeLearnings(results.map(r => r.learning)), false) : undefined;
    });
    if (ready) await this.learningReady(ready);
  }
  /** A reread updates the learning from its own section and the learner's current annotations, without new items. */
  private async relearn(learningId: string) {
    const learning = this.store.readLearnings({ id: learningId })[0];
    if (learning?.status !== 'extracting') return;
    if (!this.ai) throw new LibraryError(503, 'The main tutor is not connected. Connect it and retry.');
    const document = this.findDocument(learning.documentId);
    const mark = this.findMark(learning.markId, false)?.mark;
    const section = mark ? this.markSection(mark) : this.store.readPages(document.id, learning.fromPage, learning.toPage).filter(p => p.text.trim());
    if (!section.length) throw new LibraryError(422, NO_TEXT);
    const results = await this.extractLearning(document, section, () => 0, [], []);
    if (this.stopped) return;
    const ready = this.store.update(tx => this.saveExtracted(tx, learningId, mergeLearnings(results.map(r => r.learning)), true));
    if (ready) await this.learningReady(ready);
  }
  private markSection(mark: LibraryMark): Page[] {
    const marks = ordered(this.store.readMarks(mark.documentId));
    const earlier = marks.slice(0, marks.findIndex(m => m.id === mark.id));
    const end = positionOf(mark), start = sectionStart(earlier, end);
    return slicePages(this.store.readPages(mark.documentId, start.page, end.page), start, end).filter(p => p.text.trim());
  }
  private async extractLearning(document: LibraryDocument, section: Page[], maxConcepts: (chunk: Page[]) => number, existingConcepts: { id: string; title: string }[], typeRegistry: { typeKey: string; name: string }[]) {
    const course = document.courseId ? this.findCourse(document.courseId, false) : undefined;
    const workspace = document.workspaceId ? this.findWorkspace(document.workspaceId, false) : undefined;
    const inSection = this.inSection(document.id, section);
    const annotations = this.store.readAnnotations(document.id).filter(a => !unsentAnnotations.has(a.kind) && (a.quote?.trim() || a.text?.trim()) && inSection(a.page, a.quote))
      .map(a => ({ page: a.page, kind: a.kind, ...(a.quote?.trim() ? { quote: a.quote.trim() } : {}), ...(a.text?.trim() ? { text: a.text.trim() } : {}) }));
    const asked = await Promise.resolve().then(() => this.passageThreads?.(document.id, section[0].page, section.at(-1)!.page) ?? [])
      .catch(error => { console.warn('Reading threads for a mark failed.', error instanceof Error ? error.message : error); return []; });
    const threads = asked
      .filter(t => t.question.trim() && inSection(t.page, t.quote))
      .map(t => ({ page: t.page, quote: t.quote, question: clip(t.question, MAX_THREAD_QUESTION), ...(t.answer?.trim() ? { answer: clip(t.answer, MAX_THREAD_ANSWER) } : {}) }));
    const learningMode = this.learningMode?.(document.workspaceId);
    return Promise.all(chunkPages(section).map(chunk => {
      const onChunk = <T extends { page: number }>(signal: T) => signal.page >= chunk[0].page && signal.page <= chunk.at(-1)!.page;
      const input: LearningRequest = {
        ...(course?.goal ? { courseGoal: course.goal } : {}), ...(workspace?.goal ? { workspaceGoal: workspace.goal } : {}), ...(learningMode ? { learningMode } : {}), pages: chunk,
        annotations: annotations.filter(onChunk), threads: threads.filter(onChunk), existingTags: this.tags().map(t => t.tag), existingConcepts, typeRegistry, maxConcepts: maxConcepts(chunk),
      };
      return this.ai!.extractLearning(input);
    }));
  }
  /** A signal on a page the section only partly covers counts when its quote lies in the covered part; one without a quote counts by page. */
  private inSection(documentId: string, section: Page[]) {
    const full = new Map(this.store.readPages(documentId, section[0].page, section.at(-1)!.page).map(p => [p.page, p.text.length]));
    const covered = new Map(section.map(p => [p.page, p]));
    return (page: number, quote?: string) => {
      const part = covered.get(page);
      if (!part) return false;
      return !quote?.trim() || part.text.length >= (full.get(page) ?? 0) || quoteInText(quote, part.text);
    };
  }
  private saveExtracted(tx: LibraryTx, learningId: string, extracted: ExtractedLearning | null, revise: boolean): Learning | undefined {
    const current = this.store.readLearnings({ id: learningId })[0];
    if (current?.status !== 'extracting') return undefined;
    const { error: _error, ...rest } = current;
    if (!extracted) { this.dropEmpty(tx, current, revise); return undefined; }
    const previous = new Map(current.points.map(p => [quoteKey(p.quote), p.id]));
    const points: LearningPoint[] = extracted.points.map(p => ({ id: previous.get(quoteKey(p.quote)) ?? randomUUID(), text: p.text, quote: p.quote, page: p.page }));
    const ready: Learning = { ...rest, title: extracted.title, summary: extracted.summary, points, tags: revise ? current.tags : extracted.tags, status: 'ready', revision: revise ? current.revision + 1 : current.revision, updatedAt: now() };
    tx.putLearning(ready);
    return ready;
  }
  /** Pages holding only contents or front matter make no learning; a reread of them leaves the learning as it was. */
  private dropEmpty(tx: LibraryTx, learning: Learning, revise: boolean) {
    const { error: _error, ...rest } = learning;
    if (revise) { tx.putLearning({ ...rest, status: 'ready' }); return; }
    tx.deleteLearning(learning.id);
    const mark = this.findMark(learning.markId, false)?.mark;
    if (mark?.learningId === learning.id) { const { learningId: _learningId, ...unlinked } = mark; tx.putMark(unlinked); }
  }
  private async learningReady(learning: Learning) {
    try { await this.onLearningReady?.(learning); }
    catch (error) { console.warn('Learning follow-up failed.', error instanceof Error ? error.message : error); }
  }
  private pageChunks(markId: string) {
    try { return (this.markChunks?.(markId) ?? []).filter(c => c.kind === 'page'); }
    catch { return []; }
  }
  private async organize(documentId: string) {
    const document = this.findDocument(documentId, false);
    if (!this.ai || document?.status !== 'ready' || document.workspaceId) return;
    const open = new Set(this.store.readProposals().filter(p => p.status === 'proposed').flatMap(p => p.documentIds));
    if (open.has(documentId)) return;
    const { courses, documents } = this.store.readLibrary();
    const workspaces = this.store.readWorkspaces();
    const firstPage = (id: string) => this.store.readPages(id, 1, 1)[0]?.text.slice(0, 600) ?? '';
    const input: OrganizeInput = {
      resource: { id: document.id, title: document.title, filename: document.filename, text: this.store.readPages(documentId, 1, ORGANIZE_PAGES).map(p => p.text).join('\n\n').slice(0, ORGANIZE_CHARS) },
      unsorted: documents.filter(d => d.id !== documentId && !d.workspaceId && d.status === 'ready' && !open.has(d.id)).slice(0, ORGANIZE_UNSORTED)
        .map(d => ({ id: d.id, title: d.title, filename: d.filename, excerpt: firstPage(d.id) })),
      areas: courses.map(area => ({ id: area.id, title: area.title, ...(area.goal ? { goal: area.goal } : {}),
        workspaces: workspaces.filter(w => w.areaId === area.id).map(w => ({ id: w.id, title: w.title, ...(w.goal ? { goal: w.goal } : {}), resources: documents.filter(d => d.workspaceId === w.id).map(d => d.title) })) })),
    };
    const suggestion = await this.ai.organize(input);
    if (!suggestion || this.stopped) return;
    const proposal = this.store.update(tx => {
      const proposals = this.store.readProposals();
      const busy = new Set(proposals.filter(p => p.status === 'proposed').flatMap(p => p.documentIds));
      const documentIds = [...new Set(suggestion.documentIds)].filter(id => { const d = this.findDocument(id, false); return d && !d.workspaceId && !busy.has(id); });
      if (!documentIds.includes(documentId)) return null;
      if (proposals.some(p => (p.status === 'dismissed' || p.status === 'undone') && setKey(p.documentIds) === setKey(documentIds))) return null;
      const actions = this.actionsFor(documentIds, suggestion.target);
      if (!actions) return null;
      const created: OrganizeProposal = { id: randomUUID(), createdAt: now(), documentIds, actions, reason: suggestion.reason.slice(0, 1000), status: 'proposed' };
      tx.putProposal(created); return created;
    });
    if (proposal) await this.announce?.(proposal);
  }
  private actionsFor(documentIds: string[], target: OrganizeSuggestion['target']): OrganizeAction[] | null {
    const place = (areaId: string, workspaceId: string) => documentIds.map((documentId): OrganizeAction => ({ kind: 'place', documentId, areaId, workspaceId }));
    if ('workspaceId' in target) {
      const workspace = this.findWorkspace(target.workspaceId, false);
      return workspace ? place(workspace.areaId, workspace.id) : null;
    }
    const workspaceId = randomUUID();
    const workspace = (areaId: string): OrganizeAction => ({ kind: 'create_workspace', workspaceId, areaId, title: target.workspace.title, ...(target.workspace.goal ? { goal: target.workspace.goal } : {}) });
    if ('areaId' in target) return this.findCourse(target.areaId, false) ? [workspace(target.areaId), ...place(target.areaId, workspaceId)] : null;
    const areaId = randomUUID();
    return [{ kind: 'create_area', areaId, title: target.area.title }, workspace(areaId), ...place(areaId, workspaceId)];
  }
}
