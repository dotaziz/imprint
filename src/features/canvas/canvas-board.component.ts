import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import type { Root } from 'react-dom/client';
import type { ConnectionPrompt } from '../../../shared/learnings';
import { RouteState } from '../../app/route-state.service';
import { withPreview } from '../../app/routes';
import { readPhoto } from '../../components/photos/chat-photos';
import { RelateDialogComponent } from '../connections/relate-dialog.component';
import { LibraryStore } from '../library/library.store';
import type { CanvasBoardHandle, CanvasBoardProps } from './canvas-board.react';
import { IdeaTrayComponent } from './idea-tray.component';
import type { TrayIdea } from './idea-tray';

type Island = { root: Root; render: (props: CanvasBoardProps) => void };

/**
 * One board per workspace (React's CanvasBoard). The host is the `.canvas` grid: the idea tray (Angular) on the left, the
 * React Flow island on the right, mounted into a `display: contents` element so the grid sees `.canvas-board` directly.
 * React and @xyflow/react are imported on first render, so they load only when a canvas is shown.
 */
@Component({
  selector: 'app-canvas-board',
  imports: [IdeaTrayComponent, RelateDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'canvas', '[attr.data-tray]': 'trayOpen() || null' },
  template: `<aside appIdeaTray [workspaceId]="workspaceId()" [placed]="placed()" (add)="addIdea($event)"></aside>
    <div #mount style="display: contents"></div>
    <app-relate-dialog [prompt]="prompt()" (openChange)="promptOpen($event)" (answered)="refresh()" />`,
})
export class CanvasBoardComponent {
  readonly workspaceId = input.required<string>();

  private readonly library = inject(LibraryStore);
  private readonly router = inject(Router);
  private readonly routeState = inject(RouteState);
  private readonly mount = viewChild.required<ElementRef<HTMLDivElement>>('mount');
  protected readonly trayOpen = signal(false);
  protected readonly placed = signal<Map<string, string>>(new Map());
  protected readonly prompt = signal<ConnectionPrompt | null>(null);
  private readonly island = signal<Island | null>(null);
  private handle: CanvasBoardHandle | null = null;

  // Stable callbacks, so the island's effects that depend on them do not re-run on every render.
  private readonly toggleTray = () => this.trayOpen.update(open => !open);
  private readonly href = (path: string) => withPreview(path, this.routeState.location().search);
  private readonly navigate = (path: string) => { void this.router.navigateByUrl(this.href(path)); };
  private readonly placedChange = (placed: Map<string, string>) => this.placed.set(placed);
  private readonly showPrompt = (prompt: ConnectionPrompt) => this.prompt.set(prompt);
  private readonly ready = (handle: CanvasBoardHandle | null) => { this.handle = handle; };

  constructor() {
    let destroyed = false;
    afterNextRender(() => {
      Promise.all([import('react'), import('react-dom/client'), import('./canvas-board.react')]).then(([react, client, board]) => {
        if (destroyed) return;
        const root = client.createRoot(this.mount().nativeElement);
        this.island.set({ root, render: props => root.render(react.createElement(board.CanvasBoard, props)) });
      }, error => console.error('The canvas could not be loaded.', error));
    });
    effect(() => {
      const island = this.island();
      if (!island) return;
      island.render({
        workspaceId: this.workspaceId(), library: this.library.data(), trayOpen: this.trayOpen(), toggleTray: this.toggleTray,
        href: this.href, navigate: this.navigate, readPhoto, placedChange: this.placedChange, prompt: this.showPrompt, ready: this.ready,
      });
    });
    inject(DestroyRef).onDestroy(() => {
      destroyed = true;
      const island = this.island();
      // Unmount after Angular has finished with this view; React warns about unmounting during its own render otherwise.
      if (island) queueMicrotask(() => island.root.unmount());
    });
  }

  protected addIdea(idea: TrayIdea) {
    this.handle?.addIdea(idea);
    this.trayOpen.set(false);
  }

  protected promptOpen(open: boolean) {
    if (open) return;
    this.prompt.set(null);
    void this.refresh();
  }

  protected refresh() { return this.handle?.refresh() ?? Promise.resolve(); }
}
