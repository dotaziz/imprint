import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { LucideArrowRight } from '@lucide/angular';
import type { AgentOffer } from '../../../shared/agent';
import { courseTint, UNSORTED_AREA_ID, type LibraryView } from '../../../shared/library';
import type { MindMap } from '../../../shared/mindmaps';
import { offerPath, practicePath } from '../../app/routes';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { OffersStore } from '../agent/offers.store';
import { PromptCardComponent } from '../connections/prompt-card.component';
import { LibraryStore } from '../library/library.store';
import { recallPath } from '../library/paths';
import { OrganizeCardComponent } from './organize-card.component';
import { TimeAskCardComponent } from './time-ask-card.component';
import { WaitingStore } from './waiting.store';
import type { WaitingItem } from './waiting';

const leading = (kind: string) => kind === 'due' || kind === 'offer';

/** The `home:waiting` slot: at most three things that need the learner, pinned above the home conversation. */
@Component({
  selector: 'app-waiting',
  imports: [
    AppLinkComponent, UiCourseDotDirective, UiCardDirective, UiImprintLoaderComponent, PromptCardComponent, OrganizeCardComponent, TimeAskCardComponent, LucideArrowRight,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (items().length) {
    <section class="waiting" aria-label="Waiting">
      @for (item of items(); track itemKey(item)) {
        @switch (item.kind) {
          @case ('due') {
            @let due = dueCard($any(item).course);
            <div appUiCard [tint]="due.tint" class="waiting-card">
              <a [appLink]="due.path" class="waiting-link">
                <span appUiCourseDot [tint]="due.tint"></span>
                <span class="waiting-title">{{ due.material }}</span>
                <span class="waiting-kind">Questions</span>
                <svg lucideArrowRight [size]="15" aria-hidden="true" />
              </a>
            </div>
          }
          @case ('offer') {
            @let offer = offerCard($any(item).offer);
            <div appUiCard [tint]="offer.tint" class="waiting-card">
              <a [appLink]="offer.path" class="waiting-link">
                @if (offer.tint) { <span appUiCourseDot [tint]="offer.tint"></span> }
                <span class="waiting-title">{{ offer.title }}</span>
                @if (offer.area) { <span class="waiting-kind">{{ offer.label }}</span> }
                <svg lucideArrowRight [size]="15" aria-hidden="true" />
              </a>
            </div>
          }
          @case ('time') { <app-time-ask-card [ask]="$any(item).ask" (chosen)="offers.refresh()" /> }
          @case ('sketch') {
            @let sketch = sketchCard($any(item).sketch);
            <div appUiCard [tint]="sketch.tint" class="waiting-card">
              @if (sketch.sketch.status === 'pending') {
                <div class="waiting-link" role="status"><app-ui-imprint-loader [size]="20" /><span class="waiting-title">Reading your mind map of {{ sketch.sketch.chapter.title }}</span></div>
              } @else {
                <a [appLink]="sketch.path" class="waiting-link">
                  <span class="waiting-title">{{ sketch.sketch.status === 'failed' ? "Couldn't read your mind map of " : 'Your mind map of ' }}{{ sketch.sketch.chapter.title }}</span><svg lucideArrowRight [size]="15" aria-hidden="true" />
                </a>
              }
            </div>
          }
          @case ('organize') { <article appOrganizeCard [proposal]="$any(item).proposal"></article> }
          @case ('prompt') { <article appPromptCard [prompt]="$any(item).prompt"></article> }
        }
      }
    </section>
  }`,
})
export class WaitingComponent {
  private readonly waiting = inject(WaitingStore);
  private readonly library = inject(LibraryStore);
  protected readonly offers = inject(OffersStore);
  protected readonly items = computed(() => [...this.waiting.items()].sort((a, b) => Number(!leading(a.kind)) - Number(!leading(b.kind))));

  protected itemKey(item: WaitingItem) {
    switch (item.kind) {
      case 'due': return 'due-' + item.course.id;
      case 'offer': return item.offer.id;
      case 'time': return 'time-' + item.ask.workspaceId;
      case 'sketch': return item.sketch.id;
      case 'organize': return item.proposal.id;
      case 'prompt': return item.prompt.id;
    }
  }

  /** Due questions, named by the workspaces they come from: the material leads, never a count. */
  protected dueCard(course: LibraryView['courses'][number]) {
    const tint = courseTint(course);
    const workspaces = (this.library.data()?.workspaces ?? []).filter(workspace => workspace.areaId === course.id && workspace.dueCount > 0)
      .sort((a, b) => b.dueCount - a.dueCount).map(workspace => workspace.title);
    const material = workspaces.length ? new Intl.ListFormat(undefined, { type: 'conjunction' }).format(workspaces.slice(0, 2)) + (workspaces.length > 2 ? ' and more' : '') : course.title;
    return { tint, material, path: practicePath(course.id) };
  }

  /** The week in a paragraph, or ten minutes writing what you remember: straight to it on the review page. */
  protected offerCard(offer: AgentOffer) {
    const areas = offer.courseIds.flatMap(id => this.library.data()?.courses.find(course => course.id === id) ?? []);
    const area = areas.length === 1 ? areas[0] : undefined;
    const label = offer.kind === 'weekly' ? 'Your week' : 'What you remember';
    return { area, tint: area ? courseTint(area) : undefined, label, title: area?.title ?? label, path: offerPath(offer.kind, area?.id) };
  }

  /** A mind map from memory: Imprint is reading it, or its result is ready to look at. */
  protected sketchCard(sketch: MindMap) {
    const data = this.library.data();
    const courseId = data?.documents.find(document => document.id === sketch.documentId)?.courseId ?? UNSORTED_AREA_ID;
    const course = data?.courses.find(item => item.id === courseId);
    return { sketch, tint: course ? courseTint(course) : undefined, path: recallPath(courseId, sketch.markId) + '?sketch' };
  }
}
