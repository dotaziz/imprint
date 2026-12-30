import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LucideEllipsis, LucidePlus, LucideTrash2 } from '@lucide/angular';
import { courseTint, type CourseTint } from '../../../shared/library';
import { NavigationService } from '../../app/navigation.service';
import { workspacePath } from '../../app/routes';
import { AppLinkComponent } from '../../components/app-link.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiEmptyStateComponent } from '../../components/ui/empty-state.component';
import { UiReadingLineComponent } from '../../components/ui/reading-line.component';
import { UI_MENU } from '../../components/ui/menu.component';
import { UI_TABS } from '../../components/ui/tabs.component';
import { displayTitle } from '../../lib/titles';
import { LibraryStore, type LibraryCourseRow, type LibraryWorkspaceRow } from '../library/library.store';
import { NameDialogComponent } from '../library/name-dialog.component';
import { CoverComponent } from '../library/resources.component';
import { DeleteWorkspaceDialogComponent } from './delete-workspace-dialog.component';
import { HistoryComponent } from './history.component';
import { InlineTextComponent } from './inline-text.component';
import { currentDocument, dayLabel, lastOpened, readingProgress } from './progress';

/** One workspace on its area's page: covers of its latest resources and how far into the current one. */
@Component({
  selector: 'article[appWorkspaceCard]',
  imports: [AppLinkComponent, UiReadingLineComponent, CoverComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-card area-card', 'data-slot': 'card', '[attr.data-tint]': 'tint() ?? null', '[attr.aria-labelledby]': 'heading()' },
  template: `<div class="area-card-head">
      <h2 [id]="heading()"><a [appLink]="workspacePath(workspace().id)" class="area-card-link">{{ workspace().title }}</a></h2>
      @if (workspace().dueCount > 0) { <span class="place-due">Questions ready</span> }
    </div>
    @if (covers().length > 0) {
      <div class="area-card-covers" aria-hidden="true">@for (document of covers(); track document.id) { <span appCover [document]="document"></span> }</div>
    } @else {
      <p class="area-card-empty">No resources yet</p>
    }
    @if (current(); as current) {
      @if (progress(); as progress) {
        <div class="area-card-current">
          <span class="area-card-resource">{{ displayTitle(current.title) }}</span>
          <app-ui-reading-line [value]="progress.value" [max]="progress.max" [label]="'Read of ' + displayTitle(current.title)" [valueText]="progress.text" />
          <span class="resource-meta"><span class="resource-meta-place">{{ progress.text }}</span>@if (opened()) {<span>{{ opened() }}</span>}</span>
        </div>
      }
    }`,
})
export class WorkspaceCardComponent {
  readonly workspace = input.required<LibraryWorkspaceRow>();
  readonly tint = input<CourseTint>();
  private readonly library = inject(LibraryStore);
  protected readonly displayTitle = displayTitle;
  protected readonly workspacePath = workspacePath;
  protected readonly heading = computed(() => 'area-card-' + this.workspace().id);
  private readonly documents = computed(() => this.library.data()?.documents.filter(document => document.workspaceId === this.workspace().id) ?? []);
  private readonly marksOf = (id: string) => this.library.details()[id]?.marks;
  protected readonly current = computed(() => { this.library.details(); return currentDocument(this.documents(), this.marksOf); });
  protected readonly covers = computed(() => {
    this.library.details();
    return [...this.documents()].sort((a, b) => (lastOpened(b, this.marksOf(b.id)) || b.createdAt).localeCompare(lastOpened(a, this.marksOf(a.id)) || a.createdAt)).slice(0, 3);
  });
  protected readonly progress = computed(() => { const current = this.current(); return current && readingProgress(current, this.marksOf(current.id)); });
  protected readonly opened = computed(() => { const current = this.current(); return current ? dayLabel(lastOpened(current, this.marksOf(current.id))) : ''; });
}

/** An area: its workspaces as cards, its goal, and creating or deleting. `view:area` slot. */
@Component({
  selector: 'app-area-view',
  imports: [
    PageHeaderComponent, UiAlertComponent, UiCourseDotDirective, UiButtonComponent, UiEmptyStateComponent, NameDialogComponent,
    DeleteWorkspaceDialogComponent, InlineTextComponent, WorkspaceCardComponent, HistoryComponent, ...UI_MENU, ...UI_TABS, LucideEllipsis, LucidePlus, LucideTrash2,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<section class="page desk-page area-page" [attr.data-tint]="tint()">
    <header appPageHeader>
      <span slot="title" class="place-title"><span appUiCourseDot [tint]="tint()" class="area-dot"></span>
        <app-inline-text [value]="area().title" label="Rename area" required [maxLength]="160" [save]="saveTitle" (error)="editError.set($event)" />
      </span>
      <app-inline-text slot="sub" [value]="area().goal ?? ''" label="Edit goal" empty="Add a goal" multiline [maxLength]="2000" className="place-goal"
        [save]="saveGoal" (error)="editError.set($event)" />
      <button slot="actions" appUiButton variant="outline" (click)="creating.set(true)"><svg lucidePlus [size]="16" />New workspace</button>
      <button slot="actions" appUiButton variant="ghost" size="icon" aria-label="More for this area" [appUiMenuTrigger]="more"><svg lucideEllipsis [size]="18" /></button>
      <ng-template #more>
        <app-ui-menu side="bottom" align="end"><button appUiMenuItem class="resource-menu-danger" (click)="deleting.set(true)"><svg lucideTrash2 [size]="16" />Delete area…</button></app-ui-menu>
      </ng-template>
    </header>
    @if (editError()) { <div appUiAlert variant="destructive" class="place-error" dismissible (dismiss)="editError.set('')">{{ editError() }}</div> }
    <div class="workspace-tabs">
      <app-ui-tabs [value]="view()" (valueChange)="show($event)">
        <app-ui-tabs-list ariaLabel="Area view"><button appUiTab value="workspaces">Workspaces</button><button appUiTab value="history">History</button></app-ui-tabs-list>
      </app-ui-tabs>
    </div>
    @if (view() === 'history') {
      <app-history [courseId]="area().id" />
    } @else if (workspaces().length > 0) {
      <div class="area-cards">@for (workspace of workspaces(); track workspace.id) { <article appWorkspaceCard [workspace]="workspace" [tint]="tint()"></article> }</div>
    } @else {
      <section appUiEmptyState title="No workspaces yet"></section>
    }
    <app-name-dialog [(open)]="creating" heading="New workspace" label="Workspace" [submit]="createWorkspace" />
    <app-delete-workspace-dialog [(open)]="deleting" [title]="area().title" kind="area" [confirm]="confirmDelete" />
  </section>`,
})
export class AreaViewComponent {
  readonly area = input.required<LibraryCourseRow>();
  private readonly library = inject(LibraryStore);
  private readonly navigation = inject(NavigationService);
  protected readonly creating = signal(false);
  protected readonly deleting = signal(false);
  protected readonly editError = signal('');
  protected readonly tint = computed(() => courseTint(this.area()));
  protected readonly workspaces = computed(() => (this.library.data()?.workspaces ?? []).filter(workspace => workspace.areaId === this.area().id).sort((a, b) => a.order - b.order));

  protected readonly view = computed(() => new URLSearchParams(this.navigation.location().search).get('view') === 'history' ? 'history' : 'workspaces');

  protected show(value: string | number | null) {
    const { pathname, search } = this.navigation.location();
    const next = new URLSearchParams(search);
    if (value === 'history') next.set('view', 'history'); else next.delete('view');
    this.navigation.go(pathname + (next.size ? '?' + next : ''));
  }

  protected readonly saveTitle = (title: string) => this.library.updateCourse(this.area().id, { title });
  protected readonly saveGoal = (goal: string) => this.library.updateCourse(this.area().id, { goal });
  protected readonly createWorkspace = async (title: string) => this.navigation.go(workspacePath((await this.library.createWorkspace(this.area().id, title)).id));
  protected readonly confirmDelete = () => this.library.deleteCourse(this.area().id, true, () => this.navigation.go('/'));
}
