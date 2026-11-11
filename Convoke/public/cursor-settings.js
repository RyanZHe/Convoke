// Shared native account controls. The backend owns credentials and login polling.
export function renderProviderAccount(parent, request, { provider, onChanged = () => {} }) {
  const panel = document.createElement('div'); panel.className = 'provider-account'; parent.append(panel);
  const add = (tag, text) => { const node = document.createElement(tag); node.textContent = text; panel.append(node); return node; };
  add('p', provider === 'codex' ? 'Native Codex uses a private Convoke profile. Sign in here; CLI compatibility uses your existing CLI login.' : 'Cursor SDK sign-in is separate from Cursor CLI and the editor. CURSOR_API_KEY, when set, overrides this saved login.');
  const status = add('p', 'Checking account...'); status.setAttribute('role', 'status');
  const controls = ['Sign in', 'Sign out', 'Refresh models', 'Cancel sign-in'].map(text => { const node = add('button', text); node.type = 'button'; node.className = 'secondary-button'; return node; });
  const link = add('a', 'Continue sign-in'); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.hidden = true;
  let timer, previous;
  const busy = state => ['connecting', 'waiting'].includes(state?.phase);
  function update(state) {
    status.textContent = `${state.message}${state.status ? ` (${state.status})` : ''}`;
    controls.slice(0, 3).forEach(button => { button.disabled = busy(state); }); controls[3].hidden = !busy(state);
    link.hidden = !state.authorizationUrl; if (state.authorizationUrl) link.href = state.authorizationUrl; else link.removeAttribute('href');
    clearTimeout(timer);
    if (busy(state)) timer = setTimeout(async () => { if (panel.isConnected) { try { update(await request(`/api/${provider}/status`)); } catch (error) { status.textContent = error.message; } } }, 1000);
    if (busy(previous) && !busy(state)) onChanged();
    previous = state;
  }
  for (const [index, action] of ['login', 'logout', 'refresh', 'cancel'].entries()) controls[index].onclick = async () => {
    try { update(await request(`/api/${provider}/${action}`, { method: 'POST', body: '{}' })); if (['logout', 'refresh'].includes(action)) onChanged(); }
    catch (error) { status.textContent = error.message; }
  };
  request(`/api/${provider}/status`).then(update).catch(error => { status.textContent = error.message; });
}
