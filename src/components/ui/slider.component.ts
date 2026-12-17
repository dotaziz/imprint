import { booleanAttribute, ChangeDetectionStrategy, Component, computed, ElementRef, input, model, numberAttribute, output, viewChild } from '@angular/core';

// shadcn/Base UI composition, sized and styled with Imprint's shared tokens.
// https://ui.shadcn.com/docs/components/base/slider
/**
 * `<app-ui-slider [(value)]="x" label="Cut" [min]="-1" [max]="1" [step]="0.02" />`. The thumb holds a native range input
 * for keyboard and screen readers (as Base UI does); pointer drags on the control set the value.
 */
@Component({
  selector: 'app-ui-slider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-slot': 'slider', class: 'ui-slider', style: 'display: block', '[attr.data-disabled]': 'disabled() ? "" : null', '[attr.data-orientation]': '"horizontal"' },
  template: `<div #control class="ui-slider-control" (pointerdown)="grab($event)" (pointermove)="drag($event)" (pointerup)="release($event)" (pointercancel)="release($event)">
    <div class="ui-slider-track">
      <div class="ui-slider-indicator" [style.inset-inline-start.%]="0" [style.width.%]="percent()"></div>
      <div class="ui-slider-thumb" [attr.data-disabled]="disabled() ? '' : null" [style.position]="'absolute'" [style.inset-inline-start.%]="percent()"
        [style.top.%]="50" [style.translate]="'-50% -50%'">
        <input #range type="range" class="sr-only" [attr.aria-label]="label()" [min]="min()" [max]="max()" [step]="step()" [value]="value()"
          [disabled]="disabled()" [attr.aria-valuetext]="valueText() ? valueText()!(value()) : null" (input)="fromInput($event)" (change)="valueCommitted.emit(value())"
          (keydown)="largeKeys($event)" />
      </div>
    </div>
  </div>`,
})
export class UiSliderComponent {
  readonly value = model(0);
  readonly min = input(0, { transform: numberAttribute });
  readonly max = input(100, { transform: numberAttribute });
  readonly step = input(1, { transform: numberAttribute });
  /** PageUp/PageDown and Shift+arrow step. */
  readonly largeStep = input(10, { transform: numberAttribute });
  readonly label = input.required<string>();
  readonly valueText = input<(value: number) => string>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /** After a drag or key press ends (Base UI onValueCommitted). */
  readonly valueCommitted = output<number>();
  private readonly control = viewChild.required<ElementRef<HTMLElement>>('control');
  private readonly range = viewChild.required<ElementRef<HTMLInputElement>>('range');
  private dragging = false;
  protected readonly percent = computed(() => {
    const span = this.max() - this.min();
    return span > 0 ? Math.min(100, Math.max(0, (this.value() - this.min()) / span * 100)) : 0;
  });

  private snap(raw: number) {
    const step = this.step() || 1;
    const snapped = Math.round((raw - this.min()) / step) * step + this.min();
    const decimals = (String(step).split('.')[1] ?? '').length;
    return Math.min(this.max(), Math.max(this.min(), Number(snapped.toFixed(decimals))));
  }

  private fromPointer(event: PointerEvent) {
    const rect = this.control().nativeElement.getBoundingClientRect();
    if (!rect.width) return;
    this.value.set(this.snap(this.min() + (event.clientX - rect.left) / rect.width * (this.max() - this.min())));
  }

  protected grab(event: PointerEvent) {
    if (this.disabled() || event.button !== 0) return;
    this.dragging = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.fromPointer(event);
    this.range().nativeElement.focus({ preventScroll: true });
    event.preventDefault();
  }

  protected drag(event: PointerEvent) {
    if (this.dragging) this.fromPointer(event);
  }

  protected release(event: PointerEvent) {
    if (!this.dragging) return;
    this.dragging = false;
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
    this.valueCommitted.emit(this.value());
  }

  protected fromInput(event: Event) {
    this.value.set(this.snap(Number((event.target as HTMLInputElement).value)));
  }

  protected largeKeys(event: KeyboardEvent) {
    const direction = event.key === 'PageUp' || (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowRight')) ? 1
      : event.key === 'PageDown' || (event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowLeft')) ? -1 : 0;
    if (!direction || this.disabled()) return;
    event.preventDefault();
    this.value.set(this.snap(this.value() + direction * this.largeStep()));
    this.valueCommitted.emit(this.value());
  }
}
