import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { LiveText, TranscriptSegment } from '../shared/answers.js';
import { sentences, VoiceEngine, type LiveSession } from './voice-engine.js';
import { downloadVoiceModel, voiceModelDir } from './voice-models.js';
import { VOICE_SAMPLE_RATE } from './voice-wav.js';

export type VoiceRequest =
  | { type: 'load' }
  | { type: 'transcribe'; audio: Float32Array; language: string }
  | { type: 'live-start'; session: string; language: string }
  | { type: 'live-push'; session: string; audio: Float32Array }
  | { type: 'live-close'; session: string };
export type VoiceReply = { id: number; segments?: TranscriptSegment[]; live?: LiveText; error?: string };
export type VoiceProgress = { progress: { received: number; total: number } };

/** A page that closed mid-recording never says so; its session goes when the next one starts. */
const ABANDONED_MS = 60_000;
const PROGRESS_MS = 250;
const { cacheDir } = workerData as { cacheDir: string };
const engines = new Map<string, Promise<VoiceEngine>>();
let reportedAt = 0;
const download = () => downloadVoiceModel(cacheDir, (received, total) => {
  if (Date.now() - reportedAt < PROGRESS_MS && received < total) return;
  reportedAt = Date.now();
  parentPort!.postMessage({ progress: { received, total } } satisfies VoiceProgress);
});
const live = new Map<string, { session: LiveSession; usedAt: number }>();

function engineFor(language: string): Promise<VoiceEngine> {
  const known = engines.get(language);
  if (known) return known;
  const engine = (async () => {
    await download();
    const [wasm, pack, vad] = await Promise.all(['tinyasr.wasm', `${language}.tzf`, 'silero_vad.onnx'].map(name => readFile(join(voiceModelDir(cacheDir), name))));
    return new VoiceEngine(await WebAssembly.compile(wasm), pack, vad, language);
  })();
  engines.set(language, engine);
  engine.catch(() => engines.delete(language));
  return engine;
}

function close(id: string) {
  live.get(id)?.session.close();
  live.delete(id);
}

async function answer(request: VoiceRequest): Promise<Omit<VoiceReply, 'id'>> {
  switch (request.type) {
    case 'load': await download(); return {};
    case 'transcribe': {
      const words = (await engineFor(request.language)).transcribe(request.audio);
      return { segments: sentences(words, request.audio.length / VOICE_SAMPLE_RATE) };
    }
    case 'live-start': {
      const engine = await engineFor(request.language);
      for (const [id, { usedAt }] of live) if (Date.now() - usedAt > ABANDONED_MS) close(id);
      live.set(request.session, { session: engine.live(), usedAt: Date.now() });
      return {};
    }
    case 'live-push': {
      const entry = live.get(request.session);
      if (!entry) throw new Error('This live recording has ended.');
      const text = entry.session.push(request.audio);
      entry.usedAt = Date.now();
      return { live: text };
    }
    case 'live-close': close(request.session); return {};
  }
}

parentPort!.on('message', async ({ id, ...request }: VoiceRequest & { id: number }) => {
  try { parentPort!.postMessage({ id, ...await answer(request as VoiceRequest) }); }
  catch (error) {
    // A WebAssembly trap leaves the engine's memory in an unknown state: load it afresh next time.
    if (error instanceof WebAssembly.RuntimeError) { engines.clear(); live.clear(); }
    parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
