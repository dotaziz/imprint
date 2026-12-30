import { afterNextRender, booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { LucideCamera, LucideImagePlus, LucideKeyboard, LucideMic, LucideSquare } from '@lucide/angular';
import { UiInputDirective } from '../../components/ui/input.directive';
import { UiToolbarButtonComponent, UiToolbarDirective } from '../../components/ui/toolbar.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { UiShortcutComponent } from '../../components/ui/kbd.component';
import { ariaKeyShortcuts, isTypingTarget } from '../../components/ui/kbd';
import { readPhoto } from '../../components/photos/chat-photos';
import { errorText } from '../../lib/api';
import type { Capture } from './capture';

const tools = { photo: ['p'], upload: ['u'], voice: ['v'], type: ['t'] } as const;

const overlayOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]');

/**
 * CaptureActions: photo, upload, voice and (with the accessibility setting) typing. shortcuts: P, U, V and T, for the
 * one capture on screen. typing: false where a text box is always there, as in a conversation. Projected content is
 * the end of the row (React's children).
 */
@Component({
  selector: 'app-capture-actions',
  imports: [UiInputDirective, UiToolbarDirective, UiToolbarButtonComponent, UiTooltipDirective, UiShortcutComponent, LucideCamera, LucideImagePlus, LucideKeyboard, LucideMic, LucideSquare],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="capture-actions">
    <div appUiToolbar class="capture-tools" [attr.aria-label]="label()">
      <button appUiToolbarButton [appUiTooltip]="shortcuts() ? photoTip : null" [attr.aria-keyshortcuts]="keys('photo')" [disabled]="blocked()"
        [attr.aria-pressed]="capture().camera()" (click)="toggleCamera()"><svg lucideCamera [size]="16" /><span class="capture-label">Photo</span></button>
      <ng-template #photoTip>Photo<app-ui-shortcut [keys]="tools.photo" /></ng-template>
      <button appUiToolbarButton [appUiTooltip]="shortcuts() ? uploadTip : null" [attr.aria-keyshortcuts]="keys('upload')" [disabled]="blocked()"
        (click)="chooseFile()"><svg lucideImagePlus [size]="16" /><span class="capture-label">Upload</span></button>
      <ng-template #uploadTip>Upload<app-ui-shortcut [keys]="tools.upload" /></ng-template>
      @if (voice()) {
        <button appUiToolbarButton [appUiTooltip]="shortcuts() ? voiceTip : null" [attr.aria-keyshortcuts]="keys('voice')" [attr.aria-pressed]="listening()"
          [disabled]="capture().voice.busy() || (disabled() && !listening())" (click)="toggleVoice()">
          @if (listening()) { <svg lucideSquare [size]="14" /><span class="capture-label">Stop</span> } @else { <svg lucideMic [size]="16" /><span class="capture-label">Voice</span> }
        </button>
        <ng-template #voiceTip>{{ listening() ? 'Stop' : 'Voice' }}<app-ui-shortcut [keys]="tools.voice" /></ng-template>
      }
      @if (canStartTyping()) {
        <button appUiToolbarButton [appUiTooltip]="shortcuts() ? typeTip : null" [attr.aria-keyshortcuts]="keys('type')" (click)="capture().startTyping()"><svg lucideKeyboard [size]="16" /><span class="capture-label">Type</span></button>
        <ng-template #typeTip>Type<app-ui-shortcut [keys]="tools.type" /></ng-template>
      }
    </div>
    <input #file appUiInput type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="Choose photos of your page" (change)="chosen(file)" />
    <span #end class="capture-actions-end" [style.display]="hasEnd() ? null : 'none'"><ng-content /></span>
  </div>`,
})
export class CaptureActionsComponent {
  readonly capture = input.required<Capture>();
  readonly label = input('Add to your answer');
  readonly voice = input(true, { transform: booleanAttribute });
  readonly typing = input(true, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly shortcuts = input(false, { transform: booleanAttribute });

  protected readonly tools = tools;
  private readonly file = viewChild.required<ElementRef<HTMLInputElement>>('file');
  private readonly end = viewChild.required<ElementRef<HTMLSpanElement>>('end');
  /** React rendered the end span only with children. */
  protected readonly hasEnd = signal(false);

  protected readonly listening = computed(() => this.capture().voice.listening());
  protected readonly blocked = computed(() => this.disabled() || this.capture().photos.busy() || this.listening());
  protected readonly canStartTyping = computed(() => this.typing() && this.capture().canType() && !this.capture().typing());

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const end = this.end().nativeElement;
      const update = () => this.hasEnd.set([...end.childNodes].some(node => node.nodeType === Node.ELEMENT_NODE || !!node.textContent?.trim()));
      update();
      const observer = new MutationObserver(update);
      observer.observe(end, { childList: true, subtree: true, characterData: true });
      destroyRef.onDestroy(() => observer.disconnect());
    });

    // useSittingKeys: single keys, off while typing, with a modifier held, or under a dialog or menu.
    effect(onCleanup => {
      if (!this.shortcuts()) return;
      const onKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || overlayOpen()) return;
        const run = this.binding(event.key.length === 1 ? event.key.toLowerCase() : event.key);
        if (!run) return;
        event.preventDefault();
        run();
      };
      document.addEventListener('keydown', onKey);
      onCleanup(() => document.removeEventListener('keydown', onKey));
    });
  }

  private binding(key: string): (() => void) | false {
    switch (key) {
      case 'p': return () => this.toggleCamera();
      case 'u': return () => this.chooseFile();
      case 'v': return this.voice() && (() => this.toggleVoice());
      case 't': return this.canStartTyping() && (() => this.capture().startTyping());
      default: return false;
    }
  }

  protected keys(name: keyof typeof tools) {
    return this.shortcuts() ? ariaKeyShortcuts(tools[name]) : null;
  }

  protected toggleCamera() {
    if (!this.blocked()) this.capture().setCamera(!this.capture().camera());
  }

  protected chooseFile() {
    if (!this.blocked()) this.file().nativeElement.click();
  }

  protected toggleVoice() {
    const { voice } = this.capture();
    if (!this.voice() || voice.busy() || (this.disabled() && !this.listening())) return;
    if (this.listening()) voice.stop();
    else { this.capture().setCamera(false); void voice.start(); }
  }

  protected chosen(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length) void this.upload(files);
  }

  private async upload(files: File[]) {
    const { photos } = this.capture();
    photos.setBusy(true); photos.setError('');
    try { photos.add(await Promise.all(files.map(readPhoto))); }
    catch (failure) { photos.setError(errorText(failure)); }
    finally { photos.setBusy(false); }
  }
}
