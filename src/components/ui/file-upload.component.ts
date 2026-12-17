import { afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { UiButtonComponent } from './button.component';
import { UiInputDirective } from './input.directive';

/** `<app-ui-file-upload label="Choose a file" accept=".pdf" (file)="upload($event)">Optional button text</app-ui-file-upload>`. */
@Component({
  selector: 'app-ui-file-upload',
  imports: [UiButtonComponent, UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-file-upload' },
  template: `<input #input appUiInput type="file" hidden [attr.aria-label]="label()" [accept]="accept()" [disabled]="disabled()" (change)="picked($event)" />
    <button appUiButton variant="ghost" [disabled]="disabled()" (click)="input.click()"><span #custom [style.display]="hasText() ? null : 'none'"><ng-content /></span>@if (!hasText()) { {{ label() }} }</button>
    @if (filename()) { <span class="ui-file-name">{{ filename() }}</span> }`,
})
export class UiFileUploadComponent {
  readonly label = input.required<string>();
  readonly accept = input.required<string>();
  readonly filename = input<string>();
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly file = output<File>();
  private readonly custom = viewChild.required<ElementRef<HTMLElement>>('custom');
  protected readonly hasText = signal(false);

  constructor() {
    afterRenderEffect(() => this.hasText.set(!!this.custom().nativeElement.textContent?.trim()));
  }

  protected picked(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) this.file.emit(file);
    input.value = '';
  }
}
