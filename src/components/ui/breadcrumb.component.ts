import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideChevronRight } from '@lucide/angular';
import type { CourseTint } from '../../../shared/library';
import { AppLinkComponent } from '../app-link.component';
import { UiCourseDotDirective } from './badge.component';

export type BreadcrumbItem = {
  label: string;
  /** App path; the item renders as a link. */
  to?: string;
  onClick?: () => void;
  /** Area tint: shows the area's dot before the label. */
  tint?: CourseTint;
};

@Component({
  selector: 'nav[appUiBreadcrumb]',
  imports: [NgTemplateOutlet, LucideChevronRight, AppLinkComponent, UiCourseDotDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-slot': 'breadcrumb', class: 'ui-breadcrumb', '[attr.aria-label]': 'ariaLabel()' },
  template: `<ol class="ui-breadcrumb-list">
    @for (item of items(); track $index; let index = $index, last = $last) {
      @if (index > 0) { <li class="ui-breadcrumb-separator" aria-hidden="true"><svg lucideChevronRight [size]="14" /></li> }
      <li class="ui-breadcrumb-item">
        @if (item.to) {
          <a [appLink]="item.to" class="ui-breadcrumb-link" [attr.aria-current]="last ? 'page' : null" (click)="item.onClick?.()"><ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: item }" /></a>
        } @else if (item.onClick) {
          <button type="button" class="ui-breadcrumb-link" (click)="item.onClick()"><ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: item }" /></button>
        } @else {
          <span class="ui-breadcrumb-link" [attr.aria-current]="last ? 'page' : null"><ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: item }" /></span>
        }
      </li>
    }
  </ol>
  <ng-template #content let-item>@if (item.tint) { <span appUiCourseDot [tint]="item.tint"></span> }<span class="ui-breadcrumb-text">{{ item.label }}</span></ng-template>`,
})
export class UiBreadcrumbComponent {
  readonly items = input.required<readonly BreadcrumbItem[]>();
  readonly ariaLabel = input('Breadcrumb');
}
