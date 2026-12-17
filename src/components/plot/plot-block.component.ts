import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import katex from 'katex';
import { mountPlot, type PlotHandle } from 'imprint-plot';
import { UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective } from '../ui/dialog.component';
import { PLOT_ASK } from './plot-ask';

const renderLatex = (latex: string, element: HTMLElement) => katex.render(latex, element, { throwOnError: false });

/** An interactive graph from a ```plot block. Expanding moves the same live plot into a dialog. Load with @defer. */
@Component({
  selector: 'app-plot-block',
  imports: [UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div #inline class="plot-inline"></div>
    <app-ui-dialog [open]="expanded()" (openChange)="collapse($event)" panelClass="plot-dialog">
      <ng-template appUiDialogContent>
        <h2 appUiDialogTitle class="sr-only">Graph</h2>
        <div #expanded class="plot-expanded"></div>
      </ng-template>
    </app-ui-dialog>`,
})
export class PlotBlockComponent {
  readonly source = input.required<string>();
  private readonly ask = inject(PLOT_ASK);
  private readonly inline = viewChild.required<ElementRef<HTMLDivElement>>('inline');
  private readonly expandedNode = viewChild<ElementRef<HTMLDivElement>>('expanded');
  protected readonly expanded = signal(false);
  private handle: PlotHandle | null = null;
  private current = '';

  constructor() {
    afterNextRender(() => {
      this.current = untracked(this.source);
      const ask = this.ask;
      this.handle = mountPlot(this.inline().nativeElement, {
        source: this.current, height: 320, renderLatex, onExpand: () => this.expanded.set(true),
        onAsk: ask ? (source, snapshot) => ask(source, snapshot) : undefined,
      });
    });
    inject(DestroyRef).onDestroy(() => { this.handle?.destroy(); this.handle = null; });
    effect(() => {
      const source = this.source();
      if (!this.handle || source === this.current) return;
      this.current = source;
      this.handle.setSource(source);
    });
    effect(() => {
      const node = this.expandedNode()?.nativeElement;
      if (!node || !this.handle) return;
      this.handle.moveTo(node);
      this.handle.setHeight(Math.round(window.innerHeight * 0.62));
    });
  }

  protected collapse(open: boolean) {
    if (open || !this.handle) { this.expanded.set(open); return; }
    this.handle.moveTo(this.inline().nativeElement);
    this.handle.setHeight(320);
    this.expanded.set(false);
  }
}
