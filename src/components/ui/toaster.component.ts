import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { errorText } from '../../lib/api';
import { UiButtonComponent } from './button.component';
import { ToastStore, type Toast } from './toast.store';

const SHOWN_MS = 8000;

/** Shows ToastStore's message. The clock stops while the pointer or the focus is on it. */
@Component({
  selector: 'app-ui-toaster',
  imports: [UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-toaster', role: 'status', 'aria-live': 'polite' },
  template: `@if (toasts.current(); as toast) {
    <div class="ui-toast" (pointerenter)="held.set(true)" (pointerleave)="held.set(false)" (focusin)="held.set(true)" (focusout)="held.set(false)">
      <span class="ui-toast-message">{{ toast.message }}</span>
      @if (toast.action; as action) { <button appUiButton variant="ghost" size="sm" [loading]="busy()" (click)="run(toast)">{{ action.label }}</button> }
      <button appUiButton variant="icon" aria-label="Dismiss" (click)="toasts.dismiss(toast.id)"><svg lucideX [size]="14" /></button>
    </div>
  }`,
})
export class UiToasterComponent {
  protected readonly toasts = inject(ToastStore);
  protected readonly held = signal(false);
  protected readonly busy = signal(false);

  constructor() {
    effect(onCleanup => {
      const toast = this.toasts.current();
      // A dismissed message takes the pointer with it, without a pointerleave.
      if (!toast) { this.held.set(false); return; }
      if (this.held() || this.busy()) return;
      const timer = window.setTimeout(() => this.toasts.dismiss(toast.id), SHOWN_MS);
      onCleanup(() => window.clearTimeout(timer));
    });
  }

  protected async run(toast: Toast) {
    if (this.busy()) return;
    this.busy.set(true);
    try { await toast.action?.run(); this.toasts.dismiss(toast.id); }
    catch (failure) { this.toasts.show(errorText(failure)); }
    finally { this.busy.set(false); }
  }
}
