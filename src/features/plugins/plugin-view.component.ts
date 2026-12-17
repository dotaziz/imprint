import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LucideArrowRight } from '@lucide/angular';
import { AppLinkComponent } from '../../components/app-link.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { pluginHostState } from './host';
import { PluginFrameComponent } from './plugin-frame.component';

/** A plugin's tab (slot `view:plugin`); the frame recreates it per plugin and view. */
@Component({
  selector: 'section[appPluginView]',
  imports: [AppLinkComponent, PageHeaderComponent, PluginFrameComponent, LucideArrowRight],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'page plugin-page' },
  template: `<header appPageHeader [title]="problem() ?? view()?.title ?? plugin()?.name ?? ''"></header>
    @if (problem()) {
      <div class="plugin-problem">
        @if (session()?.failed; as failed) { <p class="settings-status">{{ failed }}</p> }
        <a appLink="/settings" variant="outline">Settings <svg lucideArrowRight [size]="16" /></a>
      </div>
    } @else if (plugin(); as plugin) {
      @for (key of [pluginId() + ':' + viewId()]; track key) {
        <iframe appPluginFrame class="plugin-view-frame" [plugin]="plugin" mode="view" [target]="viewId()" [title]="view()?.title ?? plugin.name"></iframe>
      }
    }`,
})
export class PluginViewComponent {
  readonly pluginId = input.required<string>();
  readonly viewId = input.required<string>();
  private readonly host = pluginHostState;
  protected readonly plugin = computed(() => this.host().plugins?.find(item => item.id === this.pluginId()));
  protected readonly session = computed(() => this.host().sessions[this.pluginId()]);
  protected readonly view = computed(() => this.session()?.registrations?.views.find(item => item.id === this.viewId()));
  protected readonly problem = computed(() => {
    const plugin = this.plugin(), session = this.session();
    return !this.host().plugins ? null : !plugin ? 'Plugin not found' : !plugin.enabled || !plugin.granted.includes('views') ? `${plugin.name} is off`
      : session?.failed ? `${plugin.name} stopped` : null;
  });
}
