import { afterRenderEffect, ChangeDetectionStrategy, Component, ElementRef, input, viewChild } from '@angular/core';
import type { PublicItem } from '../../../shared/practice';
import { MarkdownComponent } from '../../markdown.component';
import { QuestionBlockComponent } from '../blocks/question-block.component';

/** The front of the card. Focus starts on the question so a screen reader reads it first.
 * Default content stands in for the question when there is no item; `[slot=footer]` ends the card. */
@Component({
  selector: 'article[appCardFront]',
  imports: [MarkdownComponent, QuestionBlockComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-card sitting-card', 'data-slot': 'card', 'aria-label': 'Question' },
  template: `@if (item()?.bookExercise) { <p class="sitting-source">From the book's exercises</p> }
    <div #prompt class="sitting-prompt" tabindex="-1">@if (item(); as item) { <app-markdown [source]="item.prompt" [workspaceLinks]="false" /> } @else { <ng-content /> }</div>
    @if (item() && draft()) { <app-question-block [item]="item()!" [draft]="draft()!" [locked]="false" /> }
    <ng-content select="[slot=footer]" />`,
})
export class CardFrontComponent {
  readonly item = input<PublicItem>();
  readonly draft = input<string>();
  private readonly prompt = viewChild.required<ElementRef<HTMLDivElement>>('prompt');
  private focusedFor: string | undefined | null = null;

  constructor() {
    afterRenderEffect(() => {
      const id = this.item()?.id;
      if (id === this.focusedFor) return;
      this.focusedFor = id;
      this.prompt().nativeElement.focus({ preventScroll: true });
    });
  }
}
