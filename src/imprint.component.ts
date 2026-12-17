import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideArrowRight, LucideFileText, LucidePlus, LucideUpload } from '@lucide/angular';
import { courseTint, type LibraryCourse } from '../shared/library';
import { AppContext } from './app/app-context.service';
import { AppShellComponent } from './app/app-shell.component';
import { AppStateStore } from './app/app-state.store';
import { ConversationThreadComponent } from './app/conversation-thread.component';
import { revealInPlaces, unsortedCount } from './app/explorer.component';
import { featureEffects } from './app/feature-registry';
import { FeatureSlotComponent } from './app/feature-slot.component';
import { NavigationService } from './app/navigation.service';
import { injectPageScroll } from './app/page-scroll';
import { areaPath, labels, mapPath, unsortedPath, workspacePath } from './app/routes';
import { SHELL_LIBRARY, SHELL_MAP, SHELL_PLUGINS, SHELL_PRACTICE, SHELL_SEARCH, SHELL_UPLOAD, SHELL_WAITING } from './app/shell-ports';
import { placesKeys, sectionKeys } from './app/shortcuts.service';
import { AppLinkComponent } from './components/app-link.component';
import { PageHeaderComponent } from './components/page-header.component';
import { UiAlertComponent } from './components/ui/alert.component';
import { UiButtonComponent } from './components/ui/button.component';
import { UiCommandPaletteComponent, type Command } from './components/ui/command-palette.component';
import { UiImprintLoaderComponent } from './components/ui/imprint-mark.component';
import { LearningStore } from './learning.store';
import { displayTitle } from './lib/titles';
import { resourcePath } from './features/library/paths';

const memoryTools = ['workspace_write', 'workspace_edit', 'workspace_move', 'workspace_delete'];

/**
 * App.tsx: wires the stores to the frame, picks the page for the route, and owns the palette and the app-wide dialogs.
 * Rendered by the catch-all route (app.routes.ts). Feature pages render through <app-feature-slot> (feature-registry.ts).
 */
