import { computed, inject, signal } from '@angular/core';
import type { LearningWatchRequest } from '../../../shared/learning';
import type { ComposerCaptureFactory, ComposerTaken } from '../../app/shell-ports';
import { PreferencesStore } from '../settings/preferences.store';
import { injectCaptureState } from './capture';
import { injectConversationWatch } from './live-paper';

/**
 * useComposerCapture: photos, the live page, voice and notes pages for a message to Imprint. Notes pages and phone sends
 * land here only while the composer has focus. where: the conversation a "watch while I work" remark belongs to.
 * shortcuts: P, U and V, for the one conversation on screen. Arguments are getters; call in an injection context.
 * Satisfies ComposerCaptureLike (app/shell-ports.ts); `composerCapture` is bound to COMPOSER_CAPTURE.
 */
export function injectComposerCapture(owner: () => string, where: () => Omit<LearningWatchRequest, 'image'>, options: () => { shortcuts?: boolean } = () => ({})) {
  const focused = signal(false);
  const capture = injectCaptureState(owner, () => '', () => undefined, () => focused() ? {} : null);
  const preferences = inject(PreferencesStore).preferences;
  injectConversationWatch(() => capture.lens, () => preferences().watchWhileWorking && capture.camera(), where);
  const { photos, voice } = capture;

  /** What goes with the message. With the camera live, its sharpest readable frame is taken first. */
  async function take(): Promise<ComposerTaken | null> {
    let images = photos.images();
    if (capture.live()) {
      const kept = await capture.snap().catch(() => null);
      if (!kept) return null;
      images = [...images, kept];
    }
    return { images, recordingIds: voice.recordings().map(recording => recording.id), heard: capture.heard().join('\n\n') };
  }
  return {
    ...capture,
    custom: true as const,
    shortcuts: computed(() => !!options().shortcuts),
    setFocused: (value: boolean) => focused.set(value),
    take,
    hasWork: computed(() => photos.images().length > 0 || voice.recordings().length > 0 || capture.heard().length > 0 || capture.live()),
    settling: computed(() => photos.busy() || voice.busy() || voice.listening() || !!voice.editing()),
    voiceError: voice.error,
    setVoiceError: voice.setError,
    clear: () => { capture.clear(); capture.setCamera(false); },
  };
}
export type ComposerCapture = ReturnType<typeof injectComposerCapture>;

/** For featureProviders: `{ provide: COMPOSER_CAPTURE, useValue: composerCapture }`. */
export const composerCapture: ComposerCaptureFactory = (key, context, options) => injectComposerCapture(key, context, options);
