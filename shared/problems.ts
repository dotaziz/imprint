/** One thing that went wrong, described without anything the learner wrote, read or named. */
export interface Problem { at: string; where: string; name: string; code?: string; message?: string; frames: string[] }
export interface ProblemsView { platform: string; runtime: string; provider: string | null; model: string | null; problems: Problem[] }

export const MAX_PROBLEMS = 30;
/** The engine writes these messages itself; any other message may quote the learner's work, so only its type is kept. */
const SAFE_MESSAGES = new Set(['TypeError', 'ReferenceError', 'RangeError']);

/** "/api/library/documents/4f…/marks?x=1" → "/api/library/documents/:id/marks" */
export const routeShape = (path: string) => path.split('?')[0].split('/').map(part => part === '' || /^[a-z][a-z-]{0,30}$/.test(part) ? part : ':id').join('/');

/** "at save (http://host/chunk-AB.js:1:20)" → "save chunk-AB.js:1:20" */
function frame(line: string) {
  const match = /^\s*at (?:(.+?) \()?(.*?)([^/\\()]+:\d+:\d+)\)?$/.exec(line);
  return match ? [match[1]?.replace(/[^\w.$<> ]/g, ''), match[3]].filter(Boolean).join(' ') : null;
}

export function describeProblem(error: unknown, where: string, now = new Date()): Problem {
  const known = error instanceof Error ? error : null;
  const code = (error as { code?: unknown } | null)?.code;
  return {
    at: now.toISOString(), where, name: known?.name ?? 'Error',
    ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? { code } : {}),
    ...(known && SAFE_MESSAGES.has(known.name) ? { message: known.message.slice(0, 160) } : {}),
    frames: (known?.stack ?? '').split('\n').flatMap(line => frame(line) ?? []).slice(0, 5),
  };
}

/** Keeps the latest problems in memory only. */
export class ProblemLog {
  private problems: Problem[] = [];
  record(problem: Problem) { this.problems = [...this.problems, problem].slice(-MAX_PROBLEMS); }
  list() { return this.problems; }
}
