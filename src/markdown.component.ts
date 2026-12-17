import {
  ApplicationRef, booleanAttribute, ChangeDetectionStrategy, Component, createComponent, DestroyRef, effect, ElementRef, EnvironmentInjector, inject, Injector,
  input, resource, signal, untracked, type ComponentRef, type Type,
} from '@angular/core';
import type { PersonalizationRead } from '../shared/personalization';
import { featureViews } from './app/feature-registry';
import { SHELL_PLUGINS } from './app/shell-ports';
import { UiButtonComponent } from './components/ui/button.component';
import { UiDialogComponent, UiDialogContentDirective, UiDialogDescriptionDirective, UiDialogTitleDirective } from './components/ui/dialog.component';
import { learningApi, learningError } from './learning-api';
import { markdownSegments, type MarkdownSegment } from './markdown';

export { normalizeMathDelimiters, workspaceDocumentPath } from './markdown';

type Part = { segment: MarkdownSegment; anchor: Comment; nodes: Node[]; ref?: ComponentRef<unknown> };

/**
 * `<app-markdown [source]="text" />`: GFM + KaTeX Markdown with raw HTML escaped. ```plot blocks become live graphs and
 * plugin-owned languages become plugin frames; both keep their identity while a message streams in.
 * The DOM is managed by hand (not a template) so the rendered blocks are direct children of `.markdown`, as in React.
 */
@Component({
  selector: 'app-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'markdown', style: 'display: block', '(click)': 'click($event)' },
  template: '',
})
export class MarkdownComponent {
  readonly source = input.required<string>();
  readonly workspaceLinks = input(true, { transform: booleanAttribute });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly injector = inject(Injector);
  private readonly plugins = inject(SHELL_PLUGINS);
  private parts: Part[] = [];
  private destroyed = false;

  constructor() {
    effect(() => {
      const segments = markdownSegments(this.source(), { workspaceLinks: this.workspaceLinks(), ownsLanguage: language => this.plugins.ownsLanguage(language) });
      untracked(() => this.update(segments));
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      for (const part of this.parts) this.remove(part);
      this.parts = [];
    });
  }

  private update(segments: MarkdownSegment[]) {
    segments.forEach((segment, index) => {
      const old = this.parts[index];
      if (old && this.reuse(old, segment)) return;
      const part = this.create(segment);
      if (old) {
        old.anchor.before(part.anchor, ...part.nodes);
        this.remove(old);
      } else this.host.append(part.anchor, ...part.nodes);
      this.parts[index] = part;
    });
    for (const part of this.parts.splice(segments.length)) this.remove(part);
  }

  private reuse(part: Part, segment: MarkdownSegment) {
    const old = part.segment;
    if (old.kind !== segment.kind) return false;
    if (segment.kind === 'html') return old.kind === 'html' && old.html === segment.html;
    if (segment.kind === 'plugin' && (old.kind !== 'plugin' || old.type !== segment.type)) return false;
    part.segment = segment;
    if (old.kind === 'plot' && segment.kind === 'plot' && old.source !== segment.source) {
      const block = part.nodes[0];
      if (block instanceof HTMLElement) block.setAttribute('data-plot-source', segment.source);
    }
    part.ref?.setInput('source', segment.source);
    return true;
  }

  private create(segment: MarkdownSegment): Part {
    const anchor = document.createComment('');
    if (segment.kind === 'html') {
      const template = document.createElement('template');
      template.innerHTML = segment.html; // Sanitized by DOMPurify in markdownSegments.
      return { segment, anchor, nodes: [...template.content.childNodes] };
    }
    if (segment.kind === 'plot') {
      const block = document.createElement('div');
      block.className = 'plot-block';
      block.setAttribute('data-plot-source', segment.source);
      const placeholder = document.createElement('div');
      placeholder.className = 'plot-placeholder';
      block.append(placeholder);
      const part: Part = { segment, anchor, nodes: [block] };
      void import('./components/plot/plot-block.component')
        .then(module => this.mount(part, module.PlotBlockComponent, block, placeholder))
        .catch((error: unknown) => console.error('Could not load the graph', error));
      return part;
    }
    // A plugin block shows the ordinary code block until the plugin's frame loads.
    const template = document.createElement('template');
    template.innerHTML = segment.fallback;
    const nodes = [...template.content.childNodes];
    const part: Part = { segment, anchor, nodes };
    const load = featureViews['markdown:plugin'];
    if (load) {
      void load().then(type => {
        if (this.destroyed || !this.parts.includes(part)) return;
        const holder = document.createElement('div');
        holder.style.display = 'contents';
        part.anchor.after(holder);
        for (const node of part.nodes) node.parentNode?.removeChild(node);
        part.nodes = [holder];
        this.mount(part, type, holder, null);
        part.ref?.setInput('type', segment.type);
      }).catch((error: unknown) => console.error('Could not load the plugin block', error));
    }
    return part;
  }

