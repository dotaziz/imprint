import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import type { Pretest } from '../../../shared/agent';
import { courseTint } from '../../../shared/library';
import { pretestPath } from '../../app/routes';
import { LibraryStore } from '../library/library.store';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { errorText } from '../../lib/api';
import { agentApi } from './agent-api';

const POLL_MS = 4000, POLLS = 30;

/** Opening a workspace is a natural break: Imprint prepares a few questions on the section ahead, to try before reading it. */
@Component({
  selector: 'app-pretests',
  imports: [AppLinkComponent, UiAlertComponent, UiCourseDotDirective, UiButtonComponent, UiCardDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (pretest(); as pretest) {
    <section class="waiting" aria-label="Waiting">
      <article appUiCard [tint]="tint()" class="pretest-card">
        @if (tint(); as tint) { <span appUiCourseDot [tint]="tint"></span> }
        <span class="pretest-title">{{ title() }}</span>
        <span class="pretest-pages">{{ pages() }}</span>
        <span class="pretest-actions">
          <button appUiButton variant="ghost" size="sm" [loading]="skipping()" (click)="skip(pretest)">Skip</button>
          <a [appLink]="path(pretest)" variant="outline" size="sm">{{ pretest.count === 1 ? 'Have a go · 1 question' : 'Have a go · ' + pretest.count + ' questions' }}</a>
        </span>
        @if (error()) { <div appUiAlert variant="destructive" class="pretest-error" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
      </article>
    </section>
  }`,
})
export class PretestsComponent {
  readonly workspaceId = input.required<string>();
  private readonly library = inject(LibraryStore);
  protected readonly pretest = signal<Pretest | null>(null);
  protected readonly skipping = signal(false);
  protected readonly error = signal('');

  private readonly area = computed(() => {
    const pretest = this.pretest();
    return pretest ? this.library.data()?.courses.find(item => item.id === pretest.courseId) : undefined;
  });
  protected readonly tint = computed(() => { const area = this.area(); return area ? courseTint(area) : undefined; });
  protected readonly title = computed(() => {
    const pretest = this.pretest();
    return (pretest && this.library.data()?.documents.find(item => item.id === pretest.documentId)?.title) ?? 'Next section';
  });
  protected readonly pages = computed(() => {
    const pretest = this.pretest();
    if (!pretest) return '';
    return pretest.fromPage === pretest.toPage ? `p. ${pretest.fromPage}` : `pp. ${pretest.fromPage}–${pretest.toPage}`;
  });
  protected readonly path = (pretest: Pretest) => pretestPath(pretest.sessionId, pretest.courseId);

  constructor() {
    effect(onCleanup => {
      const workspaceId = this.workspaceId();
      let live = true, timer = 0, polls = 0;
      const load = async () => {
        try {
          const list = await agentApi.pretests(workspaceId);
          if (!live) return;
          const ready = list.find(item => item.status === 'ready') ?? null;
          this.pretest.set(ready);
          if (!ready && list.some(item => item.status === 'generating') && ++polls < POLLS) timer = window.setTimeout(() => void load(), POLL_MS);
        } catch (failure) { console.warn('Could not load questions for the section ahead', failure); }
      };
      // Without a tutor connection there is nothing to prepare, and the card stays away.
      void agentApi.startPretest(workspaceId).catch(() => null).then(() => { if (live) void load(); });
      onCleanup(() => { live = false; window.clearTimeout(timer); });
    });
  }

  protected async skip(pretest: Pretest) {
    this.skipping.set(true); this.error.set('');
    try { await agentApi.skipPretest(pretest.id); this.pretest.set(null); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.skipping.set(false); }
  }
}
