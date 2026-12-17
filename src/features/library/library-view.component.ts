import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { LucideArrowRight, LucideFolderInput, LucideFolderOpen, LucidePencil, LucideTrash2 } from '@lucide/angular';
import { courseTint, UNSORTED_AREA_ID, type LibraryDocument } from '../../../shared/library';
import type { MainChatRequest } from '../../../shared/learning';
import { ConversationThreadComponent } from '../../app/conversation-thread.component';
import { revealInPlaces } from '../../app/explorer.component';
import { NavigationService } from '../../app/navigation.service';
import { areaPath, unsortedPath, workspacePath } from '../../app/routes';
import { AppLinkComponent } from '../../components/app-link.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import type { BreadcrumbItem } from '../../components/ui/breadcrumb.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UI_MENU } from '../../components/ui/menu.component';
import { LearningStore } from '../../learning.store';
import { PlacePickerComponent } from '../organize/place-picker.component';
import { OrganizeStore, type PlaceChoice } from '../organize/organize.store';
import { DeskComponent } from '../workspace/desk.component';
import { DeleteDialogComponent } from './delete-dialog.component';
import { LibraryStore } from './library.store';
import { NameDialogComponent } from './name-dialog.component';
import { injectLibraryNavigate } from './navigate';
import type { Discussion } from './passage-chat.component';
import { placePath, readLibraryRoute, resourcePath } from './paths';
import { ReaderComponent } from './reader.component';

