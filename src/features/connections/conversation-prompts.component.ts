import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ConnectionPromptsStore, promptOpen } from './connection-prompts.store';
import { PromptCardComponent } from './prompt-card.component';
import { PromptReceiptComponent } from './prompt-receipt.component';

/** Slot `conversation:prompts` (App.tsx's renderPrompts): the message's prompts not pinned in Waiting, open as cards, decided as receipts. */
@Component({
  selector: 'app-conversation-prompts',
  imports: [PromptCardComponent, PromptReceiptComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@for (prompt of shown(); track prompt.id) {
    @if (open(prompt)) { <article appPromptCard [prompt]="prompt"></article> } @else { <div appPromptReceipt [prompt]="prompt"></div> }
  }`,
})
export class ConversationPromptsComponent {
  readonly ids = input.required<string[]>();
  private readonly prompts = inject(ConnectionPromptsStore);
  protected readonly shown = computed(() => this.prompts.shown(this.ids()) ?? []);
  protected readonly open = promptOpen;
}
