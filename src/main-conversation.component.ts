import {
  afterRenderEffect, ChangeDetectionStrategy, Component, computed, effect, ElementRef, forwardRef, inject, input, linkedSignal, output, untracked, viewChild,
  type TemplateRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideArrowRight, LucideCheck, LucideFileText, LucidePaperclip, LucidePlay, LucideRefreshCw, LucideReply, LucideSend, LucideX } from '@lucide/angular';
import type { ChatPassage, LearningView, MainChatRequest, MainMessage } from '../shared/learning';
import { conversationRange, shownAt } from './features/home/conversations';
import { tagPracticePath } from './app/routes';
import { FeatureSlotComponent } from './app/feature-slot.component';
import { NavigationService } from './app/navigation.service';
import { COMPOSER_CAPTURE, SHELL_CONVERSATION_CARDS, type CardState } from './app/shell-ports';
import { AppLinkComponent } from './components/app-link.component';
import { ChatComposerComponent, ChatMessageComponent, ChatWaitingComponent } from './components/chat.component';
import { PLOT_ASK, plotAsk } from './components/plot/plot-ask';
import { PhotoSetComponent, PhotoViewerComponent } from './components/study/photos.component';
import { UiButtonComponent } from './components/ui/button.component';
import { UiImprintLoaderComponent } from './components/ui/imprint-mark.component';
import { UI_MENU } from './components/ui/menu.component';
import { LearningStore, type PendingMainMessage } from './learning.store';
import { MarkdownComponent } from './markdown.component';
import { OnboardingConversationComponent } from './personalization.component';
import { ProposalCardComponent } from './proposal-card.component';
import { appStorage } from './storage';

const toolLabels: Record<string, string> = { search_history: 'Learning history', fetch_history: 'Past conversation', inspect_learning: 'Learning path and progress', read_memory: 'Learner notes', update_memory: 'Updated learner notes', propose_learning: 'Learning outline', search_materials: 'Your books', search_attachments: 'Supplied materials', fetch_material: 'Source material', read_public_link: 'Web source', fetch_saved_work: 'Selected saved work', workspace_list: 'Learning notes', workspace_read: 'Saved learning notes', workspace_search: 'Relevant learning notes', workspace_write: 'Saved learning notes', workspace_edit: 'Updated learning notes', workspace_move: 'Organized learning notes', workspace_delete: 'Removed an outdated note', complete_onboarding: 'Saved your tutor setup' };
const toolActivity: Record<string, string> = { workspace_write: 'Saving learning notes', workspace_edit: 'Updating learning notes', workspace_move: 'Organizing learning notes', workspace_delete: 'Removing an outdated note', complete_onboarding: 'Saving your tutor setup' };

