import { ChangeDetectionStrategy, Component, Directive, input } from '@angular/core';
import type { CourseTint } from '../../../shared/library';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'danger' | 'course';

/** `<span appUiBadge tone="course" [tint]="tint">`. A course badge leads with its area's dot. */
@Component({
  selector: 'span[appUiBadge]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-badge', 'data-slot': 'badge', '[attr.data-tone]': 'tone()', '[attr.data-tint]': 'tint() ?? null' },
  template: `@if (tone() === 'course') { <span class="ui-course-dot" aria-hidden="true"></span> }<ng-content />`,
})
export class UiBadgeComponent {
  readonly tone = input<BadgeTone>('neutral');
  readonly tint = input<CourseTint>();
}

/** `<span appUiCourseDot [tint]="tint"></span>`: an area's colour dot. */
@Directive({
  selector: 'span[appUiCourseDot]',
  host: { class: 'ui-course-dot', 'aria-hidden': 'true', '[attr.data-tint]': 'tint()' },
})
export class UiCourseDotDirective {
  readonly tint = input.required<CourseTint>();
}
