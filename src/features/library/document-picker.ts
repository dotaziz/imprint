import { DestroyRef, inject, Injectable, signal, type Signal } from '@angular/core';
import { errorText } from '../../lib/api';
import { acceptedFiles, LibraryStore } from './library.store';

/** What Resources and AddResources need from a picker (structural, so other features can pass their own). */
export interface DocumentPickerLike {
  readonly error: Signal<string>;
  add(files: FileList | null): void;
  pick(): void;
  setError(message: string): void;
}

/**
 * useDocumentPicker: `add(files)`, `pick()` and the `error` it shows. The hidden file input React rendered as `picker.field`
 * is owned here (appended to <body>), so callers render nothing for it. workspaceId absent: files go to Unsorted.
 */
export class DocumentPicker implements DocumentPickerLike {
  private readonly _error = signal('');
  readonly error: Signal<string> = this._error.asReadonly();
  private readonly input: HTMLInputElement;

  constructor(private readonly library: LibraryStore, private readonly workspaceId: () => string | undefined) {
    const input = document.createElement('input');
    Object.assign(input, { type: 'file', hidden: true, multiple: true, accept: acceptedFiles });
    input.setAttribute('aria-label', 'Upload file');
    input.addEventListener('change', () => { this.add(input.files); input.value = ''; });
    document.body.append(input);
    this.input = input;
  }

  readonly add = (files: FileList | null) => {
    this._error.set('');
    for (const file of files ?? []) {
      try { void this.library.addDocument(this.workspaceId(), file); } catch (failure) { this._error.set(errorText(failure)); }
    }
  };
  readonly setError = (message: string) => this._error.set(message);
  readonly pick = () => this.input.click();
  dispose() { this.input.remove(); }
}

/** Call in an injection context; the input is removed when the caller is destroyed. */
export function injectDocumentPicker(workspaceId: () => string | undefined) {
  const picker = new DocumentPicker(inject(LibraryStore), workspaceId);
  inject(DestroyRef).onDestroy(() => picker.dispose());
  return picker;
}

/** App's `useDocumentPicker(library, currentWorkspaceId)`, bound to SHELL_UPLOAD: the palette's and the conversation's "Upload file". */
@Injectable({ providedIn: 'root' })
export class UploadStore {
  private target: string | undefined;
  private readonly picker = new DocumentPicker(inject(LibraryStore), () => this.target);
  readonly error = this.picker.error;

  pick(workspaceId: string | undefined) {
    this.target = workspaceId;
    this.picker.pick();
  }
  setError(message: string) { this.picker.setError(message); }
}
