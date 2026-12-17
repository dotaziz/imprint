import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { LucideChevronDown, LucideDynamicIcon } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { MarkdownComponent } from '../../markdown.component';
import { RecallComparisonComponent } from '../practice/recall-comparison.component';
import { PracticeStore, settled, type AttemptRecord, type QueueEntry, type Run } from '../practice/practice.store';
import { practiceApi } from '../practice/practice-api';
import { CardBackComponent, statusIcons } from './card-back.component';
import { backGroup, statusOf, statusWord, type Status } from './sitting-status';

type Row = { entry: QueueEntry & { attemptId: string }; order: number; label: string };

/** A retry is grouped with the answer it tried again, since only that answer moves the schedule. */
function groupsOf(attempts: Record<string, AttemptRecord>, run: Run) {
  const answered = run.queue.filter((entry): entry is Row['entry'] => !!entry.attemptId);
  const kinds = new Map(answered.map(entry => [entry.attemptId, entry.kind]));
  const rows: Row[] = answered.map(entry => {
    const source = entry.retryOf && attempts[entry.retryOf] ? entry.retryOf : entry.attemptId;
    return { entry, ...backGroup(attempts[source], kinds.get(source) ?? entry.kind) };
  });
  const groups = new Map<string, { label: string; order: number; rows: Row[] }>();
  for (const row of rows) {
    const group = groups.get(row.label) ?? { label: row.label, order: row.order, rows: [] };
    group.order = Math.min(group.order, row.order);
    group.rows.push(row);
    groups.set(row.label, group);
  }
  return [...groups.values()].sort((a, b) => a.order - b.order);
}

/** End of the sitting: every card grouped by when it comes back, each one opening to its back so a late grade can still be read and disputed. */
@Component({
  selector: 'section[appSittingSummary]',
  imports: [UiButtonComponent, UiImprintLoaderComponent, MarkdownComponent, RecallComparisonComponent, CardBackComponent, LucideChevronDown, LucideDynamicIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-card sitting-summary', 'data-slot': 'card', 'aria-label': 'This sitting' },
  template: `@if (run().freeRecallId; as recallId) { <app-recall-comparison [id]="recallId" /> }
    <div class="sitting-groups" (keydown)="moveBetweenRows($event)">
      @for (group of groups(); track group.label) {
        <section class="sitting-group">
          <h2 class="sitting-group-title">{{ group.label }}</h2>
          <ul class="sitting-rows">
            @for (row of group.rows; track row.entry.attemptId) {
              @let entry = row.entry;
              @if (items().get(entry.itemId); as item) {
                @let expanded = open() === entry.attemptId;
                @let record = practice.attempts()[entry.attemptId];
                @let status = statusOf(record);
                <li [attr.data-status]="status">
                  <button appUiButton variant="plain" class="sitting-row" [attr.aria-expanded]="expanded" [attr.aria-controls]="'sitting-row-' + entry.attemptId"
                    (click)="open.set(expanded ? null : entry.attemptId)">
                    @if (status === 'pending') { <app-ui-imprint-loader [size]="18" /> } @else { <svg [lucideIcon]="icon(status)" [size]="16" aria-hidden="true" /> }
                    <span class="sr-only">{{ statusWord(status) }}: </span>
                    <span class="sitting-row-prompt"><app-markdown [source]="record?.view?.asked?.prompt ?? record?.body?.prompt ?? item.prompt" [workspaceLinks]="false" /></span>
                    <svg lucideChevronDown [size]="16" class="sitting-row-chevron" aria-hidden="true" />
                  </button>
                  @if (expanded) {
                    <div [id]="'sitting-row-' + entry.attemptId">
                      <app-card-back [item]="item" [entry]="entry" [attemptId]="entry.attemptId" [courseId]="run().courseId" [inline]="true" />
                    </div>
                  }
                </li>
              }
            }
          </ul>
        </section>
      }
    </div>
    @if (effort()) { <p class="sitting-effort">{{ effort() }}</p> }
    <footer class="sitting-summary-actions">
      <button #done appUiButton size="lg" (click)="more() ? practice.continueRun(run().key) : finished.emit()">{{ more() ? 'Continue' : 'Done' }}</button>
    </footer>`,
})
export class SittingSummaryComponent {
  readonly run = input.required<Run>();
  /** React's onDone. */
  readonly finished = output<void>();
  protected readonly practice = inject(PracticeStore);
  protected readonly open = signal<string | null>(null);
  protected readonly statusOf = statusOf;
  protected readonly statusWord = statusWord;
  private readonly done = viewChild.required<string, ElementRef<HTMLButtonElement>>('done', { read: ElementRef });
  protected readonly items = computed(() => new Map(this.run().plan?.items.map(item => [item.id, item])));
  protected readonly more = computed(() => this.run().position < this.run().queue.length);
  protected readonly groups = computed(() => groupsOf(this.practice.attempts(), this.run()));
  /** One line about effort once every answer is checked, only after a hard sitting. */
  protected readonly effort = signal('');
  private readonly sessionId = computed(() => this.run().source === 'pretest' ? undefined : this.run().plan?.id);
  private readonly checked = computed(() => this.run().queue.every(entry => !entry.attemptId || settled(this.practice.attempts()[entry.attemptId]?.view)));

  constructor() {
    let focusedFor: boolean | null = null;
    afterRenderEffect(() => {
      const more = this.more();
      if (more === focusedFor) return;
      focusedFor = more;
      this.done().nativeElement.focus({ preventScroll: true });
    });
    effect(onCleanup => {
      const sessionId = this.sessionId();
      if (!sessionId || !this.checked()) return;
      let current = true;
      practiceApi.effort(sessionId).then(result => { if (current) this.effort.set(result.line ?? ''); }, () => { if (current) this.effort.set(''); });
      onCleanup(() => { current = false; });
    });
  }

  protected icon(status: Status) { return statusIcons[status as Exclude<Status, 'pending'>]; }

  protected moveBetweenRows(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('.sitting-row')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  }
}
