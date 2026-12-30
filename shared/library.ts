import type { IndexStatus } from './search.js';

export type DocumentFormat = 'pdf' | 'epub' | 'md' | 'txt';
export type DocumentStatus = 'extracting' | 'ready' | 'failed';

export const COURSE_TINTS = ['sky', 'iris', 'plum', 'sand', 'moss', 'stone'] as const;
export type CourseTint = typeof COURSE_TINTS[number];

export interface LibraryCourse {
  id: string; title: string; goal?: string; curriculumId?: string; paused: boolean; createdAt: string;
  /** Absent on courses created before tints; courseTint() derives one from the id. */
  tint?: CourseTint;
}

export function courseTint(course: { id: string; tint?: CourseTint }): CourseTint {
  if (course.tint) return course.tint;
  let hash = 2166136261;
  for (const char of course.id) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return COURSE_TINTS[(hash >>> 0) % COURSE_TINTS.length];
}

export function leastUsedTint(courses: { id: string; tint?: CourseTint }[]): CourseTint {
  const uses = new Map(COURSE_TINTS.map(tint => [tint, 0]));
  for (const course of courses) { const tint = courseTint(course); uses.set(tint, uses.get(tint)! + 1); }
  return COURSE_TINTS.reduce((best, tint) => uses.get(tint)! < uses.get(best)! ? tint : best);
}

/** UI name: "learning area". A course is an area; its workspaces hold resources. */
export type LearningArea = LibraryCourse;

/** A skill or book inside an area. */
export interface LibraryWorkspace {
  id: string; areaId: string; title: string; goal?: string; order: number; createdAt: string;
}

/** Concepts from unsorted resources carry this as their courseId until the resource is placed. */
export const UNSORTED_AREA_ID = 'unsorted';

export type OrganizeAction =
  | { kind: 'place'; documentId: string; areaId: string; workspaceId: string }
  | { kind: 'create_area'; areaId: string; title: string }
  | { kind: 'create_workspace'; workspaceId: string; areaId: string; title: string; goal?: string }
  | { kind: 'merge_workspaces'; fromWorkspaceId: string; intoWorkspaceId: string };

/** The agent's proposed reorganisation. Nothing changes until the learner accepts; accepted proposals can be undone. */
export interface OrganizeProposal {
  id: string; createdAt: string;
  /** Resources this proposal is about; a dismissed proposal is not re-proposed for the same set. */
  documentIds: string[];
  /** Ordered and applied in one transaction. Ids in create_* actions are pre-assigned so later actions can reference them. */
  actions: OrganizeAction[];
  /** One plain sentence shown on the card, e.g. "These three books all cover probability." */
  reason: string;
  status: 'proposed' | 'accepted' | 'dismissed' | 'undone';
  decidedAt?: string;
  /** Captured on accept: each moved document's previous placement and the ids created, so undo restores them exactly. */
  undo?: { documents: { id: string; courseId?: string; workspaceId?: string }[]; createdAreaIds: string[]; createdWorkspaceIds: string[]; mergedWorkspaces?: LibraryWorkspace[] };
}

export type AnnotationKind = 'highlight' | 'ink' | 'freetext' | 'stamp' | 'comment' | 'bookmark' | 'marker' | 'other';

/** Bookmarks and "I got here" markers are free-text annotations whose author (/T) is one of these. */
export const ANNOTATION_TAGS = { bookmark: 'Bookmark', marker: 'I got here' } as const;

/** Read back from the saved PDF (or, for EPUB/MD/TXT, stored by Imprint). The PDF file itself is the source of truth for PDFs. */
export interface DocumentAnnotation {
  id: string; documentId: string; revision: number; page: number; kind: AnnotationKind;
  /** The highlighted or nearby text, when the annotation covers text. */
  quote?: string;
  /** The learner's own words (comment, free text, bookmark name). */
  text?: string;
  rect?: [number, number, number, number];
  /** For EPUBs: where the annotation sits, as a CFI (range for highlights and notes). */
  cfi?: string;
  /** For Markdown and text: visible characters before the annotation on its page, as the reader renders it (shared/epub.ts visibleLength). */
  offset?: number;
  createdAt: string; updatedAt: string;
}

/** Every save of an annotated PDF is a new revision; revision 0 is the original upload and is never removed. */
export interface DocumentRevision { documentId: string; revision: number; fileSha256: string; createdAt: string; bytes: number; }

export interface ReadingPosition { page?: number; cfi?: string; zoom?: number; updatedAt: string; }

