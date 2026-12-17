import { ChangeDetectionStrategy, Component, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { LucideExpand, LucideX } from '@lucide/angular';
import { UiButtonComponent } from '../ui/button.component';
import { UiDialogComponent, UiDialogDescriptionDirective, UiDialogTitleDirective } from '../ui/dialog.component';
import { photoSource, type PhotoOpen } from './photos';

export { photoIds, photoSource, workPhotoLabel, type PhotoOpen } from './photos';

/** `<app-snapshot [photoId]="id" label="…" (open)="viewer.openPhoto($event)">`: a photo thumbnail that opens the viewer. */
@Component({
  selector: "app-snapshot",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: "display: contents" },
  imports: [UiButtonComponent, LucideExpand],
  template: `<button appUiButton variant="plain" class="snapshot-thumb" [attr.aria-label]="'Expand ' + label()" (click)="open.emit({ id: photoId(), opener: $any($event.currentTarget) })">
    <img [src]="source(photoId())" [alt]="label()" loading="lazy" /><span><svg lucideExpand [size]="14" /> View photo</span>
  </button>`,
})
export class SnapshotComponent {
  readonly photoId = input.required<string>();
  readonly label = input.required<string>();
  readonly open = output<PhotoOpen>();
  protected readonly source = photoSource;
}

/** `<app-photo-set [ids]="ids" label="Message photo" (open)="viewer.openPhoto($event)" />`: nothing when there are no photos. */
@Component({
  selector: 'app-photo-set',
  imports: [SnapshotComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (ids().length) {
    <div class="photo-set">@for (id of ids(); track $index) {
      <app-snapshot [photoId]="id" [label]="label() + ' ' + ($index + 1) + ' of ' + ids().length" (open)="open.emit($event)" />
    }</div>
  }`,
})
export class PhotoSetComponent {
  readonly ids = input.required<readonly string[]>();
  readonly label = input.required<string>();
  readonly open = output<PhotoOpen>();
}

/** usePhotoViewer + PhotoViewer: `<app-photo-viewer #viewer />`, then `viewer.openPhoto({ id, opener })`. */
@Component({
  selector: 'app-photo-viewer',
  imports: [UiButtonComponent, UiDialogComponent, UiDialogTitleDirective, UiDialogDescriptionDirective, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="!!photo()" (openChange)="$event || photo.set(null)" panelClass="photo-overlay" [showCloseButton]="false"
      [initialFocus]="closeButton()" [finalFocus]="opener">
    <h2 appUiDialogTitle class="sr-only">Photo</h2>
    <p appUiDialogDescription class="sr-only">An enlarged view of your photo.</p>
    <button #close appUiButton variant="icon" class="photo-close" aria-label="Close photo" (click)="photo.set(null)"><svg lucideX [size]="22" /></button>
    @if (photo(); as id) { <img [src]="source(id)" alt="Photo, enlarged" /> }
  </app-ui-dialog>`,
})
export class PhotoViewerComponent {
  protected readonly photo = signal<string | null>(null);
  protected opener: HTMLButtonElement | null = null;
  protected readonly source = photoSource;
  private readonly closeRef = viewChild('close', { read: ElementRef<HTMLButtonElement> });
  protected readonly closeButton = () => this.closeRef()?.nativeElement ?? null;

  openPhoto({ id, opener }: PhotoOpen) {
    this.opener = opener;
    this.photo.set(id);
  }
}
