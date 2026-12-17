import { booleanAttribute, ChangeDetectionStrategy, Component, DestroyRef, inject, input, linkedSignal, model, signal } from '@angular/core';
import type { AwaySettings, EmailPatch, WhatsAppPatch } from '../../../../shared/away';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiCheckboxComponent } from '../../../components/ui/checkbox.component';
import { UiInputDirective } from '../../../components/ui/input.directive';
import { uniqueId } from '../../../components/ui/overlay';
import { errorText, requestJson } from '../../../lib/api';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';

type Channel = 'email' | 'whatsapp';
type Patch = EmailPatch | WhatsAppPatch;
type Status = { testing?: boolean; sent?: boolean; error?: string };
const hidden = '••••••••';

/** Saves when focus leaves the field and the text changed. A secret field starts empty and clears once stored. */
@Component({
  selector: 'div[appAwayTextRow]',
  imports: [UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-row', '[attr.label]': 'null', '[attr.type]': 'null', '[attr.placeholder]': 'null', '[attr.value]': 'null', '[attr.autocomplete]': 'null', '[attr.inputmode]': 'null' },
  template: `<label class="settings-row-label" [for]="id">{{ label() }}</label>
    <input appUiInput [id]="id" [class]="inputClass()" [type]="type()" [attr.autocomplete]="autoComplete() ?? null" [attr.placeholder]="placeholder() || null"
      [attr.spellcheck]="spellCheck() ?? null" [attr.inputmode]="inputMode() ?? null" [attr.min]="min() ?? null" [attr.max]="max() ?? null"
      [value]="draft()" (input)="draft.set($any($event.target).value)" (keydown.enter)="$any($event.target).blur()" (blur)="commit()" />`,
})
export class AwayTextRowComponent {
  readonly label = input.required<string>();
  readonly value = input.required<string>();
  readonly secret = input(false, { transform: booleanAttribute });
  readonly save = input.required<(value: string) => Promise<boolean>>();
  readonly type = input('text');
  readonly autoComplete = input<string>();
  readonly placeholder = input<string>();
  readonly spellCheck = input<boolean>();
  readonly inputMode = input<string>();
  readonly min = input<number>();
  readonly max = input<number>();
  readonly inputClass = input('settings-text');
  protected readonly id = uniqueId('away-field');
  protected readonly draft = linkedSignal(() => this.value());

  protected commit() {
    const draft = this.draft(), secret = this.secret();
    if (draft === this.value() || (secret && !draft)) return;
    this.save()(secret ? draft : draft.trim()).then(saved => { if (saved && secret) this.draft.set(''); }, () => undefined);
  }
}

@Component({
  selector: 'div[appAwayToggleRow]',
  imports: [UiCheckboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-row', '[attr.label]': 'null' },
  // React used <label htmlFor> on Base UI's checkbox; here a click on the label toggles it.
  template: `<label class="settings-row-label" [id]="id + '-label'" (click)="checked.set(!checked())">{{ label() }}</label>
    <app-ui-checkbox [attr.id]="id" [attr.aria-labelledby]="id + '-label'" [(checked)]="checked" />`,
})
export class AwayToggleRowComponent {
  readonly label = input.required<string>();
  readonly checked = model(false);
  protected readonly id = uniqueId('away-toggle');
}

const port = (value: string) => Number.parseInt(value, 10) || 0;

/** Email and WhatsApp check-ins. Each field saves on its own; turning a channel on is refused until its fields are filled. */
@Component({
  selector: 'app-away-groups',
  imports: [UiAlertComponent, UiButtonComponent, UiInputDirective, SettingsGroupComponent, AwayTextRowComponent, AwayToggleRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './away-groups.component.html',
})
export class AwayGroupsComponent {
  private readonly page = inject(SettingsPageService);
  protected readonly saved = signal<AwaySettings | null>(null);
  protected readonly status = signal<Record<Channel, Status>>({ email: {}, whatsapp: {} });
  protected readonly loadError = signal('');
  protected readonly hidden = hidden;

  constructor() {
    const controller = new AbortController();
    requestJson<AwaySettings>('/api/away', { signal: controller.signal }, { timeoutMs: 15000 })
      .then(saved => this.saved.set(saved))
      .catch(failure => { if (!controller.signal.aborted) this.loadError.set(errorText(failure)); });
    inject(DestroyRef).onDestroy(() => controller.abort());
  }

  protected setChannel(channel: Channel, next: Status) {
    this.status.update(current => ({ ...current, [channel]: next }));
  }

  private async save(channel: Channel, patch: Patch) {
    this.setChannel(channel, {});
    try {
      this.saved.set(await this.page.track(requestJson<AwaySettings>(`/api/away/${channel}`, { method: 'PATCH', body: JSON.stringify(patch) }, { timeoutMs: 15000 })));
      return true;
    } catch (failure) {
      this.setChannel(channel, { error: errorText(failure) });
      return false;
    }
  }

  protected async test(channel: Channel) {
    this.setChannel(channel, { testing: true });
    try {
      await requestJson(`/api/away/${channel}/test`, { method: 'POST', body: '{}' }, { timeoutMs: 60000 });
      this.setChannel(channel, { sent: true });
    } catch (failure) { this.setChannel(channel, { error: errorText(failure) }); }
  }

  protected readonly mail = (patch: EmailPatch) => this.save('email', patch);
  protected readonly chat = (patch: WhatsAppPatch) => this.save('whatsapp', patch);
  // Per-field savers, created once so the rows' inputs stay stable.
  protected readonly saveEmail = {
    address: (address: string) => this.mail({ address }),
    user: (user: string) => this.mail({ user }),
    password: (password: string) => this.mail({ password }),
    smtpHost: (smtpHost: string) => this.mail({ smtpHost }),
    smtpPort: (value: string) => this.mail({ smtpPort: port(value) }),
    imapHost: (imapHost: string) => this.mail({ imapHost }),
    imapPort: (value: string) => this.mail({ imapPort: port(value) }),
  };
  protected readonly saveWhatsApp = {
    number: (number: string) => this.chat({ number }),
    phoneNumberId: (phoneNumberId: string) => this.chat({ phoneNumberId }),
    accessToken: (accessToken: string) => this.chat({ accessToken }),
    appSecret: (appSecret: string) => this.chat({ appSecret }),
  };
}
