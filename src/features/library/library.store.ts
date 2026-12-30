import { computed, DestroyRef, effect, inject, Injectable, signal } from '@angular/core';
import {
  courseTint, type DocumentFormat, type LibraryCourse, type LibraryDocument, type LibraryMark, type LibraryView as LibraryData, type LibraryWorkspace,
  type MarkAnchor, type OrganizeProposal, type ReadingPosition,
} from '../../../shared/library';
import { requestJson } from '../../lib/api';

/** useLibrary as a root store: same member names; state values are signals, functions stay methods. */

export type DocumentDetail = LibraryDocument & { marks: LibraryMark[] };
export type LibraryCourseRow = LibraryData['courses'][number];
export type LibraryWorkspaceRow = LibraryData['workspaces'][number];
/** workspaceId absent: the upload lands in Unsorted. */
export interface PendingUpload { id: string; workspaceId?: string; file: File; title: string; format: DocumentFormat; error?: string }
export type Placement = { courseId: string; workspaceId: string } | Record<string, never>;

const base = '/api/library';
const pollMs = 1500, positionDelayMs = 900;
const contentTypes: Record<DocumentFormat, string> = { pdf: 'application/pdf', epub: 'application/epub+zip', md: 'text/markdown', txt: 'text/plain' };
export const acceptedFiles = '.pdf,.epub,.md,.markdown,.txt,application/pdf,application/epub+zip,text/markdown,text/plain';

export function documentFormat(file: File): DocumentFormat | null {
  const extension = file.name.toLowerCase().split('.').at(-1);
  if (extension === 'pdf' || file.type === 'application/pdf') return 'pdf';
  if (extension === 'epub' || file.type === 'application/epub+zip') return 'epub';
  if (extension === 'md' || extension === 'markdown' || file.type === 'text/markdown') return 'md';
  if (extension === 'txt' || file.type === 'text/plain') return 'txt';
  return null;
}

const json = (body: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(body) });
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const upsert = <T extends { id: string }>(list: T[], item: T) =>
  list.some(entry => entry.id === item.id) ? list.map(entry => entry.id === item.id ? item : entry) : [...list, item];
const without = <T>(record: Record<string, T>, id: string) => {
  const { [id]: _, ...rest } = record;
  return rest;
};

@Injectable({ providedIn: 'root' })
export class LibraryStore {
  private readonly _data = signal<LibraryData | null>(null);
  private readonly _loadError = signal('');
  private readonly _details = signal<Record<string, DocumentDetail>>({});
  private readonly _uploads = signal<Record<string, PendingUpload>>({});
  private readonly positions = new Map<string, { position: ReadingPosition; timer: number }>();

  readonly data = this._data.asReadonly();
  readonly loadError = this._loadError.asReadonly();
  readonly details = this._details.asReadonly();
  readonly uploads = this._uploads.asReadonly();
  readonly dueCount = computed(() => this._data()?.courses.reduce((total, course) => total + (course.paused ? 0 : course.dueCount), 0) ?? 0);
  private readonly extracting = computed(() => !!this._data()?.documents.some(document => document.status === 'extracting' || (document.scan && !document.scan.error && document.scan.read < document.scan.pages)));

  constructor() {
    void this.refresh();
    effect(onCleanup => {
      if (!this.extracting()) return;
      const timer = window.setInterval(() => void this.refresh(), pollMs);
      onCleanup(() => window.clearInterval(timer));
    });
    const flushAll = () => { for (const id of [...this.positions.keys()]) this.writePosition(id, true); };
    window.addEventListener('pagehide', flushAll);
    inject(DestroyRef).onDestroy(() => { window.removeEventListener('pagehide', flushAll); flushAll(); });
  }

  readonly refresh = async () => {
    try {
      this._data.set(await requestJson<LibraryData>(base, undefined, { timeoutMs: 30000 }));
      this._loadError.set('');
    } catch (error) {
      this._loadError.set(error instanceof Error ? error.message : 'The library could not be loaded.');
    }
  };

