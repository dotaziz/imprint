import { ChangeDetectionStrategy, Component, viewChild, type TemplateRef } from '@angular/core';
import type { Command } from '../../components/ui/command-palette.component';
import type { TextPart } from './palette-search';

/** Highlighted text per palette command, read by the template below (the palette passes the command as `$implicit`). */
export const commandParts = new WeakMap<Command, TextPart[]>();

/**
 * Holds the `<mark>` template the palette renders as a search result's `content`. The search store creates this once,
 * detached, because a root service cannot declare templates.
 */
@Component({
  selector: 'app-search-highlight-template',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ng-template #marked let-command>@for (part of parts(command); track $index) {@if (part.marked) {<mark>{{ part.text }}</mark>} @else {{{ part.text }}}}</ng-template>`,
})
export class SearchHighlightTemplateComponent {
  readonly marked = viewChild.required<TemplateRef<{ $implicit: Command }>>('marked');
  protected parts(command: Command): TextPart[] {
    return commandParts.get(command) ?? [{ text: command.label, marked: false }];
  }
}
