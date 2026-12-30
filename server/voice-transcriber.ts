import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { LiveText, TranscriptSegment, VoiceModelStatus } from '../shared/answers.js';
import { silent } from './voice-engine.js';
import { VOICE_MODEL, voiceModelReady } from './voice-models.js';
import type { VoiceProgress, VoiceReply, VoiceRequest } from './voice-worker.js';

const IDLE_MS = 5 * 60_000;

export interface Transcript { text: string; segments: TranscriptSegment[] }
export interface Transcriber {
  status(): VoiceModelStatus;
  download(): void;
  transcribe(samples: Float32Array, language: string): Promise<Transcript>;
  /** Words while the learner is still speaking: start, push the samples in order, end. */
  startLive(language: string): Promise<string>;
  pushLive(session: string, samples: Float32Array): Promise<LiveText>;
  endLive(session: string): Promise<void>;
  close(): void;
}

type Pending = { resolve: (reply: VoiceReply) => void; reject: (error: Error) => void };

/** Runs TinyASR off the main thread. The model downloads into local data on first use; the worker exits after a while unused. */
export class WorkerTranscriber implements Transcriber {
  private worker?: Worker;
  private next = 0;
  private readonly pending = new Map<number, Pending>();
  private idle?: NodeJS.Timeout;
  private loading?: Promise<void>;
  private failure?: string;
  private progress?: VoiceProgress['progress'];

  constructor(private readonly cacheDir: string) {}

  status(): VoiceModelStatus {
    if (this.loading) return { model: VOICE_MODEL, state: 'downloading', ...(this.progress ? { progress: this.progress } : {}) };
    if (voiceModelReady(this.cacheDir)) return { model: VOICE_MODEL, state: 'ready' };
    return { model: VOICE_MODEL, state: this.failure ? 'failed' : 'absent', ...(this.failure ? { error: this.failure } : {}) };
  }

  download() {
    if (this.loading || voiceModelReady(this.cacheDir)) return;
    this.failure = undefined;
    this.loading = this.send({ type: 'load' }).then(() => undefined, error => { this.failure = error instanceof Error ? error.message : String(error); })
      .finally(() => { this.loading = undefined; this.progress = undefined; });
  }

  async transcribe(samples: Float32Array, language: string): Promise<Transcript> {
    if (silent(samples)) return { text: '', segments: [] };
    const reply = await this.send({ type: 'transcribe', audio: samples, language });
    const segments = reply.segments ?? [];
    return { text: segments.map(segment => segment.text).join(' '), segments };
  }

  async startLive(language: string) {
    const session = randomUUID();
    await this.send({ type: 'live-start', session, language });
    return session;
  }

  async pushLive(session: string, samples: Float32Array) {
    return (await this.send({ type: 'live-push', session, audio: samples })).live ?? { settled: '', pending: '' };
  }

  async endLive(session: string) { if (this.worker) await this.send({ type: 'live-close', session }); }

  close() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }

  private send(message: VoiceRequest): Promise<VoiceReply> {
    const worker = this.start();
    clearTimeout(this.idle);
    worker.ref();
    const id = this.next++;
    return new Promise<VoiceReply>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...message });
    }).finally(() => {
      if (this.pending.size) return;
      this.worker?.unref();
      this.idle = setTimeout(() => this.close(), IDLE_MS).unref();
    });
  }

  private start() {
    if (this.worker) return this.worker;
    const source = import.meta.url.endsWith('.ts') ? './voice-worker.ts' : './voice-worker.mjs';
    const worker = new Worker(new URL(source, import.meta.url), { workerData: { cacheDir: this.cacheDir } });
    worker.unref();
    worker.on('message', (reply: VoiceReply | VoiceProgress) => {
      if ('progress' in reply) { this.progress = reply.progress; return; }
      const request = this.pending.get(reply.id);
      if (!request) return;
      this.pending.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error)); else request.resolve(reply);
    });
    const fail = (error: Error) => {
      if (this.worker === worker) this.worker = undefined;
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
    };
    worker.on('error', fail);
    worker.on('exit', code => fail(new Error(`The transcription worker stopped (${code}).`)));
    return this.worker = worker;
  }
}
