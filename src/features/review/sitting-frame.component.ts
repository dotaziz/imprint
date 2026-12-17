import { afterNextRender, ChangeDetectionStrategy, Component, computed, Directive, ElementRef, inject, input, output } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { courseTint, type LibraryCourse } from '../../../shared/library';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UiShortcutComponent } from '../../components/ui/kbd.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { injectSittingKeys } from './sitting-keys';

/** The full-screen frame: the area of the card on screen, how far through the sitting the learner is (`[slot=progress]`), and leaving (Esc). */
@Component({
  selector: 'div[appSittingFrame]',
  imports: [UiButtonComponent, UiCourseDotDirective, UiShortcutComponent, UiTooltipDirective, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'review' },
  template: `<header class="review-bar">
      <span class="review-bar-start">
        @if (area(); as area) { <span class="review-area"><span appUiCourseDot [tint]="tint()!"></span><span class="review-area-title">{{ area.title }}</span></span> }
        @if (line()) { <span class="review-line">{{ line() }}</span> }
      </span>
      <span class="review-bar-middle"><ng-content select="[slot=progress]" /></span>
      <span class="review-bar-end">
        <button appUiButton variant="icon" [attr.aria-label]="closeLabel()" aria-keyshortcuts="Escape" [appUiTooltip]="tip" tooltipSide="bottom" (click)="closed.emit()"><svg lucideX [size]="20" /></button>
        <ng-template #tip>{{ closeLabel() }}<app-ui-shortcut [keys]="['escape']" /></ng-template>
      </span>
    </header>
    <div class="review-stage"><ng-content /></div>`,
})
export class SittingFrameComponent {
  readonly area = input<LibraryCourse>();
  readonly line = input<string>();
  readonly closeLabel = input<'Close' | 'Pause'>('Close');
  readonly closed = output<void>();
  protected readonly tint = computed(() => { const area = this.area(); return area ? courseTint(area) : undefined; });

  constructor() {
    injectSittingKeys(() => ({ Escape: () => this.closed.emit() }), true, true);
  }
}

@Component({
  selector: 'div[appSittingLoading]',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'review-loading', role: 'status' },
  template: `<app-ui-imprint-loader [size]="56" label="Preparing questions" />`,
})
export class SittingLoadingComponent {}

/** Focuses its element once it is on screen, without scrolling (the Next and Done buttons). */
@Directive({ selector: '[appFocusOnMount]' })
export class FocusOnMountDirective {
  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => element.focus({ preventScroll: true }));
  }
}
