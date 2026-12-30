import { Injectable, signal } from '@angular/core';

export interface ToastAction { label: string; run: () => unknown }
export interface Toast { id: number; message: string; action?: ToastAction }

/** One short message at a time, at the foot of the window, with at most one action such as Undo. */
@Injectable({ providedIn: 'root' })
export class ToastStore {
  private readonly _current = signal<Toast | null>(null);
  readonly current = this._current.asReadonly();
  private next = 0;

  show(message: string, action?: ToastAction) { this._current.set({ id: ++this.next, message, action }); }
  dismiss(id?: number) { this._current.update(current => id === undefined || current?.id === id ? null : current); }
}
