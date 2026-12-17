const setup = window.imprintSetup;
const windows = setup.platform === 'win32', mac = setup.platform === 'darwin';
const terminal = windows ? 'PowerShell' : 'Terminal';

const guides = {
  claude: {
    name: 'Claude Code',
    account: 'Needs a paid Claude plan (Pro, Max, Team or Enterprise) or an Anthropic Console account with credit.',
    install: { text: `Open ${terminal} and install it:`, command: windows ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash' },
    signIn: { text: 'Start it and sign in when it asks, then type /exit:', command: 'claude' },
  },
  codex: {
    name: 'Codex',
    account: 'Needs a paid ChatGPT plan (Plus, Pro, Business, Edu or Enterprise). Imprint signs in to Codex with ChatGPT, not an API key.',
    install: { text: `Open ${terminal} and install it${mac ? ' with Homebrew' : ' with npm (it comes with Node.js)'}:`, command: mac ? 'brew install --cask codex' : 'npm install -g @openai/codex' },
    signIn: { text: 'Sign in with your ChatGPT account:', command: 'codex login' },
    switchSignIn: { text: 'It is signed in with an API key. Sign out, then sign in with ChatGPT:', command: 'codex logout && codex login' },
  },
};

const plans = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise' };
const statusText = assistant => ({
  missing: 'Not installed',
  signedOut: 'Installed, not signed in',
  apiKey: 'Signed in with an API key',
  unknown: 'Installed',
  ready: assistant.plan && plans[assistant.plan] ? `Ready · ${plans[assistant.plan]} plan` : 'Ready',
})[assistant.state] ?? 'Not installed';

const stepsFor = (guide, state) => ({
  missing: [guide.install, guide.signIn],
  signedOut: [guide.signIn],
  apiKey: [guide.switchSignIn ?? guide.signIn],
})[state] ?? [];

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function commandRow(step) {
  const copy = element('button', { className: 'copy', type: 'button', textContent: 'Copy' });
  copy.addEventListener('click', async () => {
    await setup.copy(step.command);
    copy.textContent = 'Copied';
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  });
  return element('li', {}, step.text, element('div', { className: 'command' }, element('code', { textContent: step.command }), copy));
}

function render(checked) {
  document.getElementById('assistants').replaceChildren(...Object.entries(guides).map(([id, guide]) => {
    const assistant = checked.find(a => a.id === id) ?? { id, state: 'missing' };
    const ready = assistant.state === 'ready' || assistant.state === 'unknown';
    const status = element('span', { className: ready ? 'status found' : 'status', textContent: statusText(assistant) });
    const steps = stepsFor(guide, assistant.state);
    const more = element('button', { className: 'link', type: 'button', textContent: `${guide.name} setup guide` });
    more.addEventListener('click', () => void setup.openGuide(id));
    return element('section', {}, element('h2', {}, guide.name, status), element('p', { textContent: guide.account }),
      ...(steps.length ? [element('ol', {}, ...steps.map(commandRow))] : []), more);
  }));
}

const message = document.getElementById('message');
const usable = checked => checked.some(a => a.state === 'ready' || a.state === 'unknown');
document.getElementById('check').addEventListener('click', async () => {
  message.textContent = 'Checking…';
  const checked = await setup.check();
  render(checked);
  if (usable(checked)) {
    message.textContent = 'Ready. Opening Imprint…';
    setTimeout(() => void setup.proceed(), 600);
  } else if (checked.some(a => a.state !== 'missing')) {
    message.textContent = 'Found it, but it is not signed in yet. Finish the sign-in step, then check again.';
  } else {
    message.textContent = 'Still not found. If you just installed it, open a new terminal window and check it runs, then try again.';
  }
});
document.getElementById('proceed').addEventListener('click', () => void setup.proceed());

setup.check().then(render, () => render([]));
