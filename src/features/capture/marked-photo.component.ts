import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { UiButtonComponent } from '../../components/ui/button.component';
import type { Pin } from './marks';

export type { Pin } from './marks';

/**
 * MarkedPhoto: a photo of the learner's page with numbered pins where Imprint found something to fix.
 * `open` (React's onOpen) is a function input: with it the photo is a button, without it a figure.
 */
@Component({
  selector: 'app-marked-photo',
  imports: [NgTemplateOutlet, UiButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<ng-template #image><span class="marked-photo-frame">
      <img [src]="src()" alt="" />
      @for (pin of pins(); track pin.number) {
        <span class="marked-pin" aria-hidden="true" [style.left.%]="(pin.region.x + pin.region.width / 2) * 100" [style.top.%]="(pin.region.y + pin.region.height / 2) * 100">{{ pin.number }}</span>
      }
    </span></ng-template>
    @if (open(); as onOpen) {
      <button appUiButton variant="plain" class="marked-photo" [attr.aria-label]="label()" (click)="onOpen($any($event.currentTarget))"><ng-container [ngTemplateOutlet]="image" /></button>
    } @else {
      <figure class="marked-photo" [attr.aria-label]="label()"><ng-container [ngTemplateOutlet]="image" /></figure>
    }`,
})
export class MarkedPhotoComponent {
  readonly src = input.required<string>();
  readonly pins = input.required<Pin[]>();
  readonly label = input.required<string>();
  readonly open = input<(target: HTMLButtonElement) => void>();
}
