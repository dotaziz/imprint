import { booleanAttribute, ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { withPreview } from '../app/routes';
import { RouteState } from '../app/route-state.service';
import { buttonVariants, type ButtonSize, type ButtonVariant } from './ui/button-variants';

/**
 * An in-app link: `<a appLink="/w/123" variant="outline">`. Keeps the onboarding preview query (withPreview),
 * renders button variant classes, and lets modified clicks (new tab, middle click) fall through to the browser.
 * Host listeners run before the element's own `(click)`, so a consumer cannot cancel navigation by calling preventDefault.
 */
@Component({
  selector: 'a[appLink]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'button',
    '[class]': 'variantClass()',
    '[attr.data-variant]': 'variant()',
    '[attr.href]': 'href()',
    '(click)': 'navigate($event)',
  },
  template: '<ng-content />',
})
export class AppLinkComponent {
  readonly appLink = input.required<string>();
  readonly variant = input<ButtonVariant>('plain');
  readonly size = input<ButtonSize | undefined>(undefined);
  readonly replace = input(false, { transform: booleanAttribute });
  private readonly router = inject(Router);
  private readonly routeState = inject(RouteState);
  protected readonly href = computed(() => withPreview(this.appLink(), this.routeState.location().search));
  protected readonly variantClass = computed(() => buttonVariants({ variant: this.variant(), size: this.size() }));

  protected navigate(event: MouseEvent) {
    const target = (event.currentTarget as HTMLAnchorElement).target;
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (target && target !== '_self')) return;
    event.preventDefault();
    void this.router.navigateByUrl(this.href(), { replaceUrl: this.replace() });
  }
}
