import { booleanAttribute, ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiTextareaDirective } from '../../components/ui/input.directive';
import { errorText } from '../../lib/api';
import type { DocumentPickerLike } from '../library/document-picker';
import { AddResourcesComponent } from '../library/resources.component';

/** First visit: what the learner wants from this place, then something to read. Once there is a goal, only the add button. */
@Component({
  selector: 'app-start-card',
  imports: [UiAlertComponent, UiButtonComponent, UiCardDirective, UiTextareaDirective, AddResourcesComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (hasGoal()) {
      <button [appAddResources]="picker()"></button>
    } @else {
      <section appUiCard class="workspace-start" aria-labelledby="workspace-start-question">
        <form class="workspace-start-goal" (submit)="submit($event)">
          <label id="workspace-start-question" for="workspace-start-field">What do you want to learn here?</label>
          <textarea #field appUiTextarea id="workspace-start-field" rows="2" maxlength="2000" [value]="goal()" (input)="goal.set(field.value)"
            (keydown)="keydown($event, field)"></textarea>
          @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
          <button appUiButton type="submit" [loading]="busy()" [disabled]="!goal().trim()">Save</button>
        </form>
        <button [appAddResources]="picker()"></button>
      </section>
    }`,
})
export class StartCardComponent {
  readonly hasGoal = input(false, { transform: booleanAttribute });
  readonly picker = input.required<DocumentPickerLike>();
  readonly saveGoal = input.required<(goal: string) => Promise<unknown>>();
  protected readonly goal = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected keydown(event: KeyboardEvent, field: HTMLTextAreaElement) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); field.form?.requestSubmit(); }
  }

  protected async submit(event: Event) {
    event.preventDefault();
    const goal = this.goal().trim();
    if (!goal || this.busy()) return;
    this.busy.set(true); this.error.set('');
    try { await this.saveGoal()(goal); } catch (failure) { this.error.set(errorText(failure)); } finally { this.busy.set(false); }
  }
}
