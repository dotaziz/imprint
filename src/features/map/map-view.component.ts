import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router } from '@angular/router';
import { UNSORTED_AREA_ID, type LibraryDocument } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { RouteState } from '../../app/route-state.service';
import { areaPath, practicePath, unsortedPath, workspacePath } from '../../app/routes';
import { AppLinkComponent } from '../../components/app-link.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiEmptyStateComponent } from '../../components/ui/empty-state.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../components/ui/segmented-control.component';
import { UiSelectComponent, type SelectGroup, type SelectOption } from '../../components/ui/select.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { ConnectDialogComponent, type Idea } from '../connections/connect-dialog.component';
import { learningParam } from '../learnings/learnings';
import { injectKnownTags } from '../learnings/tags';
import { LibraryStore } from '../library/library.store';
import { resourcePath } from '../library/paths';
import { OutlineMapComponent } from '../outline/outline-map.component';
import {
  buildRooms, inPeriod, loadMap, periodStart, scopeRooms,
  type IdeaState, type MapIdea, type MapIdeaWire, type MapLink, type MapRoom, type MapScope, type Period,
} from './map-data';
import { MapLinksComponent, type Drag } from './map-links.component';

const periods: (SelectOption & { value: Period; none: string })[] = [
  { value: 'all', label: 'All time', none: 'No learnings yet' }, { value: 'month', label: 'This month', none: 'None this month' }, { value: 'week', label: 'This week', none: 'None this week' },
];
type MapMode = 'plan' | 'list' | 'outline';
const modes: SegmentedOption<MapMode>[] = [{ value: 'plan', label: 'Plan' }, { value: 'list', label: 'List' }, { value: 'outline', label: 'Outline' }];

const key: { state: IdeaState; label: string }[] = [
  { state: 'remembered', label: 'Remembered' }, { state: 'learned', label: 'Not yet recalled' }, { state: 'due', label: 'Due' },
];
const stateLabel = new Map(key.map(entry => [entry.state, entry.label]));

const ALL = 'all';
const WORKSPACE = 'workspace:';
const DRAG_START_PX = 6;

function roomPath(room: MapRoom) { return room.id === UNSORTED_AREA_ID ? unsortedPath : areaPath(room.id); }

/** Due ideas carry no title, so the map never gives an answer away. */
const ideaLabel = (idea: MapIdea) => idea.state === 'due' ? 'Due' : idea.title ?? '';

type ListGroup = { id: string; title: string; path: string; ideas: MapIdea[]; due: number };

@Component({
  selector: 'section[appMapView]',
  imports: [
    NgTemplateOutlet, AppLinkComponent, PageHeaderComponent, UiAlertComponent, UiCourseDotDirective, UiCardDirective, UiEmptyStateComponent, UiImprintLoaderComponent,
    UiSegmentedControlComponent, UiSelectComponent, UiTooltipDirective, ConnectDialogComponent, OutlineMapComponent, MapLinksComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'page map-page' },
  templateUrl: './map-view.component.html',
})
export class MapViewComponent {
  private readonly library = inject(LibraryStore);
  private readonly router = inject(Router);
  private readonly routeState = inject(RouteState);

  protected readonly ideas = signal<MapIdeaWire[] | null | undefined>(undefined);
  protected readonly links = signal<MapLink[]>([]);
  protected readonly pair = signal<{ from: Idea; to: Idea } | null>(null);
  private readonly tick = signal(0);
  protected readonly tag = signal('');
  protected readonly tags = injectKnownTags();
  protected readonly error = signal('');
  protected readonly period = signal<Period>('month');
  protected readonly dragging = signal<Drag | null>(null);
  protected readonly plan = viewChild<ElementRef<HTMLDivElement>>('plan');

  protected readonly modes = modes;
  protected readonly periods = periods;
  protected readonly key = key;
  protected readonly ALL = ALL;
  protected readonly roomPath = roomPath;
  protected readonly workspacePath = workspacePath;
  protected readonly ideaLabel = ideaLabel;

