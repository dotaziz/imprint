import { UNSORTED_AREA_ID, type LibraryView } from '../../../shared/library';
import type { IdeaView } from '../../../shared/learnings';

export function areaTitle(data: LibraryView | null | undefined, courseId: string) {
  return courseId === UNSORTED_AREA_ID ? 'Unsorted' : data?.courses.find(course => course.id === courseId)?.title ?? '';
}

/** Where an idea lives: its workspace, else its area. */
export function ideaPlace(data: LibraryView | null | undefined, idea: IdeaView) {
  return data?.workspaces.find(workspace => workspace.id === idea.workspaceId)?.title
    ?? data?.courses.find(course => course.id === idea.courseId)?.title ?? '';
}
