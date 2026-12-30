import { computed, Injectable, signal } from '@angular/core';
import type { VoiceModelStatus } from '../../../shared/answers';
import { errorText, requestJson } from '../../lib/api';

const POLL_MS = 1000;

/** Whether the local voice model is here, and its download. Shared by Settings and every Voice button. */
@Injectable({ providedIn: 'root' })
export class VoiceModelStore {
  private readonly _status = signal<VoiceModelStatus | null>(null);
  private readonly requestError = signal('');
  readonly status = this._status.asReadonly();
  readonly error = computed(() => this.requestError() || this._status()?.error || '');
  private timer = 0;

  /** The state now; undefined when it could not be read (see `error`). */
  readonly load = () => this.request();
  readonly download = () => this.request({ method: 'POST', body: '{}' });

  private async request(init?: RequestInit): Promise<VoiceModelStatus['state'] | undefined> {
    window.clearTimeout(this.timer);
    try {
      const next = await requestJson<VoiceModelStatus>('/api/voice/model', { cache: 'no-store', ...init }, { timeoutMs: 15_000 });
      this.requestError.set('');
      this._status.set(next);
      if (next.state === 'downloading') this.poll();
      return next.state;
    } catch (failure) {
      this.requestError.set(errorText(failure));
      if (this._status()?.state === 'downloading') this.poll();
      return undefined;
    }
  }

  private poll() {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.load(), POLL_MS);
  }
}
