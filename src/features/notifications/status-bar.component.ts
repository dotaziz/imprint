import { ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import type { AiPauseView } from '../../../shared/ai-pause';
import { LearningStore } from '../../learning.store';
import { LibraryStore } from '../library/library.store';

const POLL_MS = 30_000, LOST_POLL_MS = 3000;
const RESUMED_SHOWN_MS = 15_000;
/** A development proxy answers these for a server that is not there. */
const GATEWAY_ERRORS = new Set([502, 504]);

type Status = { kind: 'lost' | 'offline' | 'signIn' | 'pause'; message: string };

/**
 * The one place that says why Imprint cannot work right now, on every page: its server is gone, there is no internet, the
 * AI account is signed out, or its plan is spent. The most basic problem is shown alone, with one button.
 */
@Component({
  selector: 'app-status-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status', 'aria-live': 'polite' },
  template: `
    @if (status(); as current) {
      <div class="status-bar" [attr.data-kind]="current.kind">
        <p>{{ current.message }}</p>
        <button type="button" [disabled]="checking()" (click)="checkNow()">{{ checking() ? 'Checking…' : 'Check again' }}</button>
      </div>
    } @else if (resumed() !== null) {
      <div class="status-bar status-bar-done">
        <p>Your AI plan is working again. {{ resumed() === 1 ? 'Imprint restarted 1 saved piece of work.' : 'Imprint restarted ' + resumed() + ' saved pieces of work.' }}</p>
        <button type="button" (click)="resumed.set(null)">Dismiss</button>
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    .status-bar { display: flex; align-items: center; gap: 12px; padding: 8px 16px; background: var(--imprint-highlight); color: var(--imprint-text, inherit);
      border-bottom: 1px solid var(--imprint-border); font: 13px/1.4 var(--imprint-font-ui); }
    .status-bar-done { background: var(--imprint-accent-soft); }
    p { margin: 0; flex: 1; }
    button { font: inherit; font-weight: 600; background: none; border: 1px solid currentColor; border-radius: 6px; padding: 3px 10px; color: inherit; cursor: pointer; white-space: nowrap; }
    button:disabled { opacity: .6; cursor: default; }
  `,
})
export class StatusBarComponent {
  private readonly learning = inject(LearningStore);
  private readonly library = inject(LibraryStore);
  private readonly view = signal<AiPauseView | null>(null);
  private readonly lost = signal(false);
  private readonly online = signal(navigator.onLine);
  protected readonly resumed = signal<number | null>(null);
  protected readonly checking = signal(false);
  protected readonly status = computed<Status | null>(() => {
    const view = this.view();
    if (this.lost()) return { kind: 'lost', message: 'Imprint lost touch with its own server on this computer. Saved work is safe. It will reconnect by itself, or restart Imprint.' };
    if (!this.online()) return { kind: 'offline', message: 'No internet. You can read and look back; questions and replies wait until you are online.' };
    if (view?.signIn) return { kind: 'signIn', message: view.signIn.message };
    return view?.pause ? { kind: 'pause', message: view.pause.message } : null;
  });
  private seenPause: string | null = null;
  private misses = 0;
  private closed = false;
  private poll = 0;
  private resumedTimer = 0;

  constructor() {
    const onVisible = () => { if (document.visibilityState === 'visible') void this.load(); };
    const onNetwork = () => { this.online.set(navigator.onLine); void this.load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onNetwork);
    window.addEventListener('offline', onNetwork);
    inject(DestroyRef).onDestroy(() => {
      this.closed = true;
      window.clearTimeout(this.poll);
      window.clearTimeout(this.resumedTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onNetwork);
      window.removeEventListener('offline', onNetwork);
    });
    // Pages fill the window under the frame, so they give up the height this takes.
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement, root = document.documentElement.style;
    const size = new ResizeObserver(() => root.setProperty('--shell-status-height', host.offsetHeight + 'px'));
    size.observe(host);
    inject(DestroyRef).onDestroy(() => { size.disconnect(); root.removeProperty('--shell-status-height'); });
    void this.load();
  }

  protected async checkNow() {
    this.checking.set(true);
    this.online.set(navigator.onLine);
    await this.load(true);
    this.checking.set(false);
  }

  /** `probe`: the server also tries the AI account again. */
  private async load(probe = false) {
    window.clearTimeout(this.poll);
    try {
      const response = await fetch(probe ? '/api/ai-pause/check' : '/api/ai-pause', { method: probe ? 'POST' : 'GET' });
      if (GATEWAY_ERRORS.has(response.status)) this.missed();
      else {
        this.found();
        if (response.ok) this.show(await response.json() as AiPauseView);
      }
    } catch { this.missed(); }
    if (this.closed) return;
    window.clearTimeout(this.poll);
    this.poll = window.setTimeout(() => void this.load(), this.misses ? LOST_POLL_MS : POLL_MS);
  }

  /** One failed request can be a blip; the second in a row is said out loud. */
  private missed() { if (++this.misses > 1) this.lost.set(true); }

  private found() {
    this.misses = 0;
    if (!this.lost()) return;
    this.lost.set(false);
    void this.learning.refresh();
    void this.library.refresh();
  }

  private show(view: AiPauseView) {
    this.view.set(view);
    if (view.pause) { this.seenPause = view.pause.id; return; }
    // Only a pause this page saw end is announced, not one from before it opened.
    if (view.resumed && view.resumed.pauseId === this.seenPause) {
      this.seenPause = null;
      this.resumed.set(view.resumed.count);
      window.clearTimeout(this.resumedTimer);
      this.resumedTimer = window.setTimeout(() => this.resumed.set(null), RESUMED_SHOWN_MS);
    }
  }
}
