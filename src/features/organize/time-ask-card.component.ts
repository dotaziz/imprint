import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import type { TimeAsk } from '../../../shared/agent';
import { courseTint } from '../../../shared/library';
import { everyDay } from '../../../shared/preferences';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiInputDirective } from '../../components/ui/input.directive';
import { OffersStore } from '../agent/offers.store';
import { LibraryStore } from '../library/library.store';
import { injectPreferences } from '../settings/preferences.store';

/** Asked once per workspace: when its questions should come, starting from the suggested time. */
@Component({
  selector: 'app-time-ask-card',
  imports: [UiAlertComponent, UiButtonComponent, UiCardDirective, UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (workspace(); as workspace) {
      @if (!answered()) {
        <article appUiCard [tint]="tint()" class="time-ask" [attr.aria-labelledby]="headingId()">
          <h3 [id]="headingId()" class="time-ask-question">When should questions on {{ workspace.title }} come?</h3>
          <form class="time-ask-actions" (submit)="submit($event)">
            <input appUiInput type="time" aria-label="Time" class="time-ask-time" [value]="time()" required (input)="time.set($any($event.target).value)" />
            <button appUiButton type="submit" variant="outline" [disabled]="saving() || !time()">Use this time</button>
            <button appUiButton variant="ghost" [disabled]="saving()" (click)="choose(false)">Same as general</button>
          </form>
          @if (preferences.error()) { <div appUiAlert variant="destructive" class="time-ask-error">{{ preferences.error() }}</div> }
        </article>
      }
    }`,
})
export class TimeAskCardComponent {
  readonly ask = input.required<TimeAsk>();
  readonly chosen = output<void>();
  private readonly library = inject(LibraryStore);
  protected readonly preferences = injectPreferences();
  protected readonly time = linkedSignal(() => this.ask().suggested);
  protected readonly saving = signal(false);
  protected readonly workspace = computed(() => this.library.data()?.workspaces.find(item => item.id === this.ask().workspaceId));
  private readonly area = computed(() => this.library.data()?.courses.find(item => item.id === this.workspace()?.areaId));
  protected readonly answered = computed(() => !!this.preferences.preferences().workspaces[this.ask().workspaceId]);
  protected readonly tint = computed(() => { const area = this.area(); return area ? courseTint(area) : undefined; });
  protected readonly headingId = computed(() => 'time-ask-' + this.ask().workspaceId);

  protected submit(event: Event) {
    event.preventDefault();
    if (this.time()) void this.choose(true);
  }

  protected async choose(own: boolean) {
    this.saving.set(true);
    try {
      // update() reports a refusal through preferences.error and resolves either way, as in React.
      await this.preferences.update({ workspaces: { [this.ask().workspaceId]: own ? { times: [{ time: this.time(), days: everyDay }] } : {} } });
      this.chosen.emit();
    } finally { this.saving.set(false); }
  }
}

/**
 * A workspace's time ask above its conversation, in `section.waiting` (React's `conversation(workspaceId)` top). For the
 * `workspace:top` slot owner (features/agent) to render before Pretests: `<app-workspace-time-ask [workspaceId]="id" />`.
 */
@Component({
  selector: 'app-workspace-time-ask',
  imports: [TimeAskCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (timeAsk(); as ask) {
      <section class="waiting" aria-label="Waiting"><app-time-ask-card [ask]="ask" (chosen)="offers.refresh()" /></section>
    }`,
})
export class WorkspaceTimeAskComponent {
  readonly workspaceId = input.required<string>();
  protected readonly offers = inject(OffersStore);
  protected readonly timeAsk = computed(() => this.offers.timeAsks().find(item => item.workspaceId === this.workspaceId()));
}
