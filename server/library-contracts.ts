import type { DocumentAnnotation, DocumentRevision, LibraryCourse, LibraryDocument, LibraryMark, LibraryWorkspace, OrganizeProposal, ScannedPage } from '../shared/library.js';
import type { Learning } from '../shared/learnings.js';
import type { BlockResult, BlockSpec } from '../shared/blocks.js';
import type { ErrorMark, TranscriptSegment } from '../shared/answers.js';
import type { LearningMode } from '../shared/preferences.js';
import type { FreeRecall, Grade, ItemForm, PracticeAttempt, PracticeConcept, PracticeItem, SessionPlan, WeeklyEntry } from '../shared/practice.js';

/** Implemented by `StateStore.library` (server/state.ts). All writes are transactional; snapshots may be saved inside `update`. */
export interface LibraryStore {
  readLibrary(): { courses: LibraryCourse[]; documents: LibraryDocument[] };
  readWorkspaces(): LibraryWorkspace[];
  readProposals(): OrganizeProposal[];
  readMarks(documentId: string): LibraryMark[];
  readPages(documentId: string, fromPage: number, toPage: number): { page: number; text: string }[];
  /** Pages with fewer than `characters` characters of text, in order. */
  readThinPages(documentId: string, characters: number): number[];
  /** Pages whose text was read from a picture, in the order they were read. */
  readScan(documentId: string): ScannedPage[];
  readFile(sha256: string): { data: Buffer; mimeType: string } | null;
  /** Saved revisions (1 and up), oldest first. Revision 0 is the document's original file. */
  readRevisions(documentId: string): DocumentRevision[];
  readRevisionFile(documentId: string, revision: number): Buffer | null;
  readAnnotations(documentId: string): DocumentAnnotation[];
  /** Oldest first. */
  readLearnings(filter?: { id?: string; documentId?: string; workspaceId?: string; courseId?: string; markId?: string }): Learning[];
  readConcepts(filter?: { ids?: string[]; courseId?: string; dueOnOrBefore?: string; status?: PracticeConcept['status']; markId?: string; documentId?: string }): PracticeConcept[];
  readItems(conceptIds: string[]): PracticeItem[];
  readItemsById(ids: string[]): PracticeItem[];
  readAttempts(filter: { ids?: string[]; conceptId?: string; itemId?: string; sinceDay?: string }): PracticeAttempt[];
  readSession(id: string): SessionPlan | null;
  readFreeRecall(id: string): FreeRecall | null;
  readFreeRecalls(filter: { courseId?: string; status?: FreeRecall['status'] }): FreeRecall[];
  readSnapshot(id: string): { data: Buffer; mimeType: string } | null;
  readWeekly(courseId: string, weekOf: string): WeeklyEntry | null;
  update<T>(work: (tx: LibraryTx) => T): T;
}

export interface LibraryTx {
  putCourse(course: LibraryCourse): void;
  /** Also deletes the course's workspaces and documents. */
  deleteCourse(id: string): void;
  putWorkspace(workspace: LibraryWorkspace): void;
  /** Throws while documents are still in the workspace. */
  deleteWorkspace(id: string): void;
  putProposal(proposal: OrganizeProposal): void;
  putDocument(document: LibraryDocument): void;
  deleteDocument(id: string): void;
  putFile(data: Buffer, mimeType: string): string;
  putPages(documentId: string, pages: { page: number; text: string }[]): void;
  putScan(documentId: string, page: ScannedPage): void;
  /** Stores the bytes as the next revision, as a suffix of an earlier revision when they extend one. */
  putRevision(documentId: string, data: Buffer, createdAt: string): DocumentRevision;
  /** Replaces the document's annotations. */
  putAnnotations(documentId: string, annotations: DocumentAnnotation[]): void;
  putMark(mark: LibraryMark): void;
  deleteMark(id: string): void;
  putLearning(learning: Learning): void;
  deleteLearning(id: string): void;
  /** The next learning number in a scope (a workspace, or an unsorted document), starting at 1; never reused, even after a delete. */
  nextLearningNumber(scope: string): number;
  putConcept(concept: PracticeConcept): void;
  putItem(item: PracticeItem): void;
  /** Append-only: inserting an existing id with a different requestHash must throw. Updates only change status/grading fields. */
  putAttempt(attempt: PracticeAttempt): void;
  putSession(session: SessionPlan): void;
  putFreeRecall(recall: FreeRecall): void;
  putWeekly(entry: WeeklyEntry): void;
  saveSnapshot(dataUrl: string): string;
}

