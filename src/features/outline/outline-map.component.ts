import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, untracked, viewChild } from '@angular/core';
import { Markmap } from 'markmap-view';
import type { INode, IPureNode } from 'markmap-common';
import type { OutlineNode } from '../../../shared/canvas';
import { courseTint, UNSORTED_AREA_ID, type LibraryView } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { RouteState } from '../../app/route-state.service';
import { areaPath, unsortedPath, withPreview, workspacePath } from '../../app/routes';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiEmptyStateComponent } from '../../components/ui/empty-state.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { injectLibraryNavigate } from '../library/navigate';
import { resourcePath } from '../library/paths';
import { learningParam } from '../learnings/learnings';
import { injectOutline, type OutlineScope } from './outline-api';

const ROW_PX = 30;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const idOf = (node: OutlineNode) => node.id.slice(node.id.indexOf(':') + 1);

function pathOf(node: OutlineNode, library: LibraryView): string | undefined {
  if (node.hidden) return undefined;
  if (node.kind === 'area') return idOf(node) === UNSORTED_AREA_ID ? unsortedPath : areaPath(idOf(node));
  if (node.kind === 'workspace') return workspacePath(idOf(node));
  const document = library.documents.find(item => item.id === node.documentId);
  if (!document) return undefined;
  if (node.kind === 'learning' && node.learningId && document.workspaceId) return workspacePath(document.workspaceId) + '?' + learningParam + '=' + encodeURIComponent(node.learningId);
  return resourcePath(document, node.kind === 'document' ? undefined : node.page);
}

function toMarkmap(node: OutlineNode, href: (node: OutlineNode) => string | undefined): IPureNode {
  const link = href(node);
  const content = node.label === undefined ? '<span class="outline-blank"></span>'
    : link ? `<a href="${escapeHtml(link)}" data-kind="${node.kind}">${escapeHtml(node.label)}</a>` : `<span data-kind="${node.kind}">${escapeHtml(node.label)}</span>`;
  return { content, children: node.children.map(child => toMarkmap(child, href)) };
}

/** Markmap draws children before parents; put nodes back in outline order so keyboard focus moves from root to leaves. */
function inReadingOrder(svg: SVGSVGElement) {
  const nodes = [...svg.querySelectorAll<SVGGElement & { __data__?: INode }>('g.markmap-node')];
  const parent = nodes[0]?.parentNode;
  if (!parent) return;
  for (const node of nodes.sort((a, b) => (a.__data__?.state.id ?? 0) - (b.__data__?.state.id ?? 0))) parent.appendChild(node);
}

const leaves = (node: OutlineNode): number => node.children.length ? node.children.reduce((sum, child) => sum + leaves(child), 0) : 1;

function tintOf(root: OutlineNode, library: LibraryView) {
  const areaId = root.kind === 'workspace' ? library.workspaces.find(workspace => workspace.id === idOf(root))?.areaId : idOf(root);
  const area = library.courses.find(course => course.id === areaId);
  return area ? courseTint(area) : undefined;
}

/** One root's branches drawn by markmap; in-app links navigate without a reload. */
@Component({
  selector: 'app-outline-branches',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<svg #svg class="outline-svg" [style.height.px]="height()"></svg>`,
})
export class OutlineBranchesComponent {
  readonly root = input.required<OutlineNode>();
  readonly library = input.required<LibraryView>();
  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly go = injectLibraryNavigate();
  private readonly routeState = inject(RouteState);
  protected readonly height = computed(() => Math.max(160, leaves(this.root()) * ROW_PX + 32));
  private readonly data = computed(() => {
    const library = this.library(), search = this.routeState.location().search;
    return JSON.stringify(toMarkmap(this.root(), node => {
      const path = pathOf(node, library);
      return path && withPreview(path, search);
    }));
  });

  constructor() {
    const open = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const url = new URL(link.href);
      void this.go(url.pathname + url.search);
    };
    effect(onCleanup => {
      const node = this.svg().nativeElement;
      const data = this.data();
      untracked(() => {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let map: Markmap | undefined, live = true;
        const draw = async () => {
          if (!live) return;
          map = Markmap.create(node, { autoFit: true, zoom: false, pan: false, duration: reduced ? 0 : 300, maxWidth: 280, paddingX: 8,
            spacingVertical: 8, spacingHorizontal: 72, initialExpandLevel: -1, maxInitialScale: 1, color: () => 'var(--outline-ink)' });
          try {
            await map.setData(JSON.parse(data) as IPureNode);
            if (live) inReadingOrder(node);
          } catch (error) { console.error('The outline could not be drawn.', error); }
        };
        void document.fonts.ready.then(draw, draw);
        node.addEventListener('click', open);
        onCleanup(() => { live = false; node.removeEventListener('click', open); map?.destroy(); node.replaceChildren(); });
      });
    });
  }
}

/** The learnings of an area or workspace as one markmap per root. */
@Component({
  selector: 'app-outline-map',
  imports: [UiAlertComponent, UiCardDirective, UiEmptyStateComponent, UiImprintLoaderComponent, OutlineBranchesComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (outline.error()) {
      <div appUiAlert variant="destructive">{{ errorText(outline.error()) }}</div>
    } @else if (!outline.hasValue()) {
      <div class="loading-screen page-loading" role="status" aria-label="Loading"><app-ui-imprint-loader [size]="48" /></div>
    } @else if (!outline.value().length) {
      <section appUiEmptyState [title]="'No learnings yet'"></section>
    } @else {
      <div class="outline-maps">
        @for (root of outline.value(); track root.id) {
          <section appUiCard [tint]="tint(root)" class="outline-map" [attr.aria-label]="root.label ?? null">
            <app-outline-branches [root]="root" [library]="library()" />
          </section>
        }
      </div>
    }`,
})
export class OutlineMapComponent {
  readonly scope = input.required<OutlineScope>();
  readonly library = input.required<LibraryView>();
  protected readonly outline = injectOutline(() => this.scope());
  protected readonly errorText = errorText;
  protected tint(root: OutlineNode) { return tintOf(root, this.library()); }
}
