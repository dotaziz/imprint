import {
  afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, computed, ElementRef, input, model, output, signal, viewChild, type TemplateRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideEllipsis, LucideSend } from '@lucide/angular';
import type { ComposerCaptureLike } from '../app/shell-ports';
import { FeatureSlotComponent } from '../app/feature-slot.component';
import { PhotoActionsComponent, PhotoDraftComponent } from './photos/chat-photos.component';
import type { ChatPhotos } from './photos/chat-photos';
import type { CameraController } from './photos/photo-capture.component';
import { UiAlertComponent } from './ui/alert.component';
import { UiButtonComponent } from './ui/button.component';
import { UiDialogComponent, UiDialogDescriptionDirective, UiDialogTitleDirective } from './ui/dialog.component';
import { UiImprintDotComponent, UiImprintLoaderComponent } from './ui/imprint-mark.component';
import { UiTextareaDirective } from './ui/input.directive';
import { UiTooltipDirective } from './ui/tooltip.directive';

function messageDate(value: string) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * Every conversation uses the same content-only bubble and quiet metadata row:
 * `<div appChatMessage author="assistant" [createdAt]="…" [details]="detailsTemplate">…bubble content…</div>`.
 */
@Component({
  selector: 'div[appChatMessage]',
  imports: [NgTemplateOutlet, UiButtonComponent, UiDialogComponent, UiDialogTitleDirective, UiDialogDescriptionDirective, UiImprintDotComponent, LucideEllipsis],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'group', tabindex: '0',
    '[class]': '"chat-message " + author() + "-message" + (arriving() ? " is-arriving" : "")',
    '[attr.aria-label]': '"Message from " + name()',
    '[attr.aria-busy]': 'busy() || null',
    '[attr.data-details-open]': 'detailsOpen() || null',
    '(pointerup)': 'pointerUp($event)',
  },
  template: `<div [class]="'chat-bubble ' + (author() === 'user' ? 'user-bubble' : 'assistant-bubble')"><ng-content /></div>
    <div class="message-meta">
      <span class="message-author">@if (author() === 'assistant') { <app-ui-imprint-dot /> }{{ name() }}</span>
      @if (createdAt(); as created) { <span aria-hidden="true">·</span><time [attr.datetime]="created">{{ date(created) }}</time> }
      @if (details()) {
        <button appUiButton variant="plain" class="message-details-button" [attr.aria-label]="'Details for ' + name() + '\\'s message'"
          aria-haspopup="dialog" [attr.aria-expanded]="detailsOpen()" (click)="detailsOpen.set(true)"><svg lucideEllipsis [size]="15" /></button>
      }
    </div>
    @if (details(); as detailsTemplate) {
      <app-ui-dialog [(open)]="detailsOpen" panelClass="message-details-dialog">
        <h2 appUiDialogTitle>{{ name() === 'You' ? 'Your message' : 'Imprint’s message' }}</h2>
        <p appUiDialogDescription>{{ createdAt() ? date(createdAt()!) : 'Message details' }}</p>
        <ng-container [ngTemplateOutlet]="detailsTemplate" [ngTemplateOutletContext]="detailsContext()" />
      </app-ui-dialog>
    }`,
})
export class ChatMessageComponent {
  readonly author = input.required<'user' | 'assistant'>();
  readonly createdAt = input<string>();
  readonly details = input<TemplateRef<unknown> | null>();
  readonly detailsContext = input<object | null>(null);
  readonly arriving = input(false, { transform: booleanAttribute });
  readonly busy = input(false, { transform: booleanAttribute });
  protected readonly detailsOpen = signal(false);
  protected readonly name = computed(() => this.author() === 'assistant' ? 'Imprint' : 'You');
  protected readonly date = messageDate;

  protected pointerUp(event: PointerEvent) {
    // A tap reveals the same row on touch devices without intercepting links or photos.
    if (event.pointerType === 'touch' && !(event.target as HTMLElement).closest('a, button, input, textarea, summary'))
      (event.currentTarget as HTMLElement).focus({ preventScroll: true });
  }
}

