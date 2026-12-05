// Test runner example plugin. Convoke asks you to confirm each new command before it runs.
const form = document.getElementById('runForm');
const commandInput = document.getElementById('command');
const runButton = document.getElementById('run');
const auto = document.getElementById('auto');
let context = null;
let running = false;
let last = null;

const projectKey = () => context && context.conversation && context.conversation.project ? 'project:' + context.conversation.project.path : null;
const chatKey = () => context && context.conversation ? 'auto:' + context.conversation.id : null;

function tail(text, lines = 60) {
  return String(text || '').split('\n').slice(-lines).join('\n').trim();
}

async function run(reason) {
  const command = commandInput.value.trim();
  if (!command || running || !projectKey()) return;
  running = true;
  runButton.disabled = true;
  runButton.textContent = 'Running…';
  document.getElementById('result').hidden = false;
  document.getElementById('outcome').textContent = reason === 'auto' ? 'Running after the agent finished…' : 'Running…';
  document.getElementById('outcome').className = '';
  document.getElementById('timing').textContent = '';
  document.getElementById('output').textContent = '';
  document.getElementById('sendFailure').hidden = true;
  try {
    await convoke.storage.set(projectKey(), { command });
    last = await convoke.runCommand(command);
    const passed = last.code === 0 && !last.timedOut;
    const outcome = document.getElementById('outcome');
    outcome.textContent = last.timedOut ? 'Timed out' : passed ? 'Passed' : `Failed (exit ${last.code})`;
    outcome.className = passed ? 'pass' : 'fail';
    document.getElementById('timing').textContent = `${(last.durationMs / 1000).toFixed(1)} s`;
    document.getElementById('output').textContent = tail([last.stdout, last.stderr].filter(Boolean).join('\n'), 200) || '(no output)';
    document.getElementById('sendFailure').hidden = passed;
  } catch (error) {
    document.getElementById('outcome').textContent = error.message;
    document.getElementById('outcome').className = 'fail';
  } finally {
    running = false;
    runButton.textContent = 'Run';
    runButton.disabled = !projectKey();
  }
}

async function load(next) {
  context = next;
  const project = context && context.conversation && context.conversation.project;
  document.getElementById('scope').textContent = project ? 'Project: ' + (project.name || project.path) : 'Attach a project folder to run tests.';
  runButton.disabled = !project || running;
  commandInput.disabled = !project;
  auto.disabled = !project;
  if (!project) return;
  const saved = await convoke.storage.get(projectKey()).catch(() => null);
  commandInput.value = saved && saved.command || commandInput.value || 'npm test';
  auto.checked = Boolean(await convoke.storage.get(chatKey()).catch(() => false));
}

form.addEventListener('submit', event => { event.preventDefault(); run('manual'); });
auto.addEventListener('change', () => { if (chatKey()) convoke.storage.set(chatKey(), auto.checked || null); });
document.getElementById('sendFailure').onclick = () => {
  if (!last) return;
  const output = tail([last.stdout, last.stderr].filter(Boolean).join('\n'), 80);
  convoke.insertDraft(`The test command \`${commandInput.value.trim()}\` failed with exit code ${last.code}. Fix the failures.\n\n\`\`\`\n${output}\n\`\`\``);
};
convoke.on('context', load);
// Runs in the background so finished agent runs can start the tests.
convoke.on('run-finished', event => {
  if (auto.checked && context && context.conversation && event.conversationId === context.conversation.id && !event.failed) run('auto');
});
convoke.getContext().then(load);
