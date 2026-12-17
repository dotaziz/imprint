import type { BlockResult, BlockSpec, PublicBlock } from '../../../shared/blocks';

export type Kind = PublicBlock['kind'];
export type Of<K extends Kind, T> = Extract<T, { kind: K }>;
/**
 * What every block view takes (React's BlockProps): `spec` is what the learner sees; `reveal`, in feedback, is the whole spec with
 * its answer. Views declare `spec`, `result`, `locked`, `reveal`, `itemId` inputs and a `resultChange` output (was onChange).
 */
export type BlockSpecOf<K extends Kind> = Of<K, PublicBlock>;
export type BlockResultOf<K extends Kind> = Of<K, BlockResult>;
export type BlockRevealOf<K extends Kind> = Of<K, BlockSpec>;