/** `<app-chat-waiting [label]="…" [showLabel]="…" />` */
@Component({
  selector: 'app-chat-waiting',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="tutor-waiting" role="status"><app-ui-imprint-loader /><span [class]="showLabel() ? 'waiting-label' : 'sr-only'">{{ label() }}</span></div>`,
})
export class ChatWaitingComponent {
  readonly label = input('Imprint is thinking');
  readonly showLabel = input(false, { transform: booleanAttribute });
}

/**
 * Shared compact, growing composer; context-specific actions are slots:
 * `[beforeInput]` above the draft, `[actions]` before Send, and anything else after the composer surface.
 * `capture` (photos, live page, voice, notes) takes the place of `photos` and `camera`.
 */
@Component({
  selector: 'app-chat-composer',
  imports: [
    UiAlertComponent, UiButtonComponent, UiTextareaDirective, UiTooltipDirective, PhotoDraftComponent, PhotoActionsComponent, FeatureSlotComponent, LucideSend,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="composer" (focusin)="capture()?.setFocused(true)" (focusout)="blurred($event)">
    <div class="composer-surface">
      <ng-content select="[beforeInput]" />
      @if (capture()?.custom) {
        <app-feature-slot name="capture:draft" [inputs]="{ capture: capture(), disabled: photosDisabled() }" />
      } @else if (photos(); as current) {
        <app-photo-draft [photos]="current" [disabled]="photosDisabled() || current.busy()" />
      }
      <textarea #textarea appUiTextarea [value]="value()" rows="1" [attr.maxlength]="maxLength()" [placeholder]="placeholder()" [attr.aria-label]="label()"
        (input)="value.set(textarea.value)" (keydown)="keydown($event)"></textarea>
      <div class="composer-actions">
        @if (capture()?.custom) {
          <app-feature-slot name="capture:tools" [inputs]="{ capture: capture(), disabled: photosDisabled(), attachmentItems: attachmentItems() }" />
        } @else if (photos(); as current) {
          @for (key of [current.key()]; track key) {
            <app-photo-actions [photos]="current" [camera]="camera()" [disabled]="photosDisabled()" [attachmentItems]="attachmentItems()" />
          }
        }
        <div class="composer-submit-actions">
          <ng-content select="[actions]" />
          <button appUiButton variant="primary" size="icon" aria-label="Send" [appUiTooltip]="sendTip()" [disabled]="blocked()" (click)="send.emit()"><svg lucideSend [size]="17" aria-hidden="true" /></button>
        </div>
      </div>
    </div>
    @if (photos()?.error(); as error) { <div appUiAlert variant="destructive" dismissible (dismiss)="photos()!.setError('')">{{ error }}</div> }
    @if (capture()?.voiceError(); as error) { <div appUiAlert variant="destructive" dismissible (dismiss)="capture()!.setVoiceError('')">{{ error }}</div> }
    <ng-content />
  </div>`,
})
export class ChatComposerComponent {
  readonly value = model('');
  readonly sendDisabled = input(false, { transform: booleanAttribute });
  readonly placeholder = input.required<string>();
  readonly label = input.required<string>();
  readonly maxLength = input.required<number>();
  readonly photosOnly = input<ChatPhotos | undefined>(undefined, { alias: 'photos' });
  readonly camera = input<CameraController>();
  readonly capture = input<ComposerCaptureLike>();
  readonly photosDisabled = input(false, { transform: booleanAttribute });
  /** Extra Attach menu items (`button[appUiMenuItem]`). */
  readonly attachmentItems = input<TemplateRef<unknown>>();
  readonly send = output<void>();

  private readonly textareaRef = viewChild.required<ElementRef<HTMLTextAreaElement>>('textarea');
  /** The composer's textarea, for focusing (React's inputRef). */
  readonly textarea = () => this.textareaRef().nativeElement;
  protected readonly photos = computed(() => this.capture()?.photos ?? this.photosOnly());
  protected readonly blocked = computed(() => this.sendDisabled() || !!this.photos()?.busy() || !!this.capture()?.settling());
  /** Why Send is off, when it is: an empty composer, or a photo still being read. */
  protected readonly sendTip = computed(() => !this.blocked() ? 'Send'
    : this.photos()?.busy() || this.capture()?.settling() ? 'Finish your photo, recording or correction first'
    : !this.value().trim() && !this.photos()?.images().length ? 'Write or attach something first' : 'Send');

  constructor() {
    afterRenderEffect(onCleanup => {
      this.value();
      const node = this.textareaRef().nativeElement;
      const resize = () => { node.style.height = 'auto'; node.style.height = `${Math.min(180, Math.max(48, node.scrollHeight))}px`; };
      resize();
      // Reflow a draft when a sidebar or viewport changes its available width.
      let width = node.clientWidth;
      const observer = new ResizeObserver(() => { if (node.clientWidth !== width) { width = node.clientWidth; resize(); } });
      observer.observe(node);
      onCleanup(() => observer.disconnect());
    });
  }

  focus() {
    this.textarea().focus();
  }

  protected keydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!this.blocked()) this.send.emit();
    }
  }

  protected blurred(event: FocusEvent) {
    const capture = this.capture();
    if (capture && !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) capture.setFocused(false);
  }
}
