import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, input, linkedSignal, signal, viewChild } from '@angular/core';
import { LucidePencil } from '@lucide/angular';
import { MAX_TRANSCRIPT } from '../../../shared/answers';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiTextareaDirective } from '../../components/ui/input.directive';
import { errorText } from '../../lib/api';
import type { Recordings } from './recordings';

/**
 * SpokenText: what Imprint wrote down, which the learner can correct until the answer is handed in.
 * Without `save` it only shows the words. `key` names these words in `voice.editing()`.
 */
@Component({
  selector: 'app-spoken-text',
  imports: [UiButtonComponent, UiTextareaDirective, LucidePencil],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'spoken-text' },
  template: `@if (open()) {
      <textarea #box appUiTextarea class="spoken-text-box" rows="4" [attr.aria-label]="'Correct ' + label()" [attr.maxlength]="max" [value]="draft()" [readOnly]="saving()"
        (input)="draft.set(box.value)" (keydown)="keydown($event)"></textarea>
      @if (error(); as error) { <p class="spoken-text-error" role="alert">{{ error }}</p> }
      <div class="spoken-text-actions">
        <button appUiButton variant="ghost" size="sm" [disabled]="saving()" (click)="close()">Cancel</button>
        <button appUiButton size="sm" [disabled]="!draft().trim()" [loading]="saving()" (click)="submit()">Save</button>
      </div>
    } @else {
      <p class="spoken-transcript">{{ text() }}</p>
      @if (save() && !voice()?.editing()) {
        <button appUiButton variant="ghost" size="sm" class="spoken-text-edit" [attr.aria-label]="'Correct ' + label()" (click)="voice()?.edit(key())"><svg lucidePencil [size]="14" />Correct</button>
      }
    }`,
})
export class SpokenTextComponent {
  readonly text = input.required<string>();
  readonly key = input('');
  readonly label = input('what you said');
  readonly voice = input<Recordings>();
  readonly save = input<(text: string, key: string) => Promise<unknown>>();

  protected readonly max = MAX_TRANSCRIPT;
  protected readonly open = computed(() => !!this.save() && !!this.key() && this.voice()?.editing() === this.key());
  protected readonly draft = linkedSignal({ source: () => ({ open: this.open(), text: this.text() }), computation: ({ text }) => text });
  protected readonly error = linkedSignal({ source: this.open, computation: () => '' });
  protected readonly saving = signal(false);
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  constructor() {
    let focused: HTMLTextAreaElement | undefined;
    afterRenderEffect(() => {
      const box = this.box()?.nativeElement;
      if (box && box !== focused) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
      focused = box;
    });
  }

  protected close() { this.voice()?.edit(null); }

  protected async submit() {
    const text = this.draft().trim();
    if (!text || this.saving()) return;
    if (text === this.text()) return this.close();
    this.saving.set(true);
    this.error.set('');
    try { await this.save()!(text, this.key()); this.close(); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.saving.set(false); }
  }

  /** Kept from the message box and the sitting, where these keys send the answer or leave. */
  protected keydown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === 'Escape' && !this.saving()) { event.preventDefault(); this.close(); }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void this.submit(); }
  }
}
