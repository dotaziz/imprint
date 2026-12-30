import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { LucideBookOpen, LucideUpload } from '@lucide/angular';
import { NavigationService } from '../../app/navigation.service';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { errorText } from '../../lib/api';
import type { DocumentPickerLike } from '../library/document-picker';
import { FileDropDirective } from '../library/file-drop.directive';
import { acceptedFiles, LibraryStore } from '../library/library.store';
import { resourcePath } from '../library/paths';

const SAMPLE = { path: '/samples/why-the-sky-is-blue.md', name: 'Why the sky is blue.md' };

/** Under the empty home while the library is empty: something to read now, theirs or a sample, opened as soon as it is saved. */
@Component({
  selector: 'app-first-steps',
  imports: [FileDropDirective, UiAlertComponent, UiButtonComponent, LucideBookOpen, LucideUpload],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (shown()) {
    <section class="first-steps" aria-label="Start reading" [appFileDrop]="files">
      <p>Read a page, press <strong>I got here</strong>, and Imprint asks you about it.</p>
      <div class="first-steps-actions">
        <button appUiButton variant="outline" [disabled]="!!busy()" [loading]="busy() === 'file'" (click)="input.click()"><svg lucideUpload [size]="16" />Drop in a PDF</button>
        <button appUiButton variant="outline" [disabled]="!!busy()" [loading]="busy() === 'sample'" (click)="openSample()"><svg lucideBookOpen [size]="16" />Try a sample chapter</button>
      </div>
      <input #input type="file" hidden [accept]="acceptedFiles" aria-label="Choose a file to read" (change)="chosen(input)" />
      @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    </section>
  }`,
})
export class FirstStepsComponent {
  private readonly library = inject(LibraryStore);
  private readonly navigation = inject(NavigationService);
  private gone = false;
  protected readonly acceptedFiles = acceptedFiles;
  protected readonly busy = signal<'' | 'file' | 'sample'>('');
  protected readonly error = signal('');
  protected readonly shown = computed(() => !!this.busy() || this.library.data()?.documents.length === 0);
  protected readonly files: DocumentPickerLike = {
    error: this.error, pick: () => undefined, setError: message => this.error.set(message),
    add: files => { if (files?.length) void this.open('file', async () => files[0]); },
  };

  constructor() { inject(DestroyRef).onDestroy(() => { this.gone = true; }); }

  protected chosen(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.open('file', async () => file);
  }

  protected openSample() {
    void this.open('sample', async () => {
      const response = await fetch(SAMPLE.path);
      if (!response.ok) throw new Error('The sample could not be opened. Try again.');
      return new File([await response.blob()], SAMPLE.name, { type: 'text/markdown' });
    });
  }

  private async open(kind: 'file' | 'sample', read: () => Promise<File>) {
    if (this.busy()) return;
    this.busy.set(kind); this.error.set('');
    try {
      const document = await this.library.addDocument(undefined, await read());
      // The learner may have gone elsewhere while it uploaded.
      if (!this.gone) this.navigation.go(resourcePath(document));
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(''); }
  }
}