/** Implemented by server/pdf-pages.ts. Bounded workers, batches of 50 pages, no page cap. */
export interface PageExtractor {
  pdfPages(bytes: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<{ page: number; label?: string; text: string }[]>;
}

export interface GeneratedItem {
  /** importance: 3 is the most important. */
  conceptTitle: string; existingConceptId?: string; typeKey?: string; typeName?: string; importance: 1 | 2 | 3; association: boolean;
  form: ItemForm; phrasings: string[]; reference: string; sourceQuote: string; selfContained: true;
  block?: BlockSpec;
  /** A question or exercise the book itself sets for the reader. */
  bookExercise?: true;
}
export interface ExtractedLearning { title: string; summary: string; points: { text: string; quote: string; page: number }[]; tags: string[] }
export interface LearningInput {
  courseGoal?: string; workspaceGoal?: string; pages: { page: number; text: string }[];
  /** The workspace's learning mode; unset is memorise. */
  learningMode?: LearningMode;
  annotations: { page: number; kind: string; quote?: string; text?: string }[];
  /** Topic tags already in use, to reuse when one fits. */
  existingTags: string[];
  existingConcepts: { id: string; title: string }[]; typeRegistry: { typeKey: string; name: string }[]; maxConcepts: number;
  /** Ask-about-this threads in the marked range: learner signals, never a source. */
  threads?: { page: number; quote: string; question: string; answer?: string }[];
}
/** An idea of the week with one key point and the quote it rests on. */
export interface WeeklyIdea { title: string; point: string; quote: string }
export interface LinkIdea { title: string; sourceText: string }
export type GroundingStatus = 'supported' | 'insufficient_source' | 'conflicting_sources';
export interface GradeResult {
  evidence: 'readable' | 'unreadable' | 'irrelevant'; grade: Grade | null; missing: string[]; oneFix: string;
  bloomLevel: string; nextLevel: string; restudyQuote: string;
  /** With grade 'partial': whether a core piece is missing (Again) or only a detail (Hard). */
  coreMissing?: boolean;
  /** Where each error is: a box on a photo or a moment in a recording. */
  errors?: ErrorMark[];
  /** With grade 'right': one sentence from the passages on why the answer is right. */
  why?: string;
  /** Whether the learner's sources settle the question; anything but supported holds the grade back. */
  groundingStatus?: GroundingStatus;
}
/** A spoken answer as the grader sees it: the local transcript with its timings, never the audio. */
export interface SpokenAnswer { durationSeconds: number; segments: TranscriptSegment[] }

export interface OrganizeInput {
  resource: { id: string; title: string; filename: string; text: string };
  unsorted: { id: string; title: string; filename: string; excerpt: string }[];
  areas: { id: string; title: string; goal?: string; workspaces: { id: string; title: string; goal?: string; resources: string[] }[] }[];
}
export interface OrganizeSuggestion {
  /** The new resource first, then any unsorted resources that belong with it. */
  documentIds: string[];
  target: { workspaceId: string } | { areaId: string; workspace: { title: string; goal?: string } } | { area: { title: string }; workspace: { title: string; goal?: string } };
  reason: string;
}

/** Implemented by server/library-ai.ts using server/structured-call.ts over learning.provider. */
export interface LibraryAI {
  generateItems(input: { courseGoal?: string; workspaceGoal?: string; learningMode?: LearningMode; sectionText: string; pageImages?: string[]; existingConcepts: { id: string; title: string }[]; typeRegistry: { typeKey: string; name: string }[]; maxConcepts: number; complaint?: string; previousPrompt?: string }): Promise<GeneratedItem[]>;
  /** One call: what was learned in a section (null when it holds only front matter and the like) and its practice items. Points and items are quote-checked against the pages. */
  extractLearning(input: LearningInput): Promise<{ learning: ExtractedLearning | null; items: GeneratedItem[] }>;
  /** A relate or compare item spanning two linked ideas, quoted from one of them; null when no grounded item fits. */
  generateLinkItem(input: { courseGoal?: string; workspaceGoal?: string; ideas: [LinkIdea, LinkIdea]; note?: string }): Promise<{ item: GeneratedItem; quotedIdea: 0 | 1 } | null>;
  /** sources: passages from the learner's own materials (the item's chunks and a search on the answer), to grade against instead of model memory. */
  gradeBatch(input: { items: { attemptId: string; prompt: string; reference: string; sourceQuote: string; sources?: { text: string; fromPage: number; toPage: number; documentTitle?: string }[];
    /** The reference is Imprint's own worked solution, not the source's; checked once independent solvers agreed with it. */
    tutorWorking?: { checked: boolean }; answerText?: string; images?: string[]; spoken?: SpokenAnswer[]; argument?: string;
    block?: { spec: BlockSpec; result?: BlockResult } }[] }): Promise<Record<string, GradeResult>>;
  compareFreeRecall(input: { sectionText: string; answerText?: string; images?: string[] }): Promise<{ remembered: string[]; forgotten: string[] }>;
  weeklyQuestion(input: { concepts: string[]; ideas?: WeeklyIdea[]; courseGoal?: string; workspaceGoal?: string }): Promise<string>;
  commentParagraph(input: { question: string; answer: string; sourceText: string; images?: string[] }): Promise<string>;
  reviewSummarySheet(input: { concepts: string[]; ideas?: WeeklyIdea[]; text?: string; images?: string[] }): Promise<string[]>;
  /** null when the resource fits nowhere clearly. */
  organize(input: OrganizeInput): Promise<OrganizeSuggestion | null>;
}

/** Deterministic: the quote must match the section after normalizeForMatch (server/pdf-pages.ts). Returns the page it starts on, or null. */
export type QuoteLocator = (quote: string, pages: { page: number; text: string }[]) => number | null;
