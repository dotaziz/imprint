import { booleanAttribute, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input } from '@angular/core';
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button-variants';
import { UiImprintLoaderComponent } from './imprint-mark.component';

/**
 * Imprint's button: `<button appUiButton variant="ghost">`. The host is the button, so `button > svg` CSS still matches.
 * Static `class` on the host is kept; the variant classes are added beside it.
 */
@Component({
  selector: 'button[appUiButton], a[appUiButton]',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'button',
    '[class]': 'variantClass()',
    '[attr.data-variant]': 'variant()',
    '[attr.data-size]': 'size()',
    '[attr.type]': 'isButton ? type() : null',
    '[attr.disabled]': 'isButton && inert() ? "" : null',
    '[attr.aria-disabled]': '!isButton && inert() ? "true" : null',
    '[attr.data-disabled]': 'inert() ? "" : null',
    '[attr.aria-busy]': 'loading() || null',
  },
  template: `@if (loading()) { <app-ui-imprint-loader [size]="24" /> }<ng-content />`,
})
export class UiButtonComponent {
  readonly variant = input<ButtonVariant>('primary');
  readonly size = input<ButtonSize>('default');
  readonly loading = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly type = input<'button' | 'submit' | 'reset'>('button');
  protected readonly isButton = (inject(ElementRef).nativeElement as HTMLElement).localName === 'button';
  protected readonly inert = computed(() => this.disabled() || this.loading());
  protected readonly variantClass = computed(() => buttonVariants({ variant: this.variant(), size: this.size() }));
}
