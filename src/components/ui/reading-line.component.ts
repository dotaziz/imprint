import { ChangeDetectionStrategy, Component, computed, effect, input, signal, untracked } from '@angular/core';

/**
 * `<app-ui-reading-line [value]="page" [max]="pages" label="Title" valueText="p. 30 of 1,313" />`.
 * `from` fills from that value to `value` once after mount, e.g. after "I got here".
 */
@Component({
  selector: 'app-ui-reading-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'reading-line',
    class: 'ui-reading-line',
    role: 'progressbar',
    '[attr.data-size]': 'size()',
    '[attr.data-empty]': 'current() === 0 ? "" : null',
    '[attr.data-indeterminate]': 'current() === null ? "" : null',
    '[attr.aria-label]': 'label()',
    '[attr.aria-valuemin]': '0',
    '[attr.aria-valuemax]': 'known() ? max() : 100',
    '[attr.aria-valuenow]': 'current()',
    '[attr.aria-valuetext]': 'valueText() ?? null',
  },
  template: `<div class="ui-reading-line-track">
    <div class="ui-reading-line-indicator" [style.inset-inline-start.px]="0" [style.height]="'inherit'" [style.width.%]="current() === null ? null : percent()"></div>
  </div>`,
})
export class UiReadingLineComponent {
  /** Current position, e.g. the page; `null` when unknown. */
  readonly value = input.required<number | null>();
  readonly max = input.required<number>();
  /** Accessible name, e.g. the resource title. */
  readonly label = input.required<string>();
  /** Read as the value, e.g. "p. 30 of 1,313". */
  readonly valueText = input<string>();
  /** `thin` is 2px for toolbars and rows; `default` is 4px. */
  readonly size = input<'thin' | 'default'>('default');
  readonly from = input<number>();
  private readonly shown = signal<number | null>(null);
  private started = false;
  protected readonly known = computed(() => this.shown() !== null && this.max() > 0);
  protected readonly current = computed(() => this.known() ? Math.min(Math.max(this.shown()!, 0), this.max()) : null);
  protected readonly percent = computed(() => this.current() === null ? 0 : this.current()! / this.max() * 100);

  constructor() {
    effect(onCleanup => {
      const value = this.value(), from = this.from();
      if (!untracked(() => this.started)) {
        this.started = true;
        this.shown.set(from ?? value);
      }
      if (from === undefined) { this.shown.set(value); return; }
      const frame = requestAnimationFrame(() => this.shown.set(value));
      onCleanup(() => cancelAnimationFrame(frame));
    });
  }
}
