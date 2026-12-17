import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, untracked } from '@angular/core';
import { PROTOCOL_VERSION } from 'imprint-plugin';
import { parseFrameMessage, type FrameMode, type HostMessage } from 'imprint-plugin/protocol';
import type { PluginInfo } from '../../../shared/plugins';
import { errorText } from '../../lib/api';
import { handleCall, pluginHost, pluginHostState, registerMain, themeTokens } from './host';

const DEADLINE_MS = 5000;
const MAX_HEIGHT = 1200;

/**
 * One sandboxed plugin frame: an opaque origin with no network (see imprint-plugin/frame), reached only through a MessageChannel.
 * Every message is schema-checked; a malformed message, a crash or a missed 5 s deadline stops the plugin for the session.
 * `<iframe appPluginFrame [plugin]="p" mode="block" class="plugin-block-frame">`: the host is the iframe.
 */
@Component({
  selector: 'iframe[appPluginFrame]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    sandbox: 'allow-scripts',
    referrerpolicy: 'no-referrer',
    allow: "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'",
    '[attr.title]': 'title()',
    '[style.height.px]': 'mode() === "block" ? height() : null',
    '[hidden]': 'mode() === "main"',
  },
  template: '',
})
export class PluginFrameComponent {
  readonly plugin = input.required<PluginInfo>();
  readonly mode = input.required<FrameMode>();
  readonly target = input<string>();
  readonly source = input<string>();
  readonly title = input.required<string>();

  protected readonly height = signal(0);
  private readonly theme = computed(() => pluginHostState().theme);
  private readonly iframe = inject<ElementRef<HTMLIFrameElement>>(ElementRef).nativeElement;
  private port: MessagePort | null = null;
  private ready = false;
  // React re-ran the connection only when these changed, not on every new plugin object.
  private readonly connection = computed(() => ({ id: this.plugin().id, mode: this.mode(), target: this.target(), granted: this.plugin().granted.join(' ') }),
    { equal: (a, b) => a.id === b.id && a.mode === b.mode && a.target === b.target && a.granted === b.granted });

  constructor() {
    effect(onCleanup => {
      const { mode, target } = this.connection();
      untracked(() => onCleanup(this.connect(this.plugin(), mode, target)));
    });
    effect(() => {
      const source = this.source();
      if (this.ready && source !== undefined) this.port?.postMessage({ v: PROTOCOL_VERSION, type: 'source', source } satisfies HostMessage);
    });
    effect(() => {
      if (this.theme()) this.port?.postMessage({ v: PROTOCOL_VERSION, type: 'theme', theme: themeTokens() } satisfies HostMessage);
    });
  }

  private connect(plugin: PluginInfo, mode: FrameMode, target: string | undefined) {
    const iframe = this.iframe;
    const channel = new MessageChannel();
    const deadlines = new Map<number, number>();
    let inFlight = 0, nextInvoke = 1, disposed = false;
    const send = (message: HostMessage) => { if (!disposed) channel.port1.postMessage(message); };
    const fail = (reason: string) => { if (!disposed) pluginHost.fail(plugin.id, reason); };
    // A call still out to Imprint (an ask can take a while) holds the deadline open.
    const watch = window.setInterval(() => {
      const now = Date.now();
      for (const [id, at] of deadlines) {
        if (inFlight > 0) deadlines.set(id, now + DEADLINE_MS);
        else if (now > at) fail(id === 0 ? 'Did not start within 5 seconds.' : 'A command did not finish within 5 seconds.');
      }
    }, 250);

    channel.port1.onmessage = async event => {
      const message = parseFrameMessage(event.data);
      if (!message) return fail('Sent a message Imprint does not accept.');
      if (message.type === 'ready') {
        if (this.ready) return;
        this.ready = true;
        deadlines.delete(0);
        if (mode === 'main') pluginHost.ready(plugin.id, message.registrations);
      } else if (message.type === 'size') this.height.set(Math.min(MAX_HEIGHT, message.height));
      else if (message.type === 'crash') fail(message.message || 'Stopped with an error.');
      else if (message.type === 'done') {
        if (!deadlines.delete(message.id)) return;
        if (!message.ok) fail(message.error || 'A command failed.');
      } else if (message.type === 'call') {
        inFlight++;
        try { send({ v: PROTOCOL_VERSION, type: 'result', id: message.id, ok: true, value: await handleCall(plugin, message.method, message.params) }); }
        catch (error) { send({ v: PROTOCOL_VERSION, type: 'result', id: message.id, ok: false, error: errorText(error) }); }
        finally { inFlight--; }
      }
    };
    const connect = () => {
      iframe.contentWindow?.postMessage('imprint:connect', '*', [channel.port2]);
      this.port = channel.port1;
      deadlines.set(0, Date.now() + DEADLINE_MS);
      const source = untracked(this.source);
      send({ v: PROTOCOL_VERSION, type: 'init', mode, granted: plugin.granted, theme: themeTokens(), ...(target ? { target } : {}), ...(source !== undefined ? { source } : {}) });
    };
    iframe.addEventListener('load', connect, { once: true });
    iframe.src = `/api/plugins/${encodeURIComponent(plugin.id)}/frame`;
    if (mode === 'main') registerMain(plugin.id, command => {
      const id = nextInvoke++;
      deadlines.set(id, Date.now() + DEADLINE_MS);
      send({ v: PROTOCOL_VERSION, type: 'invoke', id, command });
    });
    return () => {
      disposed = true;
      this.ready = false;
      this.port = null;
      window.clearInterval(watch);
      iframe.removeEventListener('load', connect);
      channel.port1.close();
      if (mode === 'main') registerMain(plugin.id, null);
    };
  }
}
