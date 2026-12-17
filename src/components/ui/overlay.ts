import { signal, type Injector } from '@angular/core';
import {
  createBlockScrollStrategy, createFlexibleConnectedPositionStrategy, createGlobalPositionStrategy, createOverlayRef,
  createRepositionScrollStrategy, type ConnectedPosition, type ConnectionPositionPair, type OverlayRef,
} from '@angular/cdk/overlay';

/**
 * Shared plumbing for the overlay primitives (dialog, sheet, menu, select, tooltip, command palette).
 * They render into CDK overlays and reproduce Base UI's state attributes so ui.css transitions keep working.
 */

export type Side = 'top' | 'bottom' | 'left' | 'right';
export type Align = 'start' | 'center' | 'end';

const opposite: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

function position(side: Side, align: Align, offset: number): ConnectedPosition {
  if (side === 'top' || side === 'bottom') {
    const x = align === 'center' ? 'center' : align;
    return { originX: x, overlayX: x, originY: side === 'top' ? 'top' : 'bottom', overlayY: side === 'top' ? 'bottom' : 'top', offsetY: side === 'top' ? -offset : offset };
  }
  const y = align === 'start' ? 'top' : align === 'end' ? 'bottom' : 'center';
  return { originY: y, overlayY: y, originX: side === 'left' ? 'start' : 'end', overlayX: side === 'left' ? 'end' : 'start', offsetX: side === 'left' ? -offset : offset };
}

/** The preferred placement first, then the flipped side, like Base UI's collision handling. */
export function connectedPositions(side: Side, align: Align, offset: number): ConnectedPosition[] {
  return [position(side, align, offset), position(opposite[side], align, offset)];
}

export function sideOf(pair: ConnectionPositionPair): Side {
  if (pair.originY === 'top' && pair.overlayY === 'bottom') return 'top';
  if (pair.originY === 'bottom' && pair.overlayY === 'top') return 'bottom';
  return pair.overlayX === 'end' ? 'left' : 'right';
}

/** An overlay anchored to `origin`, repositioned on scroll. */
export function connectedOverlay(injector: Injector, origin: HTMLElement, positions: ConnectedPosition[], panelClass: string, onSide?: (side: Side) => void): OverlayRef {
  const strategy = createFlexibleConnectedPositionStrategy(injector, origin)
    .withPositions(positions).withFlexibleDimensions(false).withPush(true).withViewportMargin(8);
  if (onSide) strategy.positionChanges.subscribe(change => onSide(sideOf(change.connectionPair)));
  return createOverlayRef(injector, { positionStrategy: strategy, scrollStrategy: createRepositionScrollStrategy(injector), panelClass });
}

/** A full-viewport overlay for modal surfaces; the popup positions itself with CSS. */
export function modalOverlay(injector: Injector): OverlayRef {
  return createOverlayRef(injector, { positionStrategy: createGlobalPositionStrategy(injector), scrollStrategy: createBlockScrollStrategy(injector) });
}

const seconds = (value: string) => Math.max(0, ...value.split(',').map(part => {
  const number = parseFloat(part);
  return Number.isFinite(number) ? (part.trim().endsWith('ms') ? number : number * 1000) : 0;
}));

/** The longest exit transition or animation on these elements, capped so a stuck style never leaves an overlay open. */
export function exitDuration(elements: readonly (Element | null | undefined)[]): number {
  let longest = 0;
  for (const element of elements) {
    if (!element) continue;
    const style = getComputedStyle(element);
    longest = Math.max(longest, seconds(style.transitionDuration) + seconds(style.transitionDelay), seconds(style.animationDuration));
  }
  return Math.min(longest, 1000);
}

/**
 * Mount/unmount with Base UI's `data-starting-style` / `data-ending-style` lifecycle:
 * the attribute is present for the first frame after mount and for the exit transition before unmount.
 */
export class Presence {
  readonly mounted = signal(false);
  readonly starting = signal(false);
  readonly ending = signal(false);
  private run = 0;

  enter() {
    const run = ++this.run;
    this.ending.set(false);
    if (this.mounted()) return;
    this.mounted.set(true);
    this.starting.set(true);
    requestAnimationFrame(() => requestAnimationFrame(() => { if (run === this.run) this.starting.set(false); }));
  }

  leave(elements: () => readonly (Element | null | undefined)[], done?: () => void) {
    if (!this.mounted() || this.ending()) return;
    const run = ++this.run;
    this.starting.set(false);
    this.ending.set(true);
    setTimeout(() => {
      if (run !== this.run) return;
      this.mounted.set(false);
      this.ending.set(false);
      done?.();
    }, exitDuration(elements()));
  }

  /** Base UI's open/closed markers for an element that follows this presence. */
  readonly open = () => this.mounted() && !this.ending();
}

/** `''` when on, `null` (attribute removed) when off. */
export const flag = (on: boolean | null | undefined) => on ? '' : null;

let nextId = 0;
export const uniqueId = (prefix: string) => `${prefix}-${++nextId}`;

export function focusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter(element => !element.hidden && element.getClientRects().length > 0);
}
