import { Injectable, signal } from '@angular/core';
import type { AppState } from '../../shared/types';
import { api, errorText } from '../lib/api';

/**
 * useAppState: the learner's profile and saved settings; the frame waits for them before showing a page.
 * Also holds App's `actionError` (shown on Home and passed to Settings in React), so features can set it.
 */
@Injectable({ providedIn: 'root' })
export class AppStateStore {
  private readonly _state = signal<AppState | null>(null);
  private readonly _loadError = signal('');
  private readonly _actionError = signal('');
  readonly state = this._state.asReadonly();
  readonly loadError = this._loadError.asReadonly();
  readonly actionError = this._actionError.asReadonly();

  constructor() {
    void this.load();
  }

  async load() {
    this._loadError.set('');
    try { this._state.set(await api<AppState>('/api/state', undefined, 30000)); }
    catch (error) { this._loadError.set(errorText(error)); }
  }

  /** React's setState: a value or an updater. */
  setState(next: AppState | null | ((current: AppState | null) => AppState | null)) {
    this._state.set(typeof next === 'function' ? next(this._state()) : next);
  }

  setActionError(message: string) {
    this._actionError.set(message);
  }
}
