import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LucideArrowRight, LucideCheck, LucideFileText, LucideUndo2, LucideX } from '@lucide/angular';
import type { OrganizeProposal } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { workspacePath } from '../../app/routes';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiInputDirective } from '../../components/ui/input.directive';
import { OrganizeStore, type OrganizeTarget } from './organize.store';
import { PlacePickerComponent } from './place-picker.component';
import { WaitingStore } from './waiting.store';

/** useDecision: one action at a time, with its error. */
class Decision {
  readonly busy = signal('');
  readonly error = signal('');
  async run(name: string, action: () => Promise<unknown>) {
    if (this.busy()) return;
    this.busy.set(name); this.error.set('');
    try { await action(); } catch (failure) { this.error.set(errorText(failure)); } finally { this.busy.set(''); }
  }
}

const linkWords = new Set(['fits', 'fit', 'in', 'into', 'and', 'the', 'a', 'to', 'belongs', 'goes']);
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function echoesPreview(reason: string, targets: OrganizeTarget[]) {
  const shown = new Set(targets.flatMap(target => [target.areaTitle, target.workspaceTitle, ...target.documents.map(document => document.title)]).flatMap(words));
  return words(reason).every(word => linkWords.has(word) || shown.has(word));
}

/** An organise proposal waiting for a decision: where things would go, then Dismiss, Change or Accept. */
@Component({
  selector: 'article[appOrganizeCard]',
  imports: [UiAlertComponent, UiCourseDotDirective, UiButtonComponent, UiInputDirective, PlacePickerComponent, LucideCheck, LucideFileText],
  hostDirectives: [UiCardDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'organize-card', '[attr.aria-label]': 'proposal().reason' },
  template: `@if (!echoes()) { <p class="organize-reason"><svg lucideFileText [size]="15" aria-hidden="true" />{{ proposal().reason }}</p> }
    <div class="organize-preview">
      @for (target of targets(); track target.workspaceId) {
        <div class="organize-area" [attr.data-tint]="target.tint" [attr.data-proposed]="target.areaCreated || null">
          <span class="organize-area-title"><span appUiCourseDot [tint]="target.tint"></span>{{ target.areaTitle }}</span>
          <div class="organize-workspace" [attr.data-proposed]="target.created || null">
            @if (target.created && !decision.busy()) {
              <input appUiInput aria-label="Workspace name" class="organize-name" maxlength="160" [value]="names()[target.workspaceId] ?? target.workspaceTitle"
                (input)="setName(target.workspaceId, $any($event.target).value)" />
            } @else {
              <span class="organize-workspace-title">{{ target.workspaceTitle }}</span>
            }
            @for (document of target.documents; track document.id) {
              <span class="organize-resource" data-proposed><svg lucideFileText [size]="12" aria-hidden="true" />{{ document.title }}</span>
            }
          </div>
        </div>
      }
    </div>
    <div class="organize-actions">
      <button appUiButton variant="ghost" size="sm" [loading]="decision.busy() === 'dismiss'" [disabled]="!!decision.busy()" (click)="dismiss()">Dismiss</button>
      <button appUiButton variant="ghost" size="sm" [disabled]="!!decision.busy()" (click)="changing.set(true)">Change</button>
      <button appUiButton variant="outline" size="sm" [loading]="decision.busy() === 'accept'" [disabled]="!!decision.busy()" (click)="accept()"><svg lucideCheck [size]="14" />Accept</button>
    </div>
    @if (decision.error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="decision.error.set('')">{{ decision.error() }}</div> }
    <app-place-picker [(open)]="changing" [currentWorkspaceId]="current()" [pick]="change" />`,
})
export class OrganizeCardComponent {
  readonly proposal = input.required<OrganizeProposal>();
  private readonly organize = inject(OrganizeStore);
  protected readonly decision = new Decision();
  protected readonly names = signal<Record<string, string>>({});
  protected readonly changing = signal(false);
  protected readonly targets = computed(() => this.organize.targets(this.proposal()));
  protected readonly current = computed(() => { const targets = this.targets(); return targets.length === 1 && !targets[0].created ? targets[0].workspaceId : undefined; });
  protected readonly echoes = computed(() => echoesPreview(this.proposal().reason, this.targets()));
  protected readonly change = (choice: Parameters<OrganizeStore['change']>[1]) => this.organize.change(this.proposal(), choice);

  protected setName(workspaceId: string, name: string) { this.names.update(value => ({ ...value, [workspaceId]: name })); }
  protected dismiss() { void this.decision.run('dismiss', () => this.organize.dismiss(this.proposal().id)); }
  protected accept() { void this.decision.run('accept', () => this.organize.accept(this.proposal(), this.names())); }
}

/** A decided proposal, collapsed to one line in the conversation. */
@Component({
  selector: 'div[appOrganizeReceipt]',
  imports: [AppLinkComponent, UiButtonComponent, UiCourseDotDirective, LucideArrowRight, LucideCheck, LucideUndo2, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'organize-receipt', '[attr.data-status]': 'proposal().status', '[attr.data-tint]': 'accepted() ? (target()?.tint ?? null) : null' },
  template: `@if (accepted()) { <svg lucideCheck [size]="14" aria-hidden="true" /> }
    @else if (proposal().status === 'undone') { <svg lucideUndo2 [size]="14" aria-hidden="true" /> }
    @else { <svg lucideX [size]="14" aria-hidden="true" /> }
    <span class="organize-receipt-text">{{ accepted() && moved() ? moved() : proposal().reason }}</span>
    @if (accepted() && target(); as target) {
      <a [appLink]="placePath(target.workspaceId)" variant="ghost" size="sm" class="organize-receipt-place">
        <span appUiCourseDot [tint]="target.tint"></span>{{ target.areaTitle }}<svg lucideArrowRight [size]="12" aria-hidden="true" />{{ target.workspaceTitle }}
      </a>
    }
    @if (accepted()) { <button appUiButton variant="ghost" size="sm" [loading]="!!decision.busy()" (click)="undo()">Undo</button> }
    @if (decision.error()) { <span class="organize-receipt-error" role="alert">{{ decision.error() }}</span> }`,
})
export class OrganizeReceiptComponent {
  readonly proposal = input.required<OrganizeProposal>();
  private readonly organize = inject(OrganizeStore);
  protected readonly decision = new Decision();
  private readonly targets = computed(() => this.organize.targets(this.proposal()));
  protected readonly target = computed(() => this.targets()[0]);
  protected readonly accepted = computed(() => this.proposal().status === 'accepted');
  protected readonly moved = computed(() => this.targets().flatMap(item => item.documents.map(document => document.title)).join(', '));
  protected readonly placePath = workspacePath;
  protected undo() { void this.decision.run('undo', () => this.organize.undo(this.proposal().id)); }
}

/** The `conversation:organize` slot (React's renderOrganize): a card for each open proposal, a receipt for each decided one, minus those pinned in Waiting. */
@Component({
  selector: 'app-conversation-organize',
  imports: [OrganizeCardComponent, OrganizeReceiptComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@for (proposal of shown(); track proposal.id) {
      @if (proposal.status === 'proposed') { <article appOrganizeCard [proposal]="proposal"></article> }
      @else { <div appOrganizeReceipt [proposal]="proposal"></div> }
    }`,
})
export class ConversationOrganizeComponent {
  readonly ids = input.required<string[]>();
  private readonly waiting = inject(WaitingStore);
  protected readonly shown = computed(() => this.waiting.shownProposals(this.ids()) ?? []);
}
