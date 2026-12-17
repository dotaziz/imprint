import { computed, DestroyRef, inject, linkedSignal, signal, untracked } from '@angular/core';
import type { Recording } from '../../../shared/answers';
import { appStorage } from '../../storage';
import { requestJson, errorText } from '../../lib/api';
import { toWav } from './wav';

export const MAX_RECORDINGS = 4;
const MAX_SECONDS = 10 * 60;

function read(key: string): Recording[] {
  try {
    const value: unknown = JSON.parse(appStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter((entry): entry is Recording => typeof entry?.id === 'string' && typeof entry?.transcript === 'string').slice(0, MAX_RECORDINGS) : [];
  } catch { return []; }
}

export const recordingAudio = (id: string) => '/api/voice/recordings/' + encodeURIComponent(id) + '/audio';

async function upload(blob: Blob): Promise<Recording> {
  return requestJson<Recording>('/api/voice/recordings', { method: 'POST', body: await toWav(blob), headers: { 'Content-Type': 'audio/wav' } },
    { timeoutMs: 180_000, fallbackError: 'Could not transcribe the recording. Try again.' });
}

/**
 * useRecordings: spoken answers for one draft. The audio is recorded and transcribed on this computer; only saved
 * recordings are kept. `owner` is a getter (React re-keyed by owner). Call in an injection context.
 */
export function injectRecordings(owner: () => string) {
  const key = computed(() => 'imprint:recordings:' + owner());
  const recordings = linkedSignal(() => read(key()));
  const error = linkedSignal({ source: key, computation: () => '' });
  const listening = signal(false);
  const busy = signal(false);
  let recorder: MediaRecorder | null = null;
  let limit = 0;

  inject(DestroyRef).onDestroy(() => {
    window.clearTimeout(limit);
    const active = recorder;
    recorder = null;
    active?.stream.getTracks().forEach(track => track.stop());
    if (active?.state === 'recording') active.stop();
  });

  function save(next: Recording[], target = untracked(key)) {
    appStorage.setItem(target, JSON.stringify(next));
    if (target === untracked(key)) recordings.set(next);
  }

  async function start() {
    if (untracked(listening) || untracked(busy) || untracked(recordings).length >= MAX_RECORDINGS) return;
    error.set('');
    // The draft the recording belongs to, even if the owner changes while it is transcribed.
    const target = untracked(key);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record audio.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      const chunks: Blob[] = [];
      const media = new MediaRecorder(stream);
      media.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      media.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        window.clearTimeout(limit);
        if (recorder !== media) return;
        recorder = null;
        listening.set(false);
        void finish(new Blob(chunks, { type: media.mimeType }), target);
      };
      recorder = media;
      media.start();
      listening.set(true);
      limit = window.setTimeout(() => stop(), MAX_SECONDS * 1000);
    } catch (failure) {
      error.set(failure instanceof DOMException && failure.name === 'NotAllowedError' ? 'Microphone permission was denied.' : errorText(failure));
    }
  }

  function stop() { if (recorder?.state === 'recording') recorder.stop(); }

  async function finish(blob: Blob, target: string) {
    busy.set(true);
    try {
      const recording = await upload(blob);
      save([...read(target), recording].slice(0, MAX_RECORDINGS), target);
    } catch (failure) { error.set(errorText(failure)); }
    finally { busy.set(false); }
  }

  return {
    recordings: recordings.asReadonly(), listening: listening.asReadonly(), busy: busy.asReadonly(), error: error.asReadonly(),
    setError: (message: string) => error.set(message), start, stop,
    remove: (index: number) => save(untracked(recordings).filter((_, i) => i !== index)),
    clear: () => save([]),
    transcript: computed(() => recordings().map(recording => recording.transcript).join('\n')),
  };
}
export type Recordings = ReturnType<typeof injectRecordings>;
