/**
 * What Imprint's notifications say. Each has the same shape: the title says what happened, the body is one short line on
 * what it means for the learner. The system shows the app's name itself, so the text never repeats it as a label.
 */

const PROVIDERS = { claude: 'Claude', codex: 'Codex', openai: 'OpenAI' };

function resetTime(until, now) {
  const at = new Date(until);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === now.toDateString() ? `at ${time}` : `on ${at.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
}

/** The learner's AI plan is spent. */
export function pauseNotice({ provider, kind, until }, now = new Date()) {
  const name = PROVIDERS[provider] ?? 'AI';
  if (kind === 'billing') return provider === 'openai'
    ? { title: 'OpenAI credits used up', body: 'Your work is saved. Add credits to continue.' }
    : { title: `${name} plan not active`, body: 'Your work is saved. Renew your plan to continue.' };
  return { title: `${name} limit reached`, body: `Your work is saved. Imprint continues ${until ? resetTime(until, now) : 'when the limit resets'}.` };
}

/** The plan works again. */
export function resumedNotice(count) {
  return { title: 'Imprint is working again', body: count ? `Finishing ${count === 1 ? '1 saved task' : `${count} saved tasks`} now.` : 'You can carry on where you left off.' };
}
