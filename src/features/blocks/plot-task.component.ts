import { afterNextRender, booleanAttribute, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked } from '@angular/core';
import katex from 'katex';
import { mountPlot } from 'imprint-plot';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';

const renderLatex = (latex: string, element: HTMLElement) => katex.render(latex, element, { throwOnError: false });

/** Predict or set on a live graph; the graph as the learner left it is the result. In feedback, the true lines are drawn over it. */
@Component({
  selector: 'app-plot-task',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'plot-inline plot-task', style: 'display: block' },
  template: '',
})
export class PlotTaskComponent {
  readonly spec = input.required<BlockSpecOf<'plot'>>();
  readonly result = input<BlockResultOf<'plot'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'plot'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'plot'>>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly rendered = signal(false);
  private readonly source = computed(() => {
    const start = this.result()?.source ?? this.spec().source;
    const reveal = this.reveal();
    return reveal?.reveal.trim() ? `${start}\n${reveal.reveal}` : start;
  });

  constructor() {
    afterNextRender(() => this.rendered.set(true));
    // As React's effect on [locked, reveal]: remounted only when those change, so the learner's edits never reset the plot.
    effect(onCleanup => {
      const locked = this.locked();
      this.reveal();
      if (!this.rendered()) return;
      const plot = untracked(() => mountPlot(this.host, {
        source: this.source(), height: 340, renderLatex, readOnly: locked,
        onSourceChange: locked ? undefined : next => this.resultChange.emit({ kind: 'plot', source: next }),
      }));
      onCleanup(() => plot.destroy());
    });
  }
}
