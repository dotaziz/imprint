import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import type { ChunkKind } from '../shared/search.js';

export type RetrievalEmbedder = 'bge-small' | 'qwen';
export type RetrievalMode = 'hybrid' | 'vector' | 'text';

export interface RetrievalHit {
  id: number; document_id: string; document_title: string; course_id: string | null; workspace_id: string | null; kind: ChunkKind;
  from_page: number; to_page: number; text: string; matched?: string; learning_id: string | null; annotation_id: string | null;
  thread_id: string | null; mark_ids: string[]; score: number;
  /** The reading section the chunk lies in (its ordinal within the resource), when it lies in one. */
  section_id: string | null; section_ordinal: number | null;
}

export interface RetrievalSearch {
  query: string; mode: RetrievalMode; limit: number; rerank?: number; minSimilarity?: number;
  courseId?: string; workspaceId?: string; documentId?: string; kinds?: ChunkKind[]; learningIds?: string[]; markIds?: string[];
}

export interface RetrievalState {
  documents: { id: string; title: string; courseId: string | null; workspaceId: string | null; pageCount: number; status: string }[];
  learnings: { id: string; revision: number }[];
  marks: { id: string; documentId: string; fromPage: number; toPage: number }[];
  sections: RetrievalSection[];
  threads: { id: string; text: string }[];
  annotations: { documentId: string; texts: string }[];
}

/** A reading section, keyed by its mark's id. */
export interface RetrievalSection { id: string; documentId: string; ordinal: number; fromPage: number; toPage: number; fromOffset: number; toOffset: number }

export interface RetrievalLearning {
  documentId: string; fromPage: number; toPage: number; title: string; summary: string;
  points: { text: string; quote: string; page: number }[]; tags: string[]; revision: number;
}

/** Imprint's side of the Python retrieval service: the write token stays here; the read token is all an agent's tool uses. */
export interface Retrieval {
  readonly embedder: string;
  /** Called each time the service becomes ready, including after a restart. */
  onReady?: () => void;
  start(): Promise<void>;
  ready(): boolean;
  state(): Promise<RetrievalState>;
  putDocument(id: string, body: { title: string; courseId?: string; workspaceId?: string; pages: { page: number; text: string }[]; sectionStarts: number[] }): Promise<void>;
  placeDocument(id: string, body: { title: string; courseId?: string; workspaceId?: string }): Promise<void>;
  deleteDocument(id: string): Promise<void>;
  putAnnotations(documentId: string, annotations: { id: string; page: number; text: string }[]): Promise<void>;
  putLearning(id: string, learning: RetrievalLearning): Promise<void>;
  deleteLearning(id: string): Promise<void>;
  putThread(id: string, body: { documentId: string; page: number; text: string }): Promise<void>;
  deleteThread(id: string): Promise<void>;
  putMark(id: string, body: { documentId: string; fromPage: number; toPage: number; createdAt: string; timeZone: string }): Promise<void>;
  deleteMark(id: string): Promise<void>;
  /** The section's pages arrive already cut at its marks; the service chunks and embeds them. Putting a document drops its sections. */
  putSection(id: string, body: Omit<RetrievalSection, 'id'> & { pages: { page: number; text: string }[] }): Promise<void>;
  deleteSection(id: string): Promise<void>;
  search(request: RetrievalSearch): Promise<RetrievalHit[]>;
  query(body: { sql: string; params?: unknown[] | Record<string, unknown>; maxRows?: number }): Promise<unknown>;
  schema(): Promise<unknown>;
  stop(): void;
}

export class RetrievalError extends Error { constructor(public status: number, message: string) { super(message); } }

const START_TIMEOUT_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 60_000;
const RESTARTS = 3;

const freePort = () => new Promise<number>((done, fail) => {
  const server = createServer();
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    server.close(() => typeof address === 'object' && address ? done(address.port) : fail(new Error('No free port.')));
  });
});

/** Runs `uv run python -m imprint_retrieval` from retrieval/ and talks to it over 127.0.0.1. Search falls back to the
 * in-process index whenever this is not ready. */
export class RetrievalProcess implements Retrieval {
  private child?: ChildProcess;
  private url?: string;
  private live = false;
  private stopped = false;
  private restarts = 0;
  private readonly writeToken = randomBytes(32).toString('hex');
  private readonly readToken = randomBytes(32).toString('hex');
  onReady?: () => void;

  constructor(private readonly options: { projectPath: string; dbPath: string; embedder: RetrievalEmbedder; reranker: boolean; log?: (line: string) => void }) {}

  get embedder() { return this.options.embedder; }
  ready() { return this.live; }