  private putDocument(document: LibraryDocument) {
    this._data.update(current => current && { ...current, documents: upsert(current.documents, document) });
    this._details.update(current => current[document.id] ? { ...current, [document.id]: { ...current[document.id], ...document } } : current);
  }
  private patchCourse(course: LibraryCourse) {
    this._data.update(current => current && {
      ...current, courses: current.courses.map(entry => entry.id === course.id ? { ...entry, ...course } : entry),
    });
  }
  private putWorkspace(workspace: LibraryWorkspace) {
    this._data.update(current => current && {
      ...current,
      workspaces: upsert(current.workspaces, { documentCount: 0, dueCount: 0, ...current.workspaces.find(entry => entry.id === workspace.id), ...workspace }),
    });
  }
  applyView(view: LibraryData) { this._data.set(view); }
  putProposal(proposal: OrganizeProposal) {
    this._data.update(current => current && { ...current, proposals: upsert(current.proposals, proposal) });
  }

  async createCourse(title: string) {
    const course = await requestJson<LibraryCourse>(base + '/courses', json({ id: crypto.randomUUID(), title }));
    this._data.update(current => current && { ...current, courses: upsert(current.courses, { ...course, tint: courseTint(course), documentCount: 0, dueCount: 0 }) });
    return course;
  }

  async updateCourse(id: string, patch: { title?: string; goal?: string; paused?: boolean }) {
    this.patchCourse(await requestJson<LibraryCourse>(base + '/courses/' + encodeURIComponent(id), json(patch, 'PATCH')));
  }

  async deleteCourse(id: string, keepItems: boolean, leave?: () => void) {
    await requestJson(base + '/courses/' + encodeURIComponent(id) + '?keepItems=' + keepItems, { method: 'DELETE' });
    leave?.();
    void this.refresh();
  }

  async createWorkspace(areaId: string, title: string) {
    const workspace = await requestJson<LibraryWorkspace>(base + '/workspaces', json({ id: crypto.randomUUID(), areaId, title }));
    this.putWorkspace(workspace);
    return workspace;
  }

  async updateWorkspace(id: string, patch: { title?: string; goal?: string }) {
    this.putWorkspace(await requestJson<LibraryWorkspace>(base + '/workspaces/' + encodeURIComponent(id), json(patch, 'PATCH')));
  }

  async deleteWorkspace(id: string, leave?: () => void) {
    await requestJson(base + '/workspaces/' + encodeURIComponent(id), { method: 'DELETE' });
    leave?.();
    void this.refresh();
  }

  async renameDocument(id: string, title: string) {
    this.putDocument(await requestJson<LibraryDocument>(`${base}/documents/${encodeURIComponent(id)}`, json({ title }, 'PATCH')));
  }

  async placeDocument(id: string, placement: Placement) {
    this.putDocument(await requestJson<LibraryDocument>(`${base}/documents/${encodeURIComponent(id)}/place`, json(placement, 'PATCH')));
    void this.refresh();
  }

