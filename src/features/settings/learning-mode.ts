import type { LearningMode } from '../../../shared/preferences';

export const learningModeLabels: Record<LearningMode, string> = { memorise: 'Remember more details', understand: 'Rebuild from key ideas' };
export const learningModes = [{ value: 'memorise', label: learningModeLabels.memorise }, { value: 'understand', label: learningModeLabels.understand }] as const;

// 007 R27-R30; make-it-stick.txt L619-620, L1246-1251, L911-912, L3540-3546, L4383-4388, L5412-5417, L5490-5494, L5861-5862.
export const learningModeWhy: Record<LearningMode, string[]> = {
  memorise: [
    'You can\'t use what you don\'t know.',
    'Reasoning runs on facts you can bring to mind without looking them up.',
    'Being tested on facts also helps you use them in new situations.',
    'Memory aids help with things that have no logic to them.',
  ],
  understand: [
    'People who pull out the main ideas and how they connect handle new problems better.',
    'Being able to explain something shows understanding better than recognising it.',
    'Memory aids come later, to organise what you already understand.',
  ],
};
export const learningModeBoth = [
  'Choosing between knowing and understanding is a false choice. Both ask both kinds of question: terms and facts, and why and how. The choice changes what comes first.',
  'Some say spaced questions only keep what you already understand. Research finds that being tested also helps you use what you learned in new situations.',
];
export const learningModeSources = [
  { href: 'https://www.hup.harvard.edu/books/9780674729018', label: 'Make It Stick' },
  { href: 'https://www.neelnanda.io/blog/34-learning', label: 'Neel Nanda, Learning how to learn' },
];
