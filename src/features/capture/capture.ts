import { computed, inject, linkedSignal, signal, untracked } from '@angular/core';
import { injectChatPhotos } from '../../components/photos/chat-photos';
import { injectCamera } from '../../camera';
import type { WaitingAnswer } from '../../../shared/devices';
import { photoLimitError } from '../../../shared/photos';
import { PreferencesStore } from '../settings/preferences.store';
import { injectAnswerInbox } from '../devices/answer-inbox';
import { sharpFrame } from './live-paper';
import { injectRecordings } from './recordings';

/*
 * Capture.tsx's hooks as inject functions (call in an injection context). React's arguments become getters:
 *   injectCaptureState(() => key, () => text, value => setText(value), () => waiting)
 *   injectCheck(capture, images => …, () => answeredInBlock)
 * State members are signals: capture.photos.images(), capture.camera(), capture.ready() …
 */

/**
 * useCaptureState: a capture whose typed text lives outside practice drafts. Typing is offered only when the
 * accessibility setting allows it. waiting: null once the answer is checked, so nothing more lands in it.
 */
export function injectCaptureState(photosKey: () => string, text: () => string, setText: (value: string) => void, waiting?: () => Omit<WaitingAnswer, 'key'> | null | undefined) {
  const photos = injectChatPhotos(photosKey);
  const voice = injectRecordings(photosKey);
  const lens = injectCamera();
  const preferences = inject(PreferencesStore).preferences;
  // Lazy, like React's useState initializer: required inputs behind `text` are not set yet while the component is constructed.
  const typingState = linkedSignal({ source: photosKey, computation: (_key, previous) => previous?.value ?? !!untracked(text) });
  const camera = signal(false);
  const canType = computed(() => preferences().typingAnswers);
  const typed = computed(() => canType() ? text().trim() : '');
  const live = computed(() => camera() && lens.active());
  const heard = signal<string[]>([]);
  const earlierPages = signal<string[]>([]);
  let notesPage: string[] = [];

  /** The sharpest frame from the live page, kept only if it looks readable. */
  async function snap(): Promise<string | null> {
    const frame = await sharpFrame(lens);
    if (!frame) { photos.setError('The camera picture is not ready yet. Try again.'); return null; }
    if (frame.problem) { photos.setError("Couldn't read the page. Hold it flat and still, in good light."); return null; }
    if (!photos.add([frame.image])) return null;
    camera.set(false);
    return frame.image;
  }

  /** A later notes page replaces the one in the draft; the earlier one is kept with the answer. */
  function receivePage(images: string[]) {
    const current = untracked(photos.images);
    const previous = notesPage.filter(image => current.includes(image));
    const kept = current.filter(image => !previous.includes(image));
    const problem = photoLimitError([...kept, ...images]);
    if (problem) { photos.setError(problem); return; }
    photos.clear();
    photos.add([...kept, ...images]);
    notesPage = images;
    earlierPages.update(pages => [...pages, ...previous]);
  }

  injectAnswerInbox(() => {
    const target = waiting?.();
    return target === null ? null : { key: photosKey(), ...target };
  }, delivery => {
    if (delivery.source === 'folder') receivePage(delivery.images); else photos.add(delivery.images);
    const transcript = delivery.transcript?.trim();
    if (transcript) heard.update(current => [...current, transcript]);
  });

  return {
    photos, voice, lens, text, typed, canType,
    heard: heard.asReadonly(), earlierPages: earlierPages.asReadonly(),
    removeHeard: (index: number) => { voice.edit(null); heard.update(current => current.filter((_, i) => i !== index)); },
    correctHeard: async (key: string, text: string) => heard.update(current => current.map((words, i) => heardKey(i) === key ? text : words)),
    typing: computed(() => canType() && typingState()),
    camera: camera.asReadonly(), live,
    setCamera: (on: boolean) => camera.set(on),
    setText, snap,
    startTyping: () => { camera.set(false); typingState.set(true); },
    ready: computed(() => !photos.busy() && !voice.busy() && !voice.listening() && !voice.editing()
      && (!!typed() || photos.images().length > 0 || voice.recordings().length > 0 || heard().length > 0 || live())),
    clear: () => { photos.clear(); voice.clear(); heard.set([]); earlierPages.set([]); notesPage = []; },
  };
}
/** Names a phone video's words while they are being corrected (voice.editing). */
export const heardKey = (index: number) => 'heard-' + index;
export type Capture = ReturnType<typeof injectCaptureState>;

/** Everything the learner said: phone videos and recordings, as transcripts. */
export const spokenWords = (capture: Capture) => [...capture.heard(), capture.voice.transcript()].filter(Boolean).join('\n\n');

/** useCheck: live paper takes the sharpest frame and keeps it only if the page looks readable, then hands every photo on. */
export function injectCheck(capture: Capture, onReady: (images: string[]) => void, answeredInBlock: () => boolean = () => false) {
  const checking = signal(false);
  async function check(then = onReady) {
    if (!(capture.ready() || answeredInBlock()) || checking()) return;
    let images = capture.photos.images();
    if (capture.live()) {
      checking.set(true);
      const kept = await capture.snap().catch(() => null);
      checking.set(false);
      if (!kept) return;
      images = [...images, kept];
    }
    capture.setCamera(false);
    then(images);
  }
  return { check, checking: checking.asReadonly() };
}
