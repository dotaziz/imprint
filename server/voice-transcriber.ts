import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { TranscriptSegment, VoiceModelStatus } from '../shared/answers.js';
import { VOICE_SAMPLE_RATE } from './voice-wav.js';

export const VOICE_MODEL = 'onnx-community/whisper-base';
const MODEL_FILES = ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'];
const IDLE_MS = 5 * 60_000;
/** Below this loudness a window counts as silence. */
const SILENCE_RMS = 0.01;
/** Whisper writes these for silence, music or noise; they are not speech. */
const NON_SPEECH = /^[\s.♪*]*$|^\s*[[(][^\])]*[\])]\s*$|^[\s♪*.]*(music|applause|laughter|noise|silence|static|inaudible|blank_audio)[\s♪*.!]*$/i;

export interface Transcript { text: string; segments: TranscriptSegment[] }
export interface Transcriber {
  status(): VoiceModelStatus;
  download(): void;
  transcribe(samples: Float32Array, language: string): Promise<Transcript>;
  close(): void;
}

type Reply = { id: number; text?: string; chunks?: { start: number; end: number | null; text: string }[]; error?: string };
type Pending = { resolve: (reply: Reply) => void; reject: (error: Error) => void };

/** True when no 30 ms window is loud enough to hold speech. */
export function silent(samples: Float32Array) {
  const size = VOICE_SAMPLE_RATE * 0.03;
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0;
    for (let i = start; i < start + size; i++) sum += samples[i] * samples[i];
    if (Math.sqrt(sum / size) >= SILENCE_RMS) return false;
  }
  return true;
}

export function cleanTranscript(chunks: NonNullable<Reply['chunks']>, durationSeconds: number): Transcript {
  const segments = chunks.filter(chunk => !NON_SPEECH.test(chunk.text)).map(chunk => ({
    start: Math.max(0, chunk.start), end: Math.min(durationSeconds, chunk.end ?? durationSeconds), text: chunk.text.trim(),
  })).filter(segment => segment.text);
  return { text: segments.map(segment => segment.text).join(' '), segments };
}

/** Runs a Whisper model off the main thread. The model downloads into local data on first use; the worker exits after a while unused. */
export class WorkerTranscriber implements Transcriber {
  private worker?: Worker;
  private next = 0;
  private readonly pending = new Map<number, Pending>();
  private idle?: NodeJS.Timeout;
  private loading?: Promise<void>;
  private failure?: string;

  constructor(private readonly cacheDir: string, readonly model = VOICE_MODEL) {}

  status(): VoiceModelStatus {
    if (this.loading) return { model: this.model, state: 'downloading' };
    if (this.downloaded()) return { model: this.model, state: 'ready' };
    return { model: this.model, state: this.failure ? 'failed' : 'absent', ...(this.failure ? { error: this.failure } : {}) };
  }

  download() {
    if (this.loading || this.downloaded()) return;
    this.failure = undefined;
    this.loading = this.send({ type: 'load' }).then(() => undefined, error => { this.failure = error instanceof Error ? error.message : String(error); })
      .finally(() => { this.loading = undefined; });
  }

  async transcribe(samples: Float32Array, language: string): Promise<Transcript> {
    if (silent(samples)) return { text: '', segments: [] };
    const reply = await this.send({ type: 'transcribe', audio: samples, language });
    return cleanTranscript(reply.chunks ?? [], samples.length / VOICE_SAMPLE_RATE);
  }

  close() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }

  private downloaded() { return MODEL_FILES.every(file => existsSync(join(this.cacheDir, this.model, file))); }

  private send(message: { type: 'load' } | { type: 'transcribe'; audio: Float32Array; language: string }): Promise<Reply> {
    const worker = this.start();
    clearTimeout(this.idle);
    worker.ref();
    const id = this.next++;
    return new Promise<Reply>((resolve, reject) => {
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
    const worker = new Worker(new URL(source, import.meta.url), { workerData: { model: this.model, cacheDir: this.cacheDir } });
    worker.unref();
    worker.on('message', (reply: Reply) => {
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
