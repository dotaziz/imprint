import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { svgImageSource } from '../../../shared/blocks';
import { UiButtonComponent } from '../../components/ui/button.component';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';

type Point = { x: number; y: number };
const STEP = 0.02;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const moves: Record<string, [number, number]> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };

/** A figure with numbered spots to name, or a place to mark. Marking works by pointer, or by arrow keys and Enter. */
@Component({
  selector: 'app-image-block',
  imports: [UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<figure class="image-block">
    <div class="image-block-stage" [attr.role]="marking() ? 'application' : null" [attr.tabindex]="marking() ? 0 : null"
      [attr.aria-label]="marking() ? label() : null" [attr.data-marking]="marking() || null"
      (pointerdown)="pointer($event)" (keydown)="key($event)" (focus)="focused.set(true)" (blur)="focused.set(false)">
      <img [src]="source()" [alt]="spec().alt" draggable="false" />
      @for (region of reveal()?.regions ?? []; track $index) {
        <span class="image-block-region" [style.left.%]="region.x * 100" [style.top.%]="region.y * 100" [style.width.%]="region.w * 100" [style.height.%]="region.h * 100">
          <span class="image-block-region-label">{{ spec().task === 'label' ? ($index + 1) + ' · ' : '' }}{{ region.label }}</span>
        </span>
      }
      @if (spec().task === 'label') {
        @for (spot of spots(); track $index) {
          <span class="image-block-spot" [style.left.%]="spot.x * 100" [style.top.%]="spot.y * 100" [attr.aria-label]="'Spot ' + ($index + 1)">{{ $index + 1 }}</span>
        }
      }
      @for (mark of marks(); track $index) {
        @if (marking()) {
          <button appUiButton variant="plain" class="image-block-mark" [style.left.%]="mark.x * 100" [style.top.%]="mark.y * 100"
            [attr.aria-label]="'Remove mark ' + ($index + 1)" (click)="remove($index)"><svg lucideX [size]="12" aria-hidden="true" /></button>
        } @else {
          <span class="image-block-mark" [style.left.%]="mark.x * 100" [style.top.%]="mark.y * 100" role="img" [attr.aria-label]="'Mark ' + ($index + 1)"></span>
        }
      }
      @if (marking() && focused() && !full()) {
        <span class="image-block-cursor" [style.left.%]="cursor().x * 100" [style.top.%]="cursor().y * 100" aria-hidden="true"></span>
      }
    </div>
  </figure>`,
})
export class ImageBlockComponent {
  readonly spec = input.required<BlockSpecOf<'image'>>();
  readonly result = input<BlockResultOf<'image'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'image'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'image'>>();

  protected readonly source = computed(() => svgImageSource(this.spec().svg));
  protected readonly marks = computed(() => this.result()?.marks ?? []);
  protected readonly cursor = signal<Point>({ x: 0.5, y: 0.5 });
  protected readonly focused = signal(false);
  protected readonly marking = computed(() => this.spec().task === 'mark' && !this.locked());
  protected readonly full = computed(() => this.marks().length >= this.spec().marks);
  protected readonly spots = computed(() => this.spec().spots);
  protected readonly label = computed(() => `${this.spec().alt}. Mark ${this.spec().marks === 1 ? 'one place' : `${this.spec().marks} places`}`);

  private place(point: Point) { if (!this.full()) this.resultChange.emit({ kind: 'image', marks: [...this.marks(), point] }); }
  protected remove(index: number) { this.resultChange.emit({ kind: 'image', marks: this.marks().filter((_, i) => i !== index) }); }

  protected pointer(event: PointerEvent) {
    if (!this.marking() || event.target !== event.currentTarget) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.place({ x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) });
  }

  protected key(event: KeyboardEvent) {
    if (!this.marking() || event.target !== event.currentTarget) return;
    const move = moves[event.key];
    if (move) { event.preventDefault(); this.cursor.update(c => ({ x: clamp(c.x + move[0]), y: clamp(c.y + move[1]) })); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.place(this.cursor()); }
    else if (event.key === 'Backspace' && this.marks().length) { event.preventDefault(); this.remove(this.marks().length - 1); }
  }
}
