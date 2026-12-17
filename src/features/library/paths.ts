import { UNSORTED_AREA_ID, type LibraryDocument } from '../../../shared/library';
import { unsortedPath, workspacePath } from '../../app/routes';

const segment = encodeURIComponent;
export const libraryPath = '/library';
export const coursePath = (courseId: string) => libraryPath + '/' + segment(courseId);
export const documentPath = (courseId: string, documentId: string, page?: number) =>
  coursePath(courseId) + '/documents/' + segment(documentId) + (page ? '?page=' + page : '');
export const recallPath = (courseId: string, markId: string) => coursePath(courseId) + '/recall/' + segment(markId);
export const resourcePath = (document: Pick<LibraryDocument, 'id' | 'courseId'>, page?: number) =>
  documentPath(document.courseId ?? UNSORTED_AREA_ID, document.id, page);
export const placePath = (document: Pick<LibraryDocument, 'workspaceId'>) =>
  document.workspaceId ? workspacePath(document.workspaceId) : unsortedPath;

/** react-router's matchPath for these two patterns: whole segments, decoded, optional trailing slash. */
function segments(pattern: string, pathname: string) {
  const want = pattern.split('/').filter(Boolean), have = pathname.split('/').filter(Boolean);
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of want.entries()) {
    if (part.startsWith(':')) {
      try { params[part.slice(1)] = decodeURIComponent(have[index]); } catch { params[part.slice(1)] = have[index]; }
    } else if (part.toLowerCase() !== have[index].toLowerCase()) return null;
  }
  return params;
}

export function readLibraryRoute(pathname: string, search: string) {
  const reader = segments('/library/:courseId/documents/:documentId', pathname);
  if (reader) {
    const page = Number(new URLSearchParams(search).get('page'));
    return { courseId: reader['courseId'], documentId: reader['documentId'], page: Number.isInteger(page) && page > 0 ? page : undefined };
  }
  const course = segments('/library/:courseId', pathname);
  return { courseId: course?.['courseId'], documentId: undefined, page: undefined };
}
