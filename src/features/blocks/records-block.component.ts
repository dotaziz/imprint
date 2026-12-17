import { booleanAttribute, ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MarkdownComponent } from '../../markdown.component';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';

/** A table or a document to analyse; the conclusion is written or spoken. */
@Component({
  selector: 'app-records-block',
  imports: [MarkdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<section class="records-block">
    <header class="records-block-head">
      <strong>{{ spec().title }}</strong>
      @if (spec().source) { <span class="records-block-source">{{ spec().source }}</span> }
    </header>
    @if (spec().document?.trim()) {
      <div class="records-block-document"><app-markdown [source]="spec().document!" [workspaceLinks]="false" /></div>
    } @else {
      <div class="records-block-scroll" tabindex="0" role="region" [attr.aria-label]="spec().title">
        <table class="records-block-table">
          <thead><tr>@for (column of spec().columns; track $index) { <th scope="col">{{ column }}</th> }</tr></thead>
          <tbody>@for (row of spec().rows; track $index) { <tr>@for (column of spec().columns; track $index; let c = $index) { <td>{{ row[c] ?? '' }}</td> }</tr> }</tbody>
        </table>
      </div>
    }
  </section>`,
})
export class RecordsBlockComponent {
  readonly spec = input.required<BlockSpecOf<'records'>>();
  readonly result = input<BlockResultOf<'records'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'records'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'records'>>();
}
