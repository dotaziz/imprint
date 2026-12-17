import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { LucidePlus } from '@lucide/angular';
import type { LearningProposal } from '../shared/learning';
import { UiButtonComponent } from './components/ui/button.component';
import { UiCardDirective } from './components/ui/card.directive';
import { learningApi, learningError } from './learning-api';

/** A proposed learning outline in the conversation: accept it, discuss changes, or dismiss it. */
@Component({
  selector: 'article[appProposalCard]',
  imports: [UiButtonComponent, LucidePlus],
  hostDirectives: [UiCardDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'proposal-card' },
  template: `@let item = proposal();
    <span class="proposal-status">{{ item.status === 'proposed' ? 'Proposed outline' : item.status === 'accepted' ? 'Accepted' : 'Dismissed' }}, {{ item.lessons.length === 1 ? 'one lesson' : item.lessons.length + ' lessons' }}</span>
    <h3>{{ item.title }}</h3><p>{{ item.description }}</p>
    <div class="proposal-meta"><span>{{ item.topic }}</span><span>Starting level: {{ item.level }}</span></div>
    @if (item.goal) { <p class="proposal-goal">Goal: {{ item.goal }}</p> }
    <ol>@for (lesson of item.lessons; track $index) {
      <li><strong>{{ lesson.title }}</strong><p>{{ lesson.summary }}</p>@if (lesson.objectives.length) { <small>{{ lesson.objectives.join(' · ') }}</small> }</li>
    }</ol>
    @if (item.status === 'proposed') {
      <div class="proposal-actions">
        <button appUiButton variant="primary" [loading]="busy()" [disabled]="busy()" (click)="decide('accept')"><svg lucidePlus [size]="15" />{{ busy() ? 'Saving…'
          : item.kind === 'expand' ? 'Apply this outline' : item.lessons.length === 1 ? 'Create lesson' : 'Create curriculum' }}</button>
        <button appUiButton variant="ghost" [disabled]="busy()" (click)="discuss()('Let’s revise the outline “' + item.title + '”: ')">Discuss changes</button>
        <button appUiButton variant="ghost" [disabled]="busy()" (click)="decide('dismiss')">Dismiss</button>
      </div>
    }
    @if (error()) { <p class="inline-error" role="alert">{{ error() }}</p> }`,
})
export class ProposalCardComponent {
  readonly proposal = input.required<LearningProposal>();
  readonly refresh = input.required<() => Promise<void>>();
  readonly discuss = input.required<(text: string) => void>();
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected async decide(action: 'accept' | 'dismiss') {
    if (this.busy()) return;
    this.busy.set(true); this.error.set('');
    const proposal = this.proposal();
    try {
      await learningApi('/proposals/' + encodeURIComponent(proposal.id) + '/' + action, { revision: proposal.revision });
      await this.refresh()();
    } catch (failure) { this.error.set(learningError(failure)); }
    finally { this.busy.set(false); }
  }
}
