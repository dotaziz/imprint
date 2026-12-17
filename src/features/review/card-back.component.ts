import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideArrowUpRight, LucideCheck, LucideCircleDashed, LucideDynamicIcon, LucideEllipsis, LucideMinus, LucideRotateCw, LucideX, type LucideIconInput } from '@lucide/angular';
import type { PublicItem } from '../../../shared/practice';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UiShortcutComponent } from '../../components/ui/kbd.component';
import { UI_MENU } from '../../components/ui/menu.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { PhotoViewerComponent, type PhotoOpen } from '../../components/study/photos.component';
import { errorText } from '../../lib/api';
import { SHELL_LIBRARY } from '../../app/shell-ports';
import { MarkdownComponent } from '../../markdown.component';
import { InlineMarkdownDirective } from '../../components/inline-markdown.directive';
import { PracticeStore, readable, type QueueEntry } from '../practice/practice.store';
import { documentPath } from '../practice/feedback';
import { DisagreeDialogComponent } from '../practice/disagree-dialog.component';
import { FixDialogComponent } from '../practice/fix-dialog.component';
import { blockAnswers } from '../blocks/question-block.component';
import { clock, createPlayers } from '../capture/marks';
import { gradeWord, notGradedWord, statusOf, whenBack, type Status } from './sitting-status';
import { YourPageComponent } from './your-page.component';
import { SendPageComponent, type SentPage } from './send-page.component';
import { canArgue } from './dispute';
import { DisputeThreadComponent } from './dispute.component';
import { injectSittingKeys } from './sitting-keys';

/** StatusIcon: the icon for a settled status; pending shows the loader instead. */
export const statusIcons: Record<Exclude<Status, 'pending'>, LucideIconInput> = {
  right: LucideCheck, partial: LucideCircleDashed, wrong: LucideX, failed: LucideRotateCw, unreadable: LucideMinus, irrelevant: LucideMinus, unchecked: LucideMinus,
};

