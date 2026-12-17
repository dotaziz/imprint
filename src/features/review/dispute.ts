import type { AttemptView } from '../../../shared/practice';

const MAX_TURNS = 3;

/** Whether the learner can still argue over Imprint's working on this answer. */
export function canArgue(view?: AttemptView) {
  if (!view?.asked?.unverified || view.status !== 'complete') return false;
  const dispute = view.dispute;
  return !dispute || (dispute.status === 'open' && dispute.turns.filter(turn => turn.by === 'learner').length < MAX_TURNS);
}
