import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { PracticeStore } from './practice.store';
import { InlineMarkdownDirective } from '../../components/inline-markdown.directive';

/** What the learner remembered against the pages, once compared. */
@Component({
  selector: 'app-recall-comparison',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, InlineMarkdownDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (record(); as record) {
    @let view = record.view;
    @if (record.error || view?.status === 'failed') {
      <div appUiAlert variant="destructive">{{ record.error || 'Could not compare what you remembered.' }}
        <button appUiButton variant="ghost" size="sm" (click)="practice.retryRecall(id())">Retry</button></div>
    } @else if (!view || view.status === 'pending') {
      <div class="practice-loading" role="status"><app-ui-imprint-loader [size]="36" /><span class="sr-only">Comparing</span></div>
    } @else {
      <div class="practice-comparison">
        <section><h3>Remembered</h3>@if (view.remembered?.length) { <ul>@for (point of view.remembered; track point) { <li [appInlineMarkdown]="point"></li> }</ul> } @else { <p class="practice-quiet">None</p> }</section>
        <section><h3>Forgotten</h3>@if (view.forgotten?.length) { <ul>@for (point of view.forgotten; track point) { <li [appInlineMarkdown]="point"></li> }</ul> } @else { <p class="practice-quiet">None</p> }</section>
      </div>
    }
  }`,
})
export class RecallComparisonComponent {
  readonly id = input.required<string>();
  protected readonly practice = inject(PracticeStore);
  protected readonly record = computed(() => this.practice.recalls()[this.id()]);
}
