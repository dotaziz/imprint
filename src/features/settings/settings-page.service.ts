import { Injectable, signal } from '@angular/core';

/** Reports a change's save to the section's status line. Resolve false, or reject, when it failed; the section shows its own error. */
export type TrackSave = <T>(work: Promise<T>) => Promise<T>;

export type SaveState = 'idle' | 'saving' | 'saved';
const SAVED_SHOWN_MS = 4000;

/**
 * SettingsPageContext + SaveStatusContext: what the Settings view received from App (memoryRevision, discuss, actionError) and
 * the current section's save status. Provided by SettingsComponent; sections inject it. The settings controller and learning
 * state come from SettingsStore and LearningStore directly.
 */
@Injectable()
export class SettingsPageService {
  readonly memoryRevision = signal('');
  readonly actionError = signal('');
  readonly discuss = signal<(text: string) => void>(() => undefined);

  private readonly _saveState = signal<SaveState>('idle');
  readonly saveState = this._saveState.asReadonly();
  private latest = 0;
  private timer = 0;

  /** A new section: forget the previous one's save. */
  resetSave() {
    this.latest++;
    this.setState('idle');
  }

  readonly track: TrackSave = work => {
    const ticket = ++this.latest;
    this.setState('saving');
    const settle = (next: SaveState) => { if (ticket === this.latest) this.setState(next); };
    work.then(result => settle(result === false ? 'idle' : 'saved'), () => settle('idle'));
    return work;
  };

  dispose() {
    window.clearTimeout(this.timer);
  }

  private setState(next: SaveState) {
    window.clearTimeout(this.timer);
    this._saveState.set(next);
    if (next === 'saved') this.timer = window.setTimeout(() => this._saveState.set('idle'), SAVED_SHOWN_MS);
  }
}
