import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import type { MindMap } from '../../../shared/mindmaps';
import { requestJson } from '../../lib/api';

const READING_POLL_MS = 4000, IDLE_POLL_MS = 60_000;

export const sketchSeen = (id: string) => requestJson<MindMap>('/api/mindmaps/' + encodeURIComponent(id) + '/seen', { method: 'POST', body: '{}' }, { timeoutMs: 15_000 });

/**
 * useSketches: mind maps from memory that still need the learner: being read, or read and not yet looked at.
 * Polls from first injection (App.tsx called the hook once; registered in featureEffects).
 */
@Injectable({ providedIn: 'root' })
export class SketchesStore {
  private readonly _sketches = signal<MindMap[]>([]);
  readonly sketches = this._sketches.asReadonly();

  constructor() {
    let live = true, timer = 0;
    const load = () => requestJson<MindMap[]>('/api/mindmaps', { cache: 'no-store' }, { timeoutMs: 15_000 }).then(list => {
      if (!live) return;
      this._sketches.set(list);
      timer = window.setTimeout(load, list.some(map => map.status === 'pending') ? READING_POLL_MS : IDLE_POLL_MS);
    }, () => { if (live) timer = window.setTimeout(load, IDLE_POLL_MS); });
    const onFocus = () => { window.clearTimeout(timer); void load(); };
    void load();
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => { live = false; window.clearTimeout(timer); window.removeEventListener('focus', onFocus); });
  }
}
