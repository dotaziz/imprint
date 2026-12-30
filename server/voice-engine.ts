import type { LiveText, TranscriptSegment } from '../shared/answers.js';
import { VOICE_SAMPLE_RATE } from './voice-wav.js';

export interface Word { text: string; start: number; end: number; join?: boolean }
type SessionEvent = { type: 'commit' | 'replace'; words: Word[] } | { type: 'partial'; open: Word[]; tail: Word[] } | { type: 'eou' };

interface Exports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(size: number): number;
  tinyasr_dealloc(pointer: number, size: number): void;
  tinyasr_clock(): number;
  tinyasr_load(asr: number, asrSize: number, vad: number, vadSize: number, error: number, errorSize: number): number;
  tinyasr_file_new(models: number, language: number, beam: number, error: number, errorSize: number): number;
  tinyasr_file_push(file: number, samples: number, count: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
  tinyasr_file_free(file: number): void;
  tinyasr_session_new(models: number, language: number, clock: number, beam: number, lowCpu: number, error: number, errorSize: number): number;
  tinyasr_session_push(session: number, samples: number, count: number): number;
  tinyasr_session_free(session: number): void;
}

const ERROR_BYTES = 512;
const GREEDY = 1, BEAM = 4;
const FRAME = VOICE_SAMPLE_RATE * 0.03;
/** Below this loudness a window counts as silence. */
const SILENCE_RMS = 0.01;
const PAUSE_FRAMES = 20;
const LEAD_IN = VOICE_SAMPLE_RATE * 0.3;
/** Speech is rarely slower than this; fewer words means the beam search probably dropped some. */
const MIN_WORDS_PER_SECOND = 1.5;
const MIN_SENTENCE_WORDS = 3;

/** Whether each 30 ms window is loud enough to hold speech. */
function loudness(samples: Float32Array): boolean[] {
  const loud: boolean[] = [];
  for (let start = 0; start + FRAME <= samples.length; start += FRAME) {
    let sum = 0;
    for (let i = start; i < start + FRAME; i++) sum += samples[i] * samples[i];
    loud.push(Math.sqrt(sum / FRAME) >= SILENCE_RMS);
  }
  return loud;
}

export const silent = (samples: Float32Array) => !loudness(samples).includes(true);

/** Cuts in the middle of each pause of 0.6 s or more. The pieces cover all the audio, so nothing quiet is lost. */
export function splitAtPauses(samples: Float32Array): { start: number; samples: Float32Array }[] {
  const loud = loudness(samples), cuts = [0];
  let lastLoud = -1;
  loud.forEach((isLoud, frame) => {
    if (!isLoud) return;
    if (lastLoud >= 0 && frame - lastLoud > PAUSE_FRAMES) cuts.push(Math.floor((lastLoud + 1 + frame) / 2) * FRAME);
    lastLoud = frame;
  });
  return cuts.map((start, i) => ({ start, samples: samples.subarray(start, cuts[i + 1] ?? samples.length) }));
}

export const joinWords = (words: Word[]) => words.reduce((text, word) => text + (text && !word.join ? ' ' : '') + word.text, '').trim();

/** One timed segment per sentence. Very short ones stay with the next, so "Mr." does not end a sentence. */
export function sentences(words: Word[], durationSeconds: number): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let open: Word[] = [];
  words.forEach((word, i) => {
    open.push(word);
    if (i < words.length - 1 && (open.length < MIN_SENTENCE_WORDS || !/[.?!…]$/.test(word.text))) return;
    const text = joinWords(open);
    if (text) segments.push({ start: Math.max(0, open[0].start), end: Math.min(durationSeconds, word.end), text });
    open = [];
  });
  return segments;
}

/** TinyASR's WebAssembly build (github.com/dkaraush/tinyasr) with one language pack loaded. Calls block: run it in a worker. */
export class VoiceEngine {
  private readonly api: Exports;
  private readonly models: number;
  private readonly error: number;

