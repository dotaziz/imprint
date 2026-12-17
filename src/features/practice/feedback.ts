import type { Citation } from '../../../shared/practice';

export function documentPath(courseId: string, citation: Citation) {
  return `/library/${encodeURIComponent(courseId)}/documents/${encodeURIComponent(citation.documentId!)}` + (citation.page ? '?page=' + citation.page : '');
}
