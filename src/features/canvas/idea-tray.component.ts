import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';
import { LucideSearch } from '@lucide/angular';
import type { IdeaSummary } from '../../../shared/learnings';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiInputDirective } from '../../components/ui/input.directive';
import { connectionsApi, ideaKey } from '../connections/connections-api';
import { learningLabel } from '../learnings/learnings';
import { injectLearnings } from '../learnings/learnings-api';
import { ideaMime, type TrayIdea } from './idea-tray';

/** The workspace's learnings, or any idea found by name, to drag (or click) onto the canvas. */
@Component({
  selector: 'aside[appIdeaTray]',
  imports: [UiAlertComponent, UiButtonComponent, UiInputDirective, LucideSearch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'canvas-tray', 'aria-label': 'Ideas' },
  template: `<div class="canvas-tray-search">
      <svg lucideSearch [size]="15" aria-hidden="true" />
      <input appUiInput aria-label="Find an idea" placeholder="Find an idea…" [value]="query()" (input)="query.set($any($event.target).value)" />
    </div>
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    @if (shown().length > 0) {
      <ul class="canvas-tray-list">
        @for (idea of shown(); track key(idea)) {
          <li>
            <button appUiButton variant="ghost" class="canvas-tray-idea" [attr.data-placed]="placed().has(key(idea)) || null" draggable="true"
              (dragstart)="drag($event, idea)" (click)="add.emit(idea)">{{ idea.title }}</button>
          </li>
        }
      </ul>
    } @else if (found()) {
      <p class="canvas-tray-none">No matches</p>
    }`,
})
export class IdeaTrayComponent {
  readonly workspaceId = input.required<string>();
  readonly placed = input<Map<string, string>>(new Map());
  readonly add = output<TrayIdea>();

  private readonly learnings = injectLearnings(() => ({ workspaceId: this.workspaceId() }));
  protected readonly query = signal('');
  protected readonly found = signal<IdeaSummary[] | null>(null);
  protected readonly error = signal('');
  protected readonly key = (idea: TrayIdea) => ideaKey(idea.ref);

  private readonly own = computed<TrayIdea[]>(() => (this.learnings.learnings() ?? []).filter(learning => learning.status === 'ready')
    .map(learning => ({ ref: { kind: 'learning', id: learning.id }, title: learning.withheld ? learningLabel(learning) : `${learningLabel(learning)} · ${learning.title}`, courseId: learning.courseId })));
  protected readonly shown = computed<TrayIdea[]>(() => {
    const found = this.found();
    return found ? found.map(idea => ({ ref: idea.ref, title: idea.title, ...(idea.courseId ? { courseId: idea.courseId } : {}) })) : this.own();
  });

  constructor() {
    // Search by name after a short pause; an empty query shows the workspace's own learnings again.
    effect(onCleanup => {
      const query = this.query().trim();
      if (!query) { untracked(() => this.found.set(null)); return; }
      const controller = new AbortController();
      const timer = window.setTimeout(() => {
        connectionsApi.ideas(query, controller.signal)
          .then(list => { this.found.set(list.filter(idea => idea.title)); this.error.set(''); })
          .catch(failure => { if (!controller.signal.aborted) this.error.set(errorText(failure)); });
      }, 180);
      onCleanup(() => { controller.abort(); window.clearTimeout(timer); });
    });
  }

  protected drag(event: DragEvent, idea: TrayIdea) {
    if (!event.dataTransfer) return;
    event.dataTransfer.setData(ideaMime, JSON.stringify(idea));
    event.dataTransfer.effectAllowed = 'copy';
  }
}
