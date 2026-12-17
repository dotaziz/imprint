import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { LucidePencil, LucidePlay, LucidePlus, LucideX } from '@lucide/angular';
import { errorText } from '../../lib/api';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiInputDirective } from '../../components/ui/input.directive';
import { UI_MENU } from '../../components/ui/menu.component';
import { uniqueId } from '../../components/ui/overlay';
import { NavigationService } from '../../app/navigation.service';
import { tagPracticePath } from '../../app/routes';
import { forgetKnownTags, injectKnownTags, normalTag } from './tags';

export { forgetKnownTags, injectKnownTags, normalTag } from './tags';

/** A tag name being typed: Enter commits, Escape cancels, leaving the field commits. */
@Component({
  selector: 'app-tag-input',
  imports: [UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<input #field appUiInput class="tag-input" [attr.aria-label]="label()" [attr.list]="list" [value]="value()" maxlength="40" [size]="size()"
      (input)="value.set(field.value)" (keydown)="key($event)" (blur)="blurred()" />
    <datalist [id]="list">@for (tag of suggestions(); track tag) { <option [value]="tag"></option> }</datalist>`,
})
export class TagInputComponent {
  readonly initial = input('');
  readonly label = input.required<string>();
  readonly suggestions = input.required<string[]>();
  readonly commit = output<string>();
  readonly cancel = output<void>();
  protected readonly list = uniqueId('tag-suggestions');
  protected readonly value = linkedSignal(() => this.initial());
  protected readonly size = computed(() => Math.max(6, this.value().length + 1));
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private finished = false;

  constructor() {
    // React's autoFocus; also wins over the menu handing focus back to its trigger.
    afterNextRender(() => this.field().nativeElement.focus());
  }

  private done() {
    if (this.finished) return;
    this.finished = true;
    const tag = normalTag(this.value());
    if (tag && tag !== this.initial()) this.commit.emit(tag); else this.cancel.emit();
  }
  protected key(event: KeyboardEvent) {
    if (event.key === 'Enter') { event.preventDefault(); this.done(); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.finished = true; this.cancel.emit(); }
  }
  protected blurred() { if (document.hasFocus()) this.done(); }
}

/** A learning's topic tags: add, rename, remove, or practise one. */
@Component({
  selector: 'app-tags',
  imports: [UiButtonComponent, ...UI_MENU, TagInputComponent, LucidePencil, LucidePlay, LucidePlus, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tags', role: 'group', 'aria-label': 'Tags' },
  template: `@for (tag of tags(); track tag) {
      @if (editing() === tag) {
        <app-tag-input [initial]="tag" [label]="'Rename ' + tag" [suggestions]="suggestions()"
          (commit)="editing.set(null); update(rename(tag, $event))" (cancel)="editing.set(null)" />
      } @else {
        <span class="tag">
          <button appUiButton variant="plain" class="tag-name" [appUiMenuTrigger]="menu">{{ tag }}</button>
          <ng-template #menu>
            <app-ui-menu side="bottom" align="start">
              <button appUiMenuItem (click)="practise(tag)"><svg lucidePlay [size]="15" />Practise</button>
              <button appUiMenuItem (click)="editing.set(tag)"><svg lucidePencil [size]="15" />Rename</button>
            </app-ui-menu>
          </ng-template>
          <button appUiButton variant="plain" class="tag-remove" [attr.aria-label]="'Remove ' + tag" (click)="update(without(tag))"><svg lucideX [size]="12" /></button>
        </span>
      }
    }
    @if (adding()) {
      <app-tag-input label="New tag" [suggestions]="suggestions()" (commit)="adding.set(false); update([...tags(), $event])" (cancel)="adding.set(false)" />
    } @else {
      <button appUiButton variant="plain" class="tag-add" aria-label="Add tag" (click)="adding.set(true)"><svg lucidePlus [size]="13" /></button>
    }
    @if (error()) { <span class="tags-error" role="alert">{{ error() }}</span> }`,
})
export class TagsComponent {
  readonly tags = input.required<string[]>();
  readonly save = input.required<(tags: string[]) => Promise<void>>();
  private readonly navigation = inject(NavigationService);
  private readonly known = injectKnownTags();
  protected readonly editing = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly error = signal('');
  protected readonly suggestions = computed(() => this.known().filter(tag => !this.tags().includes(tag)));

  protected rename(tag: string, next: string) { return this.tags().map(item => item === tag ? next : item); }
  protected without(tag: string) { return this.tags().filter(item => item !== tag); }
  protected practise(tag: string) { this.navigation.go(tagPracticePath(tag)); }

  protected async update(next: string[]) {
    this.error.set('');
    try { await this.save()([...new Set(next.map(normalTag).filter(Boolean))]); forgetKnownTags(); }
    catch (failure) { this.error.set(errorText(failure)); }
  }
}
