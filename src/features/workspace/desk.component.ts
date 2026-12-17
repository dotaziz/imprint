import {
  afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, untracked, viewChild,
  type TemplateRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucidePanelRight } from '@lucide/angular';
import { SplitAreaComponent, SplitComponent, type SplitGutterInteractionEvent } from 'angular-split';
import { appStorage } from '../../storage';
import { UiButtonComponent } from '../../components/ui/button.component';
import { isTypingTarget } from '../../components/ui/kbd';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../components/ui/segmented-control.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';

const openKey = 'imprint:desk:threadOpen', widthKey = 'imprint:desk:threadWidth';
const READING_MIN_PX = 360, CHAT_MIN_PX = 280, WIDE_PX = 760;

function savedWidth() {
  const saved = Number(appStorage.getItem(widthKey));
  return Number.isFinite(saved) && saved >= 15 && saved <= 60 ? saved : 38;
}

/** What the `center` template gets: the show/hide control (render it with ngTemplateOutlet), a way to open the thread, and the layout. */
export type DeskCenterContext = { $implicit: TemplateRef<unknown>; toggle: TemplateRef<unknown>; showThread: () => void; wide: boolean };

/**
 * The workspace layout: resources or a book in the centre, the workspace's thread in a resizable right margin of the same sheet.
 * Narrow, the two take turns behind a labeled switch; `waiting` opens on the conversation and marks its segment.
 * `<app-desk [reading]="false" [center]="centerTpl" [waiting]="…"> <app-conversation-thread … /> </app-desk>`: the projected
 * content is the thread. Desk + useMarginPanels in one component; angular-split replaces react-resizable-panels.
 */
@Component({
  selector: 'app-desk',
  imports: [NgTemplateOutlet, SplitComponent, SplitAreaComponent, UiButtonComponent, UiSegmentedControlComponent, UiTooltipDirective, LucidePanelRight],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'desk' },
  template: `<ng-template #toggleTpl>
      @if (wide()) {
        <button appUiButton variant="ghost" size="icon" [attr.aria-label]="open() ? 'Hide conversation' : 'Show conversation'" [attr.aria-pressed]="open()"
          aria-controls="desk-thread" aria-keyshortcuts="Shift+\\" [appUiTooltip]="open() ? 'Hide conversation' : 'Show conversation'" (click)="toggle()">
          <svg lucidePanelRight [size]="18" /></button>
      } @else {
        <app-ui-segmented-control class="desk-switch" ariaLabel="Show" [attr.data-waiting]="waiting() || null" [options]="switchOptions()"
          [value]="open() ? 'thread' : 'center'" (valueChange)="setOpen($event === 'thread')" />
      }
    </ng-template>
    <as-split class="ui-resizable-group desk-panels" direction="horizontal" unit="percent" gutterAriaLabel="Resize conversation"
      [disabled]="!wide() || animating()" [useTransition]="animating()" [attr.data-animating]="animating() || null" (dragEnd)="dragEnd($event)">
      <as-split-area [size]="readingSize()" [minSize]="readingMin()" [visible]="centerVisible()" [attr.aria-hidden]="!centerVisible() || null" [inert]="!centerVisible()">
        <div class="desk-center" [hidden]="!centerVisible()">
          <ng-container [ngTemplateOutlet]="center()" [ngTemplateOutletContext]="{ $implicit: toggleTpl, toggle: toggleTpl, showThread, wide: wide() }" />
        </div>
      </as-split-area>
      <as-split-area style="overflow: hidden" [size]="chatSize()" [minSize]="chatMin()" [maxSize]="wide() ? 60 : 100" [visible]="open()"
        [attr.aria-hidden]="!open() || null" [inert]="!open()">
        <div id="desk-thread" class="desk-thread" [hidden]="!open() && !animating()">
          @if (!wide()) { <div class="desk-thread-bar"><ng-container [ngTemplateOutlet]="toggleTpl" /></div> }
          <ng-content />
        </div>
      </as-split-area>
    </as-split>`,
})
export class DeskComponent {
  readonly reading = input.required<boolean>();
  readonly center = input.required<TemplateRef<DeskCenterContext>>();
  readonly waiting = input(false);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly split = viewChild.required(SplitComponent, { read: ElementRef });
  private readonly hostWidth = signal(0);
  protected readonly wide = computed(() => this.hostWidth() === 0 || this.hostWidth() >= WIDE_PX);
  private readonly listOpen = signal(appStorage.getItem(openKey) !== 'false');
  private readonly readingOpen = signal(false);
  private readonly narrowOpen = signal(false);
  private readonly width = signal(savedWidth());
  protected readonly animating = signal(false);

