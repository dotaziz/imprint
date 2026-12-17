import { computed, createComponent, effect, EnvironmentInjector, inject, Injectable, signal } from '@angular/core';
import { LucideBookOpen, LucideFileText, LucideMessageSquareText, LucidePenLine } from '@lucide/angular';
import type { SearchHit } from '../../../shared/search';
import type { PastWorkHit } from '../../../shared/past-work';
import type { Grade } from '../../../shared/practice';
import { NavigationService } from '../../app/navigation.service';
import type { PaletteSearchContext } from '../../app/shell-ports';
import { LibraryStore } from '../library/library.store';
import type { Command } from '../../components/ui/command-palette.component';
import { requestJson } from '../../lib/api';
import { displayTitle } from '../../lib/titles';
import { resourcePath } from '../library/paths';
import { timeZone } from '../practice/practice-api';
import { commandParts, SearchHighlightTemplateComponent } from './highlight-template.component';
import { excerpt, highlight } from './palette-search';
import { plainMath } from '../../lib/plain-math';

const DELAY_MS = 200;
const MIN_QUERY = 2;
const gradeWord: Record<Grade, string> = { right: 'Got it', partial: 'Partly', wrong: 'Not yet' };
const pages = (hit: SearchHit) => hit.fromPage === hit.toPage ? `p. ${hit.fromPage}` : `pp. ${hit.fromPage}–${hit.toPage}`;
const dayLabel = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

type Found = { query: string; hits: SearchHit[]; work: PastWorkHit[] };

/**
 * usePaletteSearch: searches the learner's materials and past graded work as they type in the palette. Withheld learnings show
 * only where they are. `lead` goes first (Ask, passages, learnings), `tail` after the places (questions asked, past work).
 * The shell binds this to SHELL_SEARCH and calls `configure` with the palette's open state, scope and Ask hand-off.
 * `pastWork` is the answer opened from a result, shown by the `overlay:past-work` slot (PastWorkDialogComponent).
 */
@Injectable({ providedIn: 'root' })
export class PaletteSearchStore {
  private readonly library = inject(LibraryStore);
  private readonly navigation = inject(NavigationService);
  private readonly environment = inject(EnvironmentInjector);
  private readonly context = signal<PaletteSearchContext | null>(null);
  private readonly _query = signal('');
  private readonly found = signal<Found>({ query: '', hits: [], work: [] });
  private readonly _pastWork = signal<PastWorkHit | null>(null);
  private readonly highlighter: SearchHighlightTemplateComponent;

  readonly query = this._query.asReadonly();
  readonly pastWork = this._pastWork.asReadonly();
  private readonly workspaceId = computed(() => this.context()?.workspaceId());

  constructor() {
    // Created here, outside any reactive context, so its view query is resolved before a computed reads it.
    const highlighter = createComponent(SearchHighlightTemplateComponent, { environmentInjector: this.environment });
    highlighter.changeDetectorRef.detectChanges();
    this.highlighter = highlighter.instance;
    effect(() => { if (!this.context()?.open()) this._query.set(''); });
    effect(onCleanup => {
      const q = this._query().trim(), workspaceId = this.workspaceId();
      if (q.length < MIN_QUERY) { this.found.set({ query: '', hits: [], work: [] }); return; }
      const controller = new AbortController();
      const timer = window.setTimeout(() => {
        const params = new URLSearchParams({ q, timeZone: timeZone(), ...(workspaceId ? { workspaceId } : {}) });
        const fetchHits = <T,>(path: string) => requestJson<{ hits: T[] }>(path + '?' + params, { cache: 'no-store', signal: controller.signal })
          .then(result => result.hits, failure => { if (!controller.signal.aborted) console.warn('Search failed.', failure); return [] as T[]; });
        void Promise.all([fetchHits<SearchHit>('/api/search'), fetchHits<PastWorkHit>('/api/work')]).then(([hits, work]) => {
          if (!controller.signal.aborted) this.found.set({ query: q, hits, work });
        });
      }, DELAY_MS);
      onCleanup(() => { window.clearTimeout(timer); controller.abort(); });
    });
  }

  private readonly results = computed(() => {
    const q = this._query().trim(), found = this.found(), context = this.context();
    const marked = this.highlighter.marked();
    const go = (path: string) => this.navigation.go(path);
    const byId = new Map(this.library.data()?.documents.map(document => [document.id, document]));
    const openAt = (documentId: string, page?: number) => { const document = byId.get(documentId); if (document) go(resourcePath(document, page)); };
    const withParts = (command: Command, text: string) => { commandParts.set(command, highlight(text, found.query)); return command; };
    const seen = new Set<string>();
    const hits = found.hits.flatMap((hit): Command[] => {
      if (!byId.has(hit.documentId)) return [];
      const key = hit.kind === 'point' && hit.learningId ? 'learning:' + hit.learningId : hit.chunkId;
      if (seen.has(key)) return [];
      seen.add(key);
      const place = `${displayTitle(hit.documentTitle)}, ${pages(hit)}`;
      const learning = hit.kind === 'learning' || hit.kind === 'point';
      const text = hit.withheld ? '' : excerpt(learning ? hit.text.split('\n')[0] : hit.text, found.query, learning ? 120 : 160);
      const command: Command = {
        id: 'hit-' + hit.chunkId, always: true,
        group: learning ? 'Learnings' : hit.kind === 'thread' ? 'Questions you asked' : 'Passages',
        label: text ? `${text} ${place}` : place,
        content: text ? marked : place,
        detail: text ? place : undefined,
        icon: learning ? LucideBookOpen : hit.kind === 'thread' ? LucideMessageSquareText : LucideFileText,
        onSelect: () => openAt(hit.documentId, hit.fromPage),
      };
      return [text ? withParts(command, text) : command];
    });
    const work = found.work.map((hit): Command => {
      const prompt = excerpt(plainMath(hit.prompt), found.query, 120);
      return withParts({
        id: 'work-' + hit.attemptId, always: true, group: 'Past work', icon: LucidePenLine,
        label: prompt, content: marked,
        detail: [hit.due ? 'Due' : hit.evidence && hit.evidence !== 'readable' ? "Couldn't read it" : hit.grade && gradeWord[hit.grade], dayLabel(hit.day)].filter(Boolean).join(', '),
        onSelect: () => hit.due ? go('/review?start=1') : this._pastWork.set(hit),
      }, prompt);
    });
    const askRow: Command[] = q ? [{ id: 'ask', always: true, label: `Ask Imprint about “${q}”`, icon: 'imprint', onSelect: () => context?.ask(q) }] : [];
    return {
      lead: [...askRow, ...hits.filter(hit => hit.group !== 'Questions you asked')],
      tail: [...hits.filter(hit => hit.group === 'Questions you asked'), ...work],
    };
  });
  readonly lead = computed(() => this.results().lead);
  readonly tail = computed(() => this.results().tail);

  setQuery(query: string) {
    this._query.set(query);
  }

  configure(context: PaletteSearchContext) {
    this.context.set(context);
  }

  /** Opens a past answer in the past-work dialog (React's `openWork`). */
  openWork(hit: PastWorkHit) {
    this._pastWork.set(hit);
  }

  closeWork() {
    this._pastWork.set(null);
  }
}
