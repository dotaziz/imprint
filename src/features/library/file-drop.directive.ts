import { Directive, input, signal } from '@angular/core';
import type { DocumentPickerLike } from './document-picker';

/** useFileDrop: files dropped anywhere on the element are added. `<section [appFileDrop]="picker">`; sets `data-dragging`. */
@Directive({
  selector: '[appFileDrop]',
  host: {
    '[attr.data-dragging]': 'dragging() ? "true" : null',
    '(dragover)': 'over($event)',
    '(dragleave)': 'leave($event)',
    '(drop)': 'drop($event)',
  },
})
export class FileDropDirective {
  readonly appFileDrop = input.required<DocumentPickerLike>();
  protected readonly dragging = signal(false);

  protected over(event: DragEvent) {
    if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); this.dragging.set(true); }
  }
  protected leave(event: DragEvent) {
    if (!(event.currentTarget as Element).contains(event.relatedTarget as Node | null)) this.dragging.set(false);
  }
  protected drop(event: DragEvent) {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    this.dragging.set(false);
    this.appFileDrop().add(event.dataTransfer.files);
  }
}
