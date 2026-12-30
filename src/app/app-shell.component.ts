import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  LucideArrowLeft, LucideArrowRight, LucideChevronLeft, LucideChevronsLeft, LucideClipboardCheck, LucideDynamicIcon, LucideEllipsisVertical,
  LucideFileText, LucideFolderTree, LucideHouse, LucideInbox, LucidePanelLeft, LucidePlus, LucidePuzzle, LucideSearch, LucideSettings2,
  LucideWaypoints, LucideX, type LucideIconInput,
} from '@lucide/angular';
import { courseTint, type CourseTint, type LibraryCourse } from '../../shared/library';
import { AppLinkComponent } from '../components/app-link.component';
import { UiCourseDotDirective } from '../components/ui/badge.component';
import { UiButtonComponent } from '../components/ui/button.component';
import { UiImprintWordmarkComponent } from '../components/ui/imprint-mark.component';
import { UiShortcutComponent } from '../components/ui/kbd.component';
import { UI_MENU } from '../components/ui/menu.component';
import { UI_SHEET } from '../components/ui/sheet.component';
import { UiTooltipDirective } from '../components/ui/tooltip.directive';
import { displayTitle } from '../lib/titles';
import { appStorage } from '../storage';
import { ExplorerComponent, revealEvent, type RevealTarget } from './explorer.component';
import { NavigationService } from './navigation.service';
import { RouteState } from './route-state.service';
import { areaPath, labels, readRoute, unsortedPath, workspacePath } from './routes';
import { SHELL_LIBRARY, SHELL_PLUGINS } from './shell-ports';
import { placesKeys, ShortcutsService } from './shortcuts.service';
import { TabsStore, type Tab } from './tabs.store';
import { TopBarService } from './top-bar.service';
import { UiToasterComponent } from '../components/ui/toaster.component';
import { StatusBarComponent } from '../features/notifications/status-bar.component';

type ShellView = {
  id: string; label: string; icon: LucideIconInput; to?: string; run?: () => void;
  current?: boolean; dot?: boolean; count?: number; keys?: readonly string[];
};
type TabIcon = { kind: 'file' | 'puzzle' | 'house' | 'inbox' } | { kind: 'tint'; tint: CourseTint } | null;

/**
 * Imprint's frame (AppShell): the rail of views and places (a strip when hidden, a drawer on mobile), tabs or a top bar,
 * and the page sheet. The page is the default content; dialogs and palettes go in `[slot=overlays]`.
 */