  protected readonly open = computed(() => this.wide() ? (this.reading() ? this.readingOpen() : this.listOpen()) : this.narrowOpen());
  protected readonly centerVisible = computed(() => this.wide() || !this.open());
  protected readonly chatSize = computed(() => this.centerVisible() ? this.width() : 100);
  protected readonly readingSize = computed(() => this.open() && this.centerVisible() ? 100 - this.width() : 100);
  // react-resizable-panels took pixel minimums; angular-split in percent mode needs them as a share of the desk.
  protected readonly readingMin = computed(() => this.wide() && this.hostWidth() ? Math.min(this.readingSize(), READING_MIN_PX / this.hostWidth() * 100) : 0);
  protected readonly chatMin = computed(() => this.wide() && this.hostWidth() ? Math.min(this.chatSize(), CHAT_MIN_PX / this.hostWidth() * 100) : 0);
  protected readonly switchOptions = computed<SegmentedOption<'center' | 'thread'>[]>(() => [
    { value: 'center', label: this.reading() ? 'Page' : 'Overview' },
    { value: 'thread', label: 'Conversation', ariaLabel: this.waiting() ? 'Conversation, something is waiting' : undefined },
  ]);

  /** Opens the thread if it is closed (React's `showThread`). */
  readonly showThread = () => { if (!untracked(this.open)) this.toggle(); };

  constructor() {
    // Narrow, a workspace with something waiting opens on the conversation.
    let firstWaiting = true;
    effect(() => {
      const waiting = this.waiting();
      if (firstWaiting) { firstWaiting = false; untracked(() => this.narrowOpen.set(waiting)); }
    });
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const measure = () => this.hostWidth.set(this.host.clientWidth);
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(this.host);
      destroyRef.onDestroy(() => observer.disconnect());
    });

    // Switching between wide and narrow drops any running animation.
    effect(() => { this.wide(); untracked(() => this.animating.set(false)); });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => { if (reduced.matches) this.animating.set(false); };
    reduced.addEventListener('change', change);

    // When the margin animates, wait for the grid transition to finish before hiding the thread.
    effect(onCleanup => {
      if (!this.animating()) return;
      let cancelled = false;
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const transitions = this.split().nativeElement.getAnimations();
          void Promise.allSettled(transitions.map((transition: Animation) => transition.finished)).then(() => {
            if (!cancelled) this.animating.set(false);
          });
        });
      });
      onCleanup(() => { cancelled = true; cancelAnimationFrame(frame); });
    });

    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'Backslash' || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.repeat || isTypingTarget(event.target)) return;
      event.preventDefault();
      this.toggle();
    };
    window.addEventListener('keydown', onKey);
    destroyRef.onDestroy(() => { window.removeEventListener('keydown', onKey); reduced.removeEventListener('change', change); });
  }

  protected setOpen(value: boolean) {
    if (!this.wide()) this.narrowOpen.set(value);
    else if (this.reading()) this.readingOpen.set(value);
    else { this.listOpen.set(value); appStorage.setItem(openKey, String(value)); }
  }

  toggle() {
    this.animating.set(this.wide() && !matchMedia('(prefers-reduced-motion: reduce)').matches);
    this.setOpen(!this.open());
  }

  protected dragEnd(event: SplitGutterInteractionEvent) {
    if (!this.wide() || this.animating()) return;
    const chat = Number(event.sizes[1]);
    if (!Number.isFinite(chat)) return;
    this.setOpen(chat > 0);
    if (chat >= 15 && chat <= 60) { this.width.set(chat); appStorage.setItem(widthKey, String(chat)); }
  }
}
