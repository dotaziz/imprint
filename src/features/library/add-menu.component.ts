import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { LucideLink, LucidePlus, LucideUpload } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UI_MENU } from '../../components/ui/menu.component';
import type { DocumentPickerLike } from './document-picker';
import { LibraryStore } from './library.store';
import { NameDialogComponent } from './name-dialog.component';

/** The page's Add button: files from this computer, or an article from a link. workspaceId absent: into Unsorted. */
@Component({
  selector: 'app-add-menu',
  imports: [NameDialogComponent, UiButtonComponent, ...UI_MENU, LucideLink, LucidePlus, LucideUpload],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<button appUiButton variant="outline" [appUiMenuTrigger]="menu"><svg lucidePlus [size]="16" />Add</button>
    <ng-template #menu>
      <app-ui-menu side="bottom" align="end">
        <button appUiMenuItem (click)="picker().pick()"><svg lucideUpload [size]="16" />Upload files…</button>
        <button appUiMenuItem (click)="linking.set(true)"><svg lucideLink [size]="16" />Add a link…</button>
      </app-ui-menu>
    </ng-template>
    <app-name-dialog [(open)]="linking" heading="Add a link" label="Address of an article or PDF" action="Add" maxLength="2000" [submit]="addLink" />`,
})
export class AddMenuComponent {
  readonly picker = input.required<DocumentPickerLike>();
  readonly workspaceId = input<string>();
  private readonly library = inject(LibraryStore);
  protected readonly linking = signal(false);
  protected readonly addLink = (url: string) => this.library.addLink(this.workspaceId(), url);
}
