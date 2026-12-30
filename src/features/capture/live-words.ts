import type { LiveText } from '../../../shared/answers';
import { requestJson } from '../../lib/api';
import { VOICE_SAMPLE_RATE } from './wav';

const SEND_MS = 300;
/** Audio kept while the transcriber is behind or still starting. */
const MAX_WAITING_SAMPLES = VOICE_SAMPLE_RATE * 60;

export interface LiveWords {
  /** The learner stopped speaking: writes the words still waiting, then ends. Never rejects. */
  finish(): Promise<void>;
  /** Ends at once; words still waiting are dropped. */
  stop(): void;
}

function pcm(chunks: Float32Array[]): ArrayBuffer {
  const samples = new Int16Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) for (const value of chunk) samples[offset++] = Math.max(-1, Math.min(1, value)) * 0x7fff;
  return samples.buffer;
}

/**
 * Sends the microphone to the local transcriber while it records and reports the words so far. An extra on top of the
 * recording: when it fails the recording goes on, and its transcript still arrives at the end.
 */
export function liveWords(stream: MediaStream, onText: (text: LiveText) => void, onBehind: (seconds: number) => void): LiveWords {
  let stopped = false, session = '', waiting: Float32Array[] = [], waitingSamples = 0;
  let context: AudioContext | undefined, ending = false, unwritten = 0;

  function closeMicrophone() { if (context && context.state !== 'closed') void context.close(); }

  function stop() {
    if (stopped) return;
    stopped = true;
    waiting = [];
    closeMicrophone();
    if (session) requestJson('/api/voice/live/' + session, { method: 'DELETE' }).catch(failed);
  }

  function failed(error: unknown) {
    console.warn('Live words stopped:', error);
    stop();
  }

  /** One request at a time: while the transcriber is busy, audio gathers for the next one. */
  async function send() {
    while (!stopped) {
      const last = ending;
      if (waiting.length) {
        const taken = waitingSamples;
        const body = pcm(waiting);
        waiting = [];
        waitingSamples = 0;
        const text = await requestJson<LiveText>('/api/voice/live/' + session, { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } }, { timeoutMs: 60_000 });
        if (stopped) return;
        unwritten -= taken;
        onText(text);
        onBehind(unwritten / VOICE_SAMPLE_RATE);
      }
      if (last) return stop();
      await new Promise(resolve => window.setTimeout(resolve, SEND_MS));
    }
  }

  async function start() {
    context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE });
    await context.audioWorklet.addModule('/live-words-worklet.js');
    if (stopped) return;
    const microphone = new AudioWorkletNode(context, 'live-words', { numberOfOutputs: 0 });
    microphone.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (stopped || ending) return;
      waiting.push(data);
      waitingSamples += data.length;
      unwritten += data.length;
      onBehind(unwritten / VOICE_SAMPLE_RATE);
      if (waitingSamples > MAX_WAITING_SAMPLES) failed(new Error('The transcriber is too far behind.'));
    };
    context.createMediaStreamSource(stream).connect(microphone);
    const { id } = await requestJson<{ id: string }>('/api/voice/live', { method: 'POST' }, { timeoutMs: 60_000 });
    session = id;
    // Stopped while the session was starting: stop() had no session to end yet.
    if (stopped) return void await requestJson('/api/voice/live/' + id, { method: 'DELETE' });
    await send();
  }

  const done = start().catch(failed);
  return { stop, finish: () => { ending = true; closeMicrophone(); return done; } };
}
