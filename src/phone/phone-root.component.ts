import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { LucideCamera, LucideCheck, LucideVideo } from '@lucide/angular';
import { readPhoto } from '../components/photos/chat-photos';
import { UiAlertComponent } from '../components/ui/alert.component';
import { UiButtonComponent } from '../components/ui/button.component';
import { UiImprintLoaderComponent } from '../components/ui/imprint-mark.component';
import { UiInputDirective } from '../components/ui/input.directive';
import { errorText, requestJson } from '../lib/api';

type State = { paired: boolean; waiting: boolean };
const POLL_MS = 3000;
const SENT_MS = 4000;

function phoneName() {
  const agent = navigator.userAgent;
  return /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android phone' : 'Phone';
}

async function pairFromLink() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('pair');
  if (!token) return;
  window.history.replaceState(null, '', window.location.pathname);
  await requestJson('/api/pair', { method: 'POST', body: JSON.stringify({ token, name: phoneName() }) });
}

/** The phone page: pair from a link, then send a photo or video when the computer is waiting for one. */
@Component({
  selector: 'app-phone-root',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, UiInputDirective, LucideCamera, LucideCheck, LucideVideo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<main class="phone">
    <app-ui-imprint-mark [size]="36" label="Imprint" />
    @if (!state()) { <app-ui-imprint-loader [size]="48" label="Connecting" /> }
    @else if (!state()!.paired) { <p class="phone-status">Pair this phone from Settings on your computer.</p> }
    @else if (sent()) { <p class="phone-status phone-sent" role="status"><svg lucideCheck [size]="20" aria-hidden="true" />Sent</p> }
    @else if (state()!.waiting || sending()) {
      <div class="phone-actions">
        <button appUiButton size="lg" class="phone-action" [loading]="sending() === 'photo'" [disabled]="!!sending()" (click)="photo.click()"><svg lucideCamera [size]="22" />Photo</button>
        <button appUiButton size="lg" variant="outline" class="phone-action" [loading]="sending() === 'video'" [disabled]="!!sending()" (click)="video.click()"><svg lucideVideo [size]="22" />Video</button>
      </div>
    } @else { <p class="phone-status">Nothing waiting</p> }
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    <input #photo appUiInput type="file" accept="image/*" capture="environment" hidden aria-label="Take a photo" (change)="pick('photo', photo)" />
    <input #video appUiInput type="file" accept="video/*" capture="environment" hidden aria-label="Record a video" (change)="pick('video', video)" />
  </main>`,
})
export class PhoneRootComponent {
  protected readonly state = signal<State | null>(null);
  protected readonly sending = signal<'photo' | 'video' | null>(null);
  protected readonly sent = signal(false);
  protected readonly error = signal('');

  constructor() {
    let live = true, timer = 0;
    const poll = async () => {
      try { const next = await requestJson<State>('/api/state'); if (live) this.state.set(next); }
      catch { /* Keep the last state; the computer may be asleep. */ }
      if (live) timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    pairFromLink().catch(failure => { if (live) this.error.set(errorText(failure)); }).finally(() => void poll());
    inject(DestroyRef).onDestroy(() => { live = false; window.clearTimeout(timer); });

    effect(onCleanup => {
      if (!this.sent()) return;
      const sentTimer = window.setTimeout(() => this.sent.set(false), SENT_MS);
      onCleanup(() => window.clearTimeout(sentTimer));
    });
  }

  protected pick(kind: 'photo' | 'video', input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.send(kind, file);
  }

  private async send(kind: 'photo' | 'video', file: File) {
    this.sending.set(kind); this.error.set(''); this.sent.set(false);
    try {
      if (kind === 'photo') await requestJson('/api/photos', { method: 'POST', body: JSON.stringify({ images: [await readPhoto(file)] }) });
      else await requestJson('/api/video', { method: 'POST', body: file, headers: { 'Content-Type': file.type.startsWith('video/') ? file.type : 'video/mp4' } });
      this.sent.set(true);
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.sending.set(null); }
  }
}
