import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import type { AiPause, AiPauseView } from '../../../shared/ai-pause';

const POLL_MS = 30_000;
const RESUMED_SHOWN_MS = 15_000;

/** Says once, on every page, that the learner's AI plan is spent, that their work is saved, and that Imprint will carry on by itself. */
@Component({
  selector: 'app-ai-pause-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (pause(); as current) {
      <div class="ai-pause" role="status" aria-live="polite">
        <p>{{ current.message }}</p>
        <button type="button" [disabled]="checking()" (click)="checkNow()">{{ checking() ? 'Checking…' : 'Check now' }}</button>
      </div>
    } @else if (resumed(); as count) {
      <div class="ai-pause ai-pause-done" role="status" aria-live="polite">
        <p>Your AI plan is working again. {{ count === 1 ? 'Imprint restarted 1 saved piece of work.' : 'Imprint restarted ' + count + ' saved pieces of work.' }}</p>
        <button type="button" (click)="resumed.set(null)">Dismiss</button>
      </div>
    }
  `,
  styles: `
    .ai-pause { display: flex; align-items: center; gap: 12px; padding: 8px 16px; background: var(--imprint-highlight); color: var(--imprint-text, inherit);
      border-bottom: 1px solid var(--imprint-border); font: 13px/1.4 var(--imprint-font-ui); }
    .ai-pause-done { background: var(--imprint-accent-soft); }
    p { margin: 0; flex: 1; }
    button { font: inherit; font-weight: 600; background: none; border: 1px solid currentColor; border-radius: 6px; padding: 3px 10px; color: inherit; cursor: pointer; white-space: nowrap; }
    button:disabled { opacity: .6; cursor: default; }
  `,
})
export class AiPauseBannerComponent {
  protected readonly pause = signal<AiPause | null>(null);
  protected readonly resumed = signal<number | null>(null);
  protected readonly checking = signal(false);
  private seenPause: string | null = null;
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    const poll = window.setInterval(() => void this.load(), POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void this.load(); };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => { window.clearInterval(poll); clearTimeout(this.timer); document.removeEventListener('visibilitychange', onVisible); });
    void this.load();
  }

  protected async checkNow() {
    this.checking.set(true);
    try { this.show(await this.fetchView('/api/ai-pause/check', { method: 'POST' })); }
    catch { /* the next poll tries again */ }
    finally { this.checking.set(false); }
  }

  private async load() {
    try { this.show(await this.fetchView('/api/ai-pause')); } catch { /* offline: keep what is shown */ }
  }

  private async fetchView(url: string, init?: RequestInit): Promise<AiPauseView> {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`${response.status} from ${url}`);
    return response.json() as Promise<AiPauseView>;
  }

  private show(view: AiPauseView) {
    this.pause.set(view.pause);
    if (view.pause) { this.seenPause = view.pause.id; return; }
    // Only a pause this page saw end is announced, not one from before it opened.
    if (view.resumed && view.resumed.pauseId === this.seenPause) {
      this.seenPause = null;
      this.resumed.set(view.resumed.count);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.resumed.set(null), RESUMED_SHOWN_MS);
    }
  }
}