  protected readonly data = this.library.data;
  private readonly params = computed(() => new URLSearchParams(this.routeState.location().search));
  protected readonly mode = computed<MapMode>(() => modes.find(option => option.value === this.params().get('view'))?.value ?? 'plan');
  protected readonly outlined = computed(() => this.mode() === 'outline');
  protected readonly workspace = computed(() => this.data()?.workspaces.find(item => item.id === this.params().get('workspace')));
  protected readonly area = computed(() => this.data()?.courses.find(item => item.id === (this.workspace()?.areaId ?? this.params().get('area')))
    ?? (this.params().get('area') === UNSORTED_AREA_ID ? { id: UNSORTED_AREA_ID } : undefined));
  private readonly scope = computed<MapScope>(() => ({ areaId: this.area()?.id, workspaceId: this.workspace()?.id }));
  protected readonly outlineScope = computed(() => { const workspace = this.workspace(), area = this.area(); return workspace ? { workspaceId: workspace.id } : area ? { courseId: area.id } : {}; });

  protected readonly rooms = computed(() => { const data = this.data(); return data ? buildRooms(data, this.ideas() ?? null) : []; });
  private readonly documents = computed(() => new Map((this.data()?.documents ?? []).map(document => [document.id, document])));
  protected readonly shown = computed(() => scopeRooms(this.rooms(), this.scope()));
  protected readonly start = computed(() => periodStart(this.period()));
  protected readonly none = computed(() => periods.find(option => option.value === this.period())!.none);
  private readonly byId = computed(() => new Map((this.ideas() ?? []).map(idea => [idea.id, idea])));
  protected readonly layout = computed(() => `${this.area()?.id ?? ALL}:${this.workspace()?.id ?? ''}:${this.period()}:${this.ideas()?.length ?? 0}`);

  protected readonly scopeValue = computed(() => { const workspace = this.workspace(); return workspace ? WORKSPACE + workspace.id : this.area()?.id ?? ALL; });
  /** Areas with their workspaces beneath them, so the map and its outline can narrow to either. */
  protected readonly scopeGroups = computed<SelectGroup[]>(() => [
    { options: [{ value: ALL, label: 'All areas' }] },
    ...this.rooms().map(room => ({ options: [{ value: room.id, label: room.title }, ...room.workspaces.map(workspace => ({ value: WORKSPACE + workspace.id, label: workspace.title }))] })),
  ]);
  protected readonly tagOptions = computed<SelectOption[]>(() => [{ value: ALL, label: 'All topics' }, ...this.tags().map(item => ({ value: item, label: item }))]);

  protected readonly listRooms = computed(() => this.shown().map(room => {
    const start = this.start();
    const groups: ListGroup[] = [...room.workspaces.map(workspace => ({ id: workspace.id, title: workspace.title, path: workspacePath(workspace.id), ideas: workspace.ideas })),
      ...(room.floor.length ? [{ id: room.id + ':floor', title: '', path: roomPath(room), ideas: room.floor }] : [])]
      .map(group => ({ ...group, ideas: group.ideas.filter(idea => inPeriod(idea, start)) })).filter(group => group.ideas.length)
      .map(group => ({ ...group, due: group.ideas.filter(idea => idea.state === 'due').length }));
    const any = room.workspaces.some(workspace => workspace.ideas.length) || room.floor.length > 0;
    return { room, groups, any };
  }));

  constructor() {
    effect(onCleanup => {
      const tag = this.tag();
      this.tick();
      let live = true;
      loadMap(tag).then(result => { if (live) { this.ideas.set(result.ideas); this.links.set(result.links); } },
        failure => { if (live) { this.ideas.set(null); this.error.set(errorText(failure)); } });
      onCleanup(() => { live = false; });
    });

    // useDotDrag: dragging one dot onto another starts a connection; due dots stay unlabelled, so they are never ends.
    effect(onCleanup => {
      const node = this.plan()?.nativeElement;
      if (!node) return;
      untracked(() => onCleanup(this.watchDrags(node)));
    });
  }

