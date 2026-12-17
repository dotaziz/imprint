import { Directive, input } from '@angular/core';
import type { CourseTint } from '../../../shared/library';

/** `<section appUiCard [tint]="...">`: the element keeps its tag (React's `as`). */
@Directive({
  selector: '[appUiCard]',
  host: { class: 'ui-card', 'data-slot': 'card', '[attr.data-tint]': 'tint() ?? null' },
})
export class UiCardDirective {
  readonly tint = input<CourseTint>();
}
