import { afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, ElementRef, input, signal, viewChild } from '@angular/core';
import { UiImprintLoaderComponent } from './imprint-mark.component';

const hasContent = (element: HTMLElement | undefined) =>
  !!element && [...element.childNodes].some(node => node.nodeType === Node.ELEMENT_NODE || (node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim()));

/**
 * `<section appUiEmptyState title="Nothing due" data="Next: Tuesday"> meta text <a slot="action" …>…</a> </section>`.
 * `[slot=icon]` replaces the Imprint mark (set `noIcon` to show none); default content is the meta line.
 * Empty meta/action wrappers are hidden, standing in for React's conditional rendering.
 */
@Component({
  selector: 'section[appUiEmptyState], div[appUiEmptyState]',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-slot': 'card', class: 'ui-card ui-empty-state' },
  template: `@if (!noIcon()) {
      <span #icon class="ui-empty-state-icon" aria-hidden="true"><ng-content select="[slot=icon]" />@if (!customIcon()) { <app-ui-imprint-mark [size]="40" /> }</span>
    }
    <h2 class="ui-empty-state-title">{{ title() }}</h2>
    @if (data()) { <p class="ui-empty-state-data">{{ data() }}</p> }
    <div #meta class="ui-empty-state-meta" [style.display]="hasMeta() ? null : 'none'"><ng-content /></div>
    <div #action class="ui-empty-state-action" [style.display]="hasAction() ? null : 'none'"><ng-content select="[slot=action]" /></div>`,
})
export class UiEmptyStateComponent {
  readonly title = input.required<string>();
  /** One fact under the title, e.g. "Next: Tuesday". */
  readonly data = input<string>();
  readonly noIcon = input(false, { transform: booleanAttribute });
  private readonly icon = viewChild<ElementRef<HTMLElement>>('icon');
  private readonly meta = viewChild.required<ElementRef<HTMLElement>>('meta');
  private readonly action = viewChild.required<ElementRef<HTMLElement>>('action');
  protected readonly customIcon = signal(false);
  protected readonly hasMeta = signal(true);
  protected readonly hasAction = signal(true);

  constructor() {
    afterRenderEffect(() => {
      const icon = this.icon()?.nativeElement;
      this.customIcon.set(!!icon && [...icon.children].some(child => child.localName !== 'app-ui-imprint-mark'));
      this.hasMeta.set(hasContent(this.meta().nativeElement));
      this.hasAction.set(hasContent(this.action().nativeElement));
    });
  }
}