  protected inPeriod(idea: MapIdea) { return inPeriod(idea, this.start()); }
  protected anyInPeriod(ideas: MapIdea[]) { return ideas.some(idea => inPeriod(idea, this.start())); }
  protected nudge(idea: MapIdea) { return `${idea.nudge.x * 3}px ${idea.nudge.y * 3}px`; }
  protected dotLabel(idea: MapIdea) { const label = ideaLabel(idea); return idea.state === 'due' ? label : `${label}, ${stateLabel.get(idea.state)!.toLowerCase()}`; }
  protected duePath(room: MapRoom) { return practicePath(room.id === UNSORTED_AREA_ID ? undefined : room.id); }
  protected nonDue(ideas: MapIdea[]) { return ideas.filter(idea => idea.state !== 'due'); }

  protected target(idea: MapIdea, fallback: string) {
    if (idea.state === 'due') return practicePath(idea.courseId === UNSORTED_AREA_ID ? undefined : idea.courseId);
    const document: LibraryDocument | undefined = idea.documentId ? this.documents().get(idea.documentId) : undefined;
    if (idea.learningId && idea.workspaceId) return workspacePath(idea.workspaceId) + '?' + learningParam + '=' + encodeURIComponent(idea.learningId);
    return document ? resourcePath(document) : fallback;
  }

  private setQuery(changes: { view?: MapMode; scope?: MapScope }) {
    const location = this.routeState.location();
    const next = new URLSearchParams(location.search);
    const view = changes.view ?? this.mode();
    if (view === 'plan') next.delete('view'); else next.set('view', view);
    if (changes.scope) {
      next.delete('area'); next.delete('workspace');
      if (changes.scope.workspaceId) next.set('workspace', changes.scope.workspaceId);
      else if (changes.scope.areaId) next.set('area', changes.scope.areaId);
    }
    const query = next.toString();
    void this.router.navigateByUrl(location.pathname + (query ? '?' + query : ''), { replaceUrl: true });
  }
  protected setMode(value: MapMode | null) { if (value) this.setQuery({ view: value }); }
  protected setScope(value: string) {
    this.setQuery({ scope: value.startsWith(WORKSPACE) ? { workspaceId: value.slice(WORKSPACE.length) } : value === ALL ? {} : { areaId: value } });
  }
  protected setTag(value: string) { this.tag.set(value === ALL ? '' : value); }
  protected setPeriod(value: string) { this.period.set(value as Period); }
  protected closePair(open: boolean) { if (!open) this.pair.set(null); }
  protected connected() { this.tick.update(value => value + 1); }

  private drop(fromId: string, toId: string) {
    const from = this.byId().get(fromId), to = this.byId().get(toId);
    if (from?.title && to?.title) this.pair.set({ from: { ref: { kind: 'concept', id: from.id }, title: from.title }, to: { ref: { kind: 'concept', id: to.id }, title: to.title } });
  }

  private watchDrags(node: HTMLElement) {
    const dot = (target: EventTarget | Element | null) => (target instanceof Element ? target.closest<HTMLElement>('.map-dot[data-idea]:not([data-state="due"])') : null);
    let start: { from: string; x: number; y: number } | null = null, moved = false;
    const move = (event: PointerEvent) => {
      if (!start) return;
      if (!moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_START_PX) return;
      moved = true;
      const box = node.getBoundingClientRect();
      this.dragging.set({ from: start.from, x: event.clientX - box.left, y: event.clientY - box.top });
    };
    const up = (event: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const from = start?.from;
      start = null; this.dragging.set(null);
      if (!moved || !from) return;
      // The drag ends with a click on the dot it started from; swallow it so the dot's link does not open.
      const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      const to = dot(document.elementFromPoint(event.clientX, event.clientY))?.dataset['idea'];
      if (event.type === 'pointerup' && to && to !== from) this.drop(from, to);
    };
    const down = (event: PointerEvent) => {
      const source = dot(event.target);
      if (!source || event.button !== 0) return;
      start = { from: source.dataset['idea']!, x: event.clientX, y: event.clientY }; moved = false;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    node.addEventListener('pointerdown', down);
    return () => { node.removeEventListener('pointerdown', down); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }
}
