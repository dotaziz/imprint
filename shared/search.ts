/** A thread chunk is one Ask about this exchange: its quote and the exchange, clipped. */
export type ChunkKind = 'page' | 'annotation' | 'learning' | 'point' | 'thread';
export type IndexStatus = 'pending' | 'indexing' | 'ready' | 'failed';

/** A searchable passage. Page chunks cover only what the learner marked as read, section by section; other kinds are added as annotations, threads and learnings appear. */
export interface DocumentChunk {
  id: string; documentId: string; courseId?: string; workspaceId?: string;
  kind: ChunkKind; ordinal: number; fromPage: number; toPage: number; text: string;
  /** For annotation chunks: the annotation they came from. For learning/point chunks: the learning. For thread chunks: the passage thread. */
  annotationId?: string; learningId?: string; threadId?: string;
  /** For page chunks: the reading section (keyed by its "I got here" mark) they were cut from. */
  sectionId?: string;
  createdAt: string;
}

export interface DocumentIndexState {
  documentId: string; status: IndexStatus; chunks: number; embedded: number;
  model: string; dimensions: number; error?: string; updatedAt: string;
}

export interface SearchFilter {
  courseId?: string; workspaceId?: string; documentId?: string;
  /** Chunks linked to this mark's section (marks become learnings in step 3). */
  markId?: string; learningId?: string;
  /** Chunks linked to learnings carrying this topic tag. */
  tag?: string;
  /** Local days, inclusive: chunks linked to marks made in this range. */
  fromDay?: string; toDay?: string;
  kinds?: ChunkKind[];
}

export interface SearchHit {
  chunkId: string; documentId: string; documentTitle: string; kind: ChunkKind;
  fromPage: number; toPage: number; text: string; score: number;
  courseId?: string; workspaceId?: string; markIds: string[]; learningId?: string; threadId?: string;
  /** The reading section the passage lies in, "Section N" counting the resource's sections in reading order. */
  section?: string;
  /** Over HTTP, a learning or key point not yet asked about or due again comes without its text. */
  withheld?: boolean;
  /** Reached over one of the learner's confirmed links, from this learning among the direct hits; listed after them. */
  via?: { learningId: string; note?: string };
}

/** API contract (under /api/search; JSON)
 * GET  /?q=&courseId=&workspaceId=&documentId=&markId=&learningId=&fromDay=&toDay=&kinds=a,b&limit=10&timeZone=&links=true&mode=hybrid|vector|text
 *                                   → { hits: SearchHit[] }   (limit ≤ 50; q required, 1–2000 chars; mode defaults to hybrid, answered by the retrieval service
 *                                     when it runs, else by the in-process index (hybrid there is meaning search); links: also one passage from each learning linked to a hit, after the hits)
 * POST /ask {question, courseId?, workspaceId?, documentId?, timeZone?}
 *                                   → { question, strategy, answers, answer, citations }   (up to 5 planned searches, 10 passages each; cites [passage:chunkId])
 * GET  /documents/:id               → DocumentIndexState
 * POST /documents/:id/reindex       → DocumentIndexState (202)
 * GET  /marks/:id/chunks            → DocumentChunk[]   (the chunks a mark's section covers, in order)
 * Only marked sections are chunked and embedded: a resource with no "I got here" mark has no page chunks.
 */
