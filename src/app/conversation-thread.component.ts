import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LucideUpload } from '@lucide/angular';
import { UI_MENU } from '../components/ui/menu.component';
import { MainConversationComponent } from '../main-conversation.component';
import { AppContext } from './app-context.service';
import { FeatureSlotComponent } from './feature-slot.component';
import { SHELL_UPLOAD } from './shell-ports';

/**
 * App's `conversation(workspaceId?)`: the main conversation with the frame's extras. Home gets Waiting above and Pick up
 * below; a workspace gets its time ask and pretests above (the `workspace:top` slot). Views that show a thread
 * (Home, WorkspaceView, LibraryView) render `<app-conversation-thread [workspaceId]="…" />`.
 */
@Component({
  selector: 'app-conversation-thread',
  imports: [MainConversationComponent, FeatureSlotComponent, ...UI_MENU, LucideUpload],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<ng-template #top>
      @if (workspaceId(); as id) { <app-feature-slot name="workspace:top" [inputs]="{ workspaceId: id }" /> }
      @else { <app-feature-slot name="home:waiting" /> }
    </ng-template>
    <ng-template #after><app-feature-slot name="home:pick-up" [inputs]="{ recents: context.recents() }" /></ng-template>
    <ng-template #attach><button appUiMenuItem (click)="upload.pick(context.currentWorkspaceId())"><svg lucideUpload [size]="16" />Upload file</button></ng-template>
    @for (key of [key()]; track key) {
      <div appMainConversation [workspaceId]="workspaceId()" [conversationId]="workspaceId() ? undefined : context.homeConversationId()"
          [boxClass]="workspaceId() ? 'box-margin' : 'box-home'" [top]="top" [after]="workspaceId() ? undefined : after" [attachItems]="attach"
          (showCurrent)="context.openHomeConversation()"></div>
    }`,
})
export class ConversationThreadComponent {
  readonly workspaceId = input<string>();
  protected readonly context = inject(AppContext);
  protected readonly upload = inject(SHELL_UPLOAD);
  /** React's `key`: a new conversation per workspace or per home conversation shown. */
  protected readonly key = computed(() => this.workspaceId() ?? 'home:' + (this.context.homeConversationId() ?? ''));
}
