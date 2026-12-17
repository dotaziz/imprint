import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { errorText } from '../../lib/api';
import { isRunning, pluginHost, pluginHostState, setNavigate } from './host';
import { PluginFrameComponent } from './plugin-frame.component';

/** Mounted once (slot `overlay:plugins`): loads plugins, runs each one's background frame (its commands live there), and shows undo cards for notes plugins write. */
@Component({
  selector: 'app-plugin-host',
  imports: [PluginFrameComponent, UiButtonComponent, UiCardDirective, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@for (plugin of running(); track plugin.id) {
      <iframe appPluginFrame [plugin]="plugin" mode="main" [title]="plugin.name"></iframe>
    }
    @if (host().notes.length > 0) {
      <div class="plugin-notes" role="status">
        @for (note of host().notes; track note.id) {
          <div appUiCard class="plugin-note-card">
            <span class="plugin-note-text"><strong>{{ note.pluginName }}</strong> added “{{ note.title }}”</span>
            <button appUiButton variant="ghost" size="sm" (click)="undo(note.id, note.pluginId)">Undo</button>
            <button appUiButton variant="icon" size="icon" aria-label="Dismiss" (click)="dismiss(note.id)"><svg lucideX [size]="15" /></button>
          </div>
        }
      </div>
    }`,
})
export class PluginHostComponent {
  readonly navigate = input.required<(href: string) => void>();
  protected readonly host = pluginHostState;
  protected readonly running = computed(() => (this.host().plugins ?? []).filter(plugin => isRunning(plugin, this.host().sessions)));

  constructor() {
    effect(() => setNavigate(this.navigate()));
    void pluginHost.refresh();
    const observer = new MutationObserver(() => pluginHost.themeChanged());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const media = matchMedia('(prefers-color-scheme: dark)');
    const changed = () => pluginHost.themeChanged();
    media.addEventListener('change', changed);
    inject(DestroyRef).onDestroy(() => { observer.disconnect(); media.removeEventListener('change', changed); });
  }

  protected undo(id: string, pluginId: string) {
    pluginHost.undoNote(id).catch(error => pluginHost.issue(pluginId, errorText(error)));
  }

  protected dismiss(id: string) {
    pluginHost.dismissNote(id);
  }
}
