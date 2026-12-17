import { afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { LucidePlus } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { errorText } from '../../lib/api';

/**
 * Text that becomes its own field on click. Enter or leaving saves, Escape cancels; a failed save reopens the field and reports
 * the error through `error` (React's `onError`; '' clears it). `empty` is the "Add …" button text shown, with a plus, when there is no value.
 */
@Component({
  selector: 'app-inline-text',
  imports: [UiButtonComponent, UiTooltipDirective, LucidePlus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (editing()) {
      @if (multiline()) {
        <textarea #field rows="1" [value]="draft()" [maxLength]="maxLength()" [attr.aria-label]="label()" [disabled]="busy()" [class]="'inline-text-field ' + className()"
          (input)="draft.set($any($event.target).value)" (blur)="commit()" (keydown)="keydown($event)"></textarea>
      } @else {
        <input #field [value]="draft()" [maxLength]="maxLength()" [attr.aria-label]="label()" [disabled]="busy()" [class]="'inline-text-field ' + className()"
          (input)="draft.set($any($event.target).value)" (blur)="commit()" (keydown)="keydown($event)" />
      }
    } @else if (!value() && empty()) {
      <button #trigger appUiButton variant="ghost" size="sm" class="inline-text-empty" (click)="open()"><svg lucidePlus [size]="16" />{{ empty() }}</button>
    } @else {
      <button #trigger type="button" [class]="'inline-text ' + className()" [appUiTooltip]="label()" (click)="open()">{{ value() }}</button>
    }`,
})
export class InlineTextComponent {
  readonly value = input.required<string>();
  readonly label = input.required<string>();
  readonly save = input.required<(value: string) => Promise<unknown>>();
  readonly empty = input<string>();
  readonly multiline = input(false, { transform: booleanAttribute });
  readonly required = input(false, { transform: booleanAttribute });
  readonly maxLength = input.required<number>();
  readonly className = input('');
  readonly error = output<string>();

  protected readonly editing = signal(false);
  protected readonly draft = signal('');
  protected readonly busy = signal(false);
  private readonly field = viewChild<ElementRef<HTMLInputElement | HTMLTextAreaElement>>('field');
  private readonly trigger = viewChild('trigger', { read: ElementRef<HTMLButtonElement> });
  private focusOnOpen = false;

  constructor() {
    afterRenderEffect(() => {
      const node = this.field()?.nativeElement;
      if (!this.editing() || !node || !this.focusOnOpen) return;
      this.focusOnOpen = false;
      node.focus();
      node.select();
    });
    afterRenderEffect(() => {
      this.draft();
      const node = this.field()?.nativeElement;
      if (!this.multiline() || !this.editing() || !node) return;
      node.style.height = 'auto';
      node.style.height = node.scrollHeight + 'px';
    });
  }

  protected open() {
    this.draft.set(this.value());
    this.focusOnOpen = true;
    this.editing.set(true);
  }

  private close() {
    this.editing.set(false);
    requestAnimationFrame(() => this.trigger()?.nativeElement.focus());
  }

  protected async commit() {
    const next = this.draft().trim();
    if (this.busy() || !this.editing()) return;
    if (next === this.value().trim() || (this.required() && !next)) { this.close(); return; }
    this.busy.set(true);
    this.error.emit('');
    try { await this.save()(next); this.close(); } catch (failure) { this.error.emit(errorText(failure)); } finally { this.busy.set(false); }
  }

  protected keydown(event: KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
    else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void this.commit(); }
  }
}
