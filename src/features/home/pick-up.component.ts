import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { courseTint, type LibraryDocument, type LibraryView } from '../../../shared/library';
import { practicePath, workspacePath } from '../../app/routes';
import { LibraryStore } from '../library/library.store';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiReadingLineComponent } from '../../components/ui/reading-line.component';
import { displayTitle } from '../../lib/titles';
import { resourcePath } from '../library/paths';

type Workspace = LibraryView['workspaces'][number];

const touched = (document: LibraryDocument) => document.position?.updatedAt ?? '';
/** "p. 8 of 273 · 3%": the page, and how far through that is at a glance. */
const pageText = (page: number, of: number) => `p. ${page.toLocaleString()} of ${of.toLocaleString()} · ${Math.max(1, Math.round(page / of * 100))}%`;

/** The resource a workspace is on: the one read most recently, else the newest. */
function currentResource(documents: LibraryDocument[]) {
  return documents.filter(document => document.status === 'ready')
    .sort((a, b) => touched(b).localeCompare(touched(a)) || b.createdAt.localeCompare(a.createdAt))[0];
}

/** Up to three workspaces to return to: recent visits first, then those read most recently. */
@Component({
  selector: 'app-pick-up',
  imports: [AppLinkComponent, UiCourseDotDirective, UiCardDirective, UiReadingLineComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (rows().length) {
    <section class="pick-up" aria-labelledby="pick-up-heading">
      <h2 id="pick-up-heading" class="pick-up-heading">Pick up</h2>
      <div appUiCard><ul class="pick-up-list">
        @for (row of rows(); track row.workspace.id) {
          @let workspace = row.workspace;
          @let resource = row.resource;
          <li class="pick-up-row">
            <div class="pick-up-place">
              <a [appLink]="workspacePath(workspace.id)" variant="plain" class="pick-up-title">
                @if (row.tint; as tint) { <span appUiCourseDot [tint]="tint"></span> }{{ workspace.title }}
              </a>
              @if (resource) {
                <div class="pick-up-resource">
                  <span class="pick-up-resource-title">{{ displayTitle(resource.title) }}</span>
                  @if (resource.pageCount > 1) {
                    <span class="pick-up-reading">
                      <app-ui-reading-line [value]="row.page" [max]="resource.pageCount" [label]="displayTitle(resource.title)" [valueText]="row.pageText" />
                      <span class="pick-up-meta">{{ row.pageText }}</span>
                    </span>
                  }
                </div>
              } @else if (row.due > 0) {
                <span class="pick-up-meta">{{ row.due }} due</span>
              }
            </div>
            @if (row.due > 0) {
              <a [appLink]="practicePath(workspace.areaId) + '&start=1'" variant="outline" size="sm" [attr.aria-label]="'Start, ' + row.due + ' due in ' + workspace.title">Start</a>
            } @else if (resource) {
              <a [appLink]="resourcePath(resource)" variant="outline" size="sm">{{ row.page ? 'Continue' : 'Open' }}</a>
            } @else {
              <a [appLink]="workspacePath(workspace.id)" variant="outline" size="sm">Open</a>
            }
          </li>
        }
      </ul></div>
    </section>
  }`,
})
export class PickUpComponent {
  readonly recents = input<readonly Workspace[]>([]);
  private readonly library = inject(LibraryStore);
  protected readonly displayTitle = displayTitle;
  protected readonly workspacePath = workspacePath;
  protected readonly practicePath = practicePath;
  protected readonly resourcePath = resourcePath;

  protected readonly rows = computed(() => {
    const data = this.library.data(), recents = this.recents();
    if (!data?.workspaces.length) return [];
    const lastRead = (workspace: Workspace) => data.documents.filter(document => document.workspaceId === workspace.id).map(touched).sort().at(-1) ?? '';
    const others = data.workspaces.filter(workspace => !recents.some(recent => recent.id === workspace.id))
      .sort((a, b) => lastRead(b).localeCompare(lastRead(a)) || b.createdAt.localeCompare(a.createdAt));
    return [...recents, ...others].slice(0, 3).map(workspace => {
      const area = data.courses.find(course => course.id === workspace.areaId);
      const resource = currentResource(data.documents.filter(document => document.workspaceId === workspace.id));
      const page = resource?.position?.page ?? 0;
      return {
        workspace, resource, page,
        tint: area ? courseTint(area) : undefined,
        due: area?.paused ? 0 : workspace.dueCount,
        pageText: resource && page ? pageText(page, resource.pageCount) : 'Not started',
      };
    });
  });
}
