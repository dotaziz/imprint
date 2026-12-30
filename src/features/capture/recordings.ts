import { computed, DestroyRef, inject, linkedSignal, signal, untracked } from '@angular/core';
import type { LiveText, Recording } from '../../../shared/answers';
import { appStorage } from '../../storage';
import { requestJson, errorText } from '../../lib/api';
import { liveWords, type LiveWords } from './live-words';
import { micLevel } from './mic-level';
import { VoiceModelStore } from './voice-model.store';
import { toWav } from './wav';

export const MAX_RECORDINGS = 4;
const MAX_SECONDS = 10 * 60;
const LEVELS_SHOWN = 24;
/** The saved transcript does not wait longer than this for the last live words. */
const LAST_WORDS_MS = 8000;
const BEHIND_SECONDS = 1.2;
const SILENT_LEVELS: readonly number[] = Array<number>(LEVELS_SHOWN).fill(0);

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
  const live = signal<LiveText | null>(null);
  const levels = signal(SILENT_LEVELS);
  const seconds = signal(0);
  /** The words shown are noticeably behind the learner's voice. */
  const behind = signal(false);
  /** Voice was pressed before its model is on this computer: VoiceSetup is shown. */
  const setup = signal(false);
  /** Whose words are being corrected: a recording's id, or any other key the caller uses. One at a time. */
  const editing = linkedSignal<string, string | null>({ source: key, computation: () => null });
  const model = inject(VoiceModelStore);
  let words: LiveWords | null = null;
  let stopLevel: (() => void) | null = null;
  let starting = false;
  let gone = false;
  let recorder: MediaRecorder | null = null;
  let limit = 0;

  inject(DestroyRef).onDestroy(() => {
    gone = true;
    window.clearTimeout(limit);
    endLive();
    const active = recorder;
    recorder = null;
    active?.stream.getTracks().forEach(track => track.stop());
    if (active?.state === 'recording') active.stop();
  });

  function endLive() {
    words?.stop();
    words = null;
    stopLevel?.();
    stopLevel = null;
  }

  function save(next: Recording[], target = untracked(key)) {
    appStorage.setItem(target, JSON.stringify(next));
    if (target === untracked(key)) recordings.set(next);
  }

  async function start() {
    if (starting || untracked(listening) || untracked(busy) || untracked(recordings).length >= MAX_RECORDINGS) return;
    starting = true;
    error.set('');
    try {
      const state = await model.load();
      if (gone) return;
      if (!state) error.set(untracked(model.error));
      else if (state !== 'ready') setup.set(true);
      else { setup.set(false); await record(); }
    } finally { starting = false; }
  }

  async function record() {
    live.set(null);
    levels.set(SILENT_LEVELS);
    seconds.set(0);
    behind.set(false);
    // The draft the recording belongs to, even if the owner changes while it is transcribed.
    const target = untracked(key);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record audio.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      if (gone) { stream.getTracks().forEach(track => track.stop()); return; }
      const chunks: Blob[] = [];
      const media = new MediaRecorder(stream);
      media.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      media.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        window.clearTimeout(limit);
        if (recorder !== media) return;
        recorder = null;
        stopLevel?.();
        stopLevel = null;
        listening.set(false);
        void finish(new Blob(chunks, { type: media.mimeType }), target);
      };
      recorder = media;
      media.start();
      listening.set(true);
      stopLevel = micLevel(stream, (level, elapsed) => { levels.update(current => [...current.slice(1), level]); seconds.set(elapsed); });
      words = liveWords(stream, text => live.set(text), late => behind.set(late > BEHIND_SECONDS));
      limit = window.setTimeout(() => stop(), MAX_SECONDS * 1000);
    } catch (failure) {
      error.set(failure instanceof DOMException && failure.name === 'NotAllowedError' ? 'Microphone permission was denied.' : errorText(failure));
    }
  }

  function stop() { if (recorder?.state === 'recording') recorder.stop(); }

  async function finish(blob: Blob, target: string) {
    busy.set(true);
    try {
      // First, so what was said is all on screen while the saved transcript is made.
      await Promise.race([words?.finish(), new Promise(resolve => window.setTimeout(resolve, LAST_WORDS_MS))]);
      endLive();
      if (gone) return;
      const recording = await upload(blob);
      save([...read(target), recording].slice(0, MAX_RECORDINGS), target);
    } catch (failure) { error.set(errorText(failure)); }
    finally { busy.set(false); live.set(null); }
  }

  /** Saves the learner's wording; rejects with the reason. */
  async function correct(id: string, transcript: string) {
    const target = untracked(key);
    const recording = await requestJson<Recording>('/api/voice/recordings/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ transcript }), headers: { 'Content-Type': 'application/json' } },
      { fallbackError: 'Could not save your correction. Try again.' });
    save(read(target).map(entry => entry.id === id ? recording : entry), target);
  }

  return {
    editing: editing.asReadonly(), edit: (what: string | null) => editing.set(what), correct,
    recordings: recordings.asReadonly(), listening: listening.asReadonly(), busy: busy.asReadonly(), behind: behind.asReadonly(), live: live.asReadonly(), levels: levels.asReadonly(), seconds: seconds.asReadonly(), setup: setup.asReadonly(), error: error.asReadonly(),
    setError: (message: string) => error.set(message), start, stop, closeSetup: () => setup.set(false),
    remove: (index: number) => {
      if (untracked(recordings)[index]?.id === untracked(editing)) editing.set(null);
      save(untracked(recordings).filter((_, i) => i !== index));
    },
    clear: () => { editing.set(null); save([]); },
    transcript: computed(() => recordings().map(recording => recording.transcript).join('\n')),
  };
}
export type Recordings = ReturnType<typeof injectRecordings>;
