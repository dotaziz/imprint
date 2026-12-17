import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { WorkspaceTimeAskComponent } from '../organize/time-ask-card.component';
import { PretestsComponent } from './pretests.component';

/** The `workspace:top` slot: above a workspace's conversation, its time ask (features/organize) and then the pretests on the section ahead. */
@Component({
  selector: 'app-workspace-top',
  imports: [WorkspaceTimeAskComponent, PretestsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-workspace-time-ask [workspaceId]="workspaceId()" /><app-pretests [workspaceId]="workspaceId()" />`,
})
export class WorkspaceTopComponent {
  readonly workspaceId = input.required<string>();
}
