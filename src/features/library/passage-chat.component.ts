import {
  afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, signal, viewChild, type Signal,
} from '@angular/core';
import { LucideRotateCcw, LucideX } from '@lucide/angular';
import type { ChatPassage, MainChatRequest, MainMessage } from '../../../shared/learning';
import type { PendingMainMessage } from '../../learning-api';
import { MarkdownComponent } from '../../markdown.component';
import { FeatureSlotComponent } from '../../app/feature-slot.component';
import { COMPOSER_CAPTURE, type ComposerTaken } from '../../app/shell-ports';
import { ChatComposerComponent, ChatWaitingComponent } from '../../components/chat.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { PhotoSetComponent, PhotoViewerComponent } from '../../components/study/photos.component';

/** The workspace conversation, as the reader's passage chat sees it. messages and pending are LearningStore's signals. */
export interface Discussion {
  messages: Signal<MainMessage[]>;
  pending: Signal<PendingMainMessage[]>;
  send(request: MainChatRequest): void;
  open(messageId: string): void;
  workspaceId?: string;
}

/** A passage thread as the popover shows it: its passage (with threadId), where it sits in the reader, and the message ids of its exchange. */
export interface PassageExchange { passage: ChatPassage; pageLabel: string; anchor: { x: number; top: number; bottom: number }; ids: string[] }

const WIDTH = 360, GAP = 12, MIN_HEIGHT = 220, MAX_HEIGHT = 520, MAX_MESSAGE = 12000;

/** PassageChat: `<section appPassageChat [thread]="asking" [discussion]="discussion" (sent)="…" (closed)="…" (open)="…">`. */
@Component({
  selector: 'section[appPassageChat]',
  imports: [MarkdownComponent, FeatureSlotComponent, ChatComposerComponent, ChatWaitingComponent, UiButtonComponent, PhotoSetComponent, PhotoViewerComponent, LucideRotateCcw, LucideX],
  hostDirectives: [UiCardDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'passage-chat', 'aria-label': 'Ask Imprint about this passage', role: 'dialog', 'aria-modal': 'false',
    '[style.left.px]': '(place()?.left ?? 0) + offset().x',
    '[style.top.px]': '(place()?.top ?? 0) + offset().y',
    '[style.max-height.px]': 'place() ? min(place()!.room, MAX_HEIGHT) : null',
    '[style.visibility]': 'place() ? null : "hidden"',
    '(keydown)': 'keydown($event)',
  },
  template: `<header class="passage-chat-head" (pointerdown)="startDrag($event)" (pointermove)="moveDrag($event)" (pointerup)="drag = null">
      <span class="passage-chat-page">p. {{ thread().pageLabel }}</span>
      @if (opened(); as opened) { <button appUiButton variant="ghost" size="sm" (click)="open.emit(opened)">Open in conversation</button> }
      <button appUiButton variant="ghost" size="icon" aria-label="Close" (click)="closed.emit()"><svg lucideX [size]="15" /></button>
    </header>
    <div #body class="passage-chat-body" aria-live="polite">
      <blockquote class="passage-chat-quote">{{ thread().passage.text }}</blockquote>
      @for (item of exchange(); track item.id) {
        <div class="passage-chat-turn">
          @if (item.question || item.photos.length || item.recordingIds?.length || item.spoken) {
            <div class="passage-chat-question">{{ item.question }}<app-photo-set [ids]="item.photos" label="Message photo" (open)="viewer.openPhoto($event)" /><app-feature-slot
                name="capture:spoken-with" [inputs]="{ recordingIds: item.recordingIds, spoken: item.spoken }" /></div>
          }
          @if (item.reply?.content) { <div class="passage-chat-reply"><app-markdown [source]="item.reply!.content" [workspaceLinks]="false" /></div> }
          @if (item.reply?.status === 'failed') {
            <p class="passage-chat-error" role="alert">{{ item.reply!.error || 'Imprint could not answer.' }}</p>
          } @else if (item.waiting?.status === 'failed') {
            <p class="passage-chat-error" role="alert">{{ item.waiting!.error }}
              <button appUiButton variant="ghost" size="sm" (click)="discussion().send(item.waiting!.request)"><svg lucideRotateCcw [size]="14" />Retry</button></p>
          } @else if (!item.reply?.content) {
            <app-chat-waiting />
          }
        </div>
      }
    </div>
    <app-chat-composer [(value)]="draft" [sendDisabled]="busy() || (!draft().trim() && !capture.hasWork())" placeholder="Reply" label="Reply to Imprint"
      [maxLength]="MAX_MESSAGE" [capture]="capture" [photosDisabled]="busy()" (send)="reply()" />
    <app-photo-viewer #viewer />`,
})
export class PassageChatComponent {
  readonly thread = input.required<PassageExchange>();
  readonly discussion = input.required<Discussion>();
  readonly sent = output<string>();
  readonly closed = output<void>();
  readonly open = output<string>();

