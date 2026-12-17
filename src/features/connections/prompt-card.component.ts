import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { LucideCheck, LucideLink2 } from '@lucide/angular';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { ConnectionPromptsStore } from './connection-prompts.store';
import { connectionsApi, type PromptWithConnection } from './connections-api';
import { RelateDialogComponent } from './relate-dialog.component';

/** PromptCard: `<article appPromptCard [prompt]>`. React's `prompts` prop is the injected ConnectionPromptsStore. */
@Component({
  selector: 'article[appPromptCard]',
  imports: [UiAlertComponent, UiButtonComponent, RelateDialogComponent, LucideCheck, LucideLink2],
  hostDirectives: [UiCardDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'prompt-card', '[attr.aria-label]': 'prompt().question' },
  template: `<p class="prompt-question"><svg lucideLink2 [size]="15" aria-hidden="true" />{{ prompt().question }}</p>
    @if (revealed() && prompt().connection.suggestion) { <p class="prompt-suggestion">{{ prompt().connection.suggestion }}</p> }
    <div class="prompt-actions">
      <button appUiButton variant="ghost" size="sm" [loading]="busy() === 'dismiss'" [disabled]="!!busy()" (click)="dismiss()">Dismiss</button>
      @if (revealed()) {
        <button appUiButton variant="outline" size="sm" [loading]="busy() === 'accept'" [disabled]="!!busy()" (click)="accept()"><svg lucideCheck [size]="14" />Accept</button>
      } @else {
        @if (prompt().connection.source === 'suggested') {
          <button appUiButton variant="ghost" size="sm" [loading]="busy() === 'reveal'" [disabled]="!!busy()" (click)="reveal()">I can't see it</button>
        }
        <button appUiButton variant="outline" size="sm" [disabled]="!!busy()" (click)="answering.set(true)">Answer</button>
      }
    </div>
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    <app-relate-dialog [prompt]="answering() ? prompt() : null" (openChange)="answering.set($event)" (answered)="answered()" />`,
})
export class PromptCardComponent {
  readonly prompt = input.required<PromptWithConnection>();

  private readonly prompts = inject(ConnectionPromptsStore);
  protected readonly busy = signal('');
  protected readonly error = signal('');
  protected readonly answering = signal(false);
  protected readonly revealed = () => this.prompt().status === 'revealed';

  private async run(name: string, action: () => Promise<unknown>) {
    if (this.busy()) return;
    this.busy.set(name); this.error.set('');
    try { await action(); await this.prompts.reload(this.prompt().id); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(''); }
  }

  protected dismiss() { void this.run('dismiss', () => connectionsApi.dismiss(this.prompt().connection.id)); }
  protected accept() { void this.run('accept', () => connectionsApi.accept(this.prompt().connection.id)); }
  protected reveal() { void this.run('reveal', async () => this.prompts.put(await connectionsApi.reveal(this.prompt().id))); }
  protected answered() { this.prompts.reload(this.prompt().id).catch(failure => this.error.set(errorText(failure))); }
}
