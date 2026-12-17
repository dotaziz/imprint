import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { LearningView } from '../shared/learning';
import { learningApi, learningError, type PendingMainMessage } from './learning-api';
import { appStorage } from './storage';

export { learningApi, learningError, type PendingMainMessage } from './learning-api';

const pendingKey = 'imprint:mainPending';
function savedPending(): PendingMainMessage[] {
  try { return (JSON.parse(appStorage.getItem(pendingKey) || '[]') as PendingMainMessage[])
    .filter(item => item.request?.id && (item.request?.message || item.request?.images?.length || item.request?.snapshotIds?.length || item.request?.passage)).map(item => ({ ...item, status: 'failed', error: 'Delivery was interrupted. Retry to check or resume this message.' })); }
  catch { return []; }
}

/**
 * useLearning as a root store: the main conversation, runs and proposals, kept live over /api/learning/events.
 * React's arguments become signals set by the frame: `setContext(mainOpen, betweenExercises)`.
 */
@Injectable({ providedIn: 'root' })
export class LearningStore {
  private readonly _data = signal<LearningView | null>(null);
  private readonly _error = signal('');
  private readonly _pending = signal<PendingMainMessage[]>(savedPending());
  private readonly mainOpen = signal(false);
  private readonly betweenExercises = signal(false);
  readonly data = this._data.asReadonly();
  readonly error = this._error.asReadonly();
  readonly pending = this._pending.asReadonly();
  readonly running = computed(() => this._data()?.runs.some(run => run.status === 'running' || run.status === 'queued') || false);

  private busy = false;
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private readonly streamUpdates = new Map<string, { content: string; version: number }>();
  private streamVersion = 0;
  private eventSource: EventSource | null = null;
  private acknowledged = new Set<string>();

  constructor() {
    effect(() => appStorage.setItem(pendingKey, JSON.stringify(this._pending())));
    void this.refresh();
    const stream = new EventSource('/api/learning/events');
    this.eventSource = stream;
    stream.addEventListener('change', () => { void this.refresh(); });
    stream.addEventListener('message', event => {
      const update = JSON.parse((event as MessageEvent).data) as { id: string; content: string; status: 'streaming' };
      this.streamUpdates.set(update.id, { content: update.content, version: ++this.streamVersion });
      this._data.update(current => current ? { ...current, messages: current.messages.map(message => message.id === update.id ? { ...message, ...update } : message) } : current);
    });
    // Reconcile after reconnects and refreshes, including server-owned work that
    // completed while this browser was asleep. This never delivers idle messages.
    const onFocus = () => { void this.refresh(); };
    window.addEventListener('focus', onFocus);
    inject(DestroyRef).onDestroy(() => { stream.close(); this.eventSource = null; window.removeEventListener('focus', onFocus); });

    const sending = computed(() => this._pending().some(item => item.status === 'sending'));
    effect(onCleanup => {
      if (!this.running() && !sending()) return;
      const interval = window.setInterval(() => { if (this.eventSource?.readyState !== EventSource.OPEN) void this.refresh(); }, 4000);
      onCleanup(() => window.clearInterval(interval));
    });

    const completedReviews = computed(() => this._data()?.runs.filter(run => run.kind === 'review' && run.status === 'complete').map(run => run.id).join('|') || '');
    const chatRunning = computed(() => this._data()?.runs.some(run => run.kind === 'chat' && (run.status === 'running' || run.status === 'queued')) || false);
    const available = computed(() => !!this._data());
    effect(() => {
      // A review can finish after the learner reaches Learning path or the main
      // chat. Deliver at that safe point, while never reacting mid-exercise.
      // Stable run IDs prevent SSE/refetch cycles from repeatedly calling idle.
      completedReviews();
      if (this.betweenExercises() && available() && !chatRunning()) void learningApi('/idle', {}).then(() => this.refresh()).catch(() => undefined);
    });
    const unreadDelivered = computed(() => this._data()?.messages.filter(message => message.proactive && message.deliveredAt && !message.readAt).map(message => message.id).join('|'));
    effect(() => {
      if (this.mainOpen() && unreadDelivered()) void learningApi('/read', {}).then(() => this.refresh()).catch(() => undefined);
    });
  }

  /** React's useLearning(mainOpen, betweenExercises) arguments. */
  setContext(mainOpen: boolean, betweenExercises = mainOpen) {
    this.mainOpen.set(mainOpen);
    this.betweenExercises.set(betweenExercises);
  }

  refresh(): Promise<void> {
    if (this.refreshing) { this.refreshAgain = true; return this.refreshing; }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        const version = this.streamVersion;
        try {
          const next = await learningApi<LearningView>('');
          next.messages = next.messages.map(message => {
            const update = this.streamUpdates.get(message.id);
            if (!update) return message;
            if ((message.status === 'complete' || message.status === 'failed') && update.version <= version) {
              this.streamUpdates.delete(message.id); return message;
            }
            return { ...message, content: update.content, status: 'streaming' };
          });
          this.acknowledged = new Set(next.messages.map(message => message.id));
          this._data.set(next); this._error.set('');
          this._pending.update(current => current.filter(item => !next.messages.some(message => message.id === item.request.id)));
        } catch (failure) { this._error.set(learningError(failure)); }
      } while (this.refreshAgain);
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  idle() {
    void learningApi('/idle', {}).then(() => this.refresh()).catch(() => undefined);
  }

  async deliver(item: PendingMainMessage) {
    if (this.busy) return;
    this.busy = true;
    this._pending.update(current => [...current.filter(other => other.request.id !== item.request.id), { ...item, status: 'sending', error: undefined }]);
    try { await learningApi('/chat', item.request); await this.refresh(); }
    catch (failure) {
      // A rejected retry of an already-saved message must not become an
      // unsent local message that locks the composer. Reconcile even on 409.
      untracked(() => this._pending.update(current => this.acknowledged.has(item.request.id)
        ? current.filter(other => other.request.id !== item.request.id)
        : current.map(other => other.request.id === item.request.id
          ? { ...other, status: 'failed', error: learningError(failure) } : other)));
      await this.refresh();
    }
    finally { this.busy = false; }
  }
}