  protected readonly MAX_MESSAGE = MAX_MESSAGE;
  protected readonly MAX_HEIGHT = MAX_HEIGHT;
  protected readonly min = Math.min;
  private readonly panel = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');
  protected readonly draft = signal('');
  protected readonly offset = signal({ x: 0, y: 0 });
  protected readonly place = signal<{ left: number; top: number; room: number } | null>(null);
  protected drag: { x: number; y: number; from: { x: number; y: number } } | null = null;
  protected readonly capture = inject(COMPOSER_CAPTURE)(
    () => 'passage:' + (this.thread().passage.threadId ?? this.thread().passage.documentId),
    // The capture feature also reads the passage; the port only types workspaceId.
    () => ({ ...(this.discussion().workspaceId ? { workspaceId: this.discussion().workspaceId } : {}), passage: this.thread().passage }) as { workspaceId?: string },
    () => ({ shortcuts: false }),
  );
  private taking = false;

  protected readonly exchange = computed(() => {
    const messages = this.discussion().messages(), pending = this.discussion().pending();
    return this.thread().ids.map(id => {
      const found = messages.find(message => message.id === id);
      if (found?.role === 'assistant') return { id, question: '', reply: found as MainMessage | undefined, waiting: undefined, photos: [] as string[], recordingIds: undefined, spoken: undefined };
      const waiting = pending.find(item => item.request.id === id);
      const reply = found?.runId ? messages.find(message => message.role === 'assistant' && message.runId === found.runId) : undefined;
      return { id, question: found?.content ?? waiting?.request.message ?? '', reply, waiting,
        photos: found?.snapshotIds ?? waiting?.request.images ?? [], recordingIds: found?.recordingIds ?? waiting?.request.recordingIds, spoken: found?.spoken ?? waiting?.request.heard };
    });
  });
  private readonly last = computed(() => this.exchange().at(-1));
  protected readonly busy = computed(() => {
    const last = this.last();
    return this.discussion().pending().some(item => item.status === 'sending')
      || !!last && (!last.reply ? !last.waiting || last.waiting.status === 'sending' : ['pending', 'streaming'].includes(last.reply.status));
  });
  protected readonly opened = computed(() => this.exchange().find(item => item.reply)?.id);

  constructor() {
    // Places the panel beside the passage, below when there is room, and keeps it inside the reader as either resizes.
    afterRenderEffect(onCleanup => {
      const { x, top: anchorTop, bottom } = this.thread().anchor;
      const node = this.panel, host = node.offsetParent as HTMLElement | null;
      if (!host) return;
      const fit = () => {
        const width = host.clientWidth, height = host.clientHeight, own = node.offsetHeight;
        const left = Math.min(Math.max(GAP, x - WIDTH / 2), Math.max(GAP, width - WIDTH - GAP));
        const roomBelow = height - bottom - 2 * GAP, roomAbove = anchorTop - 2 * GAP;
        const below = roomBelow >= Math.min(own, MIN_HEIGHT) || roomBelow >= roomAbove;
        const room = Math.max(MIN_HEIGHT, below ? roomBelow : roomAbove);
        const top = below ? Math.min(bottom + GAP, height - GAP - Math.min(own, room)) : anchorTop - GAP - Math.min(own, room);
        const current = this.place();
        if (current?.left !== left || current.top !== top || current.room !== room) this.place.set({ left, top, room });
      };
      fit();
      const observer = new ResizeObserver(fit);
      observer.observe(node); observer.observe(host);
      onCleanup(() => observer.disconnect());
    });
    let focused = false;
    afterRenderEffect(() => {
      if (!this.place() || focused) return;
      focused = true;
      this.panel.querySelector('textarea')?.focus({ preventScroll: true });
    });
    afterRenderEffect(() => {
      void this.last()?.reply?.content; void this.exchange().length;
      const body = this.body()?.nativeElement;
      body?.scrollTo({ top: body.scrollHeight });
    });
    afterNextRender(() => { if (!this.thread().ids.length) this.ask(''); });
  }

  protected keydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    this.closed.emit();
  }

  private ask(message: string, taken?: ComposerTaken) {
    const id = crypto.randomUUID(), discussion = this.discussion(), passage = this.thread().passage;
    this.sent.emit(id);
    discussion.send({ id, message, passage, ...(discussion.workspaceId ? { workspaceId: discussion.workspaceId } : {}),
      ...(taken?.images.length ? { images: taken.images } : {}), ...(taken?.recordingIds.length ? { recordingIds: taken.recordingIds } : {}), ...(taken?.heard ? { heard: taken.heard } : {}) });
  }

  protected async reply() {
    const text = this.draft().trim(), capture = this.capture;
    if ((!text && !capture.hasWork()) || capture.settling() || this.taking) return;
    this.taking = true;
    let taken: ComposerTaken | null;
    try { taken = await capture.take(); }
    catch (failure) {
      capture.setVoiceError(failure instanceof Error ? failure.message : 'Could not attach this. Try again.');
      return;
    } finally { this.taking = false; }
    if (!taken) return;
    this.draft.set(''); capture.clear(); this.ask(text, taken);
  }

  protected startDrag(event: PointerEvent) {
    if ((event.target as HTMLElement).closest('button')) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.drag = { x: event.clientX, y: event.clientY, from: this.offset() };
  }
  protected moveDrag(event: PointerEvent) {
    const start = this.drag;
    if (start) this.offset.set({ x: start.from.x + event.clientX - start.x, y: start.from.y + event.clientY - start.y });
  }
}