function revealMessage(id: string) {
  let tries = 0;
  const step = () => {
    const element = window.document.getElementById('main-message-' + id);
    if (element?.offsetParent) element.scrollIntoView({ block: 'nearest' });
    else if (++tries < 30) window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

/**
 * LibraryView (`view:library`): the reader for /library/:courseId/documents/:documentId, inside its workspace's Desk with the
 * workspace conversation beside it, or alone for Unsorted. Other /library paths redirect. Passage questions go to the main
 * conversation; "Reveal in Places" selects the document in the Places explorer.
 */
@Component({
  selector: 'app-library-view',
  imports: [
    ConversationThreadComponent, AppLinkComponent, PageHeaderComponent, UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, ...UI_MENU,
    PlacePickerComponent, DeskComponent, DeleteDialogComponent, NameDialogComponent, ReaderComponent,
    LucideArrowRight, LucideFolderInput, LucideFolderOpen, LucidePencil, LucideTrash2,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (!library.data()) {
      <section class="page">
        <header appPageHeader title="Library"></header>
        @if (library.loadError()) {
          <div appUiAlert variant="destructive" class="library-load-error">
            <p>{{ library.loadError() }}</p>
            <button appUiButton variant="outline" (click)="library.refresh()">Try again</button>
          </div>
        } @else {
          <div class="library-loading" role="status" aria-label="Loading library"><app-ui-imprint-loader [size]="48" /></div>
        }
      </section>
    } @else if (redirect()) {
    } @else if (document(); as document) {
      @for (key of [document.id]; track key) {
        <ng-template #items>
          <button appUiMenuItem (click)="renaming.set(true)"><svg lucidePencil [size]="16" />Rename…</button>
          <button appUiMenuItem (click)="moving.set(true)"><svg lucideFolderInput [size]="16" />Move to…</button>
          <button appUiMenuItem (click)="reveal(document)"><svg lucideFolderOpen [size]="16" />Reveal in Places</button>
          <app-ui-menu-separator />
          <button appUiMenuItem class="reader-menu-danger" (click)="deleting.set(true)"><svg lucideTrash2 [size]="16" />Remove…</button>
        </ng-template>
        @if (workspace(); as workspace) {
          @for (id of [workspace.id]; track id) {
            <ng-template #center let-toggle let-showThread="showThread">
              <section appReader [document]="document" [placeTitle]="workspace.title" [trail]="trail()" [initialPage]="route().page"
                [discussion]="workspaceDiscussion(showThread, workspace.id)" [menuItems]="items" [toolbarEnd]="toggle" [showConversation]="showThread"></section>
            </ng-template>
            <app-desk [reading]="true" [center]="center"><app-conversation-thread [workspaceId]="workspace.id" /></app-desk>
          }
        } @else {
          <section appReader [document]="document" placeTitle="Unsorted" [trail]="trail()" [initialPage]="route().page" [discussion]="discussion" [menuItems]="items"></section>
        }
        <app-place-picker [(open)]="moving" [currentWorkspaceId]="document.workspaceId" [pick]="place" />
        <app-name-dialog [(open)]="renaming" heading="Rename" label="Title" [initial]="document.title" action="Save" [submit]="rename" />
        <app-delete-dialog [(open)]="deleting" [title]="document.title" [confirm]="remove" />
      }
    } @else {
      <section class="page">
        <header appPageHeader title="Document not found"></header>
        <a appLink="/" variant="outline">Home<svg lucideArrowRight [size]="16" /></a>
      </section>
    }`,
})
export class LibraryViewComponent {
  protected readonly library = inject(LibraryStore);
  private readonly organize = inject(OrganizeStore);
  private readonly navigation = inject(NavigationService);
  private readonly learning = inject(LearningStore);
  private readonly go = injectLibraryNavigate();

  protected readonly route = computed(() => { const { pathname, search } = this.navigation.location(); return readLibraryRoute(pathname, search); });
  protected readonly document = computed(() => { const id = this.route().documentId; return id ? this.library.data()?.documents.find(item => item.id === id) : undefined; });
  protected readonly redirect = computed(() => {
    const data = this.library.data(), route = this.route(), document = this.document(), curriculumFilter = this.navigation.route().curriculumFilter;
    if (!data) return '';
    if (route.documentId) return document && (document.courseId ?? UNSORTED_AREA_ID) !== route.courseId ? resourcePath(document, route.page) : '';
    if (route.courseId) return route.courseId === UNSORTED_AREA_ID ? unsortedPath : areaPath(route.courseId);
    if (curriculumFilter) { const area = data.courses.find(course => course.curriculumId === curriculumFilter); return area ? areaPath(area.id) : '/'; }
    return '/';
  });
  protected readonly workspace = computed(() => { const document = this.document(); return document && this.library.data()?.workspaces.find(item => item.id === document.workspaceId); });
  private readonly area = computed(() => { const document = this.document(); return document && this.library.data()?.courses.find(course => course.id === document.courseId); });
  protected readonly trail = computed<BreadcrumbItem[]>(() => {
    const workspace = this.workspace(), area = this.area();
    return workspace && area
      ? [{ label: area.title, to: areaPath(area.id), tint: courseTint(area) }, { label: workspace.title, to: workspacePath(workspace.id) }]
      : [{ label: 'Unsorted', to: unsortedPath }];
  });

  protected readonly renaming = signal(false);
  protected readonly moving = signal(false);
  protected readonly deleting = signal(false);

  /** The main conversation, as passage questions see it; open() shows a message in Home's conversation. */
  protected readonly discussion: Discussion = {
    messages: computed(() => this.learning.data()?.messages ?? []),
    pending: this.learning.pending,
    open: id => this.navigation.go('/?message=' + encodeURIComponent(id)),
    send: (request: MainChatRequest) => {
      this.learning.deliver({ request, createdAt: new Date().toISOString(), status: 'sending' })
        .catch((failure: unknown) => console.error('The question could not be sent.', failure));
    },
  };
  /** Inside a workspace, opening a message shows the Desk's conversation margin and scrolls to it. Cached per Desk callback. */
  private readonly discussions = new WeakMap<() => void, Map<string, Discussion>>();
  protected workspaceDiscussion(showThread: () => void, workspaceId: string) {
    let byWorkspace = this.discussions.get(showThread);
    if (!byWorkspace) this.discussions.set(showThread, byWorkspace = new Map());
    let discussion = byWorkspace.get(workspaceId);
    if (!discussion) {
      discussion = { ...this.discussion, workspaceId, open: id => { showThread(); revealMessage(id); } };
      byWorkspace.set(workspaceId, discussion);
    }
    return discussion;
  }

  constructor() {
    effect(() => {
      const redirect = this.redirect();
      if (redirect) untracked(() => void this.go(redirect, true));
    });
    // A different document gets fresh dialogs, like React's key on DocumentActions.
    const documentId = computed(() => this.document()?.id);
    effect(() => {
      documentId();
      untracked(() => { this.renaming.set(false); this.moving.set(false); this.deleting.set(false); });
    });
  }

  protected reveal(document: LibraryDocument) { revealInPlaces({ documentId: document.id }); }
  protected readonly place = (choice: PlaceChoice) => this.organize.place(this.document()!.id, choice);
  protected readonly rename = (title: string) => this.library.renameDocument(this.document()!.id, title);
  protected readonly remove = async (keepItems: boolean) => {
    const document = this.document()!, back = placePath(document);
    await this.library.removeDocument(document.id, keepItems);
    void this.go(back, true);
  };
}
