import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LucideCheck, LucideX } from '@lucide/angular';
import type { PromptWithConnection } from './connections-api';

/** PromptReceipt: a decided prompt, collapsed to one line in the conversation. `<div appPromptReceipt [prompt]>`. */
@Component({
  selector: 'div[appPromptReceipt]',
  imports: [LucideCheck, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'prompt-receipt', '[attr.data-status]': 'confirmed() ? "confirmed" : "dismissed"' },
  template: `@if (confirmed()) { <svg lucideCheck [size]="14" aria-hidden="true" /> } @else { <svg lucideX [size]="14" aria-hidden="true" /> }
    <span class="prompt-receipt-text">{{ prompt().question }}</span>
    @if (confirmed() && prompt().connection.note) { <span class="prompt-receipt-note">{{ prompt().connection.note }}</span> }`,
})
export class PromptReceiptComponent {
  readonly prompt = input.required<PromptWithConnection>();
  protected readonly confirmed = computed(() => this.prompt().connection.status === 'confirmed');
}
