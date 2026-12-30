import { ErrorHandler, Injectable } from '@angular/core';
import { describeProblem, ProblemLog, routeShape } from '../../shared/problems';

/** Problems in this window since it opened, for "Report a problem". */
export const pageProblems = new ProblemLog();

@Injectable()
export class ProblemHandler extends ErrorHandler {
  override handleError(error: unknown) {
    // The browser's notice that a layout took two frames; nothing failed.
    if (error instanceof Error && error.message.includes('ResizeObserver loop')) return;
    pageProblems.record(describeProblem(error, 'page ' + routeShape(location.pathname)));
    super.handleError(error);
  }
}
