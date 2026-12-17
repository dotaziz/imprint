import { afterRenderEffect, ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { routeLink, type MapLink, type Point } from './map-data';

export type Drag = { from: string; x: number; y: number };
type Segment = { id: string; status: MapLink['status']; d: string };

/** The plan's links, routed around the dots between their ends, plus the line being drawn while a dot is dragged. */
@Component({
  selector: 'app-map-links',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (segments().length || dragging()) {
      <svg class="map-links" aria-hidden="true">
        @for (segment of segments(); track segment.id) { <path class="map-link" [attr.data-status]="segment.status" [attr.d]="segment.d" /> }
        @if (dragging(); as drag) {
          @if (origin(); as origin) { <line class="map-link" data-status="drawing" [attr.x1]="origin.x" [attr.y1]="origin.y" [attr.x2]="drag.x" [attr.y2]="drag.y" /> }
        }
      </svg>
    }`,
})
export class MapLinksComponent {
  readonly plan = input<HTMLElement | undefined>();
  readonly links = input.required<MapLink[]>();
  readonly dragging = input<Drag | null>(null);
  /** Changes whenever the dots may have moved (scope, period, idea count). */
  readonly layout = input('');
  protected readonly segments = signal<Segment[]>([]);
  protected readonly origin = signal<Point | null>(null);

  constructor() {
    afterRenderEffect(onCleanup => {
      const node = this.plan();
      const links = this.links();
      this.layout();
      const from = this.dragging()?.from;
      if (!node) return;
      const measure = () => {
        const base = node.getBoundingClientRect();
        const centres = new Map([...node.querySelectorAll<HTMLElement>('.map-dot[data-idea]')].map(element => {
          const box = element.getBoundingClientRect();
          return [element.dataset['idea']!, { x: box.left + box.width / 2 - base.left, y: box.top + box.height / 2 - base.top }];
        }));
        const dots = [...centres.values()];
        this.segments.set(links.flatMap(link => {
          const a = centres.get(link.a), b = centres.get(link.b);
          return a && b ? [{ id: link.id, status: link.status, d: routeLink(a, b, dots, base) }] : [];
        }));
        this.origin.set(from ? centres.get(from) ?? null : null);
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      onCleanup(() => observer.disconnect());
    });
  }
}
