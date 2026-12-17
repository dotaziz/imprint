import { computed, Injectable } from '@angular/core';
import { LucidePuzzle } from '@lucide/angular';
import type { Command } from '../../components/ui/command-palette.component';
import type { ShellPlugins } from '../../app/shell-ports';
import { invokeCommand, isRunning, openView, pluginBlockOwner, pluginHostState } from './host';

/** What the frame reads from the plugin host (SHELL_PLUGINS): view titles for tabs, palette commands (was usePluginCommands), and block ownership. */
@Injectable({ providedIn: 'root' })
export class PluginsStore implements ShellPlugins {
  readonly state = pluginHostState;

  /** Palette entries: each running plugin's commands, and one entry per view it added. */
  readonly commands = computed<readonly Command[]>(() => {
    const host = pluginHostState();
    return (host.plugins ?? []).filter(plugin => isRunning(plugin, host.sessions)).flatMap(plugin => {
      const registered = host.sessions[plugin.id]?.registrations;
      if (!registered) return [];
      return [
        ...(plugin.granted.includes('views') ? registered.views : []).map(view => ({ id: `plugin-${plugin.id}-view-${view.id}`, group: plugin.name, label: view.title,
          icon: LucidePuzzle, onSelect: () => openView(plugin.id, view.id) })),
        ...(plugin.granted.includes('commands') ? registered.commands : []).map(command => ({ id: `plugin-${plugin.id}-${command.id}`, group: plugin.name, label: command.name,
          icon: LucidePuzzle, onSelect: () => invokeCommand(plugin.id, command.id) })),
      ];
    });
  });

  viewTitle(pluginId: string, viewId: string) {
    return pluginHostState().sessions[pluginId]?.registrations?.views.find(item => item.id === viewId)?.title;
  }

  ownsLanguage(language: string) {
    return !!pluginBlockOwner(language);
  }
}
