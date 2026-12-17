import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, signal, viewChild, type TemplateRef } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideCamera, LucideImagePlus, LucidePaperclip, LucideX } from '@lucide/angular';
import { MAX_CHAT_PHOTOS } from '../../../shared/photos';
import { errorText } from '../../lib/api';
import { PhotoViewerComponent } from '../study/photos.component';
import { UiAlertComponent } from '../ui/alert.component';
import { UiButtonComponent } from '../ui/button.component';
import { UiDialogComponent, UiDialogContentDirective, UiDialogDescriptionDirective, UiDialogTitleDirective } from '../ui/dialog.component';
import { UiInputDirective } from '../ui/input.directive';
import { UiMenuComponent, UiMenuItemDirective, UiMenuTriggerDirective } from '../ui/menu.component';
import { UiTooltipDirective } from '../ui/tooltip.directive';
import { LocalPhotoCaptureComponent, PhotoCaptureComponent, type CameraController } from './photo-capture.component';
import { readPhoto, type ChatPhotos } from './chat-photos';

/** PhotoDraft: thumbnails of the photos attached to the next message. */
@Component({
  selector: 'app-photo-draft',
  imports: [UiButtonComponent, PhotoViewerComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (photos().images().length) {
    <div class="chat-photo-draft" aria-label="Photos attached to your next message">@for (image of photos().images(); track $index) {
      <div class="chat-photo-thumb">
        <button appUiButton variant="plain" [attr.aria-label]="'View attached photo ' + ($index + 1)" (click)="viewer.openPhoto({ id: image, opener: $any($event.currentTarget) })"><img [src]="image" [alt]="'Attached photo ' + ($index + 1)" /></button>
        <button appUiButton variant="icon" class="chat-photo-remove" [disabled]="disabled()" [attr.aria-label]="'Remove attached photo ' + ($index + 1)" (click)="photos().remove($index)"><svg lucideX [size]="14" /></button>
      </div>
    }</div>
  }
  <app-photo-viewer #viewer />`,
})
export class PhotoDraftComponent {
  readonly photos = input.required<ChatPhotos>();
  readonly disabled = input(false);
}

/** PhotoActions: take a photo, upload photos (or an Attach menu when `attachmentItems` adds more entries). */
@Component({
  selector: 'app-photo-actions',
  imports: [
    NgTemplateOutlet, UiAlertComponent, UiButtonComponent, UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective, UiDialogDescriptionDirective,
    UiInputDirective, UiMenuComponent, UiMenuItemDirective, UiMenuTriggerDirective, UiTooltipDirective,
    LocalPhotoCaptureComponent, PhotoCaptureComponent, LucideCamera, LucideImagePlus, LucidePaperclip,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="chat-photo-actions">
      <button #opener appUiButton variant="icon" [disabled]="disabled() || photos().busy()" aria-label="Take a photo" appUiTooltip="Take a photo" (click)="open.set(true)"><svg lucideCamera [size]="17" /></button>
      @if (attachmentItems(); as items) {
        <button appUiButton variant="icon" [appUiMenuTrigger]="menu" [disabled]="disabled() || photos().busy()" aria-label="Attach" appUiTooltip="Attach"><svg lucidePaperclip [size]="17" /></button>
        <ng-template #menu><app-ui-menu aria-label="Attachments">
          <button appUiMenuItem (click)="file.click()"><svg lucideImagePlus [size]="16" />Upload photos</button>
          <ng-container [ngTemplateOutlet]="items" />
        </app-ui-menu></ng-template>
      } @else {
        <button appUiButton variant="icon" [disabled]="disabled() || photos().busy()" aria-label="Upload photos" appUiTooltip="Upload photos" (click)="file.click()"><svg lucidePaperclip [size]="17" /></button>
      }
      <input #file appUiInput type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="Choose chat photos" [disabled]="disabled() || photos().busy()" (change)="chosen(file)" />
      @if (photos().busy()) { <span class="sr-only" role="status">Preparing photos…</span> }
    </div>
    <app-ui-dialog [(open)]="open" panelClass="photo-capture-dialog" [finalFocus]="openerElement()">
      <ng-template appUiDialogContent>
      <h2 appUiDialogTitle>Take a photo</h2><p appUiDialogDescription class="sr-only">Capture a photo to attach to your next message.</p>
        @if (camera(); as shared) { <app-photo-capture [camera]="shared" (captured)="capture($event)" (closed)="open.set(false)" /> }
        @else { <app-local-photo-capture (captured)="capture($event)" (closed)="open.set(false)" /> }
        @if (photos().error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="photos().setError('')">{{ photos().error() }}</div> }
      </ng-template>
    </app-ui-dialog>`,
})
export class PhotoActionsComponent {
  readonly photos = input.required<ChatPhotos>();
  readonly camera = input<CameraController>();
  readonly disabled = input(false);
  /** More menu items (`button[appUiMenuItem]`) after "Upload photos". */
  readonly attachmentItems = input<TemplateRef<unknown>>();
  protected readonly open = signal(false);
  private readonly opener = viewChild('opener', { read: ElementRef<HTMLButtonElement> });
  protected readonly openerElement = () => this.opener()?.nativeElement ?? null;
  private mounted = true;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.mounted = false; this.photos().setBusy(false); });
  }

  protected chosen(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length) void this.upload(files);
  }

  protected capture(image: string) {
    if (this.photos().add([image])) this.open.set(false);
  }

  private async upload(files: File[]) {
    const photos = this.photos();
    if (files.length + photos.images().length > MAX_CHAT_PHOTOS) { photos.setError(`Attach up to ${MAX_CHAT_PHOTOS} photos per message.`); return; }
    photos.setBusy(true); photos.setError('');
    try {
      const images = await Promise.all(files.map(readPhoto));
      if (this.mounted) photos.add(images);
    } catch (failure) { if (this.mounted) photos.setError(errorText(failure)); }
    finally { if (this.mounted) photos.setBusy(false); }
  }
}
