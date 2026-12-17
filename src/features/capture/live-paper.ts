import { effect, linkedSignal, untracked } from '@angular/core';
import type { CameraController } from '../../camera';
import { requestJson } from '../../lib/api';
import type { LearningWatchReply, LearningWatchRequest } from '../../../shared/learning';
import { change, grayOf, problemOf, sharpness, Stillness, type FrameProblem, type Gray } from './frames';

/*
 * useLivePaper as inject functions. Arguments that changed between React renders are getters, read inside effects,
 * so call these in an injection context (field initializer or constructor).
 */

const SHARP_TRIES = 5, SHARP_GAP_MS = 140;
const STILL_POLL_MS = 500;
export const WATCH_EVERY_MS = 20_000;
/** Below this, the page has not changed since the last look and nothing is sent. */
const WATCH_MIN_CHANGE = 2;

const pause = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

/** The crispest of a few frames taken in quick succession, and whether it looks readable at all. */
export async function sharpFrame(camera: CameraController): Promise<{ image: string; problem: FrameProblem | null } | null> {
  let best: { image: string; gray: Gray; score: number } | null = null;
  for (let attempt = 0; attempt < SHARP_TRIES; attempt++) {
    if (attempt) await pause(SHARP_GAP_MS);
    const image = camera.capture(.9, 1800);
    if (!image) continue;
    const gray = await grayOf(image);
    const score = sharpness(gray);
    if (!best || score > best.score) best = { image, gray, score };
  }
  return best && { image: best.image, problem: problemOf(best.gray) };
}

function injectFrames(camera: () => CameraController | undefined, enabled: () => boolean, everyMs: number, onFrame: (gray: Gray, lens: CameraController) => void | Promise<void>) {
  effect(onCleanup => {
    const lens = camera();
    if (!lens || !enabled() || !lens.active()) return;
    let busy = false, live = true;
    const timer = window.setInterval(() => {
      if (busy || document.hidden) return;
      const image = lens.capture(.6, 240);
      if (!image) return;
      busy = true;
      void grayOf(image, 80).then(gray => live ? untracked(() => onFrame(gray, lens)) : undefined).catch(() => undefined).finally(() => { busy = false; });
    }, everyMs);
    onCleanup(() => { live = false; window.clearInterval(timer); });
  });
}

/** useStillCheck: calls onStill once the page settles after writing. Only frames this device sees; nothing is sent. */
export function injectStillCheck(camera: () => CameraController | undefined, enabled: () => boolean, onStill: () => void) {
  let stillness = new Stillness();
  effect(() => { enabled(); camera()?.active(); stillness = new Stillness(); });
  injectFrames(camera, enabled, STILL_POLL_MS, gray => { if (stillness.push(gray, Date.now())) onStill(); });
}

/** "Watch while I work": about one frame every 20 s, sent only when the page changed. After a failed look, watching stops until key changes rather than retrying every 20 s. */
function injectLooks(camera: () => CameraController | undefined, key: () => string, enabled: () => boolean, look: (image: string) => Promise<void>) {
  const failed = linkedSignal({ source: key, computation: () => false });
  let sent: Gray | null = null;
  effect(() => { key(); sent = null; });
  injectFrames(camera, () => enabled() && !failed(), WATCH_EVERY_MS, async (gray, lens) => {
    if (problemOf(gray) === 'blank' || (sent && change(sent, gray) < WATCH_MIN_CHANGE)) return;
    const image = lens.capture(.8, 1400);
    if (!image) return;
    sent = gray;
    try { await look(image); } catch { failed.set(true); }
  });
  return failed.asReadonly();
}

/** useWatch: watching a question gives a hint that never gives the answer. */
export function injectWatch(camera: () => CameraController | undefined, itemId: () => string, enabled: () => boolean) {
  const hint = linkedSignal({ source: itemId, computation: () => '' });
  const used = linkedSignal({ source: itemId, computation: () => false });
  const failed = injectLooks(camera, itemId, enabled, async image => {
    const reply = await requestJson<{ hint: string | null }>('/api/answers/watch', { method: 'POST', body: JSON.stringify({ itemId: untracked(itemId), image }) }, { timeoutMs: 120_000 });
    if (reply.hint) { hint.set(reply.hint); used.set(true); }
  });
  return { hint: hint.asReadonly(), used: used.asReadonly(), failed, dismiss: () => hint.set('') };
}

/** useConversationWatch: a useful remark arrives as Imprint's message, so only whether watching failed is returned. */
export function injectConversationWatch(camera: () => CameraController | undefined, enabled: () => boolean, where: () => Omit<LearningWatchRequest, 'image'>) {
  return injectLooks(camera, () => `${where().workspaceId ?? ''}:${where().passage?.threadId ?? ''}`, enabled, async image => {
    await requestJson<LearningWatchReply>('/api/learning/watch', { method: 'POST', body: JSON.stringify({ ...untracked(where), image }) }, { timeoutMs: 120_000 });
  });
}
