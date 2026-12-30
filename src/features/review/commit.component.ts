import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, output, signal } from '@angular/core';
import type { Confidence } from '../../../shared/practice';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../components/ui/segmented-control.component';

/** Picking how sure commits the answer; "Don't know" commits with nothing on the page. Arrow keys choose, Enter commits. */
@Component({
  selector: 'div[appCommit]',
  imports: [UiSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'sitting-commit', '(keydown)': 'key($event)' },
  template: `<span class="sitting-commit-label" aria-hidden="true">How sure?</span>
    <app-ui-choice-buttons ariaLabel="How sure" [options]="options()" [value]="chosen()" [disabled]="busy()" (valueChange)="changed($event)" />`,
})
export class CommitComponent {
  readonly ready = input.required<boolean>();
  readonly busy = input.required<boolean>();
  readonly commit = output<Confidence>();
  readonly element = inject<ElementRef<HTMLDivElement>>(ElementRef).nativeElement;
  protected readonly chosen = signal<Confidence | null>(null);
  /** Set while an arrow key is being handled, so moving through the options only chooses (React read the change's event). */
  private arrowing = false;

  protected readonly options = computed((): SegmentedOption<Confidence>[] => {
    const ready = this.ready();
    return [
      { value: 'sure', label: 'Sure', disabled: !ready }, { value: 'unsure', label: 'Unsure', disabled: !ready },
      { value: 'guess', label: 'Guess', disabled: !ready }, { value: 'dont_know', label: "Don't know" },
    ];
  });

  constructor() {
    const capture = (event: KeyboardEvent) => { this.arrowing = event.key.startsWith('Arrow'); };
    afterNextRender(() => this.element.addEventListener('keydown', capture, true));
    inject(DestroyRef).onDestroy(() => this.element.removeEventListener('keydown', capture, true));
  }

  protected changed(value: Confidence | null) {
    if (this.arrowing) { this.chosen.set(value); return; }
    if (value) this.commit.emit(value);
  }

  protected key(event: KeyboardEvent) {
    this.arrowing = false;
    const chosen = this.chosen();
    if (chosen && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); this.commit.emit(chosen); }
  }
}
