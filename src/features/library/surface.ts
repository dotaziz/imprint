import type { MarkAnchor } from '../../../shared/library';

export interface PageState { page: number; label: string; count: number }

/** An entry in the document's own table of contents; page is where it starts, when known. */
export interface OutlineItem { title: string; page?: number; items: OutlineItem[]; open(): void }

export interface ReaderSurfaceHandle {
  /** Accepts a printed page label or a 1-based page number; returns false when neither exists. */
  goTo(page: string): boolean;
  anchor(): MarkAnchor | null;
  outline?(): Promise<OutlineItem[]>;
}

export type Save = { status: 'saved' } | { status: 'failed'; message: string };