@Component({
  selector: 'app-shell',
  imports: [
    NgTemplateOutlet, StatusBarComponent, UiToasterComponent, AppLinkComponent, UiButtonComponent, UiCourseDotDirective, UiImprintWordmarkComponent, UiShortcutComponent,
    UiTooltipDirective, ...UI_MENU, ...UI_SHEET, ExplorerComponent, LucideDynamicIcon, LucideArrowLeft, LucideArrowRight, LucideChevronLeft,
    LucideChevronsLeft, LucideEllipsisVertical, LucideFileText, LucideHouse, LucideInbox, LucidePanelLeft, LucidePlus, LucidePuzzle, LucideSettings2, LucideX,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [TabsStore],
  host: { style: 'display: contents' },
  templateUrl: './app-shell.component.html',
})
export class AppShellComponent {
  readonly waiting = input(false);
  readonly dueCount = input(0);
  readonly showMap = input(false);
  readonly learnerName = input<string>();
  readonly currentWorkspaceId = input<string>();
  readonly currentAreaId = input<string>();
  readonly currentDocumentId = input<string>();
  readonly search = output<void>();
  readonly newArea = output<void>();
  readonly newWorkspace = output<LibraryCourse>();

  protected readonly navigation = inject(NavigationService);
  protected readonly tabs = inject(TabsStore);
  private readonly routeState = inject(RouteState);
  private readonly library = inject(SHELL_LIBRARY);
  private readonly plugins = inject(SHELL_PLUGINS);
  private readonly topBarService = inject(TopBarService);
  protected readonly shellLibrary = this.library;
  protected readonly narrow = this.topBarService.narrow;
  protected readonly topBar = this.topBarService.config;
  protected readonly placesKeys = placesKeys;
  protected readonly view = this.navigation.view;
  protected readonly railOpen = signal(appStorage.getItem('imprint:explorer') !== 'closed');
  protected readonly drawerOpen = signal(false);
  protected readonly reveal = signal<{ target: RevealTarget; at: number } | null>(null);
  private readonly rail = viewChild<ElementRef<HTMLElement>>('rail');

  // useHistoryEdges: Back/Forward are enabled from the history entry index and the furthest index reached.
  private readonly furthest = signal(0);
  protected readonly canBack = computed(() => this.routeState.location().index > 0);
  protected readonly canForward = computed(() => this.routeState.location().index < this.furthest());

  protected readonly current = computed(() => ({
    documentId: this.currentDocumentId(), workspaceId: this.currentWorkspaceId(), areaId: this.currentAreaId(), unsorted: this.view() === 'unsorted',
  }));

  protected readonly views = computed<ShellView[]>(() => {
    const view = this.view();
    return [
      { id: 'search', label: 'Search', icon: LucideSearch, run: () => this.search.emit(), keys: ['mod', 'k'] },
      { id: 'home', label: 'Home', icon: LucideHouse, to: '/', current: view === 'home', dot: this.waiting() },
      { id: 'review', label: 'Review', icon: LucideClipboardCheck, to: '/review', current: view === 'review', count: this.dueCount() },
      ...(this.showMap() ? [{ id: 'map', label: 'Map', icon: LucideWaypoints, to: '/map', current: view === 'map' }] : []),
    ];
  });
  protected readonly bottomViews = computed<ShellView[]>(() => {
    const views = this.views();
    return [views[1], { id: 'places', label: 'Places', icon: LucideFolderTree, run: () => this.drawerOpen.set(true) }, views[0], views[2]];
  });

  private readonly reading = computed(() => {
    const id = this.currentDocumentId();
    return id ? this.library.data()?.documents.find(item => item.id === id) : undefined;
  });
  private readonly parent = computed(() => {
    const reading = this.reading(), view = this.view(), areaId = this.currentAreaId();
    return reading ? (reading.workspaceId ? workspacePath(reading.workspaceId) : unsortedPath)
      : view === 'workspace' ? (areaId ? areaPath(areaId) : '/')
      : view === 'home' ? undefined : '/';
  });
  protected readonly placeTitle = computed(() => {
    const reading = this.reading(), view = this.view(), data = this.library.data();
    if (reading) return displayTitle(reading.title);
    if (view === 'workspace') return data?.workspaces.find(item => item.id === this.currentWorkspaceId())?.title;
    if (view === 'area') return data?.courses.find(item => item.id === this.currentAreaId())?.title;
    if (view === 'plugin') return this.describe({ id: '', href: this.routeState.location().pathname }).label;
    return labels[view];
  });
  protected readonly up = computed(() => this.topBar()?.up ?? this.parent());
  protected readonly upLabel = computed(() => {
    const up = this.up();
    if (!up) return '';
    const url = new URL(up, 'http://imprint.local');
    return 'Up to ' + this.describe({ id: '', href: url.pathname + url.search }).label;
  });
  /** Open tabs with their labels; a repeated label ("Home", "Home") gets a number so the tabs can be told apart. */
  protected readonly tabItems = computed(() => {
    const seen = new Map<string, number>();
    return this.tabs.tabs().map(tab => {
      const described = this.describe(tab);
      const occurrence = (seen.get(described.label) ?? 0) + 1;
      seen.set(described.label, occurrence);
      return { tab, ...described, detail: occurrence > 1 ? String(occurrence) : '' };
    });
  });

  constructor() {
    effect(() => appStorage.setItem('imprint:explorer', this.railOpen() ? 'open' : 'closed'));
    effect(() => {
      const { index } = this.routeState.location();
      const pop = untracked(this.routeState.navigationType) === 'pop';
      untracked(() => this.furthest.update(furthest => pop ? Math.max(furthest, index) : index));
      // A navigation closes the mobile drawer.
      untracked(() => this.drawerOpen.set(false));
    });
    const onReveal = (event: Event) => {
      if (untracked(this.narrow)) this.drawerOpen.set(true); else this.railOpen.set(true);
      this.reveal.set({ target: (event as CustomEvent<RevealTarget>).detail ?? {}, at: Date.now() });
    };
    window.addEventListener(revealEvent, onReveal);
    inject(ShortcutsService).register({
      open: target => this.navigation.go(this.navigation.sectionHref(target)),
      quickSwitch: () => this.search.emit(),
      places: () => this.togglePlaces(),
    });
    inject(DestroyRef).onDestroy(() => window.removeEventListener(revealEvent, onReveal));
  }

  private togglePlaces() {
    if (this.narrow()) { this.drawerOpen.update(open => !open); return; }
    if (this.railOpen() && this.rail()?.nativeElement.contains(document.activeElement)) { this.railOpen.set(false); return; }
    this.railOpen.set(true);
    this.reveal.set({ target: {}, at: Date.now() });
  }

  protected describe(tab: Tab): { label: string; icon: TabIcon } {
    const data = this.library.data();
    const tintOf = (id?: string): TabIcon => {
      const area = data?.courses.find(item => item.id === id);
      return area ? { kind: 'tint', tint: courseTint(area) } : null;
    };
    const url = new URL(tab.href, 'http://imprint.local');
    const parsed = readRoute(url.pathname, url.search);
    if (parsed.documentId) {
      const document = data?.documents.find(item => item.id === parsed.documentId);
      return { label: document ? displayTitle(document.title) : 'Resource', icon: { kind: 'file' } };
    }
    if (parsed.workspaceId) {
      const workspace = data?.workspaces.find(item => item.id === parsed.workspaceId);
      return { label: workspace?.title ?? labels.workspace, icon: tintOf(workspace?.areaId) };
    }
    if (parsed.areaId) return { label: data?.courses.find(item => item.id === parsed.areaId)?.title ?? labels.area, icon: tintOf(parsed.areaId) };
    if (parsed.pluginId) return { label: this.plugins.viewTitle(parsed.pluginId, parsed.pluginViewId ?? '') ?? labels.plugin, icon: { kind: 'puzzle' } };
    if (parsed.view === 'home') return { label: labels.home, icon: { kind: 'house' } };
    if (parsed.view === 'unsorted') return { label: labels.unsorted, icon: { kind: 'inbox' } };
    if (parsed.view) return { label: labels[parsed.view], icon: null };
    return { label: labels.home, icon: null };
  }

  protected accessibleName(item: ShellView) {
    return item.label + (item.count ? `, ${item.count} due` : '') + (item.dot ? ', something is waiting' : '');
  }

  protected runView(item: ShellView) {
    this.drawerOpen.set(false);
    item.run?.();
  }

  protected closeDrawer() {
    this.drawerOpen.set(false);
  }

  protected openInNewTab(href: string) {
    this.drawerOpen.set(false);
    this.tabs.openInNewTab(href);
  }

  protected createArea() {
    this.drawerOpen.set(false);
    this.newArea.emit();
  }

  protected createWorkspace(area: LibraryCourse) {
    this.drawerOpen.set(false);
    this.newWorkspace.emit(area);
  }

  protected auxClose(event: MouseEvent, id: string) {
    if (event.button !== 1) return;
    event.preventDefault();
    this.tabs.close(id);
  }

  protected back() { window.history.back(); }
  protected forward() { window.history.forward(); }
}
