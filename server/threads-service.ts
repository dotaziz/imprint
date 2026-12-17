import type { PassageThread } from '../shared/canvas.js';
import type { ChatPassage, MainMessage } from '../shared/learning.js';
import type { LibraryStore } from './library-contracts.js';
import type { StoredThread, ThreadsStore } from './threads-store.js';

export class ThreadsError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface ThreadIndex {
  indexThread(thread: { id: string; documentId: string; page: number }, text: string): void;
  removeThread(threadId: string): void;
  indexedThreads(): string[];
}
export interface ThreadsOptions {
  /** The conversation the threads' messages live in. */
  messages: () => Promise<MainMessage[]>;
  index?: ThreadIndex;
}

const MAX_QUOTE = 600, MAX_CHUNK = 2000;
const now = () => new Date().toISOString();
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
const publicThread = ({ messageIds, ...thread }: StoredThread): PassageThread => ({ ...thread, messageCount: messageIds.length });
const position = (thread: StoredThread) => thread.rects[0] ?? [0, 0, 0, 0];
const asked = (message: MainMessage) => [message.content.trim(), message.spoken?.trim()].filter(Boolean).join('\n');

/** Every Ask about this exchange is a thread anchored to its selection, built from the chat request that starts it. */
export class ThreadsService {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly store: ThreadsStore, private readonly library: Pick<LibraryStore, 'readLibrary' | 'readRevisions'>, private readonly options: ThreadsOptions) {}

  async settle() { let tail; do { tail = this.tail; await tail; } while (tail !== this.tail); }

  /** Re-indexes every thread and drops index entries for threads that are gone. */
  recover() {
    const live = new Set(this.store.all().map(thread => thread.id));
    for (const id of this.options.index?.indexedThreads() ?? []) if (!live.has(id)) this.options.index!.removeThread(id);
    for (const id of live) this.reindex(id);
  }

  documentOf(threadId: string) { return this.store.get(threadId)?.documentId; }

  /** Starts the thread with its first message, or adds a follow-up. */
  record(passage: ChatPassage, messageId: string) {
    if (!passage.threadId) return;
    const existing = this.store.get(passage.threadId);
    if (existing && (existing.documentId !== passage.documentId || existing.messageIds.includes(messageId))) return;
    const at = now();
    this.store.put(existing ? { ...existing, messageIds: [...existing.messageIds, messageId], updatedAt: at } : {
      id: passage.threadId, documentId: passage.documentId, page: passage.page,
      revision: passage.revision ?? this.library.readRevisions(passage.documentId).at(-1)?.revision ?? 0,
      rects: passage.rects ?? [], ...(passage.cfi ? { cfi: passage.cfi } : {}), quote: passage.text, messageIds: [messageId], createdAt: at, updatedAt: at,
    });
    this.reindex(passage.threadId);
  }

  /** Called when a chat turn ends, so the thread's index entry carries the reply. */
  answered(messageId: string) {
    const thread = this.store.all().find(t => t.messageIds.includes(messageId));
    if (thread) this.reindex(thread.id);
  }

  /** By page, then by position on the page. */
  list(documentId: string): PassageThread[] {
    if (!this.library.readLibrary().documents.some(d => d.id === documentId)) throw new ThreadsError(404, 'Document not found.');
    return this.store.forDocument(documentId).sort((a, b) => a.page - b.page || position(a)[1] - position(b)[1] || position(a)[0] - position(b)[0]).map(publicThread);
  }

  /** Threads on documents that still exist. */
  all(): PassageThread[] {
    const documents = new Set(this.library.readLibrary().documents.map(d => d.id));
    return this.store.all().filter(thread => documents.has(thread.documentId)).map(publicThread);
  }

  get(id: string): PassageThread & { messageIds: string[] } {
    const thread = this.store.get(id);
    if (!thread || !this.library.readLibrary().documents.some(d => d.id === thread.documentId)) throw new ThreadsError(404, 'Thread not found.');
    return { ...publicThread(thread), messageIds: thread.messageIds };
  }

  /** Removes the anchor; the messages stay in the conversation. */
  remove(id: string): { ok: true } {
    if (!this.store.get(id)) throw new ThreadsError(404, 'Thread not found.');
    this.store.delete(id);
    this.options.index?.removeThread(id);
    return { ok: true };
  }

  private reindex(id: string) {
    const index = this.options.index;
    if (!index) return;
    this.tail = this.tail.then(async () => {
      const thread = this.store.get(id);
      if (!thread) return;
      index.indexThread(thread, this.text(thread, await this.options.messages()));
    }).catch(error => console.warn('A passage thread could not be indexed.', error));
  }

  /** The learner's questions on a page range, each with Imprint's first complete reply, for building learnings. */
  async inRange(documentId: string, fromPage: number, toPage: number) {
    const messages = await this.options.messages();
    const byId = new Map(messages.map(m => [m.id, m]));
    return this.store.all().filter(t => t.documentId === documentId && t.page >= fromPage && t.page <= toPage).flatMap(thread => {
      const question = thread.messageIds.map(id => byId.get(id)).find(m => m?.role === 'user' && asked(m));
      if (!question) return [];
      const reply = messages.find(m => m.role === 'assistant' && m.runId === question.runId && m.status === 'complete' && m.content.trim());
      return [{ page: thread.page, quote: thread.quote, question: asked(question), ...(reply ? { answer: reply.content.trim() } : {}) }];
    });
  }

  private text(thread: StoredThread, messages: MainMessage[]) {
    const byId = new Map(messages.map(m => [m.id, m]));
    const turns = thread.messageIds.flatMap(id => {
      const question = byId.get(id);
      if (!question) return [];
      if (question.role === 'assistant') return question.content.trim() ? [`Imprint: ${question.content.trim()}`] : [];
      const reply = messages.find(m => m.role === 'assistant' && m.runId === question.runId && m.status === 'complete' && m.content.trim());
      return [`Q: ${asked(question) || 'Explain this passage.'}`, ...(reply ? [`Imprint: ${reply.content.trim()}`] : [])];
    });
    return clip([`Your question on p. ${thread.page}`, `“${clip(thread.quote, MAX_QUOTE)}”`, ...turns].join('\n'), MAX_CHUNK);
  }
}
