import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { answersOnItsOwn, publicBlock, publicBlockSchema, safeSvg, type BlockResult, type BlockSpec, type PublicBlock } from '../../../shared/blocks';
import type { AttemptView, PublicItem } from '../../../shared/practice';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { AudioBlockComponent } from './audio-block.component';
import { CodeBlockComponent } from './code-block.component';
import { ImageBlockComponent } from './image-block.component';
import { PlotTaskComponent } from './plot-task.component';
import { RecordsBlockComponent } from './records-block.component';
import { SandboxBlockComponent } from './sandbox-block.component';
import { SceneBlockComponent } from './scene-block.component';
import { blockResults, injectBlockResult } from './store';

/** Validated before anything renders: a spec that fails is left out and the question stands on its words. */
function parse(block: unknown): PublicBlock | null {
  const parsed = publicBlockSchema.safeParse(block);
  if (!parsed.success || (parsed.data.kind === 'image' && !safeSvg(parsed.data.svg))) return null;
  return parsed.data as PublicBlock;
}

/* The views are typed per kind; the switch below narrows by kind at runtime, so the casts only bridge the union. */
type AnyView = never;

/** One block in its frame. Code, plot, scene and sandbox load on demand (React's lazy + Suspense). */
@Component({
  selector: 'app-block',
  imports: [
    UiImprintLoaderComponent, ImageBlockComponent, AudioBlockComponent, RecordsBlockComponent,
    CodeBlockComponent, PlotTaskComponent, SceneBlockComponent, SandboxBlockComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'question-block', '[attr.data-kind]': 'spec().kind', style: 'display: grid' },
  template: `@switch (spec().kind) {
      @case ('image') { <app-image-block [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" (resultChange)="resultChange.emit($event)" /> }
      @case ('audio') { <app-audio-block [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" (resultChange)="resultChange.emit($event)" /> }
      @case ('records') { <app-records-block [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" /> }
      @case ('code') {
        @defer (on immediate) { <app-code-block [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" (resultChange)="resultChange.emit($event)" /> }
        @placeholder { <div class="question-block-loading"><app-ui-imprint-loader [size]="24" label="Loading" /></div> }
      }
      @case ('plot') {
        @defer (on immediate) { <app-plot-task [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" (resultChange)="resultChange.emit($event)" /> }
        @placeholder { <div class="question-block-loading"><app-ui-imprint-loader [size]="24" label="Loading" /></div> }
      }
      @case ('scene') {
        @defer (on immediate) { <app-scene-block [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" (resultChange)="resultChange.emit($event)" /> }
        @placeholder { <div class="question-block-loading"><app-ui-imprint-loader [size]="24" label="Loading" /></div> }
      }
      @case ('sandbox') {
        @defer (on immediate) { <app-sandbox-block [spec]="anySpec()" [result]="anyResult()" [locked]="locked()" [reveal]="anyReveal()" [itemId]="itemId()" (resultChange)="resultChange.emit($event)" /> }
        @placeholder { <div class="question-block-loading"><app-ui-imprint-loader [size]="24" label="Loading" /></div> }
      }
    }`,
})
export class BlockComponent {
  readonly spec = input.required<PublicBlock>();
  readonly result = input<BlockResult>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockSpec>();
  readonly itemId = input.required<string>();
  readonly resultChange = output<BlockResult>();
  protected readonly anySpec = computed(() => this.spec() as AnyView);
  protected readonly anyResult = computed(() => this.result() as AnyView);
  protected readonly anyReveal = computed(() => this.reveal() as AnyView);
}

/** The question's block while answering. draft keys the learner's result until the answer is committed. */
@Component({
  selector: 'app-question-block',
  imports: [BlockComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (spec(); as spec) {
      <app-block [spec]="spec" [result]="result()" [locked]="locked()" [itemId]="item().id" (resultChange)="save($event)" />
    }`,
})
export class QuestionBlockComponent {
  readonly item = input.required<PublicItem>();
  readonly draft = input.required<string>();
  readonly locked = input(false, { transform: booleanAttribute });
  protected readonly spec = computed(() => parse(this.item().block));
  protected readonly result = injectBlockResult(() => this.draft());
  protected save(next: BlockResult) { blockResults.set(this.draft(), next); }
}

/** Feedback: the block as the learner left it, with the answer shown. */
@Component({
  selector: 'app-block-replay',
  imports: [BlockComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (spec(); as spec) {
      <app-block [spec]="spec" [result]="view()?.blockResult ?? result()" locked [reveal]="view()?.block" [itemId]="item().id" />
    }`,
})
export class BlockReplayComponent {
  readonly item = input.required<PublicItem>();
  readonly view = input<AttemptView>();
  readonly result = input<BlockResult>();
  protected readonly spec = computed(() => { const block = this.view()?.block; return parse(block ? publicBlock(block) : this.item().block); });
}

/** A code run answers the question on its own; every other block still needs paper or voice. */
export const blockAnswers = (result: BlockResult | undefined) => answersOnItsOwn(result);