  constructor(module: WebAssembly.Module, pack: Uint8Array, vad: Uint8Array, private readonly language: string) {
    this.api = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } }).exports as unknown as Exports;
    this.error = this.api.tinyasr_alloc(ERROR_BYTES);
    this.models = this.with(pack, packAt => this.with(vad, vadAt => this.api.tinyasr_load(packAt, pack.length, vadAt, vad.length, this.error, ERROR_BYTES)));
    this.check(this.models);
  }

  /** Every word in a finished recording, timed from its start. */
  transcribe(samples: Float32Array): Word[] {
    // TinyASR can drop speech after a pause within one file, or when a file opens mid-word (its issue 107): each
    // stretch of speech is decoded on its own, after a short silence.
    return splitAtPauses(samples).flatMap(piece => {
      const spokenSeconds = loudness(piece.samples).filter(Boolean).length * FRAME / VOICE_SAMPLE_RATE;
      if (!spokenSeconds) return [];
      const padded = new Float32Array(LEAD_IN + piece.samples.length);
      padded.set(piece.samples, LEAD_IN);
      let words = this.decode(padded, BEAM);
      // The beam search can return few or no words for fast speech where the greedy one hears them (its issue 91).
      if (words.length < spokenSeconds * MIN_WORDS_PER_SECOND) {
        const greedy = this.decode(padded, GREEDY);
        if (greedy.length > words.length) words = greedy;
      }
      const offset = (piece.start - LEAD_IN) / VOICE_SAMPLE_RATE;
      return words.map(word => ({ ...word, start: word.start + offset, end: word.end + offset }));
    });
  }

  /** Words as they are spoken. Greedy: cheaper, and it does not lose fast speech. */
  live(): LiveSession {
    const session = this.withLanguage(language => this.api.tinyasr_session_new(this.models, language, this.api.tinyasr_clock(), GREEDY, 0, this.error, ERROR_BYTES));
    this.check(session);
    const settled: Word[] = [];
    let pending: Word[] = [];
    return {
      push: samples => {
        for (const event of JSON.parse(this.withSamples(samples, at => this.text(this.api.tinyasr_session_push(session, at, samples.length))) || '[]') as SessionEvent[]) {
          if (event.type === 'commit') { settled.push(...event.words); pending = []; }
          else if (event.type === 'partial') pending = [...event.open, ...event.tail];
        }
        return { settled: joinWords(settled), pending: joinWords(pending) };
      },
      close: () => this.api.tinyasr_session_free(session),
    };
  }

  private decode(samples: Float32Array, beam: number): Word[] {
    const file = this.withLanguage(language => this.api.tinyasr_file_new(this.models, language, beam, this.error, ERROR_BYTES));
    this.check(file);
    try {
      const words: Word[] = [];
      this.withSamples(samples, at => this.api.tinyasr_file_push(file, at, samples.length));
      this.api.tinyasr_file_finish(file);
      for (let next; (next = this.api.tinyasr_file_next(file));) words.push(...JSON.parse(this.text(next)) as Word[]);
      return words;
    } finally { this.api.tinyasr_file_free(file); }
  }

  private check(pointer: number) { if (!pointer) throw new Error(this.text(this.error) || 'The voice model could not start.'); }

  private text(pointer: number): string {
    if (!pointer) return '';
    const bytes = new Uint8Array(this.api.memory.buffer);
    return new TextDecoder().decode(bytes.subarray(pointer, bytes.indexOf(0, pointer)));
  }

  private with<T>(bytes: Uint8Array, use: (pointer: number) => T): T {
    const size = Math.max(1, bytes.length), pointer = this.api.tinyasr_alloc(size);
    // The memory may have grown, so its buffer is read after every allocation.
    new Uint8Array(this.api.memory.buffer).set(bytes, pointer);
    try { return use(pointer); } finally { this.api.tinyasr_dealloc(pointer, size); }
  }

  private withSamples<T>(samples: Float32Array, use: (pointer: number) => T): T {
    return this.with(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), use);
  }

  private withLanguage<T>(use: (pointer: number) => T): T { return this.with(new TextEncoder().encode(this.language + '\0'), use); }
}

export interface LiveSession { push(samples: Float32Array): LiveText; close(): void }
