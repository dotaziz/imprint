import { Worker } from 'node:worker_threads';
import { CHUNK_TOKENS, chunkText, estimateTokens } from './search-chunker.js';

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  /** Unit-length vectors, one per text. */
  embed(texts: string[], kind: 'passage' | 'query'): Promise<Float32Array[]>;
  close(): void;
}

export const EMBEDDING_MODEL = 'Xenova/bge-small-en-v1.5';
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
const IDLE_MS = 5 * 60_000;

type Pending = { resolve: (vectors: Float32Array[]) => void; reject: (error: Error) => void; count: number };

/** Runs the ONNX model off the main thread; the worker exits after a while unused to give its memory back. */
export class WorkerEmbedder implements Embedder {
  readonly model = EMBEDDING_MODEL;
  readonly dimensions = 384;
  private worker?: Worker;
  private next = 0;
  private readonly pending = new Map<number, Pending>();
  private idle?: NodeJS.Timeout;

  constructor(private readonly cacheDir: string) {}

  embed(texts: string[], kind: 'passage' | 'query'): Promise<Float32Array[]> {
    if (!texts.length) return Promise.resolve([]);
    const worker = this.start();
    clearTimeout(this.idle);
    worker.ref();
    const id = this.next++;
    return new Promise<Float32Array[]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, count: texts.length });
      worker.postMessage({ id, texts: kind === 'query' ? texts.map(text => QUERY_PREFIX + text) : texts });
    }).finally(() => {
      if (this.pending.size) return;
      this.worker?.unref();
      this.idle = setTimeout(() => this.close(), IDLE_MS).unref();
    });
  }

  close() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }

  private start() {
    if (this.worker) return this.worker;
    const source = import.meta.url.endsWith('.ts') ? './search-embed-worker.ts' : './search-embed-worker.mjs';
    const worker = new Worker(new URL(source, import.meta.url), { workerData: { model: this.model, cacheDir: this.cacheDir } });
    worker.unref();
    worker.on('message', (message: { id: number; data?: Float32Array; dimensions?: number; error?: string }) => {
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.error || !message.data) return request.reject(new Error(message.error ?? 'The embedding model returned nothing.'));
      const size = message.dimensions ?? this.dimensions;
      request.resolve(Array.from({ length: request.count }, (_, i) => message.data!.slice(i * size, (i + 1) * size)));
    });
    const fail = (error: Error) => {
      if (this.worker === worker) this.worker = undefined;
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
    };
    worker.on('error', fail);
    worker.on('exit', code => fail(new Error(`The embedding worker stopped (${code}).`)));
    return this.worker = worker;
  }
}

/** Open Notebook's mean_pool_embeddings: normalise each vector, average, normalise the average. */
export function meanPool(vectors: Float32Array[]): Float32Array {
  const pooled = new Float32Array(vectors[0].length);
  for (const vector of vectors) {
    const norm = Math.hypot(...vector) || 1;
    for (let i = 0; i < vector.length; i++) pooled[i] += vector[i] / norm / vectors.length;
  }
  const norm = Math.hypot(...pooled) || 1;
  return pooled.map(value => value / norm);
}

export interface Retry { attempts: number; delayMs: number }
/** Open Notebook's EMBEDDING_MAX_RETRIES and EMBEDDING_RETRY_DELAY. */
export const EMBED_RETRY: Retry = { attempts: 3, delayMs: 2000 };

export async function embedWithRetry(embedder: Embedder, texts: string[], kind: 'passage' | 'query', retry: Retry = EMBED_RETRY): Promise<Float32Array[]> {
  for (let attempt = 1; ; attempt++) {
    try { return await embedder.embed(texts, kind); }
    catch (error) {
      if (attempt >= retry.attempts) throw error;
      await new Promise(resolve => setTimeout(resolve, retry.delayMs));
    }
  }
}

/** Open Notebook's generate_embedding: one vector per text; text longer than a chunk is chunked, each chunk embedded, and the vectors pooled. */
export async function embedText(embedder: Embedder, text: string, kind: 'passage' | 'query', retry?: Retry): Promise<Float32Array> {
  const pieces = estimateTokens(text) > CHUNK_TOKENS ? chunkText(text) : [text];
  const vectors: Float32Array[] = [];
  for (const piece of pieces.length ? pieces : [text]) vectors.push(...await embedWithRetry(embedder, [piece], kind, retry));
  return vectors.length === 1 ? vectors[0] : meanPool(vectors);
}
