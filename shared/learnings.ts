/** One key point of a learning, grounded in a verbatim quote from its section. */
export interface LearningPoint { id: string; text: string; quote: string; page: number; }

/** What was learned between two "I got here" marks. One per mark; rereading a covered range updates the existing learning (revision + 1). */
export interface Learning {
  id: string; markId: string; documentId: string; courseId: string; workspaceId?: string;
  /** Per workspace (or per unsorted document), starting at 1, never reused. */
  number: number;
  title: string; summary: string; points: LearningPoint[];
  fromPage: number; toPage: number;
  /** Local day of the mark, in the mark's time zone. */
  day: string;
  status: 'extracting' | 'ready' | 'failed'; error?: string;
  revision: number; createdAt: string; updatedAt: string;
  /** Topic tags, lowercase and trimmed. Imprint suggests 1 to 3 from the key points; the learner can edit them. Never shown on questions or review cards. */
  tags: string[];
  /** Set when listed with a time zone and not yet answered or due again: the title, summary, points and tags are left out. */
  withheld?: 'unasked' | 'due';
}
export interface TagCount { tag: string; count: number }

/** Trimmed, lowercase, single-spaced and de-duplicated. */
export function normalizeTags(tags: string[], max = 10): string[] {
  return [...new Set(tags.map(tag => tag.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40).trim()).filter(Boolean))].slice(0, max);
}

export type IdeaRef =
  | { kind: 'learning'; id: string }
  | { kind: 'point'; learningId: string; id: string }
  | { kind: 'annotation'; documentId: string; id: string }
  | { kind: 'concept'; id: string }
  | { kind: 'passage'; documentId: string; page: number; quote: string }
  | { kind: 'thread'; documentId: string; id: string };

/** A link between two ideas. Suggested links stay unconfirmed until the learner accepts or explains them. */
export interface Connection {
  id: string; a: IdeaRef; b: IdeaRef;
  /** The learner's own words for how they relate (written, spoken, or from a photo of paper). */
  note?: string;
  source: 'learner' | 'suggested';
  status: 'confirmed' | 'suggested' | 'dismissed';
  /** For suggested links: Imprint's one-sentence suggestion, shown only after "I can't see it". */
  suggestion?: string;
  createdAt: string; decidedAt?: string;
}

/** "How does A relate to B?" posted in the conversation; answered in the learner's own words, which become the connection note. */
export interface ConnectionPrompt {
  id: string; connectionId: string; question: string;
  status: 'open' | 'answered' | 'revealed' | 'dismissed';
  answerText?: string; snapshotIds?: string[]; createdAt: string;
}

export interface IdeaSummary { ref: IdeaRef; title: string; courseId?: string; workspaceId?: string; documentId?: string; page?: number; }
/** An idea beside a connection: a concept that is due carries no title, as on the map, so nothing gives its answer away. */
export type IdeaView = Omit<IdeaSummary, 'title'> & { title?: string };
export type ConnectionView = Connection & { ideas: [IdeaView, IdeaView] };

/** API contract (JSON)
 * GET  /api/learnings?workspaceId=&documentId=&courseId=&tag=  → Learning[]  (newest first)
 * GET  /api/learnings/tags                                     → TagCount[]  (all tags in use, most used first)
 * PATCH /api/learnings/:id {tags}                              → Learning  (learner edit; does not bump revision)
 * GET  /api/learnings/:id                                      → Learning & { chunkIds: string[] }
 * POST /api/learnings/:id/retry                                → Learning (202)
 * GET  /api/connections?ideaKind=&ideaId=&timeZone=             → ConnectionView[]  (confirmed + suggested; dismissed omitted; ideas = summaries of a and b, in that order.
 *                                                                 ideaKind=learning also matches its points; for a passage, ideaId is "passage:documentId:page:hash")
 * POST /api/connections {id, a, b}                              → Connection & { prompt: ConnectionPrompt }  (201; learner-made and confirmed; opens "How does X relate to Y?".
 *                                                                 The learner's explanation arrives through that prompt's answer route. 200 when repeated with the same id.)
 * PATCH /api/connections/:id {note}                             → Connection
 * DELETE /api/connections/:id                                   → { ok: true }  (removes its prompts too)
 * GET  /api/connections/ideas?q=&limit=                         → IdeaSummary[]  (search across learnings, points, annotations, concepts)
 * GET  /api/connections/prompts/:id                             → ConnectionPrompt & { connection: Connection }
 * POST /api/connections/prompts/:id/answer {answerText?, images?} → ConnectionPrompt & { connection: Connection }  (confirms; note = the learner's words, transcribed from images if given;
 *                                                                 422 when the photos hold no readable answer, and nothing is saved)
 * POST /api/connections/prompts/:id/reveal                      → ConnectionPrompt & { connection: Connection }  ("I can't see it": shows the suggestion; 409 for learner-made links)
 * POST /api/connections/:id/accept                              → Connection  (confirms)
 * POST /api/connections/:id/dismiss                             → Connection  (also marks its open or revealed prompts 'dismissed')
 * A prompt is resolved once it is answered or dismissed, or its connection is confirmed or dismissed.
 * Connection.suggestion is withheld until its prompt is revealed or the link is decided.
 */