  private mount(part: Part, type: Type<unknown>, container: HTMLElement, placeholder: HTMLElement | null) {
    if (this.destroyed || !this.parts.includes(part)) return;
    const ref = createComponent(type, { environmentInjector: this.environment, elementInjector: this.injector });
    this.appRef.attachView(ref.hostView);
    ref.setInput('source', part.segment.kind === 'html' ? '' : part.segment.source);
    placeholder?.remove();
    container.append(ref.location.nativeElement as HTMLElement);
    part.ref = ref;
  }

  private remove(part: Part) {
    if (part.ref) { this.appRef.detachView(part.ref.hostView); part.ref.destroy(); }
    part.anchor.remove();
    for (const node of part.nodes) node.parentNode?.removeChild(node);
  }

  protected click(event: MouseEvent) {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-workspace-path]');
    if (!button || !this.host.contains(button)) return;
    WorkspaceDocumentDialog.open(this.appRef, this.environment, this.injector, button.dataset['workspacePath']!, button);
  }
}

/** The saved learning note a workspace document link opens. Created on demand and destroyed when closed. */
@Component({
  selector: 'app-workspace-document-dialog',
  imports: [UiButtonComponent, UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective, UiDialogDescriptionDirective, MarkdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="open()" (openChange)="changed($event)" panelClass="workspace-document-dialog" [finalFocus]="opener">
    <ng-template appUiDialogContent>
      <h2 appUiDialogTitle>{{ path() }}</h2><p appUiDialogDescription>A saved learning note. You can discuss changes with Imprint.</p>
      @if (note.hasValue() && note.value(); as document) {
        <div class="workspace-document-content"><app-markdown [source]="document.content" [workspaceLinks]="false" />
          @if (document.truncated) { <p class="memory-description">Showing the first part of this note. Ask Imprint to read more.</p> }</div>
      } @else if (note.error()) {
        <div><p class="inline-error" role="alert">{{ errorText(note.error()) }}</p><button appUiButton variant="outline" (click)="note.reload()">Try again</button></div>
      } @else {
        <p class="memory-description" role="status">Opening saved note…</p>
      }
    </ng-template>
  </app-ui-dialog>`,
})
export class WorkspaceDocumentDialog {
  readonly path = signal('');
  protected readonly open = signal(true);
  protected opener: HTMLElement | null = null;
  private close: () => void = () => undefined;
  protected readonly errorText = learningError;
  protected readonly note = resource({
    params: () => this.path() || undefined,
    loader: ({ params }) => learningApi<PersonalizationRead>('/personalization/file?path=' + encodeURIComponent(params) + '&limit=64000'),
  });

  static open(appRef: ApplicationRef, environmentInjector: EnvironmentInjector, elementInjector: Injector, path: string, opener: HTMLElement) {
    const ref = createComponent(WorkspaceDocumentDialog, { environmentInjector, elementInjector });
    ref.instance.path.set(path);
    ref.instance.opener = opener;
    ref.instance.close = () => {
      // Let the dialog's exit transition finish before tearing it down.
      window.setTimeout(() => { appRef.detachView(ref.hostView); ref.destroy(); }, 400);
    };
    appRef.attachView(ref.hostView);
    document.body.append(ref.location.nativeElement as HTMLElement);
  }

  protected changed(open: boolean) {
    this.open.set(open);
    if (!open) this.close();
  }
}
