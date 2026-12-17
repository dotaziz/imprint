import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { LucideArrowUpRight } from '@lucide/angular';
import type { AttemptView, Grade } from '../../../shared/practice';
import { AppLinkComponent } from '../../components/app-link.component';
import { PhotoViewerComponent, photoSource } from '../../components/study/photos.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective } from '../../components/ui/dialog.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { errorText } from '../../lib/api';
import { MarkdownComponent } from '../../markdown.component';
import { createPlayers, pinsOn } from '../capture/marks';
import { MarkedPhotoComponent } from '../capture/marked-photo.component';
import { SpokenAnswersComponent } from '../capture/spoken-answers.component';
import { documentPath } from '../practice/feedback';
import { practiceApi } from '../practice/practice-api';
import { gradeOf, readable } from '../practice/practice.store';
import { PaletteSearchStore } from './palette-search.store';
import { InlineMarkdownDirective } from '../../components/inline-markdown.directive';

const gradeWord: Record<Grade, string> = { right: 'Got it', partial: 'Partly', wrong: 'Not yet' };

/** A past graded answer, as it was checked: the learner's page, what to fix and the source. The `overlay:past-work` slot; opened from a palette result. */
@Component({
  selector: 'app-past-work-dialog',
  imports: [
    AppLinkComponent, PhotoViewerComponent, UiAlertComponent, UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective, UiImprintLoaderComponent,
    MarkdownComponent, InlineMarkdownDirective, MarkedPhotoComponent, SpokenAnswersComponent, LucideArrowUpRight,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './past-work-dialog.component.html',
})
export class PastWorkDialogComponent {
  private readonly search = inject(PaletteSearchStore);
  protected readonly hit = this.search.pastWork;
  protected readonly view = signal<AttemptView | null>(null);
  protected readonly error = signal('');
  protected readonly players = createPlayers();
  protected readonly grade = computed(() => gradeOf(this.view() ?? undefined));
  /** The verdict line, worded as on the card: an answer held back for want of a source was read, not unreadable. */
  protected readonly heading = computed(() => {
    const view = this.view(), grade = this.grade();
    if (!view) return '';
    if (grade) return gradeWord[grade];
    if (view.unchecked) return view.groundingStatus === 'conflicting_sources' ? 'Your materials disagree on this' : view.groundingStatus ? "Your materials don't settle this" : "Imprint's working isn't settled";
    return readable(view) ? '' : view.evidence === 'irrelevant' ? 'Not about this question' : "Couldn't read it";
  });
  protected readonly errors = computed(() => this.view()?.errors ?? []);
  protected readonly citation = computed(() => this.view()?.citation);
  protected readonly courseId = computed(() => this.citation()?.courseId ?? this.hit()?.courseId);
  protected readonly gradeWord = gradeWord;
  protected readonly readable = readable;
  protected readonly photoSource = photoSource;
  protected readonly pinsOn = pinsOn;
  protected readonly documentPath = documentPath;
  private readonly attemptId = computed(() => this.hit()?.attemptId);

  constructor() {
    effect(onCleanup => {
      const attemptId = this.attemptId();
      this.view.set(null); this.error.set('');
      if (!attemptId) return;
      let live = true;
      practiceApi.attempts([attemptId]).then(([found]) => { if (!live) return; if (found) this.view.set(found); else this.error.set('This answer is no longer kept.'); },
        failure => { if (live) this.error.set(errorText(failure)); });
      onCleanup(() => { live = false; });
    });
  }

  private readonly openers = new Map<string, (target: HTMLButtonElement) => void>();
  /** A stable opener per photo, so the photo input does not change on every check. */
  protected openPhoto(viewer: PhotoViewerComponent, id: string) {
    let opener = this.openers.get(id);
    if (!opener) { opener = target => viewer.openPhoto({ id, opener: target }); this.openers.set(id, opener); }
    return opener;
  }

  protected openChange(open: boolean) {
    if (!open) this.search.closeWork();
  }
}