  async start(): Promise<void> {
    if (this.stopped) return;
    mkdirSync(dirname(this.options.dbPath), { recursive: true });
    const port = await freePort();
    const args = ['run', '--project', this.options.projectPath, 'python', '-m', 'imprint_retrieval', '--db', this.options.dbPath, '--port', String(port), '--embedder', this.options.embedder,
      ...(this.options.reranker ? [] : ['--no-reranker'])];
    const child = spawn('uv', args, { cwd: this.options.projectPath, stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, IMPRINT_RETRIEVAL_WRITE_TOKEN: this.writeToken, IMPRINT_RETRIEVAL_READ_TOKEN: this.readToken, HF_HUB_DISABLE_PROGRESS_BARS: '1', TRANSFORMERS_VERBOSITY: 'error' } });
    this.child = child;
    this.url = `http://127.0.0.1:${port}`;
    let tail = '';
    child.stderr?.on('data', (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-2000); });
    child.on('error', error => this.options.log?.(`Retrieval service could not start: ${error.message}`));
    child.on('exit', code => {
      this.live = false;
      if (this.stopped) return;
      this.options.log?.(`Retrieval service stopped (${code ?? 'signal'}). ${tail.trim().split('\n').at(-1) ?? ''}`);
      if (this.restarts++ < RESTARTS) setTimeout(() => void this.start().catch(() => undefined), 5000 * this.restarts).unref();
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (!this.stopped && child.exitCode === null && Date.now() < deadline) {
      try {
        const response = await fetch(`${this.url}/status`, { headers: { authorization: `Bearer ${this.readToken}` }, signal: AbortSignal.timeout(2000) });
        if (response.ok) { this.live = true; this.restarts = 0; this.onReady?.(); return; }
      } catch { /* still loading the model */ }
      await new Promise(done => setTimeout(done, 1000));
    }
    if (!this.live) throw new Error('The retrieval service did not become ready.');
  }

  stop() { this.stopped = true; this.live = false; this.child?.kill('SIGTERM'); }

  private async call<T>(method: string, path: string, token: 'write' | 'read', body?: unknown): Promise<T> {
    if (!this.live || !this.url) throw new RetrievalError(503, 'The retrieval service is not running.');
    const response = await fetch(`${this.url}${path}`, {
      method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token === 'write' ? this.writeToken : this.readToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({})) as { detail?: unknown };
    if (!response.ok) throw new RetrievalError(response.status, typeof data.detail === 'string' ? data.detail : `Retrieval service error ${response.status}.`);
    return data as T;
  }

  private write(method: string, path: string, body?: unknown) { return this.call<unknown>(method, `/write${path}`, 'write', body).then(() => undefined); }
  private id(value: string) { return encodeURIComponent(value); }

  state() { return this.call<RetrievalState>('GET', '/write/state', 'write'); }
  putDocument(id: string, body: Parameters<Retrieval['putDocument']>[1]) { return this.write('PUT', `/documents/${this.id(id)}`, body); }
  placeDocument(id: string, body: Parameters<Retrieval['placeDocument']>[1]) { return this.write('PATCH', `/documents/${this.id(id)}`, body); }
  deleteDocument(id: string) { return this.write('DELETE', `/documents/${this.id(id)}`); }
  putAnnotations(documentId: string, annotations: Parameters<Retrieval['putAnnotations']>[1]) { return this.write('PUT', `/documents/${this.id(documentId)}/annotations`, annotations); }
  putLearning(id: string, learning: RetrievalLearning) { return this.write('PUT', `/learnings/${this.id(id)}`, learning); }
  deleteLearning(id: string) { return this.write('DELETE', `/learnings/${this.id(id)}`); }
  putThread(id: string, body: Parameters<Retrieval['putThread']>[1]) { return this.write('PUT', `/threads/${this.id(id)}`, body); }
  deleteThread(id: string) { return this.write('DELETE', `/threads/${this.id(id)}`); }
  putMark(id: string, body: Parameters<Retrieval['putMark']>[1]) { return this.write('PUT', `/marks/${this.id(id)}`, body); }
  deleteMark(id: string) { return this.write('DELETE', `/marks/${this.id(id)}`); }
  putSection(id: string, body: Parameters<Retrieval['putSection']>[1]) { return this.write('PUT', `/sections/${this.id(id)}`, body); }
  deleteSection(id: string) { return this.write('DELETE', `/sections/${this.id(id)}`); }
  async search(request: RetrievalSearch) { return (await this.call<{ hits: RetrievalHit[] }>('POST', '/search', 'read', request)).hits; }
  query(body: Parameters<Retrieval['query']>[0]) { return this.call<unknown>('POST', '/query', 'read', body); }
  schema() { return this.call<unknown>('GET', '/schema', 'read'); }
}

/** Nothing where the Python project is absent, as in the desktop app: it needs over 1 GB, and the in-process index serves search.
 * IMPRINT_RETRIEVAL=off turns the service off; IMPRINT_RETRIEVAL_EMBEDDER picks bge-small (default) or qwen; IMPRINT_RETRIEVAL_RERANKER=on loads the reranker. */
export function retrievalFromEnv(dataDir: string, log?: (line: string) => void): RetrievalProcess | undefined {
  if (process.env.IMPRINT_RETRIEVAL === 'off') return undefined;
  const embedder = process.env.IMPRINT_RETRIEVAL_EMBEDDER === 'qwen' ? 'qwen' : 'bge-small';
  const projectPath = resolve(process.env.IMPRINT_RETRIEVAL_PATH || join(process.cwd(), 'retrieval'));
  if (!existsSync(join(projectPath, 'pyproject.toml'))) {
    if (process.env.IMPRINT_RETRIEVAL_PATH) log?.(`Retrieval service not started: no project at ${projectPath}.`);
    return undefined;
  }
  return new RetrievalProcess({
    projectPath,
    dbPath: resolve(dataDir, 'retrieval', `search-${embedder}.sqlite`),
    embedder, reranker: process.env.IMPRINT_RETRIEVAL_RERANKER === 'on', log,
  });
}