export interface LibraryDocument {
  /** courseId (the area) and workspaceId are both absent while the resource is unsorted. */
  id: string; courseId?: string; workspaceId?: string; title: string; filename: string; format: DocumentFormat;
  fileSha256: string; pageCount: number; status: DocumentStatus; extractedPages: number;
  error?: string; position?: ReadingPosition; createdAt: string;
  /** Present once the document has been queued for search indexing. */
  indexStatus?: IndexStatus;
  /** The web page this was saved from. */
  sourceUrl?: string;
  /** PDFs only: how many pages are pictures without text, and how many of those Imprint has read. */
  scan?: { pages: number; read: number; error?: string };
}

/** One line read from a scanned page. Its top left corner and size are fractions of the page; angle is its tilt in radians. */
export interface ScannedLine { text: string; x: number; y: number; width: number; height: number; angle: number }
export interface ScannedPage { page: number; lines: ScannedLine[] }

export interface QuoteAnchor { exact: string; prefix: string; suffix: string; }

export type MarkAnchor =
  | { kind: 'pdf'; page: number; pageLabel?: string; quote?: QuoteAnchor; pdfFingerprint?: string }
  | { kind: 'epub'; cfi: string; sectionIndex: number; fraction: number; quote?: QuoteAnchor }
  | { kind: 'text'; page: number; quote?: QuoteAnchor };

export interface LibraryMark {
  id: string; documentId: string; createdAt: string; timeZone: string;
  anchor: MarkAnchor;
  /** Server-resolved: section runs from just after the furthest earlier mark before this one. */
  section: { fromPage: number; toPage: number; offset: number };
  kind: 'new' | 'reread';
  recall: 'pending' | 'generating' | 'ready' | 'failed' | 'skipped' | 'none';
  error?: string;
  /** The learning this mark created, or for a reread the learning it updated (shared/learnings.ts). */
  learningId?: string;
}

export interface LibraryView {
  courses: (LibraryCourse & { tint: CourseTint; documentCount: number; dueCount: number })[];
  workspaces: (LibraryWorkspace & { documentCount: number; dueCount: number })[];
  documents: LibraryDocument[];
  proposals: OrganizeProposal[];
}

/** API contract (all under /api/library, JSON unless noted; client ids are UUIDs)
 * GET    /                                   → LibraryView
 * POST   /courses {id,title,goal?}           → LibraryCourse (201)
 * PATCH  /courses/:id {title?,goal?,paused?} → LibraryCourse
 * DELETE /courses/:id?keepItems=true|false   → { ok: true }
 * POST   /workspaces {id,areaId,title,goal?} → LibraryWorkspace (201)
 * PATCH  /workspaces/:id {title?,goal?,order?} → LibraryWorkspace
 * DELETE /workspaces/:id                     → { ok: true }   (its documents become unsorted; nothing else is deleted)
 * POST   /documents                          raw body as below, no place: unsorted → LibraryDocument (202); the agent proposes a place once ready
 * POST   /workspaces/:id/documents           raw body as below → LibraryDocument (202)
 * PATCH  /documents/:id/place {courseId,workspaceId} | {} → LibraryDocument   (the learner moving it by hand; {} = unsorted)
 * POST   /proposals/:id/accept               → LibraryView
 * POST   /proposals/:id/change {actions}     → LibraryView   (learner-edited actions, then accepted)
 * POST   /proposals/:id/dismiss              → OrganizeProposal
 * POST   /proposals/:id/undo                 → LibraryView   (only the latest accepted proposal touching those documents)
 * POST   /courses/:id/documents              raw body (application/pdf | application/epub+zip | text/markdown | text/plain),
 *                                            query: id, title, filename → LibraryDocument (202, status extracting)
 * GET    /documents/:id                      → LibraryDocument & { marks: LibraryMark[] }
 * PATCH  /documents/:id {title}              → LibraryDocument   (rename; 1–300 characters)
 * GET    /documents/:id/file                 → original bytes (private, no-store, attachment)
 * PUT    /documents/:id/position             ReadingPosition → { ok: true }
 * DELETE /documents/:id?keepItems=true|false → { ok: true }
 * POST   /documents/:id/retry                → LibraryDocument (202)
 * POST   /documents/:id/marks {id, anchor, timeZone} → LibraryMark (202; starts recall generation unless kind=reread)
 * PUT    /documents/:id/file?revision=N      raw application/pdf (the annotated save, based on revision N) → { revision: DocumentRevision; annotations: DocumentAnnotation[] }
 *                                            409 if N is not the latest revision. GET /documents/:id/file serves the latest revision.
 * GET    /documents/:id/revisions            → DocumentRevision[]
 * GET    /documents/:id/revisions/:n/file    → that revision's bytes (revision 0 = original)
 * GET    /documents/:id/annotations          → DocumentAnnotation[] (latest revision; empty until the first save)
 * DELETE /marks/:id                          → { ok: true }   (undo: latest mark only)
 * POST   /marks/:id/skip                     → LibraryMark    ("Later": items due next day)
 * POST   /marks/:id/retry                    → LibraryMark (202)
 */
