import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { Dispute } from '../../../shared/practice';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { MarkdownComponent } from '../../markdown.component';

export { canArgue } from './dispute';

/** The back-and-forth over Imprint's working, each turn with its reasons; turns are only ever added. */
@Component({
  selector: 'section[appDisputeThread]',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, MarkdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'dispute', 'aria-label': "Your disagreement with Imprint's working" },
  template: `@let thread = dispute();
    <ol class="dispute-turns">@for (turn of thread.turns; track $index) {
      <li class="dispute-turn" [attr.data-by]="turn.by">
        <h4 class="sitting-label">{{ turn.by === 'imprint' ? 'Imprint' : 'You' }}</h4>
        @if (turn.text) { <app-markdown [source]="turn.text" [workspaceLinks]="false" /> }
        @else { <p class="dispute-turn-media">{{ turn.snapshotIds?.length ? 'On paper' : 'Spoken' }}</p> }
      </li>
    }</ol>
    @if (thread.status === 'pending') { <p role="status"><app-ui-imprint-loader [size]="18" label="Imprint is checking" /></p> }
    @if (thread.status === 'failed') {
      <div appUiAlert variant="destructive">{{ thread.error || 'Imprint could not answer.' }}
        <button appUiButton variant="ghost" size="sm" (click)="retry.emit()">Try again</button></div>
    }
    @if (thread.status === 'open') { <button appUiButton variant="ghost" class="sitting-resend" (click)="end.emit()">Leave it there</button> }`,
})
export class DisputeThreadComponent {
  readonly dispute = input.required<Dispute>();
  readonly retry = output<void>();
  readonly end = output<void>();
}