/** The said-back answer's check. */
@Component({
  selector: 'app-said-back',
  imports: [UiAlertComponent, UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@let said = sayBack();
    @if (said.status === 'pending') { <p class="sitting-said-back" role="status"><app-ui-imprint-loader [size]="18" label="Checking" /></p> }
    @else if (said.status === 'failed') { <div appUiAlert variant="destructive">{{ said.error || 'Checking failed.' }}</div> }
    @else { <p class="sitting-said-back">{{ said.feedback }}</p> }`,
})
export class SaidBackComponent {
  readonly sayBack = input.required<{ status: string; error?: string; feedback?: string }>();
}

type Sending = 'pages' | 'sayBack' | 'dispute';

/** The card turned over: the answer and its source at once, the grade when it arrives, and the learner's handed-in page beside it.
 * inline: inside a summary row, without its own card surfaces. shortcuts: D for Disagree, on the one back on screen.
 * `footer`: set when `[slot=footer]` content is projected (React's footer prop). */
@Component({
  selector: 'app-card-back',
  imports: [
    NgTemplateOutlet, AppLinkComponent, UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, UiShortcutComponent, UiTooltipDirective, ...UI_MENU,
    PhotoViewerComponent, MarkdownComponent, InlineMarkdownDirective, DisagreeDialogComponent, FixDialogComponent, YourPageComponent, SendPageComponent, DisputeThreadComponent,
    SaidBackComponent, LucideDynamicIcon, LucideArrowUpRight, LucideEllipsis,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './card-back.component.html',
})
export class CardBackComponent {
  readonly item = input.required<PublicItem>();
  readonly entry = input.required<QueueEntry>();
  readonly attemptId = input.required<string>();
  readonly courseId = input<string>();
  readonly footer = input(false);
  readonly inline = input(false);
  readonly shortcuts = input(false);

  protected readonly practice = inject(PracticeStore);
  private readonly library = inject(SHELL_LIBRARY).data;
  private readonly viewer = viewChild.required(PhotoViewerComponent);
  protected readonly players = createPlayers();
  protected readonly dialog = signal<'disagree' | 'fix' | null>(null);
  protected readonly sending = signal<Sending | null>(null);
  protected readonly error = signal('');
  protected readonly clock = clock;
  protected readonly readable = readable;
  protected readonly workingLabel = "Imprint's working";
  protected readonly gradeText = computed(() => gradeWord[this.status() as keyof typeof gradeWord] ?? '');
  protected readonly statusIcons = statusIcons as Record<Status, LucideIconInput>;

  protected readonly record = computed(() => this.practice.attempts()[this.attemptId()]);
  protected readonly view = computed(() => this.record()?.view);
  protected readonly status = computed(() => statusOf(this.record()));
  protected readonly removed = computed(() => !!this.practice.removed()[this.item().conceptId]);
  private readonly dontKnow = computed(() => this.record()?.body.confidence === 'dont_know');
  protected readonly graded = computed(() => this.view()?.status === 'complete');
  private readonly onWorking = computed(() => !!this.view()?.asked?.unverified);
  protected readonly canDisagree = computed(() => this.graded() && !this.removed() && (this.onWorking() ? canArgue(this.view()) : !this.dontKnow()));

  protected readonly prompt = computed(() => this.view()?.asked?.prompt ?? this.record()?.body.prompt ?? this.item().prompt);
  protected readonly working = computed(() => !!(this.view()?.unverified || this.view()?.asked?.unverified));
  private readonly photos = computed(() => { const view = this.view(), body = this.record()?.body; return view?.snapshotIds?.length ? view.snapshotIds : body?.images ?? []; });
  private readonly recordingIds = computed(() => this.view()?.recordingIds ?? this.record()?.body.recordingIds ?? []);
  protected readonly errors = computed(() => this.graded() ? this.view()!.errors ?? [] : []);
  protected readonly feedback = computed(() => this.graded() && (readable(this.view()!) || this.status() === 'unchecked'));
  private readonly spokenOnly = computed(() => !this.photos().length && !this.record()?.body.answerText && this.recordingIds().length > 0);
  protected readonly blank = computed(() => {
    const body = this.record()?.body;
    return this.dontKnow() || (!body?.answerText && !body?.heard && !this.photos().length && !this.recordingIds().length && !blockAnswers(body?.block));
  });
  protected readonly citation = computed(() => this.view()?.citation);
  protected readonly citationPath = computed(() => {
    const citation = this.citation();
    if (!citation?.documentId) return undefined;
    const course = citation.courseId ?? this.library()?.documents.find(document => document.id === citation.documentId)?.courseId ?? this.courseId();
    return course ? documentPath(course, citation) : undefined;
  });
  protected readonly restudy = computed(() => {
    const view = this.view();
    return this.feedback() && view?.restudyQuote && view.restudyQuote !== view.sourceQuote ? view.restudyQuote : '';
  });
  protected readonly back = computed(() => this.graded() ? whenBack(this.view()!, this.entry().kind) : '');
  protected readonly resendable = computed(() => this.graded() && !this.dontKnow() && (this.status() === 'unreadable' || this.status() === 'irrelevant'));
  private readonly saidBackInSitting = computed(() => {
    const record = this.record(), conceptId = this.item().conceptId;
    return Object.values(this.practice.attempts()).some(other => other.view?.sayBack && other.view.conceptId === conceptId && other.body.sessionId === record?.body.sessionId);
  });
  protected readonly sayBackInvited = computed(() => {
    const view = this.view(), status = this.status();
    return this.graded() && !this.entry().retryOf && !this.removed() && (this.dontKnow() || status === 'partial' || status === 'wrong')
      && (!view!.sayBack || view!.sayBack.status === 'failed') && (!this.saidBackInSitting() || view!.sayBack?.status === 'failed');
  });
  protected readonly argueLabel = computed(() => this.view()?.dispute?.turns.length ? 'Reply' : 'Disagree');
  /** What the grade line shows; 'mark' is the status icon and its word. */
  protected readonly gradeLine = computed((): { kind: 'loader'; label: string } | { kind: 'text'; text: string } | { kind: 'mark' } => {
    const status = this.status(), view = this.view();
    if (status === 'pending') return { kind: 'loader', label: 'Checking' };
    if (status === 'failed') return { kind: 'text', text: 'Not checked yet' };
    if (status === 'unchecked' && view?.groundingStatus) return { kind: 'text', text: view.groundingStatus === 'conflicting_sources' ? 'Your materials disagree on this' : "Your materials don't settle this" };
    if (status === 'unchecked' && this.onWorking()) return view?.working === 'pending' ? { kind: 'loader', label: "Checking Imprint's working" } : { kind: 'text', text: "Imprint's working isn't settled" };
    if (status === 'unchecked') return { kind: 'text', text: '' };
    if (status === 'unreadable' || status === 'irrelevant') return { kind: 'text', text: notGradedWord(status, this.spokenOnly()) };
    return { kind: 'mark' };
  });
  protected readonly sendLabel = computed(() => this.sending() === 'pages' ? 'Your page' : this.sending() === 'dispute' ? 'Your reasons' : 'In your own words');

  constructor() {
    injectSittingKeys(() => ({ d: this.canDisagree() && (() => this.dialog.set('disagree')) }), () => this.shortcuts());
  }

  protected readonly openPhoto = (open: PhotoOpen) => this.viewer().openPhoto(open);

  protected readonly send = async (page: SentPage) => {
    const id = this.attemptId();
    const sending = this.sending();
    if (sending === 'pages') await this.practice.sendPages(id, page);
    else if (sending === 'dispute') await this.practice.dispute(id, page);
    else await this.practice.sayBack(id, page);
    this.sending.set(null);
  };

  protected async act(work: () => Promise<void>) {
    this.error.set('');
    try { await work(); } catch (failure) { this.error.set(errorText(failure)); }
  }

  protected retryDispute() { void this.act(() => this.practice.dispute(this.attemptId(), { text: '' })); }
  protected endDispute() { void this.act(() => this.practice.endDispute(this.attemptId())); }
  protected toggleRemoved() {
    const conceptId = this.item().conceptId;
    void this.act(() => this.removed() ? this.practice.restore(conceptId) : this.practice.remove(conceptId));
  }
  protected onPaper() { this.dialog.set(null); this.sending.set('dispute'); }
}
