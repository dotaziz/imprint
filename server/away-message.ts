import type { AwayBatchPlan, AwayQuestion } from '../shared/away.js';
import type { AwayGrade } from './away-grader.js';

export interface Composed { subject: string; text: string; html: string }

export const replyLine = 'Reply with a photo of your numbered answers, or a voice note.';

const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const paragraphs = (blocks: string[]) => blocks.map(block => `<p>${escape(block).replace(/\n/g, '<br>')}</p>`).join('\n');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function batchMessage(plan: AwayBatchPlan | { area: string; items: { prompt: string }[] }): Composed {
  const questions = plan.items.map((item, index) => `${index + 1}. ${item.prompt}`);
  const subject = `${plan.area} · ${plural(plan.items.length, 'question')}`;
  return { subject, text: [plan.area, ...questions, replyLine].join('\n\n'), html: paragraphs([plan.area, ...questions, replyLine]) };
}

/** What became of one numbered question in a reply. */
export type Outcome =
  | { kind: 'graded'; grade: AwayGrade; firstPin: number }
  | { kind: 'not-found' } | { kind: 'unreadable' } | { kind: 'irrelevant' } | { kind: 'done' };

export interface Feedback { outcomes: { question: AwayQuestion; outcome: Outcome }[]; notes: string[]; today: string }

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;
export function backIn(today: string, dueDay: string): string {
  const days = Math.round(dayNumber(dueDay) - dayNumber(today));
  return days <= 0 ? 'Back later today.' : days === 1 ? 'Back tomorrow.' : `Back in ${days} days.`;
}

const verdict = { right: 'Right.', partial: 'Partly there.', wrong: 'Not yet.' } as const;

function graded(number: number, grade: AwayGrade, firstPin: number, today: string): string[] {
  if (grade.status === 'failed') return [`${number}. Your answer is saved. I couldn't check it just now; it's waiting for you at the desk.`];
  if (grade.evidence === 'unreadable') return [`${number}. I couldn't read this one, so it doesn't count against you. Send a clearer photo of it when you can.`];
  if (grade.evidence === 'irrelevant') return [`${number}. This doesn't look like an answer to question ${number}, so it doesn't count. Reply with your answer when you're ready.`];
  if (!grade.grade) return [`${number}. Your answer is saved.`];
  const lines = [`${number}. ${verdict[grade.grade]}${grade.nextDueDay ? ` ${backIn(today, grade.nextDueDay)}` : ''}`];
  if (grade.grade === 'right') return lines;
  const placed = grade.errors.filter(e => e.box);
  placed.forEach((error, index) => lines.push(`   (${firstPin + index}) ${error.line}`));
  for (const error of grade.errors.filter(e => !e.box)) lines.push(`   ${error.atSeconds !== undefined ? `At ${timestamp(error.atSeconds)}: ` : ''}${error.line}`);
  if (!grade.errors.length) for (const point of grade.missing) lines.push(`   Missing: ${point}`);
  if (grade.oneFix) lines.push(`   Fix: ${grade.oneFix}`);
  const quote = grade.restudyQuote || grade.sourceQuote;
  if (quote) {
    const where = grade.citation ? `${grade.citation.label}${grade.citation.page ? `, p. ${grade.citation.page}` : ''}` : 'your source';
    lines.push(`   From ${where}: “${quote}”`);
  }
  return lines;
}

const timestamp = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function feedbackMessage(feedback: Feedback, area: string): Composed {
  const blocks = feedback.outcomes.flatMap(({ question, outcome }) => {
    switch (outcome.kind) {
      case 'graded': return [graded(question.number, outcome.grade, outcome.firstPin, feedback.today).join('\n')];
      case 'not-found': return [`${question.number}. I didn't find an answer to this one. Reply with it whenever you're ready.`];
      case 'unreadable': return [`${question.number}. I couldn't read this one, so it doesn't count against you. Send a clearer photo of it when you can.`];
      case 'irrelevant': return [`${question.number}. This doesn't look like an answer to question ${question.number}, so it doesn't count. Reply with your answer when you're ready.`];
      case 'done': return [];
    }
  });
  const all = [...blocks, ...feedback.notes];
  return { subject: `${area} · feedback`, text: all.join('\n\n'), html: paragraphs(all) };
}