/** The steps a reply took (tool calls), with the one running now. */
@Component({
  selector: 'app-tool-activity',
  imports: [UiImprintLoaderComponent, LucideCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (steps().length) {
    <div class="tool-activity">
      @if (running() && active(); as current) {
        <span class="active-tool" role="status"><app-ui-imprint-loader [size]="24" />{{ activityLabel(current.name) }}…</span>
      }
      <details><summary>Imprint’s steps · {{ steps().length }}</summary><ul>
        @for (event of steps().slice(-8); track event.id) {
          <li>@if (finished().has(event.callId)) { <svg lucideCheck [size]="11" /> } @else { <span class="tool-pending-dot"></span> }{{ label(event.name) }}</li>
        }
      </ul></details>
    </div>
  }`,
})
export class ToolActivityComponent {
  readonly data = input.required<LearningView>();
  readonly runId = input<string>();
  readonly running = input(false);
  protected readonly steps = computed(() => (this.data().events || []).filter(event => event.runId === this.runId() && event.type === 'tool_call'));
  protected readonly finished = computed(() => new Set((this.data().events || [])
    .filter(event => event.runId === this.runId() && event.type === 'tool_result').map(event => event.callId)));
  protected readonly active = computed(() => this.steps().find(event => !this.finished().has(event.callId)));
  protected label(name?: string) { return toolLabels[name || ''] || 'Working on your question'; }
  protected activityLabel(name?: string) { return toolActivity[name || ''] || 'Consulting ' + (toolLabels[name || '']?.toLowerCase() || 'your question'); }
}

function dayKey(value: string) { return new Date(value).toDateString(); }
function dayLabel(value: string) {
  const day = new Date(value), today = new Date(), yesterday = new Date(Date.now() - 864e5);
  if (day.toDateString() === today.toDateString()) return 'Today';
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return day.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}

const isGreeting = (message: MainMessage) =>
  message.role === 'assistant' && !message.runId && !message.proactive && !message.workspaceId && !message.organizeProposalIds?.length && !message.connectionPromptIds?.length && !message.checkInId && !message.awayReplyId && !message.reviewSessionId && !message.watched;

const samePassage = (a: ChatPassage, b?: ChatPassage) => !!b && a.documentId === b.documentId && a.page === b.page && a.text === b.text;

function readAttached(key: string): string[] {
  try {
    const value: unknown = JSON.parse(appStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

/** How one message row renders: a day divider before it, then nothing, a receipt, organise/prompt cards, or the message. */
type Row = {
  message: MainMessage; day: string | null;
  kind: 'hidden' | 'receipt' | 'cards' | 'message';
  cards?: { slot: 'conversation:organize' | 'conversation:prompts'; ids: string[] };
  passage?: ChatPassage;
};

/**
 * MainConversation: Home's conversation or a workspace's margin conversation, over LearningStore. The frame's extras are
 * templates: `top` above the log (Waiting / time asks), `after` under the composer while empty (Pick up), and
 * `attachItems` (menu items) in the composer's attach menu. Re-create it per workspace/conversation (React's `key`).
 */
@Component({
  selector: 'div[appMainConversation]',
  imports: [
    NgTemplateOutlet, FeatureSlotComponent, AppLinkComponent, ChatComposerComponent, ChatMessageComponent, ChatWaitingComponent, PhotoSetComponent,
    PhotoViewerComponent, UiButtonComponent, UiImprintLoaderComponent, ...UI_MENU, MarkdownComponent, OnboardingConversationComponent, ProposalCardComponent,
    ToolActivityComponent, LucideArrowRight, LucideCheck, LucideFileText, LucidePaperclip, LucidePlay, LucideRefreshCw, LucideReply, LucideSend, LucideX,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: PLOT_ASK, useFactory: () => inject(forwardRef(() => MainConversationComponent)).askPlot }],
  host: { '[class]': '"box " + (empty() ? "is-empty " : "") + boxClass()' },
  templateUrl: './main-conversation.component.html',
})
export class MainConversationComponent {
  readonly workspaceId = input<string>();
  /** Home only: an earlier conversation to show read-only. */
  readonly conversationId = input<string>();
  /** React's className: `box-margin` or `box-home`. */
  readonly boxClass = input('');
  readonly top = input<TemplateRef<unknown>>();
  /** Shown under the composer while the conversation is empty. */
  readonly after = input<TemplateRef<unknown>>();
  /** Extra attach-menu items (`button[appUiMenuItem]`). */
  readonly attachItems = input<TemplateRef<unknown>>();
  /** Home only: the way back to the current conversation. */
  readonly showCurrent = output<void>();

  protected readonly learning = inject(LearningStore);
  private readonly navigation = inject(NavigationService);
  private readonly cards = inject(SHELL_CONVERSATION_CARDS);
  private readonly scope = computed(() => this.workspaceId() ? ':' + this.workspaceId() : '');
  protected readonly capture = inject(COMPOSER_CAPTURE)(() => 'main' + this.scope(),
    () => this.workspaceId() ? { workspaceId: this.workspaceId() } : {}, () => ({ shortcuts: !this.workspaceId() }));
  private readonly composer = viewChild(ChatComposerComponent);
  private readonly pane = viewChild<ElementRef<HTMLDivElement>>('pane');
  protected readonly draft = linkedSignal(() => appStorage.getItem('imprint:mainDraft' + this.scope()) || '');
  protected readonly attached = linkedSignal(() => readAttached('imprint:mainAttachments' + this.scope()));
  private taking = false;
  private follow = true;
  private appliedStarter = '';
  private jumpedTo = '';
  private readonly allMessages = computed(() => this.learning.data()?.messages);
  private readonly proposals = computed(() => this.learning.data()?.proposals);

  protected readonly targetMessageId = computed(() => this.navigation.route().target);
  protected readonly tagPracticePath = tagPracticePath;
  readonly askPlot = plotAsk({ setDraft: update => this.draft.update(update), photos: this.capture.photos, focus: () => this.composer()?.textarea() });
  protected readonly refresh = () => this.learning.refresh();
  protected readonly discuss = (text: string) => {
    this.draft.update(current => current.trim() ? current.trimEnd() + '\n\n' + text : text);
    this.composer()?.focus();
  };

  private readonly range = computed(() => {
    const data = this.learning.data();
    return this.workspaceId() || !data ? undefined : conversationRange(data, this.conversationId());
  });
  protected readonly past = computed(() => !!this.range()?.past);
  protected readonly messages = computed(() => {
    const data = this.learning.data();
    if (!data) return [];
    const first = data.messages[0];
    const greeting = first && isGreeting(first) && !data.messages.some(message => message.role === 'user') ? first.id : '';
    const range = this.range(), workspaceId = this.workspaceId();
    const inRange = (message: MainMessage) => !range || (shownAt(message) >= range.from && (!range.to || shownAt(message) < range.to));
    // On Home, check-ins sent and reviews finished on earlier days are over: the answers are in each workspace's History.
    const settled = (message: MainMessage) => !workspaceId && !range?.to && message.id !== this.targetMessageId()
      && !!(message.checkInId || message.reviewSessionId) && dayKey(shownAt(message)) !== dayKey(new Date().toISOString());
    return data.messages.filter(message => message.id !== greeting && message.workspaceId === workspaceId && (!message.proactive || message.deliveredAt) && inRange(message) && !settled(message));
  });
  protected readonly scopedPending = computed(() => {
    const data = this.learning.data();
    return this.past() || !data ? [] : this.learning.pending().filter(item => item.request.workspaceId === this.workspaceId() && !data.messages.some(message => message.id === item.request.id));
  });
  protected readonly unlinkedProposals = computed(() => {
    const data = this.learning.data();
    if (!data || this.workspaceId() || this.past()) return [];
    const from = this.range()?.from ?? '';
    return data.proposals.filter(proposal => proposal.createdAt >= from && !data.messages.some(message => message.proposalIds?.includes(proposal.id)));
  });
  protected readonly busy = computed(() => this.learning.pending().some(item => item.status === 'sending')
    || !!this.learning.data()?.runs.some(run => run.kind === 'chat' && (run.status === 'running' || run.status === 'queued')));
  protected readonly blocked = computed(() => this.busy() || this.learning.pending().length > 0);
  protected readonly onboarding = computed(() => !this.workspaceId() && !this.past() && this.learning.data()?.personalization?.onboarding.status === 'new');
  protected readonly hasAnswer = computed(() => !!this.learning.data()?.messages.some(message => message.role === 'user'));
  protected readonly latestUserId = computed(() => this.learning.data()?.messages.filter(message => message.role === 'user').at(-1)?.id);
  protected readonly empty = computed(() => !this.messages().length && !this.scopedPending().length && !this.unlinkedProposals().length);
  protected readonly sendDisabled = computed(() => (!this.draft().trim() && !this.capture.hasWork()) || this.blocked());

  protected readonly rows = computed<Row[]>(() => {
    const messages = this.messages();
    const spansDays = new Set(messages.map(message => dayKey(message.createdAt))).size > 1;
    return messages.map((message, index) => {
      const day = spansDays && dayKey(message.createdAt) !== dayKey(messages[index - 1]?.createdAt ?? '') ? dayLabel(message.createdAt) : null;
      const cards = message.organizeProposalIds?.length ? { slot: 'conversation:organize' as const, ids: message.organizeProposalIds }
        : message.connectionPromptIds?.length ? { slot: 'conversation:prompts' as const, ids: message.connectionPromptIds } : undefined;
      const state: CardState = !cards ? 'text' : cards.slot === 'conversation:organize' ? this.cards.organize(cards.ids) : this.cards.prompts(cards.ids);
      const kind: Row['kind'] = state === 'hidden' ? 'hidden'
        : message.checkInId || message.awayReplyId || message.reviewSessionId ? 'receipt'
        : state === 'cards' ? 'cards' : 'message';
      const previousPassage = messages.slice(0, index).filter(item => item.role === 'user').at(-1)?.passage;
      const passage = message.passage && !samePassage(message.passage, previousPassage) ? message.passage : undefined;
      return { message, day, kind, cards, passage };
    });
  });

  constructor() {
    effect(() => appStorage.setItem('imprint:mainDraft' + this.scope(), this.draft()));
    effect(() => appStorage.setItem('imprint:mainAttachments' + this.scope(), JSON.stringify(this.attached())));
    // Ask / discuss from elsewhere hands text to the composer once (React's starter + clearStarter).
    effect(() => {
      const starter = this.navigation.chatStarter();
      if (!starter) { this.appliedStarter = ''; return; }
      if (this.appliedStarter === starter) return;
      this.appliedStarter = starter;
      untracked(() => {
        this.draft.update(current => current.trim() ? current.trimEnd() + '\n\n' + starter : starter);
        this.navigation.setChatStarter('');
        this.composer()?.focus();
      });
    });
    // Jump to `?message=` once, else keep following the newest message while the learner is at the bottom.
    afterRenderEffect(() => {
      const target = this.targetMessageId();
      this.allMessages(); this.learning.pending(); this.proposals();
      untracked(() => {
        if (target && this.jumpedTo !== target) {
          const message = document.getElementById('main-message-' + target);
          if (!message) return;
          this.jumpedTo = target;
          this.follow = false;
          message.focus({ preventScroll: true });
          message.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        } else {
          const pane = this.pane()?.nativeElement;
          if (pane && this.follow) pane.scrollTop = pane.scrollHeight;
        }
      });
    });
  }

  protected scrolled(node: HTMLElement) {
    this.follow = node.scrollHeight - node.scrollTop - node.clientHeight < 100;
  }

  protected run(runId?: string) {
    return this.learning.data()?.runs.find(run => run.id === runId);
  }

  protected material(id: string) {
    return this.learning.data()?.materials.find(item => item.id === id)?.title || 'Material';
  }

  protected materialTitles(ids: string[]) {
    return ids.map(id => this.material(id)).join(', ');
  }

  protected proposal(id: string) {
    return this.learning.data()?.proposals.find(item => item.id === id);
  }

  protected hasDetails(message: MainMessage) {
    return !!message.materialIds?.length
      || (message.role === 'assistant' && !!this.learning.data()?.events.some(event => event.runId === message.runId && event.type === 'tool_call'));
  }

  protected hasBody(message: MainMessage) {
    return !!(message.content || message.snapshotIds?.length || message.passage || message.recordingIds?.length || message.spoken);
  }

  protected toggleAttached(id: string, checked: boolean) {
    this.attached.update(current => checked ? [...current, id] : current.filter(item => item !== id));
  }

  protected removeAttached(id: string) {
    this.attached.update(current => current.filter(item => item !== id));
  }

  protected continueConversation() {
    const textarea = this.composer()?.textarea();
    textarea?.focus();
    textarea?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  protected async send() {
    const capture = this.capture, draft = this.draft(), workspaceId = this.workspaceId(), focusId = this.navigation.chatFocusId(), attached = this.attached();
    if ((!draft.trim() && !capture.hasWork()) || capture.settling() || this.busy() || this.learning.pending().length || this.taking) return;
    this.taking = true;
    let taken: Awaited<ReturnType<typeof capture.take>>;
    try { taken = await capture.take(); }
    catch (failure) {
      capture.setVoiceError(failure instanceof Error ? failure.message : 'Could not attach this. Try again.');
      return;
    }
    finally { this.taking = false; }
    if (!taken) return;
    const request: MainChatRequest = {
      id: crypto.randomUUID(), message: draft.trim(), ...(workspaceId ? { workspaceId } : {}), ...(taken.images.length ? { images: taken.images } : {}),
      ...(taken.recordingIds.length ? { recordingIds: taken.recordingIds } : {}), ...(taken.heard ? { heard: taken.heard } : {}),
      ...(focusId ? { curriculumId: focusId } : {}), ...(attached.length ? { materialIds: attached } : {}),
    };
    this.follow = true;
    void this.learning.deliver({ request, createdAt: new Date().toISOString(), status: 'sending' });
    this.draft.set(''); this.attached.set([]); capture.clear();
  }

  protected retry(runId?: string) {
    const data = this.learning.data();
    const run = data?.runs.find(item => item.id === runId);
    const message = data?.messages.find(item => item.id === run?.requestId);
    if (message) void this.learning.deliver({ request: { id: message.id, message: message.content, ...(message.workspaceId ? { workspaceId: message.workspaceId } : {}),
      ...(message.snapshotIds?.length ? { snapshotIds: message.snapshotIds } : {}), ...(message.curriculumId ? { curriculumId: message.curriculumId } : {}),
      ...(message.materialIds?.length ? { materialIds: message.materialIds } : {}), ...(message.passage ? { passage: message.passage } : {}),
      ...(message.recordingIds?.length ? { recordingIds: message.recordingIds } : {}), ...(message.spoken ? { heard: message.spoken } : {}) },
      createdAt: message.createdAt, status: 'sending' });
  }

  protected redeliver(item: PendingMainMessage) {
    void this.learning.deliver(item);
  }
}
