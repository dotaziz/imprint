import {
  booleanAttribute, contentChild, DestroyRef, Directive, effect, ElementRef, inject, InjectionToken, Injector, input, model,
  signal, TemplateRef, untracked, viewChild, ViewContainerRef,
} from '@angular/core';
import { FocusTrapFactory, type FocusTrap } from '@angular/cdk/a11y';
import type { OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { flag, modalOverlay, Presence } from './overlay';

/** Implemented by the dialog and the sheet so titles, descriptions and close buttons inside them can find their surface. */
export interface UiModal {
  close(): void;
  readonly titleId: ReturnType<typeof signal<string | null>>;
  readonly descriptionId: ReturnType<typeof signal<string | null>>;
}
export const UI_MODAL = new InjectionToken<UiModal>('UiModal');

/**
 * Lazy content for a dialog or sheet: `<ng-template appUiModalContent>...</ng-template>` is only created while open,
 * like React children of a closed Base UI dialog. Plain projected content is created eagerly (it is just hidden).
 */
@Directive({ selector: 'ng-template[appUiModalContent], ng-template[appUiDialogContent], ng-template[appUiSheetContent]' })
export class UiModalContentDirective {
  readonly template = inject(TemplateRef);
}

type FocusTarget = HTMLElement | ElementRef<HTMLElement> | null | undefined;
const element = (target: FocusTarget) => target instanceof ElementRef ? target.nativeElement : target;

/** Open/close, overlay, focus trap, Escape and the starting/ending style lifecycle shared by dialog and sheet. */
@Directive()
export abstract class UiModalBase implements UiModal {
  readonly open = model(false);
  /** Extra classes for the popup (React `className` on DialogContent / SheetContent). */
  readonly panelClass = input('');
  readonly showCloseButton = input(true, { transform: booleanAttribute });
  readonly ariaLabel = input<string>();
  /** Element focused on open; defaults to the first tabbable element, else the popup. */
  readonly initialFocus = input<FocusTarget>();
  /** Element focused on close; defaults to whatever had focus before opening. */
  readonly finalFocus = input<FocusTarget>();

  readonly titleId = signal<string | null>(null);
  readonly descriptionId = signal<string | null>(null);
  protected readonly presence = new Presence();
  protected readonly flag = flag;
  protected readonly lazyContent = contentChild(UiModalContentDirective);
  protected readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  protected readonly popup = viewChild<ElementRef<HTMLElement>>('popup');
  protected readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');

  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly focusTraps = inject(FocusTrapFactory);
  private overlay: OverlayRef | null = null;
  private trap: FocusTrap | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    effect(() => {
      const open = this.open();
      untracked(() => open ? this.show() : this.hide());
    });
    inject(DestroyRef).onDestroy(() => {
      this.trap?.destroy();
      this.overlay?.dispose();
    });
  }

  close() {
    this.open.set(false);
  }

  private show() {
    if (!this.overlay?.hasAttached()) {
      this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.overlay ??= modalOverlay(this.injector);
      this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
      this.overlay.keydownEvents().subscribe(event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        this.close();
      });
      requestAnimationFrame(() => this.focusInitial());
    }
    this.presence.enter();
  }

  private focusInitial() {
    const popup = this.popup()?.nativeElement;
    if (!popup) return;
    this.trap?.destroy();
    this.trap = this.focusTraps.create(popup);
    const initial = element(this.initialFocus());
    if (initial) initial.focus({ preventScroll: true });
    else if (!this.trap.focusInitialElement()) popup.focus({ preventScroll: true });
  }

  private hide() {
    if (!this.overlay?.hasAttached()) return;
    this.presence.leave(() => [this.popup()?.nativeElement, this.backdrop()?.nativeElement], () => {
      this.trap?.destroy();
      this.trap = null;
      this.overlay?.detach();
      const target = element(this.finalFocus()) ?? this.returnFocus;
      if (target?.isConnected) target.focus({ preventScroll: true });
      this.returnFocus = null;
    });
  }
}
