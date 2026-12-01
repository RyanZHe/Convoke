export function renderAntigravitySettings(parent, request, { installed = false, onChanged = () => {} } = {}) {
  const panel = document.createElement('div'); panel.className = 'antigravity-setup'; parent.append(panel);
  const add = (tag, text = '', target = panel) => { const element = document.createElement(tag); element.textContent = text; target.append(element); return element; };
  add('p', 'Uses Google’s official Antigravity CLI over ACP, with the same settings, customizations and sign-in as agy in a terminal. Signing out here also signs that CLI out.');
  const message = add('p', 'Checking Antigravity setup…'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
  const methodLabel = add('label', 'Sign-in method'); methodLabel.className = 'settings-field';
  const method = add('select', '', methodLabel);
  for (const [id, name] of [['oauth-personal', 'Google account'], ['oauth-business', 'Gemini Enterprise'], ['gemini-api-key', 'Gemini API key'], ['agent-platform', 'Agent Platform / Vertex AI']]) { const option = add('option', name, method); option.value = id; }
  const field = (label, type = 'text') => { const wrapper = add('label', label); wrapper.className = 'settings-field'; const input = add('input', '', wrapper); input.type = type; input.autocomplete = 'off'; input.maxLength = type === 'password' ? 4096 : 150; return { wrapper, input }; };
  const project = field('GCP project'), location = field('GCP location'), apiKey = field('API key', 'password');
  const keyHint = add('small', 'Keys are stored only on this computer and never returned to the browser. Convoke sets "modelProvider": "gemini" in the Antigravity CLI settings.');
  const adcHint = add('small', 'Uses Application Default Credentials. Run gcloud auth application-default login first.');
  const actions = add('div'); actions.className = 'antigravity-actions';
  const button = text => { const element = add('button', text, actions); element.type = 'button'; element.className = 'secondary-button'; return element; };
  const save = button('Save sign-in settings'), install = button('Install or update ACP runtime'), connect = button('Sign in'), refresh = button('Refresh models'), logout = button('Sign out'), cancel = button('Cancel setup');
  connect.className = 'send-button';
  const link = add('a', 'Continue with Google'); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.hidden = true;
  const callbackHelp = add('p', 'If signing in from another device, paste the full 127.0.0.1 return URL after Google redirects.'); callbackHelp.hidden = true;
  const callback = field('Google return URL', 'password'); callback.wrapper.hidden = true; callback.input.maxLength = 16384;
  const finish = add('button', 'Complete remote sign-in'); finish.type = 'button'; finish.className = 'send-button'; finish.hidden = true;
  let state, timer, loaded = false;
  const busy = () => ['installing', 'connecting', 'waiting', 'verifying'].includes(state?.phase);
  function fields() {
    project.wrapper.hidden = location.wrapper.hidden = !['oauth-business', 'agent-platform'].includes(method.value);
    apiKey.wrapper.hidden = method.value !== 'gemini-api-key';
    keyHint.hidden = apiKey.wrapper.hidden;
    adcHint.hidden = method.value !== 'agent-platform';
    connect.textContent = ['oauth-personal', 'oauth-business'].includes(method.value) ? 'Sign in with Google' : 'Connect';
  }
  method.onchange = fields;
  function update(next) {
    const previous = state; state = next;
    message.textContent = next.message + (next.models?.length ? ` ${next.models.length} models available.` : '');
    if (!loaded) {
      method.value = next.auth.method; project.input.value = next.auth.project; location.input.value = next.auth.location;
      loaded = true;
    }
    apiKey.input.placeholder = next.auth.hasApiKey ? 'Saved key (leave blank to keep)' : 'Enter API key';
    fields();
    for (const element of [save, install, connect, refresh, logout, method, project.input, location.input, apiKey.input]) element.disabled = busy();
    connect.disabled ||= !(installed || next.installed);
    refresh.disabled ||= !(installed || next.installed);
    logout.disabled ||= !(installed || next.installed);
    cancel.hidden = !busy();
    link.hidden = !next.authorizationUrl;
    if (next.authorizationUrl) link.href = next.authorizationUrl; else link.removeAttribute('href');
    callbackHelp.hidden = callback.wrapper.hidden = finish.hidden = !next.authorizationUrl;
    const codeLogin = next.authorizationMode === 'code';
    callbackHelp.textContent = codeLogin ? 'Paste the authorization code shown on the Antigravity page.' : 'If signing in from another device, paste the full 127.0.0.1 return URL after Google redirects.';
    callback.input.placeholder = codeLogin ? 'Authorization code' : 'Google return URL';
    callback.wrapper.firstChild.textContent = callback.input.placeholder;
    finish.textContent = 'Complete sign-in';
    clearTimeout(timer);
    if (busy()) timer = setTimeout(async () => {
      if (!panel.isConnected) return;
      try { update(await request('/api/antigravity/status')); } catch (error) { message.textContent = error.message; }
    }, 1000);
    if (previous && ['installing', 'connecting', 'waiting', 'verifying'].includes(previous.phase) && !busy()) onChanged();
  }
  async function action(name, body = {}) {
    try { update(await request(`/api/antigravity/${name}`, { method: 'POST', body: JSON.stringify(body) })); onChanged(); }
    catch (error) { message.textContent = error.message; }
  }
  install.onclick = () => action('install');
  save.onclick = async () => { await action('configure', { method: method.value, project: project.input.value.trim(), location: location.input.value.trim(), ...(apiKey.input.value ? { apiKey: apiKey.input.value } : {}) }); apiKey.input.value = ''; };
  connect.onclick = () => action('connect');
  refresh.onclick = () => action('refresh');
  logout.onclick = () => action('logout');
  cancel.onclick = () => action('cancel');
  finish.onclick = async () => { const url = callback.input.value; callback.input.value = ''; await action('callback', { url }); };
  fields();
  request('/api/antigravity/status').then(update).catch(error => { message.textContent = error.message; });
}
