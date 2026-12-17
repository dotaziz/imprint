import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild, type TemplateRef } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideChevronDown, LucideHistory, LucideSquarePen } from '@lucide/angular';
import { injectNarrow, injectTopBar } from '../../app/top-bar.service';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UI_MENU } from '../../components/ui/menu.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { learningApi, learningError } from '../../learning-api';
import { LearningStore } from '../../learning.store';
import { conversationRange, shownAt } from './conversations';

const dateText = (value: string) => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const firstLine = (text: string) => text.trim().split('\n')[0];

/**
 * The conversation shown and the earlier ones, plus New, at the top of the home. On mobile they sit in the top bar.
 * The host is React's `div.home-bar` (a direct child of `.home-page`); it is hidden where React rendered nothing.
 */
@Component({
  selector: 'div[appHomeBar]',
  imports: [NgTemplateOutlet, UiButtonComponent, UiTooltipDirective, ...UI_MENU, LucideChevronDown, LucideHistory, LucideSquarePen],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.home-bar]': 'visible()', '[style.display]': 'visible() ? null : "none"' },
  template: `<ng-template #historyMenu>
      <app-ui-menu side="bottom" [align]="narrow() ? 'end' : 'start'" menuClass="home-history">
        @if (conversationId()) { <button appUiMenuItem (click)="open()()">Current conversation</button><app-ui-menu-separator /> }
        @for (item of past(); track item.id) {
          <button appUiMenuItem (click)="open()(item.id)" [attr.aria-current]="item.id === conversationId() ? 'true' : null">
            <span class="home-history-title">{{ item.title }}</span><time class="home-history-date" [attr.datetime]="item.at">{{ dateText(item.at) }}</time>
          </button>
        }
      </app-ui-menu>
    </ng-template>
    <ng-template #history>
      @if (past().length) {
        @if (narrow()) {
          <button appUiButton variant="icon" size="icon" aria-label="Earlier conversations" appUiTooltip="Earlier conversations" tooltipSide="bottom"
            [appUiMenuTrigger]="historyMenu"><svg lucideHistory [size]="18" /></button>
        } @else {
          <button appUiButton variant="ghost" class="home-history-trigger" [attr.aria-label]="(shown() ? shown() + '. ' : '') + 'Earlier conversations'"
            [appUiMenuTrigger]="historyMenu"><span class="home-history-current">{{ shown() ?? 'Earlier conversations' }}</span><svg lucideChevronDown [size]="15" aria-hidden="true" /></button>
        }
      }
    </ng-template>
    <ng-template #newButton>
      @if (canStart()) {
        @if (narrow()) {
          <button appUiButton variant="icon" size="icon" aria-label="New conversation" appUiTooltip="New conversation" tooltipSide="bottom"
            [loading]="starting()" [disabled]="starting() || busy()" (click)="start()">@if (!starting()) { <svg lucideSquarePen [size]="18" /> }</button>
        } @else {
          <button appUiButton variant="ghost" aria-label="New conversation" [loading]="starting()" [disabled]="starting() || busy()" (click)="start()">
            @if (!starting()) { <svg lucideSquarePen [size]="16" aria-hidden="true" /> }New</button>
        }
      }
    </ng-template>
    <ng-template #actions><ng-container [ngTemplateOutlet]="history" /><ng-container [ngTemplateOutlet]="newButton" /></ng-template>
    @if (visible()) {
      @if (past().length) { <ng-container [ngTemplateOutlet]="history" /> } @else { <span></span> }
      <ng-container [ngTemplateOutlet]="newButton" />
    }`,
})
export class HomeBarComponent {
  readonly conversationId = input<string>();
  readonly open = input.required<(conversationId?: string) => void>();
  readonly onError = input.required<(message: string) => void>();

  private readonly learning = inject(LearningStore);
  protected readonly narrow = injectNarrow();
  protected readonly starting = signal(false);
  protected readonly dateText = dateText;
  private readonly actions = viewChild<TemplateRef<unknown>>('actions');

  private readonly home = computed(() => (this.learning.data()?.messages ?? []).filter(message => !message.workspaceId));
  private readonly currentFirst = computed(() => {
    const data = this.learning.data();
    if (!data) return undefined;
    const current = conversationRange(data);
    return this.home().find(message => message.role === 'user' && message.content.trim() && shownAt(message) >= current.from);
  });
  protected readonly busy = computed(() => !!this.learning.data()?.runs.some(run => run.kind === 'chat' && (run.status === 'running' || run.status === 'queued')));
  protected readonly past = computed(() => {
    const breaks = this.learning.data()?.conversations ?? [], home = this.home();
    return breaks.flatMap((item, index) => {
      const from = breaks[index - 1]?.at ?? '';
      const first = home.find(message => message.role === 'user' && message.content.trim() && shownAt(message) >= from && shownAt(message) < item.at);
      return first ? [{ id: item.id, title: firstLine(first.content), at: first.createdAt }] : [];
    }).reverse();
  });
  protected readonly shown = computed(() => {
    const id = this.conversationId(), first = this.currentFirst();
    return id ? this.past().find(item => item.id === id)?.title : first && firstLine(first.content);
  });
  protected readonly canStart = computed(() => !!this.currentFirst() || !!this.conversationId());
  private readonly hasContent = computed(() => this.past().length > 0 || this.canStart());
  protected readonly visible = computed(() => !this.narrow() && this.hasContent());

  constructor() {
    injectTopBar(() => ({ actions: this.narrow() && this.hasContent() ? this.actions() : undefined }));
  }

  protected async start() {
    this.starting.set(true);
    try { await learningApi('/conversations', {}); await this.learning.refresh(); this.open()(); }
    catch (failure) { this.onError()(learningError(failure)); }
    finally { this.starting.set(false); }
  }
}
