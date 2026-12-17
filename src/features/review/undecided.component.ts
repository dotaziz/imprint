import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { LucideChevronDown, LucideDynamicIcon } from '@lucide/angular';
import type { UndecidedCard } from '../../../shared/practice';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { MarkdownComponent } from '../../markdown.component';
import { PracticeStore } from '../practice/practice.store';
import { CardBackComponent, statusIcons } from './card-back.component';
import { statusOf, type Status } from './sitting-status';

/** Answers held back because Imprint's working is not settled: each opens to its back, where it can be argued. */
@Component({
  selector: 'app-undecided',
  imports: [UiButtonComponent, UiImprintLoaderComponent, MarkdownComponent, CardBackComponent, LucideChevronDown, LucideDynamicIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (cards().length) {
    <section class="ui-card undecided" data-slot="card" aria-labelledby="undecided-title">
      <h2 id="undecided-title" class="undecided-title">Not settled yet</h2>
      <ul class="sitting-rows">
        @for (card of cards(); track card.attempt.id) {
          @let attempt = card.attempt;
          @let expanded = open() === attempt.id;
          @let status = statusOf(practice.attempts()[attempt.id]);
          <li>
            <button appUiButton variant="plain" class="sitting-row" [attr.aria-expanded]="expanded" [attr.aria-controls]="'undecided-' + attempt.id" (click)="open.set(expanded ? null : attempt.id)">
              @if (status === 'pending') { <app-ui-imprint-loader [size]="18" /> } @else { <svg [lucideIcon]="icon(status)" [size]="16" aria-hidden="true" /> }
              <span class="sitting-row-prompt"><app-markdown [source]="attempt.asked?.prompt ?? card.item.prompt" [workspaceLinks]="false" /></span>
              <svg lucideChevronDown [size]="16" class="sitting-row-chevron" aria-hidden="true" />
            </button>
            @if (expanded) {
              <div [id]="'undecided-' + attempt.id">
                <app-card-back [item]="card.item" [entry]="{ itemId: card.item.id, kind: attempt.kind, attemptId: attempt.id }" [attemptId]="attempt.id" [courseId]="courseId()" [inline]="true" />
              </div>
            }
          </li>
        }
      </ul>
    </section>
  }`,
})
export class UndecidedComponent {
  readonly courseId = input<string>();
  protected readonly practice = inject(PracticeStore);
  protected readonly cards = signal<UndecidedCard[]>([]);
  protected readonly open = signal<string | null>(null);
  protected readonly statusOf = statusOf;

  constructor() {
    effect(onCleanup => {
      const courseId = this.courseId();
      let current = true;
      this.practice.loadUndecided(courseId).then(found => { if (current) this.cards.set(found); }, () => { if (current) this.cards.set([]); });
      onCleanup(() => { current = false; });
    });
  }

  protected icon(status: Status) { return statusIcons[status as Exclude<Status, 'pending'>]; }
}