@Component({
  selector: 'app-imprint',
  imports: [
    NgTemplateOutlet, AppShellComponent, ConversationThreadComponent, FeatureSlotComponent, AppLinkComponent, PageHeaderComponent, UiAlertComponent, UiButtonComponent,
    UiCommandPaletteComponent, UiImprintLoaderComponent, LucideArrowRight,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './imprint.component.html',
})
export class ImprintComponent {
  protected readonly navigation = inject(NavigationService);
  protected readonly appState = inject(AppStateStore);
  protected readonly learning = inject(LearningStore);
  protected readonly context = inject(AppContext);
  protected readonly library = inject(SHELL_LIBRARY);
  protected readonly practice = inject(SHELL_PRACTICE);
  protected readonly map = inject(SHELL_MAP);
  protected readonly upload = inject(SHELL_UPLOAD);
  private readonly waitingItems = inject(SHELL_WAITING);
  private readonly plugins = inject(SHELL_PLUGINS);
  protected readonly search = inject(SHELL_SEARCH);

  protected readonly route = this.navigation.route;
  protected readonly view = this.navigation.view;
  protected readonly creatingArea = signal(false);
  protected readonly workspaceArea = signal<LibraryCourse | null>(null);
  protected readonly paletteOpen = signal(false);
  private readonly scopeId = signal<string | undefined>(undefined);

  protected readonly waiting = computed(() => !!this.learning.data()?.unreadCount || this.waitingItems.count() > 0);
  private readonly scopeWorkspace = computed(() => this.library.data()?.workspaces.find(workspace => workspace.id === this.scopeId()));
  protected readonly scope = computed(() => {
    const workspace = this.scopeWorkspace();
    if (!workspace) return undefined;
    const area = this.library.data()?.courses.find(item => item.id === workspace.areaId);
    return { label: 'In ' + workspace.title, tint: area ? courseTint(area) : undefined, onClear: () => this.scopeId.set(undefined) };
  });

  // useRouteState: wait for the profile and the conversation, follow redirects, remember each section's place, set the title.
  private readonly loaded = computed(() => !!this.appState.state() && !!this.learning.data());
  protected readonly problem = computed(() => this.loaded() && !this.route().found ? 'Page not found' : '');
  protected readonly ready = computed(() => this.loaded() && !this.route().redirect);
  private readonly pageTitle = computed(() => {
    const view = this.route().view, reading = this.context.readingDocument();
    return view === 'workspace' ? this.context.currentWorkspace()?.title : view === 'area' ? this.context.currentArea()?.title
      : reading && displayTitle(reading.title);
  });

  protected readonly memoryRevision = computed(() => {
    const data = this.learning.data();
    return [
      ...(data?.runs.filter(run => run.status === 'complete').map(run => run.id) ?? []),
      ...(data?.events.filter(event => event.type === 'tool_result' && memoryTools.includes(event.name ?? '')).map(event => event.id) ?? []),
    ].join('|');
  });

  protected readonly commands = computed<Command[]>(() => {
    const data = this.library.data(), go = (to: string) => this.navigation.go(to);
    const areas = data?.courses ?? [];
    const tintOf = (areaId?: string) => { const area = areas.find(item => item.id === areaId); return area ? courseTint(area) : undefined; };
    const workspaces = data?.workspaces ?? [];
    const areaTitle = (areaId?: string) => areas.find(area => area.id === areaId)?.title ?? '';
    const resources = (data?.documents ?? []).filter(document => document.status === 'ready')
      .sort((a, b) => (b.position?.updatedAt ?? b.createdAt).localeCompare(a.position?.updatedAt ?? a.createdAt));
    const currentWorkspace = this.context.currentWorkspace();
    const here = currentWorkspace ? 'Add to ' + currentWorkspace.title : 'Add a file';
    const unsorted = unsortedCount(this.library);
    return [
      ...this.search.lead(),
      ...this.context.recents().slice(0, 5).map((workspace): Command => ({ id: 'recent-' + workspace.id, group: 'Recent', when: 'empty', label: workspace.title,
        tint: tintOf(workspace.areaId), onSelect: () => go(workspacePath(workspace.id)) })),
      ...resources.map((document, index): Command => ({ id: 'resource-' + document.id, group: 'Resources', label: displayTitle(document.title),
        keywords: [document.title, workspaces.find(workspace => workspace.id === document.workspaceId)?.title ?? ''], icon: LucideFileText,
        when: index < 5 ? undefined : 'query', onSelect: () => go(resourcePath(document)) })),
      ...workspaces.map((workspace): Command => ({ id: 'workspace-' + workspace.id, group: 'Places', when: 'query', label: workspace.title,
        tint: tintOf(workspace.areaId), keywords: [areaTitle(workspace.areaId)], onSelect: () => go(workspacePath(workspace.id)) })),
      ...areas.map((area): Command => ({ id: 'area-' + area.id, group: 'Places', when: 'query', label: area.title, tint: tintOf(area.id), onSelect: () => go(areaPath(area.id)) })),
      { id: 'go-home', group: 'Go to', label: 'Home', shortcut: ['g', sectionKeys.home], onSelect: () => go('/') },
      { id: 'go-review', group: 'Go to', label: 'Review', keywords: ['due', 'practice'], shortcut: ['g', sectionKeys.review], onSelect: () => go(this.navigation.sectionHref('review')) },
      ...(this.map.unlocked() ? [{ id: 'go-map', group: 'Go to', label: 'Map', onSelect: () => go(mapPath) }] : []),
      { id: 'go-settings', group: 'Go to', label: 'Settings', shortcut: ['g', sectionKeys.settings], onSelect: () => go(this.navigation.sectionHref('settings')) },
      ...(unsorted ? [{ id: 'unsorted', group: 'Go to', label: `Unsorted (${unsorted})`, keywords: ['inbox'], onSelect: () => go(unsortedPath) }] : []),
      { id: 'places', group: 'Go to', label: 'Places', shortcut: placesKeys, onSelect: () => revealInPlaces() },
      { id: 'upload', group: 'Actions', label: here, keywords: ['add', 'upload', 'file', 'resource'], icon: LucideUpload,
        onSelect: () => this.upload.pick(this.context.currentWorkspaceId()) },
      { id: 'new-area', group: 'Actions', label: 'New area', icon: LucidePlus, onSelect: () => this.creatingArea.set(true) },
      ...areas.map((area): Command => ({ id: 'new-workspace-' + area.id, group: 'Actions', label: 'New workspace in ' + area.title, icon: LucidePlus,
        onSelect: () => this.workspaceArea.set(area) })),
      ...this.plugins.commands(),
      ...this.search.tail(),
    ];
  });

  // Inputs and outputs handed to feature slots; arrow properties keep a stable identity.
  protected readonly go = (to: string) => this.navigation.go(to);
  protected readonly openHomeConversation = (id?: string) => this.context.openHomeConversation(id);
  protected readonly setActionError = (message: string) => this.appState.setActionError(message);
  protected readonly openChat = (starter: string) => this.context.openChat(starter);
  protected readonly createArea = async (title: string) => this.go(areaPath((await this.library.createCourse(title)).id));
  protected readonly createWorkspace = async (title: string) => {
    const area = this.workspaceArea();
    if (!area) return;
    this.go(workspacePath((await this.library.createWorkspace(area.id, title)).id));
  };
  protected readonly creatingAreaChange = (open: boolean) => this.creatingArea.set(open);
  protected readonly workspaceAreaChange = (open: boolean) => { if (!open) this.workspaceArea.set(null); };

  constructor() {
    // App-wide feature hooks React called in App.tsx (presence, notifications, theme).
    for (const run of featureEffects) run();

    this.search.configure({ open: this.paletteOpen, workspaceId: computed(() => this.scopeWorkspace()?.id), ask: question => this.context.ask(question) });
    effect(() => this.learning.setContext(this.context.conversationOpen(), !!this.route().view));
    effect(() => this.map.check(`${this.practice.due()}:${this.library.data()?.documents.length ?? 0}`));

    effect(() => {
      const { redirect } = this.route();
      this.navigation.location();
      if (redirect) untracked(() => this.navigation.go(redirect, true));
    });
    effect(() => {
      this.navigation.location();
      if (this.loaded() && !this.route().redirect && !this.problem()) untracked(() => this.navigation.remember());
    });
    effect(() => { document.title = `${this.problem() || this.pageTitle() || labels[this.view()]} · Imprint`; });
    effect(() => {
      this.navigation.location();
      untracked(() => this.appState.setActionError(''));
    });

    // A message can link an organise proposal the library has not loaded yet.
    const unknownProposals = computed(() => {
      const data = this.library.data();
      return (this.learning.data()?.messages ?? []).flatMap(message => message.organizeProposalIds ?? [])
        .filter(id => data && !data.proposals.some(proposal => proposal.id === id)).join('|');
    });
    effect(() => {
      if (unknownProposals()) untracked(() => void this.library.refresh().catch((error: unknown) => console.error('Could not refresh the library', error)));
    });
    injectPageScroll(this.ready);
  }

  protected togglePalette() {
    this.scopeId.set(this.context.currentWorkspaceId());
    this.paletteOpen.update(open => !open);
  }
}
