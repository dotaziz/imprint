import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideSettings2, LucideWaypoints } from '@lucide/angular';
import { courseTint, type LibraryDocument } from '../../../shared/library';
import type { IdeaView } from '../../../shared/learnings';
import { ConversationThreadComponent } from '../../app/conversation-thread.component';
import { NavigationService } from '../../app/navigation.service';
import { areaPath, practicePath } from '../../app/routes';
import { AppLinkComponent } from '../../components/app-link.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiBreadcrumbComponent } from '../../components/ui/breadcrumb.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { isTypingTarget } from '../../components/ui/kbd';
import { UI_TABS } from '../../components/ui/tabs.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { CanvasBoardComponent } from '../canvas/canvas-board.component';
import { LearningsComponent } from '../learnings/learnings.component';
import { AddMenuComponent } from '../library/add-menu.component';
import { injectDocumentPicker } from '../library/document-picker';
import { FileDropDirective } from '../library/file-drop.directive';
import { LibraryStore, type LibraryCourseRow, type LibraryWorkspaceRow } from '../library/library.store';
import { resourcePath } from '../library/paths';
import { mapOutlinePath } from '../map/map-data';
import { ResourcesComponent } from '../library/resources.component';
import { OrganizeStore, type PlaceChoice } from '../organize/organize.store';
import { PlacePickerComponent } from '../organize/place-picker.component';
import { PluginNotesComponent } from '../plugins/plugin-notes.component';
import { DeleteWorkspaceDialogComponent } from './delete-workspace-dialog.component';
import { DeskComponent } from './desk.component';
import { HistoryComponent } from './history.component';
import { InlineTextComponent } from './inline-text.component';
import { areaTitle, ideaPlace } from './places';
import { currentDocument, injectDueByDocument } from './progress';
import { StartCardComponent } from './start-card.component';
import { WorkspaceSettingsComponent } from './workspace-settings.component';

/** A workspace: its resources, notes and learnings (or its canvas) in the centre of the desk, its conversation in the margin. `view:workspace` slot. */
@Component({
  selector: 'app-workspace-view',
  imports: [
    ConversationThreadComponent, AppLinkComponent, PageHeaderComponent, UiAlertComponent, UiBreadcrumbComponent, UiButtonComponent, ...UI_TABS, UiTooltipDirective,
    CanvasBoardComponent, LearningsComponent, ResourcesComponent, PlacePickerComponent, PluginNotesComponent, DeleteWorkspaceDialogComponent, DeskComponent,
    InlineTextComponent, StartCardComponent, WorkspaceSettingsComponent, HistoryComponent, FileDropDirective, NgTemplateOutlet, AddMenuComponent, LucideSettings2, LucideWaypoints,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './workspace-view.component.html',
})
export class WorkspaceViewComponent {
  readonly workspace = input.required<LibraryWorkspaceRow>();
  readonly area = input.required<LibraryCourseRow>();

  protected readonly library = inject(LibraryStore);
  private readonly organize = inject(OrganizeStore);
  private readonly navigation = inject(NavigationService);
  protected readonly settingsOpen = signal(false);
  protected readonly deleting = signal(false);
  protected readonly editError = signal('');
  protected readonly moving = signal<LibraryDocument | null>(null);
  protected readonly picker = injectDocumentPicker(() => this.workspace().id);
  protected readonly due = injectDueByDocument().due;
  protected readonly tint = computed(() => courseTint(this.area()));
  protected readonly documents = computed(() => this.library.data()?.documents.filter(document => document.workspaceId === this.workspace().id) ?? []);
  protected readonly allDocuments = computed(() => this.library.data()?.documents ?? []);
  protected readonly hasContent = computed(() => this.documents().length > 0
    || Object.values(this.library.uploads()).some(upload => upload.workspaceId === this.workspace().id));
  private readonly current = computed(() => {
    const uploads = this.library.uploads(), details = this.library.details();
    return currentDocument(this.documents().filter(document => !uploads[document.id]), id => details[id]?.marks);
  });
  protected readonly view = computed<'overview' | 'canvas' | 'history'>(() => {
    const view = new URLSearchParams(this.navigation.location().search).get('view');
    return this.hasContent() && (view === 'canvas' || view === 'history') ? view : 'overview';
  });
  protected readonly breadcrumb = computed(() => [{ label: this.area().title, to: areaPath(this.area().id), tint: this.tint() }]);
  protected readonly filter = computed(() => ({ workspaceId: this.workspace().id }));
  protected readonly practicePath = practicePath;
  protected readonly mapOutlinePath = mapOutlinePath;

  protected readonly saveTitle = (title: string) => this.library.updateWorkspace(this.workspace().id, { title });
  protected readonly saveGoal = (goal: string) => this.library.updateWorkspace(this.workspace().id, { goal });
  protected readonly placeOf = (idea: IdeaView) => ideaPlace(this.library.data(), idea);
  protected readonly areaOf = (id: string) => areaTitle(this.library.data(), id);
  protected readonly pickPlace = (choice: PlaceChoice) => this.organize.place(this.moving()!.id, choice);
  protected readonly confirmDelete = () => this.library.deleteWorkspace(this.workspace().id, () => this.navigation.go(areaPath(this.area().id), true));

  constructor() {
    // C opens the current resource (not from a dialog or the conversation).
    const onKey = (event: KeyboardEvent) => {
      const current = this.current();
      if (!current) return;
      if (event.key.toLowerCase() !== 'c' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.defaultPrevented || isTypingTarget(event.target)) return;
      if ((event.target as Element | null)?.closest?.('[role="dialog"], .desk-thread')) return;
      event.preventDefault();
      this.navigation.go(resourcePath(current));
    };
    window.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey));
  }

  protected show(value: string | number | null) {
    const { pathname, search } = this.navigation.location();
    const next = new URLSearchParams(search);
    if (value === 'canvas' || value === 'history') next.set('view', value); else next.delete('view');
    this.navigation.go(pathname + (next.size ? '?' + next : ''));
  }

  protected movingChange(open: boolean) {
    if (!open) this.moving.set(null);
  }

  protected openDelete() {
    this.settingsOpen.set(false);
    this.deleting.set(true);
  }
}
