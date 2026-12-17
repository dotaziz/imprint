import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { pluginBlockOwner } from './host';
import { PluginFrameComponent } from './plugin-frame.component';

/**
 * A fenced block a running plugin draws; anything else, or a stopped plugin, falls back to the plain code block.
 * Mounted by the markdown pipeline (feature slot `markdown:plugin`) with `type` and `source`.
 */
@Component({
  selector: 'app-plugin-block',
  imports: [PluginFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (owner(); as owner) {
      <iframe appPluginFrame class="plugin-block-frame" [plugin]="owner" mode="block" [target]="type()" [source]="source()" [title]="owner.name + ': ' + type()"></iframe>
    } @else {
      <pre><code [class]="type() ? 'language-' + type() : ''">{{ source() }}</code></pre>
    }`,
})
export class PluginBlockComponent {
  readonly type = input<string>();
  readonly source = input('');
  protected readonly owner = computed(() => pluginBlockOwner(this.type()));
}
