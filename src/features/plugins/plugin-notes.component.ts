import { ChangeDetectionStrategy, Component, computed, effect, input, signal } from '@angular/core';
import { LucideTrash2 } from '@lucide/angular';
import type { PluginNoteView } from '../../../shared/plugins';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { errorText } from '../../lib/api';
import { pluginsApi } from './api';
import { pluginHost, pluginHostState } from './host';

/** Notes plugins wrote into this workspace, newest first. `<app-plugin-notes [workspaceId]="id" />`; renders nothing while empty. */
@Component({
  selector: 'app-plugin-notes',
  imports: [UiAlertComponent, UiButtonComponent, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (notes().length || error()) {
    <section class="workspace-notes" aria-labelledby="workspace-notes-heading">
      <h2 id="workspace-notes-heading" class="learnings-heading">Notes</h2>
      @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
      <ul class="workspace-notes-list">
        @for (note of notes(); track note.id) {
          <li class="workspace-note">
            <div class="workspace-note-head">
              <h3>{{ note.title }}</h3>
              <span class="workspace-note-source">{{ note.pluginName }}</span>
              <button appUiButton variant="icon" size="icon" [attr.aria-label]="'Remove “' + note.title + '”'" (click)="remove(note)"><svg lucideTrash2 [size]="14" /></button>
            </div>
            @if (note.body) { <p class="workspace-note-body">{{ note.body }}</p> }
          </li>
        }
      </ul>
    </section>
  }`,
})
export class PluginNotesComponent {
  readonly workspaceId = input.required<string>();
  protected readonly notes = signal<PluginNoteView[]>([]);
  protected readonly error = signal('');
  // Reload when a plugin writes a note this session.
  private readonly freshKey = computed(() => pluginHostState().notes.map(note => note.id).join());

  constructor() {
    effect(onCleanup => {
      const workspaceId = this.workspaceId();
      this.freshKey();
      let live = true;
      pluginsApi.notes(workspaceId).then(list => { if (live) { this.notes.set(list); this.error.set(''); } }, failure => { if (live) this.error.set(errorText(failure)); });
      onCleanup(() => { live = false; });
    });
  }

  protected async remove(note: PluginNoteView) {
    this.error.set('');
    try { await pluginHost.undoNote(note.id); this.notes.update(current => current.filter(item => item.id !== note.id)); }
    catch (failure) { this.error.set(errorText(failure)); }
  }
}
