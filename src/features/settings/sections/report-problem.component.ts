import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import type { ProblemsView } from '../../../../shared/problems';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UI_DIALOG } from '../../../components/ui/dialog.component';
import { UiTextareaDirective } from '../../../components/ui/input.directive';
import { errorText, requestJson } from '../../../lib/api';
import { pageProblems } from '../../../lib/problem-handler';

const NEW_ISSUE = 'https://github.com/dotaziz/imprint/issues/new';

function reportText(version: string, view: ProblemsView) {
  const problems = [...view.problems, ...pageProblems.list()].sort((a, b) => a.at.localeCompare(b.at));
  return [
    `Imprint ${version}`, `System: ${view.platform}, ${view.runtime}`, `Window: ${navigator.userAgent}`,
    `AI: ${view.provider ?? 'none'}, ${view.model ?? 'no model'}`, '',
    ...(problems.length ? problems.flatMap(problem => [
      [problem.at, problem.where, problem.name, problem.code, problem.message].filter(Boolean).join(' | '), ...problem.frames.map(frame => '    ' + frame),
    ]) : ['No errors since Imprint started.']),
  ].join('\n');
}

/** Shows the learner everything a report holds, lets them change it, and copies it. Imprint sends nothing itself. */
@Component({
  selector: 'app-report-problem',
  imports: [UI_DIALOG, UiAlertComponent, UiButtonComponent, UiTextareaDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<button appUiButton variant="outline" size="sm" [loading]="loading()" (click)="start()">Report a problem</button>
    <app-ui-dialog [(open)]="open" panelClass="report-problem">
      <ng-template appUiDialogContent>
        <div appUiDialogHeader>
          <h2 appUiDialogTitle>Report a problem</h2>
          <p appUiDialogDescription>Nothing is sent from here. The details leave out what you read, wrote and said; check them and change anything you like. Issues on GitHub are public.</p>
        </div>
        <label class="report-field">What happened?
          <textarea #what appUiTextarea rows="3" [value]="description()" (input)="description.set(what.value)"></textarea></label>
        <label class="report-field">Details
          <textarea #details appUiTextarea rows="10" class="report-details" spellcheck="false" [value]="report()" (input)="report.set(details.value)"></textarea></label>
        @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
        @if (copied()) { <div appUiAlert>Copied. Paste it into the issue on GitHub.</div> }
        <div appUiDialogFooter><button appUiButton variant="primary" (click)="copy()">Copy and open GitHub</button></div>
      </ng-template>
    </app-ui-dialog>
    @if (loadError()) { <div appUiAlert variant="destructive">{{ loadError() }}</div> }`,
})
export class ReportProblemComponent {
  readonly version = input.required<string>();
  protected readonly open = signal(false);
  protected readonly loading = signal(false);
  protected readonly copied = signal(false);
  protected readonly error = signal('');
  protected readonly loadError = signal('');
  protected readonly description = signal('');
  protected readonly report = signal('');

  protected async start() {
    this.loading.set(true); this.loadError.set(''); this.error.set(''); this.copied.set(false);
    try {
      this.report.set(reportText(this.version(), await requestJson<ProblemsView>('/api/problems', undefined, { timeoutMs: 15_000 })));
      this.open.set(true);
    } catch (failure) { this.loadError.set(errorText(failure)); }
    finally { this.loading.set(false); }
  }

  protected async copy() {
    this.error.set('');
    try { await navigator.clipboard.writeText(`${this.description().trim()}\n\n\`\`\`\n${this.report().trim()}\n\`\`\`\n`.trimStart()); }
    catch { this.error.set('Could not copy. Select the text and copy it yourself.'); return; }
    this.copied.set(true);
    window.open(NEW_ISSUE, '_blank', 'noopener');
  }
}
