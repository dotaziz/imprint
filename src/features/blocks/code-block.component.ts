import { booleanAttribute, ChangeDetectionStrategy, Component, computed, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { LucideCheck, LucideCircle, LucidePlay, LucideX } from '@lucide/angular';
import type { BlockResult } from '../../../shared/blocks';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiTextareaDirective } from '../../components/ui/input.directive';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';
import { injectCodeRunner } from './code-runner';

type Tests = Extract<BlockResult, { kind: 'code' }>['tests'];

/** Typing is the skill here, so the code is the answer: write it, run the tests in a sealed runner, then Check. */
@Component({
  selector: 'app-code-block',
  imports: [UiAlertComponent, UiButtonComponent, UiTextareaDirective, LucideCheck, LucideCircle, LucidePlay, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="code-block">
    <textarea appUiTextarea class="code-block-editor" [attr.aria-label]="spec().language === 'python' ? 'Python code' : 'JavaScript code'" [value]="code()"
      [readOnly]="locked()" spellcheck="false" autocapitalize="off" autocorrect="off" [rows]="rows()"
      (input)="edit($any($event.target).value)" (keydown)="key($event)"></textarea>
    <ol class="code-block-tests" aria-label="Tests">
      @for (test of spec().tests; track $index) {
        @let outcome = tests()?.[$index];
        <li [attr.data-status]="outcome ? (outcome.passed ? 'passed' : 'failed') : null">
          @if (outcome) {
            @if (outcome.passed) { <svg lucideCheck [size]="14" aria-label="Passed" /> } @else { <svg lucideX [size]="14" aria-label="Failed" /> }
          } @else { <svg lucideCircle [size]="10" aria-hidden="true" /> }
          <span class="code-block-test-name">{{ test.name }}</span>
          @if (outcome && !outcome.passed && outcome.message) { <code class="code-block-test-message">{{ outcome.message }}</code> }
        </li>
      }
    </ol>
    @if (result()?.ran && result()?.output) { <pre class="code-block-output" aria-label="Output">{{ result()!.output }}</pre> }
    @if (!reveal() && runner.state() === 'failed') { <div appUiAlert variant="destructive">The runner could not start.</div> }
    @if (!locked()) {
      <div class="code-block-actions">
        <button appUiButton variant="outline" [loading]="running() || runner.state() === 'starting'" [disabled]="running() || runner.state() !== 'ready'" (click)="run()">
          <svg lucidePlay [size]="15" />Run
        </button>
      </div>
    }
    @if (reveal(); as reveal) { <details class="code-block-solution"><summary>Solution</summary><pre>{{ reveal.solution }}</pre></details> }
    @if (!reveal()) {
      <iframe #frame title="Code runner" hidden sandbox="allow-scripts" referrerpolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'"></iframe>
    }
  </div>`,
})
export class CodeBlockComponent {
  readonly spec = input.required<BlockSpecOf<'code'>>();
  readonly result = input<BlockResultOf<'code'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'code'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'code'>>();

  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  protected readonly runner = injectCodeRunner(() => this.spec().language, () => !this.reveal(), () => this.frame()?.nativeElement);
  protected readonly running = signal(false);
  private escaped = false;
  protected readonly code = computed(() => this.result()?.code ?? this.spec().starter);
  private readonly indent = computed(() => this.spec().language === 'python' ? '    ' : '  ');
  protected readonly tests = computed<Tests | null>(() => { const result = this.result(); return result?.ran ? result.tests : null; });
  protected readonly rows = computed(() => Math.min(18, Math.max(6, this.code().split('\n').length + 1)));

  protected edit(next: string) { this.resultChange.emit({ kind: 'code', code: next, ran: false, tests: [], output: '' }); }

  protected async run() {
    const code = this.code();
    this.running.set(true);
    try {
      const outcome = await this.runner.run(code, this.spec().tests);
      this.resultChange.emit({ kind: 'code', code, ran: true, tests: outcome.tests, output: [outcome.output, outcome.error].filter(Boolean).join('\n').slice(0, 4000) });
    } finally { this.running.set(false); }
  }

  // Tab indents; Escape then Tab leaves the editor, so the keyboard is never trapped.
  protected key(event: KeyboardEvent) {
    if (event.key === 'Escape') { this.escaped = true; return; }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!this.running() && this.runner.state() === 'ready') void this.run(); return; }
    if (event.key !== 'Tab' || this.escaped || event.shiftKey) { this.escaped = false; return; }
    event.preventDefault();
    const field = event.currentTarget as HTMLTextAreaElement, start = field.selectionStart, end = field.selectionEnd;
    const code = this.code(), indent = this.indent();
    this.edit(code.slice(0, start) + indent + code.slice(end));
    requestAnimationFrame(() => field.setSelectionRange(start + indent.length, start + indent.length));
  }
}