  /** Saves the file; rejects with the reason, which the upload's row shows too. */
  private async send(upload: PendingUpload): Promise<LibraryDocument> {
    this._uploads.update(current => ({ ...current, [upload.id]: { ...upload, error: undefined } }));
    const query = new URLSearchParams({ id: upload.id, title: upload.title, filename: upload.file.name });
    try {
      const target = upload.workspaceId ? `${base}/workspaces/${encodeURIComponent(upload.workspaceId)}/documents` : `${base}/documents`;
      const response = await fetch(`${target}?${query}`, {
        method: 'POST', headers: { 'Content-Type': contentTypes[upload.format] }, body: upload.file,
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof body?.error === 'string' && body.error ? body.error : `Upload failed (${response.status}).`);
      this.putDocument(body as LibraryDocument);
      this._uploads.update(current => without(current, upload.id));
      return body as LibraryDocument;
    } catch (error) {
      const message = error instanceof Error && error.message !== 'Failed to fetch' ? error.message : 'Upload failed. Check the connection.';
      this._uploads.update(current => current[upload.id] ? { ...current, [upload.id]: { ...upload, error: message } } : current);
      throw new Error(message);
    }
  }

  /** Throws at once for a file Imprint cannot read. Callers that show the upload's row need not wait for the result. */
  addDocument(workspaceId: string | undefined, file: File): Promise<LibraryDocument> {
    const format = documentFormat(file);
    if (!format) throw new Error('Choose a PDF, EPUB, Markdown or text file.');
    const saved = this.send({ id: crypto.randomUUID(), ...(workspaceId ? { workspaceId } : {}), file, format, title: file.name.replace(/\.[^.]+$/, '') || file.name });
    // The row shows a failure; without this a caller that does not wait would raise it as unhandled.
    saved.catch(() => undefined);
    return saved;
  }

  async retryDocument(id: string) {
    const upload = this._uploads()[id];
    if (upload) { await this.send(upload).catch(() => undefined); return; }
    this.putDocument(await requestJson<LibraryDocument>(`${base}/documents/${encodeURIComponent(id)}/retry`, { method: 'POST' }));
  }

  /** Saves the article or PDF at a public address. */
  async addLink(workspaceId: string | undefined, url: string) {
    const document = await requestJson<LibraryDocument>(base + '/links', json({ id: crypto.randomUUID(), url, ...(workspaceId ? { workspaceId } : {}) }), { timeoutMs: 90_000 });
    this.putDocument(document);
    void this.refresh();
    return document;
  }

  async retryScan(id: string) {
    await requestJson(`${base}/documents/${encodeURIComponent(id)}/scan/retry`, { method: 'POST' });
    await this.refresh();
  }

  async removeDocument(id: string, keepItems: boolean) {
    if (this._uploads()[id] && !this._data()?.documents.some(document => document.id === id)) {
      this._uploads.update(current => without(current, id));
      return;
    }
    await requestJson(`${base}/documents/${encodeURIComponent(id)}?keepItems=${keepItems}`, { method: 'DELETE' });
    this._data.update(current => current && { ...current, documents: current.documents.filter(document => document.id !== id) });
    this._details.update(current => without(current, id));
  }

  readonly openDocument = async (id: string) => {
    const detail = await requestJson<DocumentDetail>(`${base}/documents/${encodeURIComponent(id)}`, undefined, { timeoutMs: 30000 });
    this._details.update(current => ({ ...current, [id]: detail }));
    return detail;
  };

  private writePosition(id: string, keepalive = false) {
    const pending = this.positions.get(id);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    this.positions.delete(id);
    void requestJson(`${base}/documents/${encodeURIComponent(id)}/position`, { ...json(pending.position, 'PUT'), keepalive })
      .catch(error => console.warn('Reading position was not saved.', error));
  }

  readonly savePosition = (id: string, position: Omit<ReadingPosition, 'updatedAt'>) => {
    const next = { ...position, updatedAt: new Date().toISOString() };
    window.clearTimeout(this.positions.get(id)?.timer);
    this.positions.set(id, { position: next, timer: window.setTimeout(() => this.writePosition(id), positionDelayMs) });
    this._data.update(current => current && { ...current, documents: current.documents.map(document => document.id === id ? { ...document, position: next } : document) });
  };

  readonly flushPosition = (id: string) => this.writePosition(id, true);

  async addMark(documentId: string, anchor: MarkAnchor) {
    const mark = await requestJson<LibraryMark>(`${base}/documents/${encodeURIComponent(documentId)}/marks`,
      json({ id: crypto.randomUUID(), anchor, timeZone: timeZone() }), { timeoutMs: 60000 });
    this._details.update(current => current[documentId]
      ? { ...current, [documentId]: { ...current[documentId], marks: upsert(current[documentId].marks, mark) } } : current);
    return mark;
  }

  async undoMark(documentId: string, markId: string) {
    await requestJson(`${base}/marks/${encodeURIComponent(markId)}`, { method: 'DELETE' });
    this._details.update(current => current[documentId]
      ? { ...current, [documentId]: { ...current[documentId], marks: current[documentId].marks.filter(mark => mark.id !== markId) } } : current);
  }
}

/** The old hook's return type; consumers inject LibraryStore. */
export type LibraryState = LibraryStore;
