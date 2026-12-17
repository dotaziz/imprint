import type { Learning } from '../../../shared/learnings';

export const learningParam = 'learning';
export const learningLabel = (learning: Pick<Learning, 'number'>) => 'Learning ' + learning.number;
export const pagesText = ({ fromPage, toPage }: Pick<Learning, 'fromPage' | 'toPage'>) => fromPage === toPage ? `p. ${fromPage}` : `pp. ${fromPage}–${toPage}`;
