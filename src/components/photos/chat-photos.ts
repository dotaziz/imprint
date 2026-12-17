import { computed, effect, signal, untracked, type Signal } from '@angular/core';
import { appStorage } from '../../storage';
import { photoLimitError } from '../../../shared/photos';

function read(key: string): string[] {
  try {
    const value: unknown = JSON.parse(appStorage.getItem(key) || '[]');
    return Array.isArray(value) && value.every(image => typeof image === 'string') && !photoLimitError(value) ? value : [];
  } catch { return []; }
}

/**
 * useChatPhotos: photos attached to the next message, kept per owner in storage. `owner` is a signal-like getter
 * (React re-keyed by owner). Call in an injection context.
 */
export function injectChatPhotos(owner: () => string) {
  const key = computed(() => 'imprint:chatPhotos:' + owner());
  const drafts = signal<Record<string, string[]>>({});
  const error = signal('');
  const busy = signal(false);
  effect(() => { key(); untracked(() => { error.set(''); busy.set(false); }); });
  const images = computed(() => drafts()[key()] ?? read(key()));
  function update(next: string[]) {
    const current = untracked(key);
    appStorage.setItem(current, JSON.stringify(next));
    drafts.update(values => ({ ...values, [current]: next }));
  }
  function add(added: string[]) {
    const next = [...untracked(images), ...added];
    const problem = photoLimitError(next);
    if (problem) { error.set(problem); return false; }
    update(next); error.set(''); return true;
  }
  return {
    key: key as Signal<string>,
    images,
    hasImages: computed(() => images().length > 0),
    add,
    remove: (index: number) => update(untracked(images).filter((_, i) => i !== index)),
    clear: () => update([]),
    error: error.asReadonly(), setError: (message: string) => error.set(message),
    busy: busy.asReadonly(), setBusy: (value: boolean) => busy.set(value),
  };
}
export type ChatPhotos = ReturnType<typeof injectChatPhotos>;

export async function readPhoto(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG, or WebP photo.');
  if (file.size > 15_000_000) throw new Error('Choose a photo under 15 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = url; await image.decode();
    const scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not open this photo.');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', .84);
  } finally { URL.revokeObjectURL(url); }
}
