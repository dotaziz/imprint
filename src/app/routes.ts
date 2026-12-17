export type View = 'home' | 'workspace' | 'area' | 'unsorted' | 'library' | 'practice' | 'review' | 'settings' | 'map' | 'plugin';
export type Section = 'home' | 'review' | 'settings';
export const sections: Section[] = ['home', 'review', 'settings'];
export const labels: Record<View, string> = {
  home: 'Home', workspace: 'Workspace', area: 'Area', unsorted: 'Unsorted', library: 'Library',
  practice: 'Review', review: 'Review', settings: 'Settings', map: 'Map', plugin: 'Plugin',
};
export const sectionOf: Record<View, Section> = {
  home: 'home', workspace: 'home', area: 'home', unsorted: 'home', library: 'home',
  practice: 'review', review: 'review', settings: 'settings', map: 'home', plugin: 'home',
};
export const sectionPaths: Record<View, string> = {
  home: '/', workspace: '/', area: '/', unsorted: '/unsorted', library: '/library', practice: '/review', review: '/review',
  settings: '/settings', map: '/map', plugin: '/',
};
const definitions = [
  { path: '/', view: 'home' },
  { path: '/chat', view: 'home' },
  { path: '/w/:workspaceId', view: 'workspace' },
  { path: '/a/:areaId', view: 'area' },
  { path: '/unsorted', view: 'unsorted' },
  { path: '/library', view: 'library' },
  { path: '/library/:courseId', view: 'library' },
  { path: '/library/:courseId/documents/:documentId', view: 'library' },
  { path: '/library/:courseId/recall/:markId', view: 'library' },
  { path: '/practice', view: 'practice' },
  { path: '/review', view: 'review' },
  { path: '/map', view: 'map' },
  { path: '/plugins/:pluginId/:viewId', view: 'plugin' },
  { path: '/settings', view: 'settings' },
] satisfies { path: string; view: View }[];
/** Screens that no longer exist; their old links open Home. */
const retired = ['/study/*', '/learn/*', '/assessments/*', '/journal/*'];

const positiveInteger = (value: string | null) => value && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : undefined;
const decode = (segment: string) => { try { return decodeURIComponent(segment); } catch { return segment; } };

/** react-router's matchRoutes for these flat patterns: case-insensitive static segments, `:param`, trailing `/*`, trailing slash ignored. */
function match(pattern: string, pathname: string): Record<string, string> | null {
  const splat = pattern.endsWith('/*');
  const parts = (splat ? pattern.slice(0, -2) : pattern).split('/').filter(Boolean);
  const segments = pathname.split('/').filter(Boolean);
  if (splat ? segments.length < parts.length : segments.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of parts.entries()) {
    if (part.startsWith(':')) params[part.slice(1)] = decode(segments[index]);
    else if (part.toLowerCase() !== segments[index].toLowerCase()) return null;
  }
  return params;
}

export function readRoute(pathname: string, search = '') {
  let found: { params: Record<string, string>; view: View } | undefined;
  for (const definition of definitions) {
    const params = match(definition.path, pathname);
    if (params) { found = { params, view: definition.view }; break; }
  }
  const params: Partial<Record<string, string>> = found?.params ?? {};
  const query = new URLSearchParams(search);
  const view = found?.view;
  const gone = !found && retired.some(pattern => match(pattern, pathname));
  return {
    found: !!found || gone, view: gone ? 'home' as const : view,
    redirect: gone ? '/'
      : pathname === '/chat' ? '/' + search
      : view === 'practice' ? '/review' + search : '',
    workspaceId: params['workspaceId'], areaId: params['areaId'],
    courseId: params['courseId'], documentId: params['documentId'], markId: params['markId'],
    pluginId: params['pluginId'], pluginViewId: params['viewId'],
    page: params['documentId'] ? positiveInteger(query.get('page')) : undefined,
    curriculumFilter: view === 'library' && !params['courseId'] ? query.get('curriculum') || '' : '',
    practiceCourseId: view === 'review' ? query.get('course') || '' : '',
    practiceTag: view === 'review' ? query.get('tag') || '' : '',
    pretest: view === 'review' ? query.get('pretest') || '' : '',
    practiceStart: view === 'review' && query.get('start') === '1',
    focusId: query.get('focus') || '',
    target: query.get('message') || '',
  };
}
export type AppRoute = ReturnType<typeof readRoute>;
const segment = encodeURIComponent;
export const workspacePath = (workspaceId: string) => '/w/' + segment(workspaceId);
export const areaPath = (areaId: string) => '/a/' + segment(areaId);
export const unsortedPath = '/unsorted';
export const mapPath = '/map';
export const practicePath = (courseId?: string) => '/review' + (courseId ? '?course=' + segment(courseId) : '');
export const pretestPath = (sessionId: string, courseId: string) => '/review?pretest=' + segment(sessionId) + '&course=' + segment(courseId);
export const tagPracticePath = (tag: string) => '/review?tag=' + segment(tag);
/** The review page opened on the week in a paragraph, or on writing what you remember, instead of the due questions. */
export const offerPath = (kind: 'weekly' | 'recall', courseId?: string) => '/review?' + (courseId ? 'course=' + segment(courseId) + '&' : '') + (kind === 'weekly' ? 'week' : 'recall');
/** The study desk is retired: this old link now opens Home. */
export const exercisePath = (id: string) => '/study/' + segment(id);

export function withPreview(destination: string, search: string) {
  const preview = new URLSearchParams(search).get('onboardingPreview');
  if (!preview || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(preview)) return destination;
  const url = new URL(destination, 'http://imprint.local');
  url.searchParams.set('onboardingPreview', preview.toLowerCase());
  return url.pathname + url.search + url.hash;
}

export function withoutPreview(pathname: string, search: string) {
  const query = new URLSearchParams(search);
  query.delete('onboardingPreview');
  return pathname + (query.size ? '?' + query : '');
}
