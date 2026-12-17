import { booleanAttribute, ChangeDetectionStrategy, Component, computed, effect, ElementRef, input, output, signal, untracked, viewChild } from '@angular/core';
import { PROTOCOL_VERSION } from 'imprint-plugin';
import { parseFrameMessage, type HostMessage } from 'imprint-plugin/protocol';
import { blockResultSchema } from '../../../shared/blocks';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { pluginHostState, themeTokens } from '../plugins/host';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';

const DEADLINE_MS = 5000;

/**
 * A page the agent wrote, run in the plugin sandbox (opaque origin, no network, its script in a worker that can only draw
 * through a fixed set of tags). It can do one thing: submit a small JSON result, which is all Imprint reads back.
 */
@Component({
  selector: 'app-sandbox-block',
  imports: [UiAlertComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (failed()) { <div appUiAlert variant="destructive">{{ failed() }}</div> }
    <iframe #frame title="Interactive question" class="sandbox-block-frame" [style.height.px]="height()" sandbox="allow-scripts" referrerpolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'"
      [hidden]="!!failed()" [attr.inert]="locked() ? '' : null"></iframe>`,
})
export class SandboxBlockComponent {
  readonly spec = input.required<BlockSpecOf<'sandbox'>>();
  readonly result = input<BlockResultOf<'sandbox'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'sandbox'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'sandbox'>>();

  private readonly frame = viewChild.required<ElementRef<HTMLIFrameElement>>('frame');
  private readonly specHeight = computed(() => this.spec().height);
  private readonly grown = signal<number | null>(null);
  protected readonly height = computed(() => this.grown() ?? this.specHeight());
  protected readonly failed = signal('');
  private port: MessagePort | null = null;

  constructor() {
    effect(onCleanup => {
      const iframe = this.frame().nativeElement;
      const itemId = this.itemId();
      const minHeight = this.specHeight();
      untracked(() => {
        this.grown.set(null);
        const channel = new MessageChannel();
        let ready = false, disposed = false;
        const send = (message: HostMessage) => { if (!disposed) channel.port1.postMessage(message); };
        const fail = (reason: string) => { if (!disposed) this.failed.set(reason); };
        const deadline = window.setTimeout(() => { if (!ready) fail('This block did not start.'); }, DEADLINE_MS);
        channel.port1.onmessage = event => {
          const message = parseFrameMessage(event.data);
          if (!message) return fail('This block stopped.');
          if (message.type === 'ready') { ready = true; window.clearTimeout(deadline); }
          else if (message.type === 'size') this.grown.set(Math.max(minHeight, Math.min(1200, message.height)));
          else if (message.type === 'crash') fail('This block stopped.');
          else if (message.type === 'call') {
            if (message.method === 'data.save') {
              const parsed = blockResultSchema.safeParse({ kind: 'sandbox', value: (message.params as { value?: unknown } | null)?.value ?? null });
              if (parsed.success && !this.locked() && parsed.data.kind === 'sandbox') this.resultChange.emit(parsed.data);
              send({ v: PROTOCOL_VERSION, type: 'result', id: message.id, ok: true, value: null });
            } else if (message.method === 'data.load') send({ v: PROTOCOL_VERSION, type: 'result', id: message.id, ok: true, value: this.value() });
            else send({ v: PROTOCOL_VERSION, type: 'result', id: message.id, ok: false, error: 'Not available here.' });
          }
        };
        const connect = () => {
          iframe.contentWindow?.postMessage('imprint:connect', '*', [channel.port2]);
          this.port = channel.port1;
          const state = this.value();
          send({ v: PROTOCOL_VERSION, type: 'init', mode: 'block', granted: [], theme: themeTokens(), target: 'sandbox', source: state === null ? '' : JSON.stringify(state) });
        };
        iframe.addEventListener('load', connect, { once: true });
        iframe.src = `/api/blocks/sandbox/${encodeURIComponent(itemId)}`;
        onCleanup(() => {
          disposed = true;
          window.clearTimeout(deadline);
          iframe.removeEventListener('load', connect);
          channel.port1.close();
          this.port = null;
        });
      });
    });
    effect(() => {
      if (pluginHostState().theme) untracked(() => this.port?.postMessage({ v: PROTOCOL_VERSION, type: 'theme', theme: themeTokens() } satisfies HostMessage));
    });
  }

  private value() { return untracked(this.result)?.value ?? null; }
}
