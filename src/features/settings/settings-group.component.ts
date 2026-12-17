import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { UiCardDirective } from '../../components/ui/card.directive';
import { uniqueId } from '../../components/ui/overlay';

/**
 * A titled list of setting rows: one Card, rows divided by hairlines. Errors go after it, outside the Card.
 * `<section appSettingsGroup title="Email"> rows… <div appUiAlert slot="after">…</div> </section>`
 * (wrap several or conditional "after" nodes in `<ng-container ngProjectAs="[slot=after]">`). The `title` and `id` attributes are
 * consumed as inputs (the heading text and its id), not left on the section.
 */
@Component({
  selector: 'section[appSettingsGroup]',
  imports: [UiCardDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-group', '[attr.aria-labelledby]': 'title() ? headingId() : null', '[attr.title]': 'null', '[attr.id]': 'null' },
  template: `@if (title()) { <h3 [id]="headingId()">{{ title() }}</h3> }
    <div appUiCard class="settings-card"><ng-content /></div>
    <ng-content select="[slot=after]" />`,
})
export class SettingsGroupComponent {
  readonly title = input<string>();
  readonly id = input<string>();
  private readonly generated = uniqueId('settings-group');
  protected readonly headingId = computed(() => this.id() ?? this.generated);
}
