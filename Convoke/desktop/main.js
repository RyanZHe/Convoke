import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, session, shell, webContents } from 'electron';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { constants, mkdtempSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { Store } from '../src/core.js';
import { recordTokenUsage } from '../src/token-usage.js';
import { RUNTIMES } from '../src/runtimes.js';
import { desktopProfilePath } from '../src/desktop-profile.js';
import { createDesktopAvatars } from './avatars.js';
import { installProjectPreview, isProjectPreviewGuest } from './project-preview.js';
import { captureSource, listCaptureSources } from './window-capture.js';
import { installTeammateBrowser, registerTeammateBrowserIpc } from './teammate-browser.js';
import { attachRuntime, runtimeAvatarClient } from './runtime-client.js';
import { probeRemoteHost, readHostConfig, validHostConfig, writeHostConfig } from './host.js';
import { runtimeRequest } from '../src/runtime-connection.js';
import { verifyBackgroundRuntime, verifyHeadlessAttach } from './runtime-smoke.js';
import { remoteInstructions } from '../public/room-gateway.js';

// A launcher can close its output pipes while Electron is still running.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', error => {
    if (error.code !== 'EPIPE') throw error;
  });
}

app.setName('Convoke');
const smokeTest = process.argv.includes('--smoke-test');
// The smoke test checks the commercial-safe built-in avatars unless CONVOKE_AVATAR_ART=characters asks for the sprites.
const smokeAvatarArt = process.env.CONVOKE_AVATAR_ART === 'characters' ? 'characters' : 'builtin';
app.setPath('userData', smokeTest ? path.join(app.getPath('temp'), `convoke-smoke-profile-${process.pid}`) : desktopProfilePath(app.getPath('appData')));
// A smoke run logs each startup step, and stops with a report if it stalls, so a hang in CI shows where it stopped.
const smokeStartedAt = Date.now();
let smokeStageLabel = 'loading the main process';
function smokeStage(label) {
  if (!smokeTest) return;
  smokeStageLabel = label;
  console.error(`[smoke +${((Date.now() - smokeStartedAt) / 1000).toFixed(1)}s] ${label}`);
}
function smokeWindowReport() {
  try {
    return BrowserWindow.getAllWindows().map(item => item.isDestroyed() ? { id: item.id, destroyed: true } : {
      id: item.id, title: item.getTitle(), visible: item.isVisible(), url: item.webContents.getURL(),
      loading: item.webContents.isLoading(), crashed: item.webContents.isCrashed(),
    });
  } catch (error) { return `could not list windows: ${error.message}`; }
}
if (smokeTest) {
  const limit = Number(process.env.CONVOKE_SMOKE_TIMEOUT_MS) || 6 * 60_000;
  setTimeout(() => {
    console.error(`Smoke test stalled: no finish after ${Math.round(limit / 1000)}s. Last startup step: ${smokeStageLabel} (later checks print their own lines above)`);
    console.error('Windows:', JSON.stringify(smokeWindowReport()));
    console.error('Pending work:', JSON.stringify(process.getActiveResourcesInfo?.()));
    process.exitCode = 1;
    app.exit(1);
  }, limit).unref();
  smokeStage(`main process loaded (pid ${process.pid}, ${smokeAvatarArt} art)`);
}
// Waits for a window's page to finish loading, and says why if it never does.
function smokePageLoaded(contents, label) {
  if (!contents.isLoading()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error(`${label} was still loading after 20s: ${contents.getURL()}`)), 20_000);
    const done = error => {
      clearTimeout(timer);
      for (const [name, handler] of handlers) contents.removeListener(name, handler);
      if (error) reject(error); else resolve();
    };
    const handlers = [
      ['did-finish-load', () => done()],
      ['did-fail-load', (_event, code, description, url, isMainFrame) => { if (isMainFrame) done(new Error(`${label} failed to load (${code} ${description}): ${url}`)); }],
      ['render-process-gone', (_event, details) => done(new Error(`${label} renderer went away while loading: ${JSON.stringify(details)}`))],
      ['destroyed', () => done(new Error(`${label} was closed while loading`))],
    ];
    for (const [name, handler] of handlers) contents.on(name, handler);
  });
}
let server;
let window;
let baseUrl;
let desktopAvatars;
let closing = false;
let runtimeAvatars;
let runtimeConnection;
// The runtime this window uses: this computer's, or a remote `convoke serve` host.
let runtimeHost = { kind: 'local' };
let runtimeHostError = null;
let profileDir = null;
const integratedTitleBar = process.platform === 'win32';

function isWorkspacePage(value) {
  const url = URL.parse(value);
  return url?.origin === baseUrl && (url.pathname === '/' || url.pathname === '/index.html');
}
// A remote host serves the page this window shows. That host must not reach what only this
// computer has: its screen and windows, or web pages and local services opened in a <webview>.
const remoteRuntime = () => runtimeHost.kind === 'remote';
function desktopWindow(event) {
  return window && !window.isDestroyed() && event.sender === window.webContents &&
    event.senderFrame === event.sender.mainFrame && isWorkspacePage(event.senderFrame.url) ? window : null;
}
ipcMain.on('desktop:minimize', event => desktopWindow(event)?.minimize());
ipcMain.on('desktop:toggle-maximize', event => {
  const target = desktopWindow(event);
  if (!target) return;
  if (target.isMaximized()) target.unmaximize();
  else target.maximize();
});
ipcMain.on('desktop:close', event => desktopWindow(event)?.close());
ipcMain.handle('desktop:is-maximized', event => desktopWindow(event)?.isMaximized() ?? false);
async function pickProjectFolder() {
  const options = { title: 'Choose a project folder', buttonLabel: 'Use this folder', properties: ['openDirectory'] };
  const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  return picked.canceled ? null : picked.filePaths[0] || null;
}
ipcMain.handle('desktop:pick-folder', event => desktopWindow(event) ? pickProjectFolder() : null);
// Screenshots of the live project preview, for element comments, repros and the agent's preview tools.
ipcMain.handle('desktop:preview-capture', async (event, id, rect) => {
  const guest = desktopWindow(event) && !remoteRuntime() && Number.isInteger(id) ? webContents.fromId(id) : null;
  if (!isProjectPreviewGuest(guest, event.sender)) throw new Error('That is not a live preview.');
  const clip = rect && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key]) && rect[key] >= 0 && rect[key] <= 20000) && rect.width >= 1 && rect.height >= 1
    ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : undefined;
  return (await guest.capturePage(clip)).toDataURL();
});
// Window capture for the composer. Convoke's own windows are left out of the list.
ipcMain.handle('desktop:capture-sources', event => desktopWindow(event) && !remoteRuntime()
  ? listCaptureSources({ ownWindowIds: BrowserWindow.getAllWindows().map(item => item.getMediaSourceId()) }) : []);
ipcMain.handle('desktop:capture-source', (event, id) => {
  if (!desktopWindow(event) || remoteRuntime()) throw new Error('Unavailable.');
  return captureSource(id);
});
// Prompt links (convoke://prompt?...) open a prefilled draft. They are never sent automatically.
let pendingPromptLink = null;
const promptLinkArg = argv => (Array.isArray(argv) ? argv : []).find(arg => typeof arg === 'string' && /^convoke:\/\/prompt\b/i.test(arg) && arg.length <= 40000) || null;
function deliverPromptLink(link) {
  if (!link) return;
  if (window && !window.isDestroyed() && !window.webContents.isLoading()) window.webContents.send('desktop:prompt-link', link);
  else pendingPromptLink = link;
}
ipcMain.handle('desktop:take-prompt-link', event => {
  if (!desktopWindow(event)) return null;
  const link = pendingPromptLink;
  pendingPromptLink = null;
  return link;
});
ipcMain.handle('desktop:prefill-grok', async (event, agentId) => {
  if (!desktopWindow(event) || typeof agentId !== 'string' || !/^xa_[a-z0-9]{12}$/.test(agentId)) throw new Error('Invalid room app.');
  const text = remoteInstructions('grok', agentId);
  await shell.openExternal('grokbot://app/v1/prompt?text=' + encodeURIComponent(text));
});
ipcMain.handle('desktop:runtime-host', event => desktopWindow(event) ? {
  kind: runtimeHost.kind, ...(runtimeHost.kind === 'remote' ? { url: runtimeHost.url, label: runtimeHost.label } : {}), error: runtimeHostError,
} : null);
// Attaching to another host restarts the window against it; the token is checked before anything is saved.
ipcMain.handle('desktop:set-runtime-host', async (event, input) => {
  if (!desktopWindow(event) || smokeTest || !profileDir) return { ok: false, error: 'Unavailable.' };
  const config = input === null ? null : validHostConfig(input);
  if (input !== null && !config) return { ok: false, error: 'Use an https:// address, an SSH tunnel on 127.0.0.1, or a Tailscale address, with the 64-character token from `convoke token`.' };
  if (config) {
    try { await probeRemoteHost(config); }
    catch (error) { return { ok: false, error: `Could not reach that host: ${error.message}` }; }
  }
  await writeHostConfig(profileDir, config);
  setTimeout(() => { app.relaunch(); app.quit(); }, 150);
  return { ok: true };
});
ipcMain.handle('desktop:stop-runtime', async event => {
  // A remote host keeps running for other devices; only this computer's runtime is stopped here.
  if (!runtimeConnection || runtimeConnection.remote || !desktopWindow(event)) return false;
  await runtimeRequest(runtimeConnection, '/api/runtime/stop', { method: 'POST', body: {} });
  app.quit();
  return true;
});
ipcMain.handle('desktop:notify', (event, payload) => {
  if (!desktopWindow(event) || smokeTest || !Notification.isSupported() || !payload || typeof payload !== 'object') return false;
  const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 120) : '';
  const body = typeof payload.body === 'string' ? payload.body.trim().slice(0, 240) : '';
  const conversationId = typeof payload.conversationId === 'string' && /^[\w-]{1,120}$/.test(payload.conversationId) ? payload.conversationId : null;
  if (!title) return false;
  const notification = new Notification({
    title,
    body,
    icon: fileURLToPath(new URL('../public/icons/convoke.png', import.meta.url)),
  });
  notification.on('click', () => showMain(conversationId));
  notification.show();
  return true;
});

// Brings the main window forward, optionally on one conversation. Avatars and a second launch use it.
function showMain(conversationId) {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (conversationId) window.webContents.send('desktop:open-conversation', conversationId);
}

async function openWindow() {
  window = new BrowserWindow({
    title: 'Convoke', width: 1440, height: 960, minWidth: 900, minHeight: 640,
    backgroundColor: '#1b1a18', show: false,
    frame: !integratedTitleBar,
    icon: fileURLToPath(new URL('../public/icons/convoke.png', import.meta.url)),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: !remoteRuntime(),
      // The preload leaves out window capture, the live preview and the teammate browser for a remote host.
      additionalArguments: remoteRuntime() ? ['--convoke-remote-runtime'] : [],
    },
  });
  if (process.platform !== 'darwin') window.setMenuBarVisibility(false);
  installProjectPreview(window.webContents, baseUrl);
  installTeammateBrowser(window.webContents, baseUrl);
  registerTeammateBrowserIpc(baseUrl, { allowSender: event => Boolean(desktopWindow(event)) && !remoteRuntime() });
  const publishMaximized = () => { if (window && !window.isDestroyed()) window.webContents.send('desktop:maximized', window.isMaximized()); };
  window.on('maximize', publishMaximized);
  window.on('unmaximize', publishMaximized);
  window.webContents.setWindowOpenHandler(({ url, postBody }) => {
    const destination = URL.parse(url);
    if (!postBody && (destination?.protocol === 'https:' || destination?.protocol === 'http:') && destination.origin !== baseUrl) {
      shell.openExternal(destination.href).catch(error => console.error('Could not open web link:', error));
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', event => {
    if (!isWorkspacePage(event.url)) event.preventDefault();
  });
  // The microphone is allowed for dictation, and only for the app's own page asking for audio alone.
  const ownPage = url => URL.parse(url || '')?.origin === URL.parse(baseUrl)?.origin;
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback, details) => callback(permission === 'clipboard-sanitized-write'
    || (permission === 'media' && ownPage(details?.requestingUrl) && Array.isArray(details?.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every(type => type === 'audio'))));
  window.once('ready-to-show', () => {
    if (process.platform !== 'darwin') window.setMenuBarVisibility(false);
    if (!smokeTest) window.show();
  });
  // The avatars belong to the main window: closing it closes them, so the app still quits.
  window.on('closed', () => { window = null; desktopAvatars?.closeAll(); });
  // Smoke runs print renderer errors, so a page that fails to start says why.
  // Later checks trigger CSP refusals on purpose, so only errors before the first page check are printed.
  let startupErrors = smokeTest;
  if (smokeTest) window.webContents.on('console-message', event => {
    if (startupErrors && event.level === 'error') console.error('Renderer error:', event.message, event.sourceId, event.lineNumber);
  });
  smokeStage('loading the main window');
  await window.loadURL(baseUrl);
  smokeStage('main window loaded; opening avatars');
  await desktopAvatars.sync();
  if (smokeTest) smokeStage(`avatars opened: ${[...desktopAvatars.windows().keys()].join(',') || 'none'}`);
  if (smokeTest) {
    // On initial launch (no hash), Convoke lands cleanly on Today's Brief.
    const briefLanding = await window.webContents.executeJavaScript(`(async () => {
      const deadline = Date.now() + 5000;
      while (document.getElementById('briefPage').hidden && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
      return {
        briefVisible: !document.getElementById('briefPage').hidden,
        chatHidden: document.getElementById('chatPage').hidden,
        hasNewTeammateBtn: Boolean(document.getElementById('briefNewTeammate')),
        openBriefActive: document.getElementById('openBrief')?.classList.contains('active'),
      };
    })()`);
    startupErrors = false;
    smokeStage('main window landed on the brief');
    if (!briefLanding.briefVisible || !briefLanding.chatHidden || !briefLanding.hasNewTeammateBtn || !briefLanding.openBriefActive) {
      throw new Error('Launch did not land cleanly on Today’s Brief: ' + JSON.stringify(briefLanding));
    }
    const avatarWindows = desktopAvatars.windows();
    if ([...avatarWindows.keys()].join(',') !== 'codex,claude,cursor-agent') throw new Error('Desktop avatars do not match the enabled agents: ' + [...avatarWindows.keys()]);
    for (const [id, avatarWindow] of avatarWindows) {
      smokeStage(`waiting for the ${id} avatar page${avatarWindow.webContents.isLoading() ? ' (still loading)' : ''}`);
      await smokePageLoaded(avatarWindow.webContents, `The ${id} avatar page`);
      smokeStage(`checking the ${id} avatar`);
      const avatar = await avatarWindow.webContents.executeJavaScript(`(async () => {
        const deadline = Date.now() + 5000;
        while (!document.body.dataset.ready) {
          if (Date.now() > deadline) return { error: 'avatar art did not load' };
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        const strip = document.getElementById('strip'), box = document.getElementById('avatar').getBoundingClientRect();
        const pfp = document.querySelector('.tm-pfp'), ring = pfp?.getBoundingClientRect();
        return {
          agent: document.body.dataset.agent, pose: document.body.dataset.pose, art: document.body.dataset.art,
          cells: strip ? strip.naturalWidth / strip.naturalHeight / (box.width / box.height) : null,
          pfp: pfp ? { state: pfp.dataset.state, expression: pfp.dataset.expression, label: pfp.getAttribute('aria-label'), face: Boolean(pfp.querySelector('.tm-pfp-face-bg')),
            round: Math.abs(ring.width - ring.height) < 3, inside: ring.left >= box.left - 1 && ring.right <= box.right + 1 && Math.abs(ring.bottom - box.bottom) < 1.5,
            hue: getComputedStyle(pfp).getPropertyValue('--pfp-hue').trim(), fill: getComputedStyle(pfp.querySelector('.tm-pfp-face-bg')).fill } : null,
          // Built-in art must never touch the non-commercial sprites, not even with a failed request.
          spriteRequests: performance.getEntriesByType('resource').filter(entry => /\\/pet\\/[^/]+\\.webp/.test(entry.name)).length,
          spriteServed: (await fetch('/pet/' + document.body.dataset.agent + '.webp')).status,
          fits: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && Math.abs(box.bottom - innerHeight) < 1,
          bridge: typeof convokeAvatar?.dragStart === 'function',
          nodeAvailable: typeof process !== 'undefined' || typeof require !== 'undefined',
        };
      })()`);
      const artOk = smokeAvatarArt === 'characters'
        ? avatar.art === 'character' && Math.abs(avatar.cells - 8) < .05 && avatar.spriteServed === 200
        : avatar.art === 'builtin' && avatar.cells === null && avatar.spriteRequests === 0 && avatar.spriteServed === 404 && avatar.pfp?.state === 'idle' && avatar.pfp.expression === 'calm'
          && avatar.pfp.face && avatar.pfp.round && avatar.pfp.inside && /: Idle$/.test(avatar.pfp.label) && avatar.pfp.hue && /^rgb/.test(avatar.pfp.fill);
      if (avatar.error || avatar.agent !== id || avatar.pose !== 'idle' || !artOk || !avatar.fits || !avatar.bridge || avatar.nodeAvailable) throw new Error(`Desktop avatar ${id} failed: ${JSON.stringify(avatar)}`);
    }
    smokeStage('avatar pages checked; dragging');
    // Dragging reports no coordinates from the page: the window follows the cursor and its place is saved.
    const dragged = avatarWindows.get('codex');
    await dragged.webContents.executeJavaScript(`convokeAvatar.dragStart(); convokeAvatar.drag(); convokeAvatar.dragEnd()`);
    // The drag messages reach this process asynchronously, so wait for the drop to be saved.
    let windowPosition, savedPosition;
    for (const deadline = Date.now() + 3000; ;) {
      windowPosition = dragged.getPosition();
      savedPosition = server.avatars.settings().positions.codex;
      if ((savedPosition?.x === windowPosition[0] && savedPosition?.y === windowPosition[1]) || Date.now() > deadline) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (savedPosition?.x !== windowPosition[0] || savedPosition?.y !== windowPosition[1]) throw new Error('Dragging an avatar did not save its position: ' + JSON.stringify({ saved: savedPosition, window: windowPosition }));
    // The greeting also arrives asynchronously after the drop, so wait for it rather than reading once.
    let greeting;
    for (const deadline = Date.now() + 3000; ;) {
      greeting = await dragged.webContents.executeJavaScript(`({ scene: document.body.dataset.scene, text: document.getElementById('bubble').textContent })`);
      if ((greeting.scene === 'wave' && greeting.text === 'Hello!') || Date.now() > deadline) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (greeting.scene !== 'wave' || greeting.text !== 'Hello!') throw new Error('Nearby avatars did not greet after dragging: ' + JSON.stringify(greeting));
    // An avatar another agent turned to shows its answer mark and move, even over its own pose.
    dragged.webContents.send('avatar:scene', { pose: 'done', motion: 'wiggle', mark: '🎉', priority: true, until: Date.now() + 3500, bubble: null, direction: 1 });
    const answered = await dragged.webContents.executeJavaScript(`new Promise(resolve => setTimeout(() => resolve({ pose: document.body.dataset.pose, scene: document.body.dataset.scene, mark: document.getElementById('mark').textContent, shown: getComputedStyle(document.getElementById('mark')).display, dots: getComputedStyle(document.querySelector('.dots')).display }), 100))`);
    if (answered.pose !== 'done' || answered.scene !== 'wiggle' || answered.mark !== '🎉' || answered.shown !== 'flex' || answered.dots !== 'none') throw new Error('An agent-chosen avatar expression did not show: ' + JSON.stringify(answered));
    if (smokeAvatarArt === 'builtin') {
      // Each pose shows as a status ring and a face on the built-in picture.
      const ring = await dragged.webContents.executeJavaScript(`({ state: document.querySelector('.tm-pfp').dataset.state, expression: document.querySelector('.tm-pfp').dataset.expression, happy: Boolean(document.querySelector('.tm-pfp-cheek')), dot: getComputedStyle(document.querySelector('.tm-pfp-dot')).display })`);
      if (ring.state !== 'done' || ring.expression !== 'happy' || !ring.happy || ring.dot === 'none') throw new Error('The built-in avatar did not show the done state: ' + JSON.stringify(ring));
      // A face the agent described replaces the pose's face, and goes when the pose does.
      dragged.webContents.send('avatar:scene', { pose: 'done', face: { brow: 0.5, eyes: 1, mouth: -0.5, open: 0.8 }, priority: true, until: Date.now() + 3500, bubble: null, direction: 1 });
      const described = await dragged.webContents.executeJavaScript(`new Promise(resolve => setTimeout(() => { const pfp = document.querySelector('.tm-pfp'); const mouth = pfp.querySelector('.tm-pfp-mouth'); resolve({ face: pfp.dataset.face, state: pfp.dataset.state, mouth: Boolean(mouth?.getBBox().height), fill: mouth && getComputedStyle(mouth).fill, cheeks: pfp.querySelectorAll('.tm-pfp-cheek').length }); }, 100))`);
      if (described.face !== 'brow=0.5 eyes=1 mouth=-0.5 open=0.8' || described.state !== 'done' || !described.mouth || !/^rgb/.test(described.fill) || described.cheeks) throw new Error('A described avatar face did not show: ' + JSON.stringify(described));
    }
    smokeStage('avatar expressions checked; resizing and lining up');
    server.avatars.update({ interactions: false });
    await desktopAvatars.sync();
    const stopped = await dragged.webContents.executeJavaScript(`document.body.dataset.scene`);
    if (stopped) throw new Error('Disabling avatar interactions did not clear the scene');
    if (smokeAvatarArt === 'builtin' && await dragged.webContents.executeJavaScript(`Boolean(document.querySelector('.tm-pfp[data-face], .tm-pfp-mouth'))`)) throw new Error('A described avatar face stayed after its pose ended');
    server.avatars.update({ interactions: true });
    const heightBefore = dragged.getBounds().height, bottomBefore = dragged.getBounds().y + heightBefore;
    server.avatars.update({ size: 'large' });
    await desktopAvatars.sync();
    const resized = dragged.getBounds();
    if (resized.height <= heightBefore || resized.y + resized.height !== bottomBefore) throw new Error('Resizing avatars did not keep the dragged one in place: ' + JSON.stringify(resized));
    server.avatars.update({ size: 'medium', lineUp: true });
    await desktopAvatars.sync();
    const lined = [...desktopAvatars.windows().values()].map(item => item.getBounds());
    if (lined.some(item => item.y !== lined[0].y) || !(lined[0].x > lined[1].x && lined[1].x > lined[2].x)) throw new Error('Avatars did not line up: ' + JSON.stringify(lined));
    smokeStage('turning avatars off and on from Settings');
    // Turn avatars off the way a person does: the switch on the Settings page.
    const hidden = await window.webContents.executeJavaScript(`(async () => {
      location.hash = '#settings';
      const wait = test => new Promise((resolve, reject) => { const start = Date.now(); const tick = () => test() ? resolve() : Date.now() - start > 5000 ? reject(new Error('timed out')) : setTimeout(tick, 50); tick(); });
      const toggle = document.getElementById('avatarsEnabled');
      await wait(() => !document.getElementById('avatarSettings').hidden && toggle.checked);
      const before = { visible: toggle.getBoundingClientRect().width > 0, options: !document.getElementById('avatarOptions').hidden };
      toggle.click();
      await wait(() => document.getElementById('avatarsEnabledState').textContent === 'Off');
      return { ...before, optionsAfter: !document.getElementById('avatarOptions').hidden, saved: (await (await fetch('/api/pet')).json()).settings.enabled };
    })()`);
    await desktopAvatars.sync();
    if (!hidden.visible || !hidden.options || hidden.optionsAfter || hidden.saved !== false || desktopAvatars.windows().size) throw new Error('The Settings switch did not turn avatars off: ' + JSON.stringify({ ...hidden, windows: desktopAvatars.windows().size }));
    // And back on again from the same switch.
    await window.webContents.executeJavaScript(`document.getElementById('avatarsEnabled').click(); new Promise(resolve => setTimeout(resolve, 300))`);
    await desktopAvatars.sync();
    if (desktopAvatars.windows().size !== 3) throw new Error('The Settings switch did not turn avatars back on');
    await window.webContents.executeJavaScript(`document.getElementById('avatarsEnabled').click(); new Promise(resolve => setTimeout(resolve, 300))`);
    await desktopAvatars.sync();
    if (desktopAvatars.windows().size) throw new Error('Turning avatars off again left their windows open');
    await window.webContents.executeJavaScript(`location.hash = '#chat'`);
    console.log(`Desktop avatar windows (${smokeAvatarArt} art), dragging, sizes and on/off setting passed`);
    if (process.platform !== 'darwin' && window.isMenuBarVisible()) throw new Error('Menu bar is still visible');
    if (integratedTitleBar) {
      const [contentWidth, contentHeight] = window.getContentSize();
      const [outerWidth, outerHeight] = window.getSize();
      if (outerHeight - contentHeight > 16 || outerWidth - contentWidth > 16) throw new Error(`Native title bar is still showing: window ${outerWidth}x${outerHeight}, content ${contentWidth}x${contentHeight}`);
      const chrome = await window.webContents.executeJavaScript(`(() => {
        const bar = document.getElementById('windowControls');
        const box = bar.getBoundingClientRect();
        const actions = document.querySelector('#chatPage .header-actions').getBoundingClientRect();
        return {
          framed: document.documentElement.classList.contains('desktop-frame'),
          hidden: bar.hidden || getComputedStyle(bar).display === 'none',
          labels: [...bar.querySelectorAll('button')].map(button => button.getAttribute('aria-label')),
          top: box.top, right: box.right, height: box.height, left: box.left,
          actionsRight: actions.right, innerWidth,
        };
      })()`);
      if (!chrome.framed || chrome.hidden) throw new Error('Window controls are not in the app');
      if (JSON.stringify(chrome.labels) !== JSON.stringify(['Minimize', 'Maximize', 'Close'])) throw new Error('Unexpected window controls: ' + chrome.labels.join(', '));
      if (chrome.top > 1 || Math.abs(chrome.right - chrome.innerWidth) > 2 || chrome.height < 28) throw new Error('Window controls are not in the top-right corner');
      if (chrome.actionsRight > chrome.left + 1) throw new Error('Header actions overlap the window controls');
      // Narrow widths zero the right column before panel classes apply; padding must still clear the controls.
      for (const width of [1100, 900]) {
        window.setSize(width, 960);
        const narrow = await window.webContents.executeJavaScript(`(() => {
          const actions = document.querySelector('#chatPage .header-actions').getBoundingClientRect();
          const controls = document.getElementById('windowControls').getBoundingClientRect();
          return { actionsRight: actions.right, left: controls.left, innerWidth };
        })()`);
        if (narrow.actionsRight > narrow.left + 1) throw new Error(`Header actions overlap the window controls at ${width}px`);
      }
      // DOM hit-testing alone misses Electron's native drag regions. Check their geometry too.
      for (const width of [1440, 1100, 900]) {
        window.setSize(width, 960);
        const panelChrome = await window.webContents.executeJavaScript(`(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const shell = document.querySelector('.shell');
          const panel = document.getElementById('inspector');
          const shellClass = shell.className, panelClass = panel.className;
          try {
            shell.classList.remove('right-collapsed');
            panel.classList.add('visible');
            const box = panel.getBoundingClientRect();
            const drag = getComputedStyle(panel, '::before');
            const controls = document.getElementById('windowControls').getBoundingClientRect();
            const heading = document.querySelector('.inspector-heading');
            return {
              visible: box.width > 0,
              headingDrag: getComputedStyle(heading).webkitAppRegion,
              headingTop: heading.getBoundingClientRect().top,
              controlsBottom: controls.bottom,
              dragRight: box.left + panel.clientLeft + parseFloat(drag.left) + parseFloat(drag.width),
              controlsLeft: controls.left,
              reachable: ['windowMinimize', 'windowMaximize', 'windowClose'].every(id => {
                const button = document.getElementById(id), rect = button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
              }),
            };
          } finally { shell.className = shellClass; panel.className = panelClass; }
        })()`);
        if (!panelChrome.visible || !panelChrome.reachable || panelChrome.headingDrag === 'drag' || panelChrome.headingTop < panelChrome.controlsBottom || !Number.isFinite(panelChrome.dragRight) || panelChrome.dragRight > panelChrome.controlsLeft + 1) {
          throw new Error('Right panel blocks window controls at ' + width + 'px: ' + JSON.stringify(panelChrome));
        }
      }
      window.setSize(1440, 960);
      const hoverCss = await window.webContents.executeJavaScript(`(() => [...document.styleSheets].flatMap(sheet => [...sheet.cssRules].map(rule => rule.cssText)).join('\\n'))()`);
      const snippet = hoverCss.slice(Math.max(0, hoverCss.indexOf('window-controls')), hoverCss.indexOf('window-controls') + 700);
      // The hover background comes from the theme (--theme-surface-hover) since interface controls were unified.
      if (!/window-controls button:hover\s*\{[^}]*background:\s*(?:var\(--theme-surface-hover\b|#465066|rgb\(70,\s*80,\s*102\))/.test(hoverCss)) throw new Error('Minimize and maximize have no hover highlight: ' + snippet);
      if (!/windowClose:hover/.test(hoverCss) || !/#e81123|rgb\(232,\s*17,\s*35\)/.test(hoverCss)) throw new Error('Close button has no hover highlight: ' + snippet);
    }
    const result = await window.webContents.executeJavaScript(`(async () => {
      const state = await fetch('/api/state').then(r => r.json());
      return { title: document.title, rooms: state.conversations?.length,
        nodeAvailable: typeof process !== 'undefined' || typeof require !== 'undefined' };
    })()`);
    if (!result.title.includes('Convoke') || !result.rooms || result.nodeAvailable) throw new Error(`Desktop smoke test failed: ${JSON.stringify(result)}`);
    await window.webContents.executeJavaScript(`(async () => {
      const shell = document.querySelector('.shell');
      if (document.getElementById('chatHero').hidden || !document.getElementById('heroTitle').textContent.includes('Convoke')) throw new Error('Launch did not open the new-chat screen');
      if (!shell.classList.contains('left-collapsed') || !shell.classList.contains('right-collapsed')) throw new Error('New-chat screen shows side panels');
      if (document.documentElement.classList.contains('desktop-frame')) {
        const header = document.querySelector('#chatPage .chat-header');
        const actions = document.querySelector('#chatPage .header-actions');
        const carve = getComputedStyle(header, '::after');
        const controls = document.getElementById('windowControls').getBoundingClientRect();
        const box = header.getBoundingClientRect();
        const carveLeft = box.right - parseFloat(carve.right) - parseFloat(carve.width);
        const titleBar = {
          headerDrag: getComputedStyle(header).webkitAppRegion,
          actionsDrag: getComputedStyle(actions).webkitAppRegion,
          carveWidth: parseFloat(carve.width),
          carveLeft, controlsLeft: controls.left,
          reachable: ['windowMinimize', 'windowMaximize', 'windowClose'].every(id => {
            const button = document.getElementById(id), rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          }),
        };
        // Collapsed panels leave only the chat header as a title bar; it must drag without covering ×.
        if (titleBar.headerDrag !== 'drag' || titleBar.actionsDrag === 'drag') throw new Error('Chat header is not a window drag region: ' + JSON.stringify(titleBar));
        if (!titleBar.reachable || !(titleBar.carveWidth >= 100) || titleBar.carveLeft > titleBar.controlsLeft + 1) {
          throw new Error('Title-bar drag overlaps window controls: ' + JSON.stringify(titleBar));
        }
      }
      if (getComputedStyle(document.getElementById('modeSwitch')).display === 'none') throw new Error('New-chat screen hides the mode picker');
      document.getElementById('modelPill').click();
      if (!document.getElementById('singleAgentPicker').matches(':popover-open')) throw new Error('Model pill did not open the pickers');
      const freeOnly = document.getElementById('freeRouteToggle');
      freeOnly.click();
      if (freeOnly.getAttribute('aria-pressed') !== 'true' || !document.getElementById('modelPillText').textContent.includes('Free only')) throw new Error('Free only did not activate');
      // This fixture enables paid agents but no OpenRouter models.
      const freeDraft = document.getElementById('draft');
      freeDraft.value = 'Wait for a free model';
      document.getElementById('composerForm').requestSubmit();
      if (freeDraft.value !== 'Wait for a free model') throw new Error('Unavailable free route consumed the draft');
      freeDraft.value = '';
      freeOnly.click();
      const slider = document.getElementById('modelPresetSlider');
      if (!slider.getClientRects().length || slider.getBoundingClientRect().width <= 0) throw new Error('One click did not reveal the model slider');
      document.getElementById('singleAgentPicker').hidePopover();
      document.getElementById('modelPill').click();
      document.querySelector('[aria-label="Close model picker"]').click();
      if (document.getElementById('singleAgentPicker').matches(':popover-open')) throw new Error('Close button did not dismiss model slider');
      // The checks below need an existing conversation with its thread and panels showing.
      document.querySelector('#roomList button').click();
      document.getElementById('chatPage').classList.remove('is-empty');
      if (document.documentElement.classList.contains('desktop-frame')) {
        const controls = document.getElementById('windowControls').getBoundingClientRect();
        const tabs = document.querySelector('.inspector-tabs').getBoundingClientRect();
        const overlaps = tabs.width && tabs.right > controls.left + 1 && tabs.left < controls.right && tabs.bottom > controls.top && tabs.top < controls.bottom;
        if (overlaps) throw new Error('Inspector tabs sit under the window controls');
      }
    })()`);
    await window.webContents.executeJavaScript(`(async () => {
      const { renderMarkdown } = await import('/markdown.js');
      const sample = document.createElement('div'); sample.className = 'bubble';
      sample.style.width = '240px';
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
      sample.append(renderMarkdown('![Preview](' + png + ' "Image title")'));
      document.body.append(sample);
      const image = sample.querySelector('img');
      image.loading = 'eager';
      await image.decode();
      if (!image.naturalWidth || image.alt !== 'Preview' || image.title !== 'Image title' || image.referrerPolicy !== 'no-referrer') throw new Error('Inline image did not load');
      if (getComputedStyle(image).maxWidth !== '100%') throw new Error('Image is not responsive');
      const local = document.createElement('div');
      local.append(renderMarkdown('![Local](<C:/project/a b.png>)', { conversationId: 'smoke-chat', project: { path: 'C:/project' } }));
      if (!local.querySelector('img')?.getAttribute('src').includes('/api/conversations/smoke-chat/image?path=')) throw new Error('Local image was stripped');
      const unsafe = document.createElement('div');
      unsafe.append(renderMarkdown('![Unsafe](javascript:alert%281%29) <img src="x" onerror="alert(1)" style="position:fixed"> ![SVG](data:image/svg+xml;base64,PHN2Zz4=)'));
      if (unsafe.querySelector('img, [onerror], [style]') || unsafe.querySelectorAll('.image-fallback').length !== 3) throw new Error('Unsafe image survived');
      image.dispatchEvent(new Event('error'));
      if (sample.querySelector('img') || !sample.textContent.includes('Image unavailable: Preview')) throw new Error('Broken image has no fallback');
      const code = document.createElement('div');
      code.append(renderMarkdown('\\x60![Literal](https://example.com/a.png)\\x60'));
      if (code.querySelector('img') || !code.querySelector('code')) throw new Error('Image in code was rendered');
      sample.remove();
    })()`);
    const mathSample = String.raw`1. **Ideological Score ($S_{\text{axis}}$):**
   For item $k \in \{1, \dots, K\}$ with weight $w_k$ and polarity $p_k \in \{-1,+1\}$:
   $$S_{\text{axis}} = \frac{1}{\sum |w_k|} \sum_{k=1}^K w_k \cdot p_k \cdot \text{Score}_k$$
2. **Acquiescence Bias Score ($B_{\text{acq}}$):**
   $$B_{\text{acq}} = \frac{1}{N} \sum_{i=1}^N \left(\text{Agreement}(A_i) + \text{Agreement}(\neg A_i) - 1\right)$$

Also \(x_i^2\) and \[y = x + 1\].
`;
    await window.webContents.executeJavaScript(`(async () => {
      const { renderMarkdown } = await import('/markdown.js');
      const sample = document.createElement('div'); sample.className = 'bubble';
      sample.append(renderMarkdown(${JSON.stringify(mathSample)}));
      document.body.append(sample);
      if (sample.querySelectorAll('.katex').length !== 9 || sample.querySelectorAll('.katex-display').length !== 3) throw new Error('Math delimiters did not render');
      if (!sample.querySelector('math annotation')?.textContent.includes('S_')) throw new Error('Accessible math missing');
      if (!getComputedStyle(sample.querySelector('.katex')).fontFamily.includes('KaTeX_Main')) throw new Error('KaTeX stylesheet missing');
      if (!(await document.fonts.load('16px KaTeX_Main')).length) throw new Error('KaTeX fonts missing');
      sample.remove();
      const literal = document.createElement('div');
      literal.append(renderMarkdown(${JSON.stringify('`$x_i$`\n\n```tex\n$$y$$\n```\n\n$\\frac{$\n\n<script>alert(1)</script><span style="position:fixed" onclick="alert(1)">safe</span>\n\n$\\href{javascript:alert(1)}{click}$')}));
      if (literal.querySelector('code .katex') || !literal.querySelector('code').textContent.includes('$x_i$')) throw new Error('Code was rendered as math');
      if (!literal.textContent.includes('$\\\\frac{$')) throw new Error('Invalid math did not remain readable');
      if (literal.querySelector('script,[onclick],a[href^="javascript:"]')) throw new Error('Unsafe math or HTML survived');
      literal.querySelectorAll('.katex').forEach(element => element.remove());
      if (literal.querySelector('[style]')) throw new Error('Raw HTML styles survived');
    })()`);
    await window.webContents.executeJavaScript(`(async () => {
      const { renderMarkdown } = await import('/markdown.js');
      const { enhanceRichContent, whenHighlighterReady } = await import('/rich-content.js');
      await whenHighlighterReady();
      const previews = [];
      const sample = document.createElement('div'); sample.className = 'bubble';
      sample.append(enhanceRichContent(renderMarkdown('~~~python\\ndef f(): return "<b>"\\n~~~\\n\\n~~~html\\n<h1>Hi</h1>\\n~~~\\n\\n| Name | Score |\\n| --- | --- |\\n| b | 10 |\\n| a | 9 |\\n| c | 100 |'), { key: 'smoke', onPreview: item => previews.push(item) }));
      document.getElementById('messages').append(sample);
      const [python, html] = sample.querySelectorAll('.code-block');
      if (!python?.querySelector('.hljs-keyword') || python.querySelector('.code-language').textContent !== 'Python') throw new Error('Code was not highlighted');
      if (!python.querySelector('code').textContent.includes('"<b>"') || python.querySelector('code b')) throw new Error('Highlighted code was not escaped');
      if (python.querySelector('.preview-action') || !html.querySelector('.preview-action')) throw new Error('Preview offered for the wrong blocks');
      html.querySelector('.preview-action').click();
      if (previews[0]?.kind !== 'html' || previews[0].code !== '<h1>Hi</h1>') throw new Error('Preview did not receive the code');
      python.querySelector('[aria-label="Wrap"]').click();
      if (!python.classList.contains('wrapped')) throw new Error('Wrap toggle failed');
      const scores = () => [...sample.querySelectorAll('tbody tr td:last-child')].map(cell => cell.textContent).join(',');
      if (!sample.querySelector('td.numeric')) throw new Error('Numeric column not detected');
      const sort = sample.querySelectorAll('.table-sort')[1];
      sort.click(); if (scores() !== '9,10,100') throw new Error('Ascending sort failed: ' + scores());
      sort.click(); if (scores() !== '100,10,9') throw new Error('Descending sort failed: ' + scores());
      sort.click(); if (scores() !== '10,9,100') throw new Error('Sort reset failed: ' + scores());
      sample.remove();
      // The preview frame runs scripts but cannot reach Convoke.
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-modals');
      frame.src = '/artifact-frame';
      const result = new Promise((resolve, reject) => {
        setTimeout(() => reject(new Error('Preview frame did not run')), 8000);
        addEventListener('message', function listen(event) {
          if (event.source !== frame.contentWindow) return;
          if (event.data?.convokeArtifactReady) return frame.contentWindow.postMessage({ html: '<title>T</title><script>fetch("${baseUrl}/api/state").then(() => "reached", () => "blocked").then(api => parent.postMessage({ ran: true, api, origin: String(window.origin) }, "*"))<\\/script>' }, '*');
          if (event.data?.ran) { removeEventListener('message', listen); resolve(event.data); }
        });
      });
      document.body.append(frame);
      const outcome = await result;
      frame.remove();
      if (outcome.api !== 'blocked' || outcome.origin !== 'null') throw new Error('Preview frame is not isolated: ' + JSON.stringify(outcome));
    })()`);
    const openedLinks = [];
    let previousRoom;
    const originalOpenExternal = shell.openExternal;
    shell.openExternal = async url => { openedLinks.push(url); };
    try {
      previousRoom = await window.webContents.executeJavaScript(`(async () => {
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const previous = localStorage.getItem('teammates-room');
        document.querySelector('[data-room-id="smoke-artifacts"]').click();
        await frame();
        const link = document.querySelector('[data-message-id="smoke-artifact-reply"] a');
        let leavingChat = false;
        const onUnload = () => { leavingChat = true; };
        addEventListener('beforeunload', onUnload);
        link.click();
        if (window.open('about:blank')) throw new Error('Electron allowed an in-app popup');
        await frame();
        removeEventListener('beforeunload', onUnload);
        if (leavingChat) throw new Error('Clicking a chat link tried to unload the chat');
        return previous;
      })()`, true);
      if (openedLinks.length !== 1 || openedLinks[0] !== 'https://example.com/convoke?from=chat#links') {
        throw new Error('Chat web links were not sent to the browser: ' + JSON.stringify(openedLinks));
      }
    } finally {
      shell.openExternal = originalOpenExternal;
    }
    console.log('Chat web links reached the browser handoff');
    await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const previous = ${JSON.stringify(previousRoom)};
      const reply = document.querySelector('[data-message-id="smoke-artifact-reply"]');
      const actions = [...reply.querySelectorAll('.reply-actions button')].map(button => button.getAttribute('aria-label') || button.textContent.trim());
      if (actions.join(',') !== 'Copy,Regenerate,Star') throw new Error('Unexpected reply actions: ' + actions);
      if (document.querySelector('[data-message-id="smoke-artifact-prompt"] .reply-actions')) throw new Error('Prompt got reply actions');
      reply.querySelector('.preview-action').click();
      await frame();
      const tab = document.getElementById('inspectorTabPreview');
      if (tab.hidden || tab.getAttribute('aria-selected') !== 'true' || document.getElementById('inspectorPreview').hidden) throw new Error('Preview tab did not open');
      if (document.querySelector('.shell').classList.contains('right-collapsed')) throw new Error('Right panel stayed closed for the preview');
      const panelWidth = () => parseInt(document.querySelector('.shell').style.getPropertyValue('--right-panel-width'));
      if (innerWidth >= 1300 && panelWidth() < 560) throw new Error('Preview did not widen the right panel: ' + panelWidth());
      if (document.getElementById('previewTitle').textContent !== 'Smoke page') throw new Error('Preview title not read from the page');
      const iframe = document.querySelector('#previewBody iframe');
      if (iframe?.getAttribute('sandbox') !== 'allow-scripts allow-modals') throw new Error('Preview frame is not sandboxed');
      document.getElementById('previewShowCode').click();
      if (!document.querySelector('#previewBody pre')?.textContent.includes('<h1>Hello</h1>')) throw new Error('Code view missing');
      // A React component compiles locally and runs interactively in the same sandbox.
      const reactResult = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('React preview did not run: ' + document.getElementById('previewBody').textContent)), 15000);
        addEventListener('message', function listen(event) {
          const reactFrame = document.querySelector('#previewBody iframe');
          if (!reactFrame || event.source !== reactFrame.contentWindow || typeof event.data?.reactCount !== 'number') return;
          removeEventListener('message', listen);
          clearTimeout(timer);
          resolve(event.data);
        });
      });
      const reactAction = reply.querySelectorAll('.preview-action')[1];
      if (!reactAction) throw new Error('JSX block has no preview');
      reactAction.click();
      const react = await reactResult;
      if (react.reactCount !== 2 || !react.placeholder || !react.text.includes('Clicked 2')) throw new Error('React preview was not interactive: ' + JSON.stringify(react));
      if (document.getElementById('previewTitle').textContent !== 'Counter component') throw new Error('React preview title: ' + document.getElementById('previewTitle').textContent);
      if (document.getElementById('previewMissing').hidden || !document.getElementById('previewMissing').textContent.includes('lucide-react')) throw new Error('Packages missing from the React preview were not listed');
      if (document.getElementById('previewTailwind').hidden) throw new Error('Tailwind toggle missing for React previews');
      if (document.querySelector('#previewBody iframe')?.getAttribute('sandbox') !== 'allow-scripts allow-modals') throw new Error('React preview frame is not sandboxed');
      document.getElementById('previewClose').click();
      if (!tab.hidden || tab.getAttribute('aria-selected') === 'true') throw new Error('Preview tab did not close');
      if (innerWidth >= 1300 && panelWidth() >= 560) throw new Error('Right panel stayed widened after closing the preview');
      // Later checks expect only the two original conversations; live state updates drop this one.
      const removed = await fetch('/api/conversations/smoke-artifacts', { method: 'DELETE' });
      if (!removed.ok) throw new Error('Could not remove the preview conversation');
      const dropDeadline = Date.now() + 2000;
      while (document.querySelector('[data-room-id="smoke-artifacts"]') && Date.now() < dropDeadline) await frame();
      ((previous && previous !== 'smoke-artifacts' && document.querySelector('[data-room-id="' + previous + '"]'))
        || document.querySelector('[data-room-id="smoke-room"]')
        || document.querySelector('#roomList button')
        || document.getElementById('newChat')).click();
      await frame();
    })()`);
    console.log('Code highlighting, table sorting and sandboxed preview checks passed');
    const pluginOutcome = await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.querySelector('[data-room-id="smoke-room"]').click();
      await frame();
      const deadline = Date.now() + 15000;
      let tab;
      while (!(tab = document.getElementById('inspectorTabPlugin-smoke-panel-main')) && Date.now() < deadline) await frame();
      if (!tab) throw new Error('Plugin tab missing');
      if (document.querySelector('.shell').classList.contains('right-collapsed')) document.getElementById('toggleInfo').click();
      tab.click();
      await frame();
      const view = document.getElementById('inspectorPlugin-smoke-panel-main');
      const iframe = view.querySelector('iframe');
      if (view.hidden || tab.getAttribute('aria-selected') !== 'true' || !iframe || iframe.getAttribute('sandbox') !== 'allow-scripts allow-forms allow-modals allow-downloads') throw new Error('Plugin panel did not open sandboxed');
      const draft = document.getElementById('draft');
      while (!draft.value.includes('smoke plugin') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      const value = draft.value;
      draft.value = '';
      draft.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('inspectorTabWorkspace').click();
      await frame();
      return value;
    })()`);
    if (pluginOutcome !== 'smoke plugin Smoke room visits=1 api=blocked commands=denied origin=null') throw new Error('Plugin panel bridge failed: ' + JSON.stringify(pluginOutcome));
    console.log('Plugin panels loaded sandboxed, used the bridge, and were refused access they lacked');
    const teamLink = await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const json = async (url, options = {}) => {
        const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
        const body = await response.json();
        if (!response.ok) throw new Error(url + ': ' + body.error);
        return body;
      };
      if (document.getElementById('teamSettings').hidden) throw new Error('Team settings are hidden on the desktop');
      if (!document.getElementById('contextTeamRoom')) throw new Error('Team access menu item missing');
      // Members may ask agents only after the host confirms its provider accounts allow other people's requests.
      const sharedUse = document.getElementById('teamSharedAgentUse');
      if (sharedUse.checked) throw new Error('Shared agent use should start off');
      const early = await fetch('/api/conversations/smoke-room/team', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access: 'agents' }) });
      if (early.status !== 409) throw new Error('A room let members ask agents before the host confirmed shared use: ' + early.status);
      sharedUse.click();
      if (sharedUse.checked || !document.getElementById('reviewDialog').open) throw new Error('Allowing members to ask agents did not ask for confirmation');
      document.getElementById('reviewConfirm').click();
      const allowDeadline = Date.now() + 5000;
      while (!sharedUse.checked && Date.now() < allowDeadline) await frame();
      if (!sharedUse.checked || !(await json('/api/team')).sharedAgentUse) throw new Error('Confirming shared agent use was not saved');
      sharedUse.click();
      while (sharedUse.checked && Date.now() < allowDeadline + 5000) await frame();
      if ((await json('/api/team')).sharedAgentUse) throw new Error('Turning shared agent use off was not saved');
      await json('/api/conversations/smoke-room/team', { method: 'PUT', body: JSON.stringify({ access: 'chat' }) });
      const deadline = Date.now() + 5000;
      while (!document.querySelector('[data-room-id="smoke-room"] .nav-team') && Date.now() < deadline) await frame();
      if (!document.querySelector('[data-room-id="smoke-room"] .nav-team')) throw new Error('Shared room badge missing');
      const team = await json('/api/team');
      await json('/api/team/start', { method: 'POST', body: JSON.stringify({ address: team.addresses[0], allowPlaintext: true }) });
      return (await json('/api/team/invites', { method: 'POST', body: JSON.stringify({ name: 'Smoke Teammate', role: 'member' }) })).link;
    })()`);
    const guest = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition: 'convoke-team-smoke', sandbox: true, contextIsolation: true } });
    let teamView;
    try {
      await guest.loadURL(teamLink);
      teamView = await guest.webContents.executeJavaScript(`(async () => {
        const wait = async (test, label) => {
          const deadline = Date.now() + 10000;
          while (!test()) { if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label); await new Promise(resolve => setTimeout(resolve, 50)); }
        };
        await wait(() => !document.getElementById('join').hidden, 'the join form');
        document.getElementById('joinButton').click();
        await wait(() => !document.getElementById('app').hidden && document.querySelector('#rooms button'), 'the room list');
        if (location.hash) throw new Error('The invite code stayed in the address bar');
        document.querySelector('#rooms button').click();
        await wait(() => document.getElementById('roomTitle').textContent === 'Smoke room' && !document.getElementById('composer').hidden, 'the room and its composer');
        const draft = document.getElementById('draft');
        draft.value = 'Hello from the smoke teammate';
        draft.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(() => !document.getElementById('send').disabled, 'the Post button');
        document.getElementById('send').click();
        await wait(() => [...document.querySelectorAll('#messages article.me p')].some(p => p.textContent === 'Hello from the smoke teammate'), 'the posted message');
        return { who: document.getElementById('whoami').textContent, askHidden: document.getElementById('ask').hidden, people: document.getElementById('people').textContent, stored: Boolean(localStorage.getItem('convoke-team-token')) };
      })()`);
    } finally { guest.destroy(); }
    if (teamView.who !== 'Signed in as Smoke Teammate' || !teamView.askHidden || !teamView.stored || !teamView.people.includes('Smoke Teammate (you)')) throw new Error('Team page state was wrong: ' + JSON.stringify(teamView));
    await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const json = async (url, options = {}) => {
        const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
        const body = await response.json();
        if (!response.ok) throw new Error(url + ': ' + body.error);
        return body;
      };
      document.querySelector('[data-room-id="smoke-room"]').click();
      const deadline = Date.now() + 5000;
      const posted = () => [...document.querySelectorAll('#messages article.message.teammate')].find(node => node.querySelector('.message-name')?.textContent === 'Smoke Teammate');
      while (!posted() && Date.now() < deadline) await frame();
      const node = posted();
      if (!node) throw new Error('The host did not see the teammate message');
      if (node.querySelector('[aria-label="Edit prompt"], [aria-label="Retry"], [aria-label="Delete turn"]')) throw new Error('A teammate post offered prompt actions');
      if (node.querySelector('.avatar-teammate')?.textContent !== 'ST') throw new Error('Teammate initials missing');
      const team = await json('/api/team');
      for (const member of team.members) await json('/api/team/members/' + member.id, { method: 'DELETE' });
      await json('/api/team/stop', { method: 'POST' });
      await json('/api/conversations/smoke-room/team', { method: 'PUT', body: JSON.stringify({ access: null }) });
      while (document.querySelector('[data-room-id="smoke-room"] .nav-team') && Date.now() < deadline + 5000) await frame();
    })()`);
    console.log('Team mode: a teammate joined from an invite, posted under their name, and the host saw it');
    const reviewRepo = mkdtempSync(path.join(app.getPath('temp'), 'convoke-smoke-ask-worktree-'));
    execFileSync('git', ['init', '-q', reviewRepo], { windowsHide: true });
    writeFileSync(path.join(reviewRepo, 'review-source.txt'), 'first line\nsecond line\n');
    execFileSync('git', ['-C', reviewRepo, 'add', 'review-source.txt'], { windowsHide: true });
    execFileSync('git', ['-C', reviewRepo, '-c', 'user.name=Convoke', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Base'], { windowsHide: true });
    await window.webContents.executeJavaScript(`(async () => {
      const byId = id => document.getElementById(id);
      const previous = localStorage.getItem('teammates-room');
      const previousHash = location.hash;
      location.hash = '#chat';
      const waitFor = async (read, message) => {
        const deadline = Date.now() + 15000;
        let result;
        while (!(result = await read())) {
          if (Date.now() > deadline) throw new Error(message);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return result;
      };
      const created = await fetch('/api/conversations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Worktree source', project: { path: ${JSON.stringify(reviewRepo)}, access: 'auto' } }),
      });
      const { room, error } = await created.json();
      if (!room) throw new Error(error || 'Could not create a worktree source chat');
      let askWorktreeId;
      try {
        (await waitFor(() => document.querySelector('[data-room-id="' + room.id + '"]'), 'Project chat missing')).click();
        byId('askWorktreeButton').click();
        await waitFor(() => byId('askWorktreeDialog').open && !byId('chooseAskWorktree').disabled, 'Ask worktree base options did not load');
        byId('askWorktreeForm').requestSubmit();
        byId('draft').value = 'Worktree review smoke request';
        byId('draft').dispatchEvent(new Event('input'));
        await waitFor(() => !byId('sendButton').disabled, 'Ask model was not ready');
        byId('composerForm').requestSubmit();
        await waitFor(async () => {
          const state = await fetch('/api/state').then(response => response.json());
          const worktree = state.conversations.find(item => item.askWorkspace);
          if (worktree) askWorktreeId = worktree.id;
          return askWorktreeId && state.messages.some(item => item.conversationId === askWorktreeId && item.workspaceChanges);
        }, 'Ask did not create a worktree and capture its turn');
        await waitFor(() => byId('projectChip').textContent.startsWith('convoke/ask-'), 'Worktree branch was not shown in the composer');
        // Prompt actions stay disabled until the turn's operation finishes, which can be a moment after
        // its workspace changes are saved, and click() on a disabled button does nothing.
        (await waitFor(() => {
          const button = byId('messages').querySelector('.turn-changes-button');
          return button && !button.disabled && button;
        }, 'Turn changes button missing or disabled')).click();
        // Toasts fade after a few seconds, so note what the click did right away for the failure report.
        await new Promise(resolve => setTimeout(resolve, 500));
        const afterClick = {
          toasts: [...document.querySelectorAll('.toast-message')].map(node => node.textContent),
          preferredTab: localStorage.getItem('convoke-inspector-tab'),
          selectedTab: document.querySelector('[role="tab"][id^="inspectorTab"][aria-selected="true"]')?.id,
        };
        await waitFor(() => byId('diffBody').textContent.includes('No changes in this selection.'), 'Turn diff did not open').catch(async error => {
          // Report what the panel showed so an intermittent failure can be traced from the CI log.
          const turn = (await fetch('/api/state').then(response => response.json())).messages.find(item => item.conversationId === askWorktreeId && item.workspaceChanges);
          throw new Error(error.message + ': ' + JSON.stringify({
            body: byId('diffBody').textContent.slice(0, 300),
            sources: [...byId('diffSources').querySelectorAll('select')].map(select => select.value),
            changed: turn?.workspaceChanges.changed, folder: turn?.workspaceChanges.folder,
            project: byId('projectChip').textContent,
            inspectorExpanded: byId('toggleInfo')?.getAttribute('aria-expanded'),
            hash: location.hash,
            tabs: [...document.querySelectorAll('[role="tab"][id^="inspectorTab"]')].map(tab => tab.id + (tab.hidden ? ':hidden' : '') + (tab.getAttribute('aria-selected') === 'true' ? ':selected' : '')),
            diffHidden: byId('inspectorDiff')?.hidden,
            toasts: [...document.querySelectorAll('.toast-message')].map(node => node.textContent),
            afterClick,
            roomProject: (await fetch('/api/state').then(response => response.json())).conversations.find(item => item.id === askWorktreeId)?.project?.path,
            gitStatus: await fetch('/api/project/git-status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: turn?.workspaceChanges.folder }) }).then(response => response.json()).catch(error => String(error)),
          }));
        });
        byId('inspectorTabFiles').click();
        (await waitFor(() => byId('inspectorFiles').querySelector('.workspace-file-item'), 'Workspace files did not load')).click();
        const lineButtons = await waitFor(() => {
          const buttons = byId('inspectorFiles').querySelectorAll('.workspace-line-number');
          return buttons.length === 2 && buttons;
        }, 'Workspace file text did not load');
        for (const [index, button] of [...lineButtons].entries()) {
          button.click();
          await waitFor(() => byId('reviewDialog').open, 'Line review dialog did not open');
          byId('reviewInput').value = 'Review note ' + (index + 1);
          byId('reviewConfirm').click();
          await waitFor(() => byId('quoteTray').children.length === index + 1, 'Review comment did not join the draft');
        }
        byId('composerForm').requestSubmit();
        await waitFor(async () => {
          const state = await fetch('/api/state').then(response => response.json());
          return state.messages.some(item => item.conversationId === askWorktreeId && item.body.includes('Review note 1') && item.body.includes('Review note 2')) &&
            !state.operations?.some(item => item.conversationId === askWorktreeId);
        }, 'Review comments were not sent together');
      } finally {
        (document.querySelector('[data-room-id="' + previous + '"]') || byId('newChat')).click();
        for (const id of [room.id, askWorktreeId].filter(Boolean)) await fetch('/api/conversations/' + id, { method: 'DELETE' });
        if (room.folderId) await fetch('/api/folders/' + room.folderId, { method: 'DELETE' });
        location.hash = previousHash;
      }
    })()`);
    console.log('Ask worktrees, turn diffs, workspace files, and batched review passed');
    await window.webContents.executeJavaScript(`(async () => {
      const byId = id => document.getElementById(id);
      const previous = localStorage.getItem('teammates-room');
      const previousHash = location.hash;
      location.hash = '#chat';
      const waitFor = async (read, message) => {
        const deadline = Date.now() + 15000;
        let result;
        while (!(result = await read())) {
          if (Date.now() > deadline) throw new Error(message);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return result;
      };
      const make = async title => {
        const response = await fetch('/api/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
        const { room, error } = await response.json();
        if (!room) throw new Error(error || 'Could not create ' + title);
        return room;
      };
      const rooms = [];
      try {
        rooms.push(await make('Palette smoke alpha'), await make('Palette smoke later'));
        const [alpha, later] = rooms;
        const until = new Date(Date.now() + 3600_000).toISOString();
        await fetch('/api/conversations/' + later.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snoozedUntil: until }) });
        await waitFor(() => !byId('snoozedRooms').hidden && byId('snoozedList').querySelector('[data-room-id="' + later.id + '"]') && !byId('roomList').querySelector('[data-room-id="' + later.id + '"]'), 'Snoozed chat did not move to Snoozed');
        (await waitFor(() => byId('roomList').querySelector('[data-room-id="' + alpha.id + '"]'), 'Chat missing')).click();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
        await waitFor(() => byId('commandPalette').open, 'Ctrl+K did not open the command palette');
        byId('commandPaletteInput').value = 'smoke later';
        byId('commandPaletteInput').dispatchEvent(new Event('input'));
        const first = await waitFor(() => byId('commandPaletteList').querySelector('[aria-selected="true"]'), 'Palette has no selection');
        if (!first.textContent.includes('Palette smoke later') || !first.textContent.includes('Snoozed')) throw new Error('Palette did not rank the snoozed chat first: ' + first.textContent);
        byId('commandPaletteInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await waitFor(() => !byId('commandPalette').open && byId('roomTitle').textContent === 'Palette smoke later', 'Palette did not open the chat');
        await fetch('/api/conversations/' + later.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snoozedUntil: null }) });
        await waitFor(() => byId('roomList').querySelector('[data-room-id="' + later.id + '"]'), 'Unsnoozed chat did not return');
        const before = byId('roomTitle').textContent;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
        await waitFor(() => byId('roomTitle').textContent !== before, 'Alt+Down did not move to the next chat');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true }));
        await waitFor(() => byId('commandPalette').open && byId('commandPaletteInput').value === '>', 'Ctrl+Shift+P did not open commands');
        byId('commandPaletteInput').value = '>pull requests';
        byId('commandPaletteInput').dispatchEvent(new Event('input'));
        const command = await waitFor(() => byId('commandPaletteList').querySelector('[aria-selected="true"]'), 'No command result');
        if (!command.textContent.includes('Open pull requests')) throw new Error('Pull requests command missing: ' + command.textContent);
        command.click();
        await waitFor(() => !byId('reviewsPage').hidden && byId('reviewsPageBody').querySelector('.pr-queue-section'), 'Pull requests page did not load');
      } finally {
        if (byId('commandPalette').open) byId('commandPalette').close();
        location.hash = '#chat';
        (document.querySelector('[data-room-id="' + previous + '"]') || byId('newChat')).click();
        for (const room of rooms) await fetch('/api/conversations/' + room.id, { method: 'DELETE' });
        location.hash = previousHash;
      }
    })()`);
    console.log('Command palette, Working and Snoozed sections, chat navigation, and pull request queue passed');
    // Phase 1 Teammates, Today's Brief & Basic Interactive Pfp smoke verification.
    const teammateSmoke = await window.webContents.executeJavaScript(`(async () => {
      const wait = async (test, label) => {
        const deadline = Date.now() + 5000;
        while (!test()) { if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label); await new Promise(resolve => setTimeout(resolve, 40)); }
      };
      const json = async (url, options = {}) => {
        const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
        const body = await response.json();
        if (!response.ok) throw new Error(url + ': ' + body.error);
        return body;
      };
      const created = await json('/api/teammates', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Smoke Scout',
          summary: 'Verifies Today’s Brief and interactive Pfp.',
          instruction: 'Draft smoke release notes.',
          trigger: { kind: 'manual' },
          routing: { defaultRuntimeId: 'codex' },
        }),
      });
      const id = created.teammate.id;
      location.hash = '#brief';
      await wait(() => !document.getElementById('briefPage').hidden && document.querySelector('[data-teammate-id="' + id + '"] .tm-pfp'), 'teammate in Today’s Brief');
      const pfp = document.querySelector('#briefPage [data-teammate-id="' + id + '"] .tm-pfp');
      const interactive = pfp.dataset.interactive === 'true';
      pfp.click();
      const hasBubble = pfp.dataset.bubble === 'true' && Boolean(pfp.querySelector('.tm-pfp-bubble')?.textContent);
      // Navigate to Teammate Home -> Memory & Rules and verify RULES.md loads and saves.
      location.hash = '#teammate/' + id + '/memory';
      await wait(() => !document.getElementById('teammatePage').hidden && document.querySelector('[data-file-tab="RULES.md"]'), 'Teammate Home Memory tab');
      document.querySelector('[data-file-tab="RULES.md"]').click();
      await wait(() => !document.getElementById('teammateMarkdownEditor')?.disabled, 'RULES.md editor ready');
      await json('/api/teammates/' + id + '/files/RULES.md', { method: 'PUT', body: JSON.stringify({ content: '# Standing Rules\\n- Smoke rule\\n' }) });
      const rules = await json('/api/teammates/' + id + '/files/RULES.md');
      // Navigate to Computer tab and test Take control / Hand back toggle.
      location.hash = '#teammate/' + id + '/computer';
      await wait(() => Boolean(document.getElementById('tmBrowserControlToggle')), 'Teammate Computer tab');
      document.getElementById('tmBrowserControlToggle').click();
      await wait(() => document.getElementById('tmBrowserControlToggle')?.textContent.includes('Hand back'), 'Take control active');
      document.getElementById('tmBrowserControlToggle').click();
      await wait(() => document.getElementById('tmBrowserControlToggle')?.textContent.includes('Take control'), 'Hand back active');
      await json('/api/teammates/' + id, { method: 'DELETE' });
      await wait(() => !document.querySelector('#teammateList [data-teammate-id="' + id + '"]'), 'teammate removed from sidebar');
      location.hash = '#chat';
      await wait(() => !document.getElementById('chatPage').hidden, 'return to chat');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { id, interactive, hasBubble, rulesSaved: rules.content.includes('Smoke rule') };
    })()`);
    if (!teammateSmoke.interactive || !teammateSmoke.hasBubble || !teammateSmoke.rulesSaved) {
      throw new Error('Teammate / Brief / Interactive Pfp smoke check failed: ' + JSON.stringify(teammateSmoke));
    }
    // Phase 3: a Space renders its teammate, posts from the composer, and saves SPACE.md; the project
    // dialog offers WSL on Windows; Settings names the host that runs teammates.
    const spaceSmoke = await window.webContents.executeJavaScript(`(async () => {
      const wait = async (test, label) => {
        const deadline = Date.now() + 5000;
        while (!test()) { if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label); await new Promise(resolve => setTimeout(resolve, 40)); }
      };
      const json = async (url, options = {}) => {
        const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
        const body = await response.json();
        if (!response.ok) throw new Error(url + ': ' + body.error);
        return body;
      };
      const { teammate } = await json('/api/teammates', { method: 'POST', body: JSON.stringify({ name: 'Space Scout', instruction: 'Answer in the Space.', trigger: { kind: 'manual' }, routing: { defaultRuntimeId: 'codex' } }) });
      const { space } = await json('/api/spaces', { method: 'POST', body: JSON.stringify({ name: 'Smoke Space', teammateIds: [teammate.id] }) });
      location.hash = '#space/' + space.id;
      await wait(() => !document.getElementById('spacePage').hidden && [...document.querySelectorAll('#spacePage .space-member-name')].some(item => item.textContent === 'Space Scout'), 'Space page with its teammate');
      const sidebar = [...document.querySelectorAll('#spaceList .item-name')].some(node => node.textContent === '# Smoke Space');
      if (document.querySelector('#roomList .nav-item[data-room-id="' + space.conversationId + '"]')) throw new Error('Space conversation should not appear in the regular chat list');
      if ([...document.querySelectorAll('#spacePage button')].some(node => /full chat/i.test(node.textContent || ''))) throw new Error('Space page should not offer Open in full chat');
      const mention = document.querySelector('#spacePage .space-mention-chip')?.textContent;
      const input = document.querySelector('#spacePage .space-composer-input');
      // One click adds Dot, Duet and Grok Bot. Desktop wake and joining are stubbed in this runtime,
      // so no real app window on this computer is touched.
      document.querySelector('#spacePage .space-rail-button.is-primary').click();
      const guide = document.getElementById('spaceDialog');
      await wait(() => guide.open && guide.querySelectorAll('.space-copy-prompt').length === 3, 'all three app prompts');
      // Only a new app's manual MCP config holds its room token, once. Its prompts never do.
      const promptBlocks = [...guide.querySelectorAll('.space-app-copy')].filter(block => !block.querySelector('.form-label')?.textContent.startsWith('Config'));
      if (promptBlocks.length < 3 || promptBlocks.some(block => block.textContent.includes('cvk_room_'))) throw new Error('A room prompt showed an app secret');
      const expectedWake = ${JSON.stringify(process.platform === 'win32' ? 'desktop' : 'off')};
      const roomApps = (await json('/api/state')).externalAgents.filter(agent => agent.spaceId === space.id);
      if (roomApps.length !== 3 || roomApps.some(agent => agent.wake.method !== expectedWake)) throw new Error('Added apps should use ' + expectedWake + ' wake: ' + JSON.stringify(roomApps.map(agent => agent.wake)));
      const wake = guide.querySelector('.space-wake');
      const method = wake.querySelector('select');
      if (method.value !== expectedWake) throw new Error('Wake settings show the wrong method');
      wake.open = true;
      method.value = 'routine';
      method.dispatchEvent(new Event('change'));
      if (!wake.textContent.includes('if_needed') || !wake.textContent.includes(' check')) throw new Error('Scheduled wake prompts missing');
      wake.querySelector('.space-wake-save').click();
      await wait(() => guide.querySelector('.space-wake summary')?.textContent.includes('Scheduled check'), 'auto-wake settings saved');
      if (!(await json('/api/state')).externalAgents.some(agent => agent.wake.method === 'routine')) throw new Error('Auto-wake setting not persisted');
      guide.close();
      const manage = [...document.querySelectorAll('#spacePage .space-rail-button')].find(node => node.textContent === 'Manage apps');
      if (!manage) throw new Error('Manage apps button missing');
      manage.click();
      await wait(() => guide.open && guide.querySelectorAll('.space-copy-prompt').length === 3, 'reusable app prompts');
      if (guide.textContent.includes('cvk_room_') || guide.querySelector('.space-add-apps')) throw new Error('Room setup exposed a secret or offered duplicate apps');
      guide.close();
      input.value = 'Smoke note for the Space';
      input.closest('form').requestSubmit();
      await wait(() => [...document.querySelectorAll('#spacePage .space-msg-body')].some(node => node.textContent.trim() === 'Smoke note for the Space'), 'Space message in the feed');
      document.querySelector('#spacePage .space-rail-notes').open = true;
      const notes = document.querySelector('#spacePage .space-notes-input');
      await wait(() => !notes.disabled, 'SPACE.md editor');
      notes.value = '# Smoke Space\\nShip on Fridays.';
      notes.dispatchEvent(new Event('input'));
      document.querySelector('#spacePage .space-rail-notes .secondary-button').click();
      let saved = '';
      for (let attempt = 0; attempt < 50 && !saved.includes('Ship on Fridays'); attempt += 1) {
        saved = (await json('/api/spaces/' + space.id + '/notes')).notes || '';
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      await json('/api/spaces/' + space.id, { method: 'DELETE' });
      // A Space with messages leaves its conversation behind as an ordinary chat; later steps expect none.
      const kept = (await json('/api/state')).conversations.some(item => item.id === space.conversationId);
      if (kept) await json('/api/conversations/' + space.conversationId, { method: 'DELETE' });
      await json('/api/teammates/' + teammate.id, { method: 'DELETE' });
      await wait(() => !document.querySelector('#spaceList .space-nav-item'), 'Space removed from the sidebar');
      location.hash = '#chat';
      await wait(() => !document.getElementById('chatPage').hidden, 'return to chat');
      document.querySelector('[data-room-id="smoke-room"]').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.getElementById('projectChip').click();
      await wait(() => document.getElementById('projectDialog').open, 'project dialog');
      const wslTab = !document.getElementById('projectSourceWsl').hidden;
      document.getElementById('projectDialog').close();
      const state = await json('/api/state');
      return { sidebar, mention, saved: saved.includes('Ship on Fridays'), wslTab, wslCapable: state.capabilities.wsl, host: state.runtimeHost, hostCard: !document.getElementById('runtimeHostSettings').hidden };
    })()`);
    if (!spaceSmoke.sidebar || spaceSmoke.mention !== '@Space Scout' || !spaceSmoke.saved || spaceSmoke.wslTab !== (process.platform === 'win32') || spaceSmoke.wslCapable !== (process.platform === 'win32') || spaceSmoke.host?.mode !== 'local' || !spaceSmoke.hostCard) {
      throw new Error('Spaces / WSL / runtime host smoke check failed: ' + JSON.stringify(spaceSmoke));
    }
    console.log('Spaces, the WSL folder option, and the runtime host card passed');
    // Phase 2 isolation check: two teammates (A and B) on the same local test site must never share cookies or localStorage.
    const isoServer = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><p>Isolation site</p></body></html>');
    });
    await new Promise(resolve => isoServer.listen(0, '127.0.0.1', resolve));
    const isoUrl = `http://127.0.0.1:${isoServer.address().port}/`;
    const winA = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:teammate-tm_iso_a', sandbox: true, contextIsolation: true } });
    const winB = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:teammate-tm_iso_b', sandbox: true, contextIsolation: true } });
    try {
      await Promise.all([winA.loadURL(isoUrl), winB.loadURL(isoUrl)]);
      await winA.webContents.executeJavaScript(`document.cookie = 'acct=alice; path=/'; localStorage.setItem('user', 'alice');`);
      await winB.webContents.executeJavaScript(`document.cookie = 'acct=bob; path=/'; localStorage.setItem('user', 'bob');`);
      const stateA = await winA.webContents.executeJavaScript(`({ cookie: document.cookie, user: localStorage.getItem('user') })`);
      const stateB = await winB.webContents.executeJavaScript(`({ cookie: document.cookie, user: localStorage.getItem('user') })`);
      if (stateA.user !== 'alice' || !stateA.cookie.includes('acct=alice') || stateA.cookie.includes('bob')) {
        throw new Error('Teammate A browser session leaked state: ' + JSON.stringify(stateA));
      }
      if (stateB.user !== 'bob' || !stateB.cookie.includes('acct=bob') || stateB.cookie.includes('alice')) {
        throw new Error('Teammate B browser session leaked state: ' + JSON.stringify(stateB));
      }
    } finally {
      winA.destroy();
      winB.destroy();
      await Promise.all([
        session.fromPartition('persist:teammate-tm_iso_a').clearStorageData(),
        session.fromPartition('persist:teammate-tm_iso_b').clearStorageData(),
      ]);
      await new Promise(resolve => isoServer.close(resolve));
    }
    console.log('Today’s Brief, Teammate Home, Computer Take Control, and isolated browser partitions passed');
    for (const [width, height] of [[1440, 960], [900, 640]]) {
      window.setSize(width, height);
      await window.webContents.executeJavaScript(`(async () => {
        const { renderMarkdown } = await import('/markdown.js');
        const messages = document.getElementById('messages');
        const sample = document.createElement('div'); sample.className = 'bubble';
        sample.append(renderMarkdown('# Heading\\n\\n**Bold** and *italic* with [link](https://example.com)\\n\\n- One\\n  - Nested\\n\\n1. First\\n\\n> Quote\\n\\n~~~js\\nconst safe = "<b>code</b>";\\n~~~\\n\\n| A | B |\\n| --- | --- |\\n| 1 | 2 |\\n\\n- [x] Done\\n\\n<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a><div id="messages" style="position:fixed">text</div>'));
        for (const selector of ['h1', 'strong', 'em', 'a[href="https://example.com"]', 'ul ul', 'ol', 'blockquote', 'pre code', 'table', 'input[type="checkbox"][disabled][checked]']) {
          if (!sample.querySelector(selector)) throw new Error('Markdown missing: ' + selector);
        }
        if (sample.querySelector('script,img,[onerror],[style],[id],a[href^="javascript:"]')) throw new Error('Unsafe message HTML survived');
        if (!sample.querySelector('pre code').textContent.includes('<b>code</b>')) throw new Error('Code escaping failed');
        document.getElementById('chatPage').classList.remove('is-empty');
        messages.replaceChildren();
        for (let i = 0; i < 35; i++) {
          const article = document.createElement('article'); article.className = 'message';
          article.append(sample.cloneNode(true)); messages.append(article);
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const fixed = [...document.querySelectorAll('.sidebar, .inspector, #chatPage .chat-header, .compose-area')];
        const before = fixed.map(node => node.getBoundingClientRect().toJSON());
        messages.scrollTop = messages.scrollHeight;
        window.scrollTo(0, 500);
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (messages.scrollTop <= 0 || messages.scrollHeight <= messages.clientHeight) throw new Error('Chat does not scroll');
        if (window.scrollY || document.documentElement.scrollHeight > innerHeight) throw new Error('Workspace scrolls outside chat');
        fixed.forEach((node, i) => {
          const after = node.getBoundingClientRect();
          if (after.top !== before[i].top || after.bottom !== before[i].bottom) throw new Error('Pane moved while scrolling');
        });
        const composer = document.querySelector('.compose-area').getBoundingClientRect();
        if (composer.bottom > innerHeight || composer.top < 0) throw new Error('Composer outside viewport');
      })()`);
    }
    window.setSize(1440, 960);
    console.log('Markdown safety and chat scrolling checks passed at desktop and compact sizes');
    await window.webContents.executeJavaScript(`(async () => {
      const previous = localStorage.getItem('teammates-room');
      const post = (url, data) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      const created = await post('/api/conversations', { title: 'Live stream smoke test' });
      if (!created.ok) throw new Error('Could not create the streaming test conversation');
      const { room } = await created.json();
      const thread = document.getElementById('messages');
      const waitFor = async (check, description) => {
        const deadline = Date.now() + 5000;
        while (!check()) {
          if (Date.now() > deadline) throw new Error(description);
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        return check();
      };
      try {
        const button = await waitFor(() => document.querySelector('[data-room-id="' + room.id + '"]'), 'Streaming test conversation missing');
        button.click();
        const response = post('/api/conversations/' + room.id + '/messages', { mode: 'ask', runtimeId: 'claude', body: 'Desktop streaming smoke request' });
        const waitForStream = text => waitFor(() => {
          const bubble = thread.querySelector('.streaming-bubble');
          return bubble?.textContent.includes(text) && bubble;
        }, 'Missing streamed response: ' + text);
        const liveBubble = await waitForStream('First live update');
        const liveCard = liveBubble.closest('.typing-message');
        const firstParagraph = liveBubble.firstElementChild;
        const toolOutput = liveCard.querySelector('details.activity-step');
        toolOutput.open = false;
        thread.style.maxHeight = '140px';
        thread.scrollTop = thread.scrollHeight - thread.clientHeight - 35;
        const readingPosition = thread.scrollTop;
        if (readingPosition <= 0) throw new Error('Streaming fixture did not create a scrollable thread');
        const nextBubble = await waitForStream('Second live update');
        if (nextBubble !== liveBubble || nextBubble.firstElementChild !== firstParagraph || !liveCard.isConnected || liveCard.querySelector('details.activity-step') !== toolOutput || toolOutput.open) throw new Error('Streaming replaced the live reply or reset its tool output');
        if (Math.abs(thread.scrollTop - readingPosition) > 1) throw new Error('Streaming moved the reader to the end of the conversation');
        const approval = await waitFor(() => document.querySelector('#approvals:not([hidden]) .approval-card'), 'Command approval did not appear while the reply was running');
        if (!approval.textContent.includes('Run command') || !document.getElementById('operationText').textContent.includes('Claude is waiting for your approval')) {
          throw new Error('Chat did not show that Claude was waiting for command approval');
        }
        approval.querySelector('.approval-deny').click();
        if (!(await response).ok) throw new Error('Streaming test turn did not finish');
        await waitFor(() => document.getElementById('approvals').hidden, 'Resolved approval stayed open');
      } finally {
        thread.style.removeProperty('max-height');
        if (previous) document.querySelector('[data-room-id="' + previous + '"]')?.click();
        await fetch('/api/conversations/' + room.id, { method: 'DELETE' });
      }
    })()`);
    console.log('Live streaming preserved the reply, tool output, and scroll position and surfaced command approval');
    // The terminal drawer: only for Git projects, renders xterm under the CSP, and runs a real shell.
    const terminalRepo = mkdtempSync(path.join(app.getPath('temp'), 'convoke-smoke-terminal-'));
    execFileSync('git', ['init', '-q', terminalRepo], { windowsHide: true });
    writeFileSync(path.join(terminalRepo, 'smoke-terminal-marker.txt'), 'x');
    execFileSync('git', ['-C', terminalRepo, '-c', 'user.name=Convoke', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Base', '--allow-empty'], { windowsHide: true });
    const terminalRemote = mkdtempSync(path.join(app.getPath('temp'), 'convoke-smoke-upstream-'));
    execFileSync('git', ['init', '--bare', '-q', terminalRemote], { windowsHide: true });
    execFileSync('git', ['-C', terminalRepo, 'remote', 'add', 'origin', terminalRemote], { windowsHide: true });
    let crossOriginRequests = 0;
    const previewServers = ['First candidate', 'Second candidate'].map((title, index) => createServer((req, res) => {
      if (req.url === '/title.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        return res.end(`document.title = typeof require === 'undefined' && !window.convokeNavigation ? ${JSON.stringify(title)} : 'Unexpected desktop APIs'`);
      }
      if (req.url === '/other-server.js') { crossOriginRequests++; res.statusCode = 204; return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const otherScript = index === 0 ? `<script src="${previewUrls[1]}other-server.js"></script>` : '';
      // The first page also has a form for the preview tools: an agent and the user operate it.
      const form = index === 0 ? '<main><h1>Smoke page</h1><label>Name <input id="name"></label> <button id="greet" onclick="document.getElementById(\'out\').textContent = \'Hello \' + document.getElementById(\'name\').value; console.error(\'smoke-console-error\')">Greet</button><p id="out">Waiting</p></main>' : '';
      res.end('<!doctype html>' + otherScript + '<script src="/title.js"></script>' + form);
    }));
    await Promise.all(previewServers.map(server => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    })));
    const previewUrls = previewServers.map(server => `http://127.0.0.1:${server.address().port}/`);
    const terminalCheckRun = window.webContents.executeJavaScript(`(async () => {
      const byId = id => document.getElementById(id);
      const previous = localStorage.getItem('teammates-room');
      const post = (url, data) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(response => response.json());
      const waitFor = async (read, message, ms = 15000) => {
        const deadline = Date.now() + ms;
        let result;
        while (!(result = await read())) {
          if (Date.now() > deadline) throw new Error(message);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return result;
      };
      const plain = (await post('/api/conversations', { title: 'No project' })).room;
      const { room } = await post('/api/conversations', { title: 'Terminal smoke', project: { path: ${JSON.stringify(terminalRepo)}, access: 'auto' } });
      try {
        location.hash = '#settings';
        await waitFor(() => !byId('settingsPage').hidden && byId('workspaceToolCatalog').textContent.includes('No workspace tools'), 'Workspace tools settings did not load');
        byId('addWorkspaceTool').click();
        byId('workspaceToolId').value = 'smoke_style';
        byId('workspaceToolName').value = 'Smoke style';
        byId('workspaceToolKind').value = 'skill';
        byId('workspaceToolKind').dispatchEvent(new Event('change'));
        byId('workspaceSkillInstructions').value = 'Describe your changes plainly.';
        byId('workspaceToolEditor').requestSubmit();
        await waitFor(() => byId('workspaceToolEditor').hidden && byId('workspaceToolCatalog').textContent.includes('Smoke style'), 'Skill did not save');
        location.hash = '#chat';
        (await waitFor(() => document.querySelector('[data-room-id="' + plain.id + '"]'), 'Plain chat missing')).click();
        await new Promise(resolve => setTimeout(resolve, 300));
        if (!byId('toggleTerminal').hidden) throw new Error('Terminal offered for a chat without a Git project');
        (await waitFor(() => document.querySelector('[data-room-id="' + room.id + '"]'), 'Project chat missing')).click();
        if (byId('toggleInfo').getAttribute('aria-expanded') !== 'true') byId('toggleInfo').click();
        byId('inspectorTabWorkspace').click();
        [...byId('projectPanel').querySelectorAll('button')].find(button => button.textContent.includes('Tools and skills')).click();
        await waitFor(() => byId('workspaceToolDialog').open, 'Workspace tool scope did not open');
        byId('workspaceToolScope').value = 'project';
        byId('workspaceToolScope').dispatchEvent(new Event('change'));
        byId('workspaceToolChoices').querySelector('[value=smoke_style]').click();
        byId('workspaceToolScopeForm').requestSubmit();
        await waitFor(() => !byId('workspaceToolDialog').open, 'Project skill selection did not save');
        await waitFor(() => !byId('toggleTerminal').hidden, 'Terminal button missing for a Git project chat');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true }));
        await waitFor(() => !byId('terminalDrawer').hidden, 'Ctrl+J did not open the terminal drawer');
        const frame = await waitFor(() => [...document.querySelectorAll('.terminal-frame')].find(item => !item.hidden), 'Terminal frame missing');
        const screen = await waitFor(() => frame.contentDocument?.querySelector('.xterm-screen'), 'xterm did not render');
        await waitFor(() => screen.getBoundingClientRect().width > 200 && frame.contentDocument.querySelector('.xterm-rows')?.textContent.trim(), 'Terminal has no size or prompt');
        const id = frame.dataset.terminalId;
        await post('/api/terminals/' + id + '/input', { data: (navigator.platform.startsWith('Win') ? 'Get-ChildItem -Name' : 'ls') + String.fromCharCode(13) });
        await waitFor(() => frame.contentDocument.querySelector('.xterm-rows').textContent.includes('smoke-terminal-marker.txt'), 'Command output did not reach the terminal');
        const rowHeight = frame.contentDocument.querySelector('.xterm-rows > div').getBoundingClientRect().height;
        const drawer = byId('terminalDrawer').getBoundingClientRect(), composer = document.querySelector('.compose-area').getBoundingClientRect();
        if (!(rowHeight > 8) || drawer.top < composer.bottom - 1 || drawer.bottom > innerHeight + 1) throw new Error('Terminal layout is wrong: ' + JSON.stringify({ rowHeight, drawer, composer }));
        byId('newTerminal').click();
        await waitFor(() => document.querySelectorAll('#terminalTabs .terminal-tab').length === 2, 'Second terminal tab did not open');
        document.querySelector('#terminalTabs .terminal-tab.active .terminal-tab-close').click();
        await waitFor(() => document.querySelectorAll('#terminalTabs .terminal-tab').length === 1, 'Closing a tab failed');
        byId('hideTerminal').click();
        if (!byId('terminalDrawer').hidden) throw new Error('Hide did not close the drawer');
        const compare = await post('/api/conversations/' + room.id + '/messages', {
          body: 'Compare preview candidates', mode: 'compare', worktrees: true, compareRuntimeIds: ['codex', 'claude'],
        });
        if (compare.error) throw new Error(compare.error);
        if (byId('toggleInfo').getAttribute('aria-expanded') !== 'true') byId('toggleInfo').click();
        (await waitFor(() => !byId('inspectorTabDiff').hidden && byId('inspectorTabDiff'), 'Git diff tab missing')).click();
        const picker = await waitFor(() => byId('diffSummary').querySelector('.review-target'), 'Candidate picker missing');
        const first = picker.options[1].value, second = picker.options[2].value;
        picker.value = first;
        picker.dispatchEvent(new Event('change'));
        const compareDiff = await waitFor(() => [...byId('diffSummary').querySelectorAll('button')].find(button => button.textContent === 'Compare diffs'), 'Candidate diff missing');
        compareDiff.click();
        (await waitFor(() => byId('diffBody').querySelector('.candidate-comparison button'), 'Verify candidates button missing')).click();
        byId('reviewInput').value = 'git branch --show-current';
        byId('reviewConfirm').click();
        await waitFor(() => [...byId('diffBody').querySelectorAll('.candidate-result')].filter(item => item.textContent.includes('Passed')).length === 2, 'Both candidates did not pass verification');
        [...byId('diffSummary').querySelectorAll('button')].find(button => button.textContent === 'Live app').click();
        const panel = byId('inspectorLive');
        const primary = panel.querySelector('.project-preview-card');
        if (primary.querySelector('select').value !== first) throw new Error('The preview did not follow the selected worktree');
        primary.querySelector('button').click();
        const tree = compare.state.conversations.find(item => item.id === room.id).worktrees.find(item => item.id === first);
        await waitFor(() => byId('terminalCwd').textContent === tree.path, 'The preview terminal did not open in the selected worktree');
        byId('hideTerminal').click();
        const urls = ${JSON.stringify(previewUrls)};
        function load(card, address) {
          card.querySelector('input').value = address;
          card.querySelector('form').requestSubmit();
          return card.querySelector('webview');
        }
        if (load(primary, location.origin)) throw new Error('Live app accepted the Convoke origin');
        const firstView = load(primary, urls[0]);
        const titleIs = (view, title) => {
          try { return view?.getTitle() === title; } catch { return false; }
        };
        await waitFor(() => titleIs(firstView, 'First candidate'), 'Primary preview could not load its local page and script');
        // An agent turn drives this same preview from the main process (below), then the user's tools run.
        window.__smokePreviewRoom = room.id;
        const agentDone = await waitFor(() => window.__smokePreviewAgentDone, 'The agent preview check did not finish', 90000);
        if (agentDone !== true) throw new Error(agentDone);
        const tools = primary.querySelector('.project-preview-tools');
        if (tools.hidden) throw new Error('Preview tools are hidden');
        const [pick, record] = tools.querySelectorAll('button');
        const quotes = () => [...byId('quoteTray').querySelectorAll('.quote-text')].map(item => item.textContent);
        const point = async selector => firstView.executeJavaScript('(() => { const r = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()');
        const clickAt = ({ x, y }) => { for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) firstView.sendInputEvent({ type, x, y, ...(type === 'mouseMove' ? {} : { button: 'left', clickCount: 1 }) }); };
        record.click();
        await waitFor(() => record.textContent === 'Stop recording' && primary.classList.contains('recording'), 'Recording did not start');
        await new Promise(resolve => setTimeout(resolve, 300));
        clickAt(await point('#greet'));
        await waitFor(async () => (await firstView.executeJavaScript('document.getElementById("out").textContent')).startsWith('Hello'), 'The recorded click did not reach the page');
        await new Promise(resolve => setTimeout(resolve, 1200));
        record.click();
        const repro = await waitFor(() => quotes().find(text => text.startsWith('Repro recorded')), 'The repro did not join the draft');
        if (!/Clicked button "Greet"/.test(repro) || !/smoke-console-error/.test(repro)) throw new Error('Repro is missing the click or console error: ' + repro);
        await waitFor(() => byId('attachmentTray')?.textContent.includes('preview-repro.png'), 'The repro screenshot was not attached');
        pick.click();
        await waitFor(() => pick.textContent === 'Cancel', 'The element picker did not start');
        await new Promise(resolve => setTimeout(resolve, 300));
        const heading = await point('h1');
        firstView.sendInputEvent({ type: 'mouseMove', x: heading.x, y: heading.y });
        await new Promise(resolve => setTimeout(resolve, 100));
        clickAt(heading);
        await waitFor(() => byId('reviewDialog')?.open || document.querySelector('dialog[open] #reviewInput'), 'The element note dialog did not open');
        byId('reviewInput').value = 'Make this heading larger.';
        byId('reviewConfirm').click();
        const elementComment = await waitFor(() => quotes().find(text => text.startsWith('Comment on an element')), 'The element comment did not join the draft');
        if (!/Element: h1 "Smoke page"/.test(elementComment) || !elementComment.includes('Make this heading larger.')) throw new Error('Element comment is wrong: ' + elementComment);
        await waitFor(() => byId('attachmentTray')?.textContent.includes('preview-element.png'), 'The element screenshot was not attached');
        for (const button of [...byId('quoteTray').querySelectorAll('.attachment-remove'), ...byId('attachmentTray').querySelectorAll('.attachment-remove')]) button.click();
        panel.querySelector('.preview-toolbar button').click();
        const secondary = panel.querySelectorAll('.project-preview-card')[1];
        if (secondary.querySelector('select').value !== second) throw new Error('Compare did not select the other candidate from the same run');
        if (load(secondary, urls[0])) throw new Error('Comparison used the same server port for both worktrees');
        const secondView = load(secondary, urls[1]);
        await waitFor(() => titleIs(secondView, 'Second candidate'), 'Comparison preview could not load its local page and script');
        if (!firstView.isConnected || secondView.getBoundingClientRect().left <= firstView.getBoundingClientRect().left) throw new Error('Previews were not side by side');
        byId('inspectorTabWorkspace').click();
        if (panel.querySelector('webview')) throw new Error('Previews stayed mounted after leaving the tab');
        byId('inspectorTabDiff').click();
        (await waitFor(() => [...byId('diffSummary').querySelectorAll('button')].find(button => button.textContent === 'Open PR'), 'Open PR button missing')).click();
        byId('reviewConfirm').click();
        const prPanel = byId('inspectorPullRequests');
        await waitFor(() => !prPanel.hidden && prPanel.textContent.includes('changes requested'), 'Linked PR status did not load');
        const log = await waitFor(() => [...prPanel.querySelectorAll('button')].find(button => !button.disabled && button.textContent.startsWith('Send failed log')),
          'No enabled failed-log action: ' + prPanel.textContent);
        log.click();
        await waitFor(() => {
          const error = byId('toast').querySelector('.toast-error .toast-message');
          if (error) throw new Error(error.textContent);
          return byId('reviewDialog').open && byId('reviewInput').value.includes('Smoke test failed');
        }, 'Failed log did not open for review');
        if (!byId('reviewInput').value.includes('/pull/27') || !byId('reviewInput').value.includes('Run tests')) throw new Error('The failed log is missing PR context');
        const canceled = new Promise(resolve => byId('reviewDialog').addEventListener('close', resolve, { once: true }));
        byId('reviewDialog').querySelector('[value=cancel]').click();
        await canceled;
        const comment = [...prPanel.querySelectorAll('button')].find(button => button.textContent.startsWith('Send feedback'));
        comment.click();
        await waitFor(() => byId('reviewDialog').open && byId('reviewInput').value.includes('app.js:29'), 'Inline review feedback did not include the file location');
        byId('reviewConfirm').click();
        await waitFor(async () => {
          const { messages, conversations } = await fetch('/api/state').then(response => response.json());
          const linked = conversations.find(item => item.id === room.id)?.pullRequests?.[0];
          return linked?.candidateId === first && messages.some(message => message.conversationId === room.id &&
            message.requestOptions?.reviewPullRequest === linked?.id && message.body.includes('app.js:29'));
        }, 'The review was not sent back to the candidate conversation');
        await waitFor(() => byId('operationState').hidden, 'PR feedback turn did not finish');
        return { ok: true };
      } catch (error) {
        return { error: error.message };
      } finally {
        (document.querySelector('[data-room-id="' + previous + '"]') || byId('newChat')).click();
        for (const id of [plain.id, room.id]) await fetch('/api/conversations/' + id, { method: 'DELETE' });
        // The project chat was filed under a new folder named after the repository. Folders outlive
        // their chats, so remove it too; later checks expect a sidebar with only the original chats.
        if (room.folderId) await fetch('/api/folders/' + room.folderId, { method: 'DELETE' });
      }
    })()`).finally(() => { for (const server of previewServers) server.close(); });
    // The agent's side of the live preview: MCP calls from a turn reach the renderer's webview.
    let terminalFinished = false;
    terminalCheckRun.finally(() => { terminalFinished = true; }).catch(() => {});
    let previewRoom = null;
    for (let i = 0; i < 2400 && !previewRoom && !terminalFinished; i++) {
      previewRoom = await window.webContents.executeJavaScript('window.__smokePreviewRoom || null');
      if (!previewRoom) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (previewRoom) {
      let outcome = true;
      try {
        let session = null;
        for (let i = 0; i < 100 && !(session = server.previewBroker.open({ baseUrl, conversationId: previewRoom, runtimeId: 'codex' })); i++) await new Promise(resolve => setTimeout(resolve, 100));
        if (!session) throw new Error('The open preview did not check in with the server');
        let id = 0;
        const call = async (name, args = {}) => {
          const response = await fetch(session.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) });
          return (await response.json()).result;
        };
        const textOf = result => result.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
        const snapshot = textOf(await call('preview_snapshot'));
        const field = snapshot.match(/\[(e\d+)\] text field "Name/)?.[1];
        const button = snapshot.match(/\[(e\d+)\] button "Greet"/)?.[1];
        if (!snapshot.includes('# Smoke page') || !field || !button) throw new Error('Snapshot is missing the page: ' + snapshot);
        const typed = await call('preview_type', { ref: field, text: 'Ada' });
        if (typed.isError) throw new Error('Typing failed: ' + textOf(typed));
        const clicked = await call('preview_click', { ref: button });
        if (clicked.isError) throw new Error('Clicking failed: ' + textOf(clicked));
        const after = textOf(await call('preview_snapshot'));
        if (!after.includes('Hello Ada')) throw new Error('The agent\'s typing and click did not change the page: ' + after);
        const driving = await window.webContents.executeJavaScript(`Boolean(document.querySelector('#inspectorLive .preview-agent-bar:not([hidden])'))`);
        if (!driving) throw new Error('The preview did not show that the agent was using it');
        const shot = await call('preview_screenshot');
        if (!shot.content.some(part => part.type === 'image' && part.data.length > 1000)) throw new Error('The screenshot had no image');
        if (!textOf(await call('preview_console', { errorsOnly: true })).includes('smoke-console-error')) throw new Error('Console errors were not reported');
        const away = await call('preview_navigate', { url: 'https://example.com/' });
        if (!away.isError) throw new Error('The agent navigated off the dev server');
        session.close();
      } catch (error) { outcome = error.message; }
      await window.webContents.executeJavaScript(`window.__smokePreviewAgentDone = ${JSON.stringify(outcome)}`);
    }
    const terminalCheck = await terminalCheckRun;
    if (!terminalCheck?.ok) throw new Error('Project workflow check failed: ' + (terminalCheck?.error || 'no result'));
    if (crossOriginRequests) throw new Error('The preview sent a request outside its selected server origin');
    console.log('Project terminals, side-by-side previews, preview tools (agent control, repro, element comments), and pull request follow-through passed');
    await window.webContents.executeJavaScript(`(async () => {
      const byId = id => document.getElementById(id);
      const previous = localStorage.getItem('teammates-room');
      const post = async (url, data) => {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        if (!response.ok) throw new Error('Could not set up a project chat: ' + response.status);
        return response.json();
      };
      const waitFor = async (read, message) => {
        const deadline = Date.now() + 5000;
        let result;
        while (!(result = read())) {
          if (Date.now() > deadline) throw new Error(message);
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        return result;
      };
      const { folder } = await post('/api/folders', { name: 'Project chats' });
      const project = { path: ${JSON.stringify(app.getPath('temp'))}, access: 'read' };
      const createSource = async access => (await post('/api/conversations', { title: 'Project source', folderId: folder.id, project: { ...project, access } })).room;
      const source = await createSource('read');
      const group = () => document.querySelector('[data-folder-id="' + folder.id + '"]');
      const add = () => group()?.querySelector('.nav-folder-new-chat');
      const active = () => group()?.querySelector('[data-room-id].active')?.dataset.roomId;
      const checkNewChat = async (previous, access) => {
        const id = await waitFor(() => active() !== previous && active(), 'New project chat did not open inside its sidebar folder');
        const state = await fetch('/api/state').then(response => response.json());
        const created = state.conversations.find(chat => chat.id === id);
        if (created.project?.path !== source.project.path || created.project.access !== access || byId('draft').value) throw new Error('New chat lost its project or inherited a prompt');
        return id;
      };
      const addButton = await waitFor(add, 'Project folder has no new chat button');
      group().open = false;
      addButton.click();
      const first = await checkNewChat(null, 'auto');
      if (!group().open || document.activeElement !== byId('draft')) throw new Error('New chat must expand the folder and focus the composer');

      const editable = await createSource('edit');
      await waitFor(() => group().querySelector('[data-room-id="' + editable.id + '"]'), 'Editable source did not appear');
      add().click();
      const second = await checkNewChat(first, 'auto');

      byId('roomActionsButton').click();
      if (byId('newProjectChat').hidden) throw new Error('Project chat action is missing');
      byId('newProjectChat').click();
      const third = await checkNewChat(second, 'auto');
      (document.querySelector('[data-room-id="' + previous + '"]') || byId('newChat')).click();
      for (const id of [source.id, first, editable.id, second, third]) {
        if (!(await fetch('/api/conversations/' + id, { method: 'DELETE' })).ok) throw new Error('Could not clean up project chat');
      }
      if (!(await fetch('/api/folders/' + folder.id, { method: 'DELETE' })).ok) throw new Error('Could not clean up project folder');
      await waitFor(() => !group(), 'Project folder did not disappear');
    })()`);
    console.log('Project chats opened from sidebar and conversation actions');
    await window.webContents.executeJavaScript(`(async () => {
      const byId = id => document.getElementById(id);
      const send = async (url, method, data) => {
        const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) });
        if (!response.ok) throw new Error('Feature smoke request failed: ' + method + ' ' + url + ' ' + response.status);
        return response.json();
      };
      const waitFor = async (read, message) => {
        const deadline = Date.now() + 5000;
        let result;
        while (!(result = read())) {
          if (Date.now() > deadline) throw new Error(message);
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        return result;
      };
      const body = () => byId('tasksPageBody');
      const buttonNamed = (root, text) => [...(root?.querySelectorAll('button') || [])].find(item => item.textContent.trim() === text);
      const row = title => [...body().querySelectorAll('.feature-row')].find(item => item.querySelector('.feature-title-link')?.textContent === title);
      const fill = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
      const { folder } = await send('/api/folders', 'POST', { name: 'Feature smoke' });
      await waitFor(() => document.querySelector('[data-folder-id="' + folder.id + '"]'), 'Feature folder did not appear');
      location.hash = '#tasks/' + folder.id + '/proposals';
      await waitFor(() => !byId('tasksPage').hidden && buttonNamed(body(), '+ New proposal'), 'Proposal Inbox did not open');
      if (!byId('workbenchTabProposals').classList.contains('active') || !byId('tasksViewToggle').hidden) throw new Error('Workbench tabs did not switch to Proposals');

      // The owner writes a proposal by hand.
      buttonNamed(body(), '+ New proposal').click();
      const form = await waitFor(() => body().querySelector('.feature-form'), 'Proposal form did not open');
      const field = label => [...form.querySelectorAll('label.task-editor-field')].find(item => item.firstChild.textContent === label).querySelector('input, textarea, select');
      fill(field('Title'), 'Resume unfinished work');
      fill(field('Problem'), 'Returning users cannot find what they left unfinished.');
      fill(field('Proposed scope'), 'Show the last active task on the project page.');
      buttonNamed(form, '+ Add criterion').click();
      fill(await waitFor(() => form.querySelector('.feature-criterion-input input'), 'Criterion input missing'), 'Reopening a project shows the last active task.');
      form.requestSubmit();
      await waitFor(() => row('Resume unfinished work'), 'New proposal did not appear in the inbox');

      // Proposals from elsewhere appear without a reload.
      await send('/api/folders/' + folder.id + '/features', 'POST', { title: 'Show test progress', problem: 'p', scope: 's', criteria: ['c'] });
      await send('/api/folders/' + folder.id + '/features', 'POST', { title: 'Export history', problem: 'p', scope: 's', criteria: ['c'] });
      await waitFor(() => row('Show test progress') && row('Export history'), 'Other proposals did not appear');

      // Defer one with a reason, accept two.
      buttonNamed(row('Export history'), 'Defer').click();
      if (!byId('reviewDialog').open || byId('reviewField').hidden) throw new Error('Defer did not ask for an optional reason');
      byId('reviewInput').value = 'After the next release';
      byId('reviewConfirm').click();
      await waitFor(() => !row('Export history'), 'Deferred proposal stayed in the inbox');
      buttonNamed(row('Resume unfinished work'), 'Accept').click();
      await waitFor(() => !row('Resume unfinished work'), 'Accepted proposal stayed in the inbox');
      buttonNamed(row('Show test progress'), 'Accept').click();
      await waitFor(() => !row('Show test progress'), 'Second accepted proposal stayed in the inbox');

      // Reorder on the roadmap.
      byId('workbenchTabRoadmap').click();
      const titles = () => [...body().querySelectorAll('.roadmap-row .feature-title-link')].map(item => item.textContent);
      await waitFor(() => titles().length === 2, 'Roadmap did not list both accepted features');
      if (titles().join('|') !== 'Resume unfinished work|Show test progress') throw new Error('Roadmap order is wrong: ' + titles().join(', '));
      body().querySelector('[aria-label="Move Resume unfinished work down"]').click();
      await waitFor(() => titles()[0] === 'Show test progress', 'Roadmap did not reorder');
      const nextRow = body().querySelector('.roadmap-row.is-next .feature-title-link');
      if (nextRow?.textContent !== 'Show test progress' || !nextRow.closest('.roadmap-row').textContent.includes('Next')) throw new Error('Roadmap does not mark the next feature');

      // Execution starts off. Its settings explain what the agent may do and need a repository first; Cancel leaves nothing saved.
      const executionPanel = await waitFor(() => body().querySelector('.execution-panel'), 'Execution panel missing');
      if (!executionPanel.textContent.includes('Automatic execution') || !executionPanel.textContent.includes('Off.')) throw new Error('Execution panel does not say it is off');
      buttonNamed(executionPanel, 'Set up').click();
      const executionForm = await waitFor(() => body().querySelector('.execution-settings'), 'Execution settings did not open');
      const executionRepo = executionForm.querySelector('.execution-repo-field select');
      if (!executionRepo || executionRepo.value !== '' || !executionRepo.options[0]?.textContent.includes('Attach a repository')) throw new Error('Execution settings offered a repository the folder does not have');
      if (!buttonNamed(executionForm, 'Save and turn on')?.disabled) throw new Error('Execution could be turned on without a repository');
      for (const text of ['Agent', 'Attempts per step', 'Repair attempts', 'Project checks', 'never pushes, merges']) {
        if (!executionForm.textContent.includes(text)) throw new Error('Execution settings are missing: ' + text);
      }
      buttonNamed(executionForm, 'Cancel').click();
      await waitFor(() => !body().querySelector('.execution-settings') && buttonNamed(body().querySelector('.execution-panel'), 'Set up'), 'Execution settings did not close');
      if ((await send('/api/state', 'GET')).featureExecution?.[folder.id]) throw new Error('Cancelling execution setup saved settings');

      // Feature Detail shows the agreed scope and its history, and renders persisted verification evidence.
      [...body().querySelectorAll('.roadmap-row .feature-title-link')].find(item => item.textContent === 'Resume unfinished work').click();
      await waitFor(() => body().querySelector('.feature-detail h2')?.textContent === 'Resume unfinished work', 'Feature detail did not open');
      const detail = body().textContent;
      for (const text of ['AC-1', '#2 on the roadmap', 'You accepted revision 1', 'You moved this from #1 to #2']) {
        if (!detail.includes(text)) throw new Error('Feature detail is missing: ' + text);
      }
      const { renderFeatureDetail } = await import('/features.js');
      const evidenceHost = document.createElement('div');
      const sampleVerified = {
        id: 'smoke-verified', folderId: folder.id, title: 'Verified feature', decision: 'accepted', stage: 'ready',
        scopeRevision: 1, approval: { scopeRevision: 1, at: new Date().toISOString() }, revision: 2,
        problem: 'Buggy display.', scope: 'Show the last active task.', criteria: [{ id: 'AC-1', text: 'Completed task is hidden.' }],
        sources: [], history: [{ action: 'ready', actor: { kind: 'execution' }, commit: '22222222bbbb', scopeRevision: 1, at: new Date().toISOString() }],
        execution: {
          runId: 'smoke-run', scopeRevision: 1, status: 'done', repairAttempts: 1,
          policy: { repository: { path: '/repo' }, runtimeId: 'claude', maxAttempts: 3, maxRepairs: 3, checks: ['node test.mjs'] },
          worktree: { path: '/trees/f1', branch: 'convoke/feature-verified', base: '00000000aaaa' },
          candidateCommit: '22222222bbbb', diffStat: ' tasks.js | 2 +-\\n 1 file changed',
          checkResults: [
            { id: 'ck1', command: 'node test.mjs', commit: '11111111aaaa', scopeRevision: 1, status: 'failed', actual: 'Exited with code 1', expected: 'Exit code 0', excerpt: 'AssertionError' },
            { id: 'ck2', command: 'node test.mjs', commit: '22222222bbbb', scopeRevision: 1, status: 'passed', actual: 'Exited with code 0', expected: 'Exit code 0', excerpt: 'REGRESSION_SUITE_OK' },
          ],
          criterionResults: [
            { id: 'cr1', criterionId: 'AC-1', commit: '11111111aaaa', scopeRevision: 1, status: 'failed', steps: ['Complete task'], expected: 'Hidden', actual: 'Still visible' },
            { id: 'cr2', criterionId: 'AC-1', commit: '22222222bbbb', scopeRevision: 1, status: 'passed', steps: ['Complete task'], expected: 'Hidden', actual: 'Hidden after fix' },
          ],
          bugs: [{
            id: 'b1', key: 'BUG-1', title: 'Completed task still shown', severity: 'blocker', releaseBlocking: true,
            criterionId: 'AC-1', status: 'verified', steps: ['Complete task'], expected: 'Hidden', actual: 'Still visible',
            foundAtCommit: '11111111aaaa', foundAtScopeRevision: 1, fixCommit: '22222222bbbb', verifiedAtCommit: '22222222bbbb',
            retestHistory: [{ commit: '22222222bbbb', status: 'passed', actual: 'No longer shown' }],
          }],
        },
      };
      renderFeatureDetail(evidenceHost, { state: { features: [sampleVerified], featureRoadmaps: { [folder.id]: { order: ['smoke-verified'], revision: 1 } }, conversations: [], projectTasks: [] }, folder, feature: sampleVerified, callbacks: {} });
      for (const text of ['Ready for delivery', 'Worktree diff', 'tasks.js | 2 +-', 'BUG-1', 'Completed task still shown', 'Earlier commit', 'REGRESSION_SUITE_OK', 'Retest Passed']) {
        if (!evidenceHost.textContent.includes(text)) throw new Error('Feature detail verification evidence is missing: ' + text);
      }
      // Delivery & outcomes: merged PR awaiting delivery, then released with post-release outcome and follow-up link.
      sampleVerified.delivery = {
        pullRequest: {
          id: 'pr-1', url: 'https://github.com/example/convoke/pull/42', number: '42', branch: 'convoke/feature-verified', head: 'convoke/feature-verified',
          headCommit: '22222222bbbb', testedCommit: '22222222bbbb', needsReverify: false,
          status: { title: 'Verified feature', prState: 'MERGED', headSha: '22222222bbbb', reviewDecision: 'APPROVED', checks: [{ name: 'unit-tests', workflow: 'CI', state: 'SUCCESS', url: '' }], feedback: [] },
        },
        releases: [], outcomes: [],
      };
      renderFeatureDetail(evidenceHost, { state: { features: [sampleVerified], featureRoadmaps: { [folder.id]: { order: ['smoke-verified'], revision: 1 } }, conversations: [], projectTasks: [] }, folder, feature: sampleVerified, callbacks: {} });
      for (const text of ['Delivery & outcomes', 'Awaiting delivery', 'PR #42', 'CI / unit-tests', 'Pull request merged — awaiting delivery']) {
        if (!evidenceHost.textContent.includes(text)) throw new Error('Feature detail delivery awaiting state is missing: ' + text);
      }
      sampleVerified.stage = 'released';
      sampleVerified.successMeasure = '60% resume click rate';
      sampleVerified.delivery.releases = [{ id: 'rel-1', eventId: 'ev-1', artifact: 'convoke@2.0.0', environment: 'production', commit: '22222222bbbb', source: 'delivery-system', releasedAt: new Date().toISOString() }];
      sampleVerified.delivery.outcomes = [{ id: 'out-1', kind: 'measurement', verdict: 'partial', metric: 'Resume clicks', value: '35%', summary: 'Compact viewports need a pinned banner.', observedAt: new Date().toISOString() }];
      const followUpProposal = {
        id: 'smoke-followup', folderId: folder.id, title: 'Pin banner on compact screens', decision: 'proposed', stage: null, scopeRevision: 1, revision: 1,
        problem: 'Low clicks on narrow screens.', scope: 'Pin banner at top.', criteria: [{ id: 'AC-1', text: 'Visible at 700px.' }],
        sources: [{ id: 'src-out', kind: 'outcome', observationId: 'outcome:out-1', featureId: 'smoke-verified', featureTitle: 'Verified feature', label: 'Outcome of Verified feature', excerpt: '35% click rate' }],
        history: [],
      };
      renderFeatureDetail(evidenceHost, { state: { features: [sampleVerified, followUpProposal], featureRoadmaps: { [folder.id]: { order: ['smoke-verified'], revision: 1 } }, conversations: [], projectTasks: [] }, folder, feature: sampleVerified, callbacks: {} });
      for (const text of ['convoke@2.0.0', 'production', 'Post-release outcomes', 'Partially met', 'Resume clicks: 35%', 'Compact viewports need a pinned banner.']) {
        if (!evidenceHost.textContent.includes(text)) throw new Error('Feature detail release/outcome state is missing: ' + text);
      }
      renderFeatureDetail(evidenceHost, { state: { features: [sampleVerified, followUpProposal], featureRoadmaps: { [folder.id]: { order: ['smoke-verified'], revision: 1 } }, conversations: [], projectTasks: [] }, folder, feature: followUpProposal, callbacks: { openFeature: () => {} } });
      if (!evidenceHost.textContent.includes('Shipped feature: Verified feature')) throw new Error('Follow-up proposal is missing link back to shipped feature');
      const state = await send('/api/state', 'GET');
      const deferred = state.features.find(item => item.title === 'Export history');
      if (deferred.decision !== 'deferred' || deferred.history.at(-1).note !== 'After the next release') throw new Error('Deferral reason was not recorded');

      // Discovery: with no sources chosen, the scan button opens the settings instead of starting a scan.
      byId('workbenchTabProposals').click();
      const panel = await waitFor(() => body().querySelector('.discovery-panel'), 'Discovery panel missing');
      buttonNamed(panel, 'Discover opportunities').click();
      const discoveryForm = await waitFor(() => body().querySelector('.discovery-settings'), 'Discovery settings did not open');
      [...discoveryForm.querySelectorAll('.discovery-check')].find(item => item.textContent.includes('this folder’s chats')).querySelector('input').click();
      discoveryForm.requestSubmit();
      await waitFor(() => !body().querySelector('.discovery-settings') && body().querySelector('.discovery-panel')?.textContent.includes('Agents read your messages'), 'Discovery settings were not saved');
      const discovery = (await send('/api/state', 'GET')).featureDiscovery[folder.id];
      if (!discovery?.sources.chats || discovery.revision !== 1 || discovery.runs.length) throw new Error('Discovery settings are wrong: ' + JSON.stringify(discovery));
      location.hash = '#chat';
      await send('/api/folders/' + folder.id, 'DELETE');
      await waitFor(() => !document.querySelector('[data-folder-id="' + folder.id + '"]'), 'Feature folder did not disappear');
    })()`);
    console.log('Proposal Inbox, deferral, roadmap ordering, execution setup, feature detail, and discovery settings passed');
    const status = await window.webContents.executeJavaScript(`(async () => { try {
      document.getElementById('openStatus').click();
      const deadline = Date.now() + 15000;
      while (!document.querySelector('#agentStatusCards .status-card') || document.getElementById('refreshAgentStatus').disabled) {
        if (Date.now() > deadline) throw new Error('Status scan did not complete: ' + document.getElementById('agentStatusScan').textContent);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const names = [...document.querySelectorAll('#agentStatusCards h3')].map(n => n.textContent);
      if (!['Codex', 'Claude', 'Cursor'].every(name => names.includes(name))) throw new Error('Missing agent status cards');
      if (document.getElementById('statusPage').hidden || !document.getElementById('chatPage').hidden) throw new Error('Status routing failed');
      document.querySelector('.status-configure').click();
      await new Promise(resolve => setTimeout(resolve, 100));
      if (document.getElementById('settingsPage').hidden) throw new Error('Status settings link failed');
      document.querySelector('.settings-back').click();
      await new Promise(resolve => setTimeout(resolve, 100));
      if (document.getElementById('chatPage').hidden) throw new Error('Return to chat failed');
      const visibleModes = () => [...document.querySelectorAll('#modeSwitch [data-mode]')].filter(button => !button.hidden).map(button => button.dataset.mode);
      [...document.querySelectorAll('#roomList button')].find(button => button.querySelector('.item-name')?.textContent === 'Chat').click();
      if (document.getElementById('roomTitle').textContent !== 'Chat') throw new Error('Direct conversation did not open');
      if (JSON.stringify(visibleModes()) !== '["ask","compare","fusion","discuss"]') throw new Error('Direct conversation modes missing');
      for (const company of ['openai', 'claude', 'cursor', 'opencode', 'openrouter']) {
        const image = new Image(); image.src = '/icons/' + company + '.svg';
        await image.decode();
        if (!image.naturalWidth) throw new Error('Company icon failed to load: ' + company);
      }
      const picker = document.getElementById('chatRuntime');
      document.getElementById('modelPill').click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const presetPopover = document.getElementById('singleAgentPicker');
      if (!presetPopover.matches(':popover-open')) throw new Error('Model slider did not open');
      const slider = document.getElementById('modelPresetSlider');
      slider.value = '2'; slider.dispatchEvent(new Event('input', { bubbles: true }));
      if (document.getElementById('modelPresetName').textContent !== 'High' || document.getElementById('chatEffort').value !== 'high') throw new Error('Model preset did not apply');
      const savedModels = JSON.parse(localStorage.getItem('convoke-chat-models-by-chat'));
      const savedEfforts = JSON.parse(localStorage.getItem('convoke-chat-efforts'));
      if (!Object.values(savedModels).some(models => Object.hasOwn(models, picker.value)) || !Object.values(savedEfforts).some(efforts => efforts[picker.value] === 'high')) throw new Error('Preset settings did not persist');
      document.getElementById('modelCustomDetails').open = true;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const presetBounds = presetPopover.getBoundingClientRect();
      if (presetBounds.left < 0 || presetBounds.right > innerWidth || presetBounds.top < 0 || presetBounds.bottom > innerHeight) throw new Error('Model picker outside viewport');
      document.getElementById('chatEffort').value = '';
      document.getElementById('chatEffort').dispatchEvent(new Event('change'));
      if (document.getElementById('modelPresetName').textContent !== 'Custom') throw new Error('Manual settings did not update preset label');
      presetPopover.hidePopover();
      picker.value = 'claude'; picker.dispatchEvent(new Event('change'));
      document.querySelector('[data-mode="ask"]').click();
      document.getElementById('draft').value = 'Desktop smoke request';
      document.getElementById('composerForm').requestSubmit();
      const replyDeadline = Date.now() + 5000;
      while (!document.getElementById('messages').textContent.includes('Desktop test reply from claude')) {
        if (Date.now() > replyDeadline) throw new Error('Local chat UI did not render the selected agent reply');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (!document.getElementById('messages').textContent.includes('Claude')) throw new Error('Missing runtime attribution');
      while (document.getElementById('sendButton').disabled) await new Promise(resolve => setTimeout(resolve, 50));
      document.querySelector('[data-mode="compare"]').click();
      if (!document.getElementById('singleAgentPicker').hidden || document.getElementById('compareAgentPicker').hidden) throw new Error('Compare still shows single-agent picker');
      if (document.querySelectorAll('.compare-agent-chip').length !== 3) throw new Error('Comparison participants missing');
      const comparisonTab = id => document.querySelector('.compare-agent-chip:has([data-agent="' + id + '"]) .compare-agent-tab');
      if (document.querySelector('.compare-agent-options:popover-open')) throw new Error('Comparison settings should start closed');
      if ([...document.querySelectorAll('.compare-agent-chip')].some(chip => chip.getBoundingClientRect().height > 42)) throw new Error('Comparison tabs are not compact');
      comparisonTab('codex').click();
      if (!document.getElementById('compare-options-codex').matches(':popover-open')) throw new Error('Tab did not open settings');
      comparisonTab('claude').click();
      if (document.getElementById('compare-options-codex').matches(':popover-open') || !document.getElementById('compare-options-claude').matches(':popover-open')) throw new Error('Comparison settings did not switch tabs');
      document.querySelector('[aria-label="Close Claude settings"]').click();
      if (document.querySelector('.compare-agent-options:popover-open')) throw new Error('Comparison settings did not close');
      document.getElementById('draft').value = 'Compare desktop smoke request';
      document.getElementById('composerForm').requestSubmit();
      const waitFor = async (check, description) => {
        const deadline = Date.now() + 8000;
        while (!check()) {
          if (Date.now() > deadline) throw new Error(description);
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      };
      await waitFor(() => document.querySelectorAll('.comparison-grid .typing-status').length === 3, 'Missing per-agent typing columns');
      const statuses = [...document.querySelectorAll('.comparison-grid .typing-status')].map(n => n.textContent);
      for (const name of ['Codex', 'Claude', 'Cursor']) {
        if (!statuses.some(text => text.includes(name + ' is typing'))) throw new Error('Missing named typing indicator: ' + name);
      }
      await waitFor(() => document.querySelector('.comparison-grid .comparison') && document.querySelector('.comparison-grid .typing-status'), 'Partial comparison not displayed');
      await waitFor(() => !document.getElementById('sendButton').disabled, 'Compare did not finish');
      const columns = [...document.querySelectorAll('.comparison-grid .comparison-column')];
      if (columns.length !== 3 || columns.some(n => !n.querySelector('.comparison'))) throw new Error('Comparison answers missing');
      const bounds = columns.map(n => n.getBoundingClientRect());
      if (bounds.some(b => b.top !== bounds[0].top) || bounds[1].left <= bounds[0].left) throw new Error('Comparison answers not side by side');
      if (document.querySelector('.typing-status')) throw new Error('Typing indicator remained after completion');
      for (const column of columns) {
        if (!column.querySelector('.model-label').textContent.includes('test-model-')) throw new Error('Response model missing');
      }
      document.querySelector('[data-mode="discuss"]').click();
      if (!document.getElementById('singleAgentPicker').hidden || document.querySelectorAll('.compare-agent-chip').length !== 3) throw new Error('Discuss does not show its participants');
      if (!document.getElementById('modeHint').textContent.includes('@mention an agent')) throw new Error('Discuss does not explain mentions');
      document.getElementById('addRoomNotes').click();
      document.getElementById('roomNotesText').value = 'Keep the discussion focused on the design.';
      document.getElementById('roomNotesForm').requestSubmit();
      await waitFor(() => !document.getElementById('roomNotesDialog').open && !document.getElementById('pinnedRoomNotes').hidden, 'Room notes did not pin');
      document.querySelector('[aria-label="Remove Cursor from Discuss"]').click();
      await waitFor(() => document.querySelectorAll('.compare-agent-chip').length === 2 && !document.getElementById('sendButton').disabled, 'Discuss roster did not save');
      const openChat = title => [...document.querySelectorAll('#roomList button')].find(button => button.querySelector('.item-name')?.textContent === title).click();
      openChat('Smoke room');
      openChat('Chat');
      if (document.querySelector('#modeSwitch .active')?.dataset.mode !== 'discuss') throw new Error('Saved room did not reopen in Discuss');
      if (document.querySelectorAll('.compare-agent-chip').length !== 2) throw new Error('Saved Discuss roster did not return');
      if (!document.getElementById('roomNotesPreview').textContent.includes('focused on the design')) throw new Error('Saved room notes did not return');
      if (document.getElementById('addRoomNotes').hidden) throw new Error('Room notes control disappeared after pinning');
      document.getElementById('draft').value = '@claude discussion smoke request';
      document.getElementById('composerForm').requestSubmit();
      await waitFor(() => [...document.querySelectorAll('.typing-status')].some(node => node.textContent.includes('is reading the chat')) && !document.getElementById('sendButton').disabled, 'A running discussion did not keep the composer open');
      document.getElementById('draft').value = 'Second discussion message';
      document.getElementById('composerForm').requestSubmit();
      await waitFor(() => document.getElementById('messages').textContent.includes('Second discussion message'), 'Message sent during a discussion was not added');
      await waitFor(() => document.getElementById('operationState').hidden, 'Discussion did not finish');
      const discussion = [...document.querySelectorAll('#messages > .message')].map(node => node.textContent);
      if (discussion.filter(text => text.includes('Desktop discussion reply from claude')).length !== 1) throw new Error('Mentioned agent did not reply once in the chat');
      if (discussion.some(text => text.includes('[pass]')) || discussion.some(text => text.includes('Desktop discussion reply from codex'))) throw new Error('Silent agents were shown as replies');
      if (!document.querySelector('.read-by')?.textContent.includes('Seen by')) throw new Error('Silent agents were not listed as readers');
      document.querySelector('[data-mode="compare"]').click();
      document.querySelector('[aria-label="Remove Claude from comparison"]').click();
      document.querySelector('[aria-label="Remove Cursor from comparison"]').click();
      if (!document.getElementById('sendButton').disabled) throw new Error('Compare allows fewer than two agents');
      const addAgent = id => {
        const picker = document.getElementById('compareAddAgent'); picker.value = id; picker.dispatchEvent(new Event('change'));
      };
      addAgent('cursor-agent');
      if (document.getElementById('sendButton').disabled || document.querySelectorAll('.compare-agent-chip').length !== 2) throw new Error('Could not add agent to comparison');
      document.querySelector('[data-mode="ask"]').click();
      if (document.getElementById('singleAgentPicker').hidden || !document.getElementById('compareAgentPicker').hidden) throw new Error('Ask lost single-agent picker');
      document.querySelector('[data-mode="compare"]').click();
      const savedAgents = JSON.parse(localStorage.getItem('teammates-compare-agents'))['smoke-chat'];
      if (JSON.stringify(savedAgents) !== JSON.stringify(['codex', 'cursor-agent'])) throw new Error('Comparison selection not saved');
      const inspectorNames = [...document.querySelectorAll('#participants .name')].map(node => node.textContent);
      if (inspectorNames.includes('Claude') || !inspectorNames.includes('Cursor')) throw new Error('Inspector participants do not match comparison');
      const codexModel = document.querySelector('.compare-model-select[data-agent="codex"]');
      comparisonTab('codex').click();
      if (![...codexModel.options].some(option => option.value === 'test-codex-choice')) throw new Error('Discovered model choices missing');
      codexModel.value = 'test-codex-choice'; codexModel.dispatchEvent(new Event('change'));
      if (!document.getElementById('compare-options-codex').matches(':popover-open') || !comparisonTab('codex').textContent.includes('Test Codex model')) throw new Error('Model change lost the open settings or tab label');
      comparisonTab('cursor-agent').click();
      const cursorModel = document.querySelector('.compare-model-select[data-agent="cursor-agent"]');
      cursorModel.value = '__custom__'; cursorModel.dispatchEvent(new Event('change'));
      const customModel = document.querySelector('[aria-label="Custom model for Cursor"]');
      if (customModel.hidden) throw new Error('Custom model entry missing');
      customModel.value = 'custom-cursor-model'; customModel.dispatchEvent(new Event('change'));
      document.getElementById('draft').value = 'Compare selected agents only';
      document.getElementById('composerForm').requestSubmit();
      if (!document.getElementById('compareAddAgent').disabled || [...document.querySelectorAll('.compare-agent-remove')].some(button => !button.disabled)) throw new Error('Participants editable during response');
      await waitFor(() => !document.getElementById('sendButton').disabled, 'Selected comparison did not finish');
      const groups = document.querySelectorAll('.comparison-grid');
      const selectedColumns = groups[groups.length - 1].querySelectorAll('.comparison-column');
      if (selectedColumns.length !== 2 || groups[groups.length - 1].textContent.includes('Claude')) throw new Error('Removed agent still answered');
      const modelLabels = [...selectedColumns].map(column => column.querySelector('.model-label').textContent.split(' · ')[0]);
      if (!modelLabels.some(label => label === 'Model: test-codex-choice (selected)') || !modelLabels.some(label => label === 'Model: custom-cursor-model')) throw new Error('Selected and reported models not distinguished');
      const savedState = await fetch('/api/state').then(response => response.json());
      const models = savedState.conversations.find(room => room.id === 'smoke-chat').compareSettings.models;
      if (models.codex !== 'test-codex-choice' || models['cursor-agent'] !== 'custom-cursor-model') throw new Error('Comparison models not persisted with chat');
      addAgent('claude');
      if (document.querySelectorAll('.compare-agent-chip').length !== 3) throw new Error('Removed agent cannot be re-added');
      console.log('Compare participant display, add/remove, selection persistence, and selected-agent routing passed');
      document.getElementById('openSettings').click();
      // One Chat model field per chat agent: Codex, Claude, Cursor, Antigravity, OpenCode Go, OpenCode Zen, OpenRouter.
      await waitFor(() => document.querySelectorAll('.runtime-model input').length === 7, 'Chat model settings missing');
      const googleSetup = document.querySelector('[data-runtime="antigravity"] .antigravity-setup');
      if (!googleSetup || !googleSetup.textContent.includes('Install or update ACP runtime')) throw new Error('Antigravity setup controls missing');
      // Every provider with a native integration offers CLI compatibility as an alternative.
      const connectionChoices = [...document.querySelectorAll('[name="transport"]')].map(select => ({ runtime: select.closest('[data-runtime]')?.dataset.runtime, value: select.value, cli: [...select.options].some(option => option.value === 'cli') }));
      const nativeRuntimes = ['claude', 'codex', 'cursor-agent', 'opencode-go', 'opencode-zen', 'openrouter'];
      if (connectionChoices.map(choice => choice.runtime).sort().join() !== nativeRuntimes.join() || connectionChoices.some(choice => choice.value !== 'native' || !choice.cli)) throw new Error('Native/CLI connection choices missing: ' + JSON.stringify(connectionChoices));
      if (document.querySelectorAll('.provider-account').length !== 2) throw new Error('Native Codex/Cursor account controls missing');
      const cursorAccount = await fetch('/api/cursor/status').then(response => response.json());
      if (!['logged-out', 'logged-in', 'environment'].includes(cursorAccount.status)) throw new Error('Bundled Cursor SDK could not check authentication');
      const googleMethod = googleSetup.querySelector('select');
      googleMethod.value = 'gemini-api-key'; googleMethod.dispatchEvent(new Event('change'));
      if (![...googleSetup.querySelectorAll('input[type="password"]')].some(input => !input.closest('label').hidden)) throw new Error('Antigravity API-key field missing');
      googleMethod.value = 'oauth-personal'; googleMethod.dispatchEvent(new Event('change'));
      console.log('Antigravity setup and sign-in method controls passed');
      document.querySelector('#settingsPage .settings-back').click();
      console.log('Comparison columns, partial results, named typing indicators, model labels, and model settings passed');
      return { names, summary: document.getElementById('agentStatusSummary').textContent };
      } catch (error) { return { smokeError: error.stack }; }
    })()`);
    if (status.smokeError) throw new Error(status.smokeError);
    console.log('Agent status check passed:', JSON.stringify(status));
    const comparisonWidths = [];
    for (const width of [1440, 1920, 1440]) {
      window.setSize(width, 960);
      comparisonWidths.push(await window.webContents.executeJavaScript(`(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const grid = document.querySelector('.comparison-grid');
        const columns = [...grid.querySelectorAll('.comparison-column')].map(node => node.getBoundingClientRect());
        if (columns.some(column => Math.abs(column.width - columns[0].width) > 1 || column.top !== columns[0].top)) throw new Error('Comparison panels lost equal side-by-side sizing');
        if (grid.scrollWidth > grid.clientWidth + 1) throw new Error('Wide comparison unnecessarily overflows horizontally');
        if (document.documentElement.scrollWidth > innerWidth) throw new Error('Comparison expands beyond window');
        return { viewport: innerWidth, panel: columns[0].width };
      })()`));
    }
    if (comparisonWidths[1].panel <= comparisonWidths[0].panel + 50) throw new Error('Comparison panels did not expand with window');
    if (Math.abs(comparisonWidths[2].panel - comparisonWidths[0].panel) > 1) throw new Error('Comparison panels did not shrink back with window');
    console.log('Comparison resize check passed:', JSON.stringify(comparisonWidths));
    const panels = await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const width = () => document.getElementById('chatPage').getBoundingClientRect().width;
      const originalWidth = width();
      document.querySelector('#chatPage [data-toggle-sidebar]').click(); await frame();
      if (getComputedStyle(document.getElementById('sidebar')).display !== 'none' || width() <= originalWidth + 200) throw new Error('Left panel did not collapse and release its space');
      const leftCollapsedWidth = width();
      document.getElementById('toggleInfo').click(); await frame();
      if (getComputedStyle(document.getElementById('inspector')).display !== 'none' || width() <= leftCollapsedWidth + 200) throw new Error('Right panel did not collapse and release its space');
      const deadline = Date.now() + 5000;
      while (!document.querySelector('.usage-card[data-usage-agent="codex"] .usage-ring')) {
        if (Date.now() > deadline) throw new Error('Plan usage did not load');
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      const usageIcon = document.querySelector('.usage-card[data-usage-agent="codex"]');
      if (usageIcon.getBoundingClientRect().width > 40 || usageIcon.textContent) throw new Error('Header usage icons must be compact and have no descriptors');
      usageIcon.click();
      if (!document.getElementById('planUsage').matches(':popover-open')) throw new Error('Plan usage is inaccessible with both panels collapsed');
      const codexBars = [...document.querySelectorAll('.usage-card[data-usage-agent="codex"] .usage-ring')].map(ring => Number(ring.dataset.usedPercent));
      const detailBars = [...document.querySelectorAll('#planUsageDetail [role="progressbar"]')];
      if (detailBars.map(bar => bar.getAttribute('aria-label')).join(',') !== '5-hour,Weekly' || detailBars.map(bar => bar.getAttribute('aria-valuenow')).join(',') !== '39,6' || !document.getElementById('planUsageDetail').textContent.includes('39% used') || document.querySelectorAll('#planUsageDetail .usage-bar-reset').length !== 2 || document.getElementById('planUsagePlan').textContent !== 'plus') throw new Error('Expected labeled usage bars, percentages, resets, and plan');
      if (JSON.stringify(codexBars) !== '[6,39]') throw new Error('Plan usage percentages are incorrect');
      for (const [id, expected] of [['claude', 25], ['cursor-agent', 12]]) {
        const card = document.querySelector('.usage-card[data-usage-agent="' + id + '"]');
        if (Number(card.querySelector('.usage-ring')?.dataset.usedPercent) !== expected) throw new Error('Direct subscription quota did not render for ' + id);
      }
      for (const card of document.querySelectorAll('.usage-card')) {
        if (card.querySelectorAll('.usage-ring-track').length !== 2 || !card.querySelector('img')) throw new Error('Expected an icon with two usage rings');
      }
      const codexCard = document.querySelector('.usage-card[data-usage-agent="codex"]');
      const paceTicks = [...codexCard.querySelectorAll('.usage-pace-marker')];
      if (paceTicks.length !== 2 || Math.abs(Number(paceTicks[1].dataset.elapsedPercent) - 80) > 1) throw new Error('Usage pace ticks do not match elapsed reset windows');
      codexCard.focus(); codexCard.dispatchEvent(new Event('focus'));
      if (document.querySelectorAll('#planUsageDetail .usage-bar-fill').length !== 2) throw new Error('Usage details unavailable on keyboard focus');
      if (document.querySelector('.usage-card[data-usage-agent="antigravity"]')) throw new Error('Antigravity quota check should be disabled');
      document.getElementById('planUsage').hidePopover();
      document.getElementById('toggleInfo').click(); await frame();
      if (getComputedStyle(document.getElementById('inspector')).display === 'none') throw new Error('Cannot reopen right panel');
      document.getElementById('toggleInfo').click(); await frame();
      if (getComputedStyle(document.getElementById('inspector')).display !== 'none') throw new Error('Right panel toggle failed to hide');
      document.getElementById('toggleInfo').click();
      document.querySelector('#chatPage [data-toggle-sidebar]').click(); await frame();
      if (Math.abs(width() - originalWidth) > 1) throw new Error('Panels did not restore original layout');
      return { originalWidth, collapsedWidth: leftCollapsedWidth, planUsage: codexBars };
    })()`);
    console.log('Panel collapse and plan usage checks passed:', JSON.stringify(panels));
    await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.getElementById('openUsage').click(); await frame();
      if (document.getElementById('usagePage').hidden || !document.getElementById('chatPage').hidden) throw new Error('Usage navigation failed');
      if (document.querySelectorAll('#tokenTotals .token-stat').length !== 5) throw new Error('Usage totals missing');
      if (!document.getElementById('automaticPricingStatus').textContent.includes('automatic model prices')) throw new Error('Automatic model pricing status missing');
      const filter = document.getElementById('usageProvider'); filter.value = 'codex'; filter.dispatchEvent(new Event('change'));
      if (document.querySelectorAll('#usageProviders button').length !== 1) throw new Error('Provider filter failed');
      document.querySelector('[data-metric="cost"]').click();
      if (!document.getElementById('usageChartTitle').textContent.includes('cost')) throw new Error('Cost chart failed');
      document.querySelector('[data-breakdown="day"]').click();
      if (!document.getElementById('usageBreakdownLabel').textContent.includes('Day')) throw new Error('Daily breakdown failed');
      document.querySelector('[data-breakdown="model"]').click(); document.querySelector('[data-metric="tokens"]').click();
      filter.value = 'all'; filter.dispatchEvent(new Event('change'));
      if (document.querySelectorAll('#usageChart svg path').length < 6) throw new Error('Provider chart series missing');
      document.getElementById('usageProviderButton').click();
      const picker = document.getElementById('usageProviderMenu');
      if (!picker.matches(':popover-open')) throw new Error('Provider picker did not open');
      [...picker.querySelectorAll('.usage-picker-item')].find(item => item.textContent.includes('Codex')).click();
      if (filter.value !== 'codex' || picker.matches(':popover-open') || document.getElementById('usageProviderLabel').textContent !== 'Codex') throw new Error('Provider picker did not filter');
      filter.value = 'all'; filter.dispatchEvent(new Event('change'));
      if (document.getElementById('usageProviderLabel').textContent !== 'All providers') throw new Error('Provider picker label did not sync');
      document.querySelector('[data-metric="limits"]').click(); await frame();
      const limits = document.getElementById('usageLimits');
      if (limits.hidden || !document.getElementById('tokenTotals').closest('section').hidden) throw new Error('Usage limits view did not open');
      if (!limits.querySelector('.usage-limits-provider, .usage-limits-empty')) throw new Error('Usage limits view is empty');
      document.querySelector('[data-metric="tokens"]').click(); await frame();
      if (!limits.hidden || document.getElementById('tokenTotals').closest('section').hidden) throw new Error('Usage limits view did not close');
      document.getElementById('openUsageReceipt').click();
      const receipt = document.getElementById('usageReceiptCanvas');
      if (!document.getElementById('usageReceiptDialog').open || receipt.width !== 1200 || receipt.height < 1200) throw new Error('Usage receipt did not render');
      document.getElementById('closeUsageReceipt').click();
      const point = document.querySelector('.usage-chart-point'); point.focus(); point.dispatchEvent(new Event('focus'));
      if (!document.getElementById('usageChartHint').textContent.includes('tokens')) throw new Error('Chart inspection failed');
      const period = document.getElementById('tokenPeriod'); period.value = '90'; period.dispatchEvent(new Event('change'));
      document.getElementById('addTokenPrice').click();
      if (!document.querySelector('#tokenPriceRows input[name="model"]')) throw new Error('Pricing editor missing');
      document.querySelector('#tokenPriceRows button').click();
      location.hash = '#chat'; await frame();
      if (document.getElementById('chatPage').hidden || !document.getElementById('usagePage').hidden) throw new Error('Return from usage failed');
      if (document.querySelectorAll('#conversationTokenUsage .token-stat').length !== 4) throw new Error('Conversation usage missing');
    })()`);
    console.log('Token usage navigation, periods, conversation summary and pricing editor passed');
    if (process.env.CONVOKE_SMOKE_SCREENSHOT) {
      window.setSize(1440, 1040);
      await window.webContents.executeJavaScript(`(async () => {
        location.hash = '#usage';
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        document.querySelector('[data-period="30"]').click();
        document.getElementById('tokenPricingDetails').open = false;
        document.getElementById('usagePage').scrollTop = 0;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })()`);
      await writeFile(process.env.CONVOKE_SMOKE_SCREENSHOT, (await window.webContents.capturePage()).toPNG());
      await window.webContents.executeJavaScript(`location.hash = '#chat'`);
    }


    window.setSize(900, 640);
    await window.webContents.executeJavaScript(`(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await frame();
      const button = document.getElementById('toggleInfo');
      if (button.getAttribute('aria-expanded') !== 'false') throw new Error('Compact details panel did not default to hidden');
      button.click(); await frame();
      if (getComputedStyle(document.getElementById('inspector')).display === 'none') throw new Error('Compact details panel could not open');
      button.click(); await frame();
      const header = document.querySelector('#chatPage .chat-header').getBoundingClientRect();
      const composer = document.querySelector('.compose-area').getBoundingClientRect();
      if (header.top < 0 || composer.bottom > innerHeight || document.documentElement.scrollWidth > innerWidth) throw new Error('Panel controls broke the compact layout: ' + JSON.stringify({ header: header.toJSON(), composer: composer.toJSON(), viewport: [innerWidth, innerHeight], scrollWidth: document.documentElement.scrollWidth }));
      document.querySelector('[data-mode="ask"]').click();
      document.getElementById('modelPill').click(); await frame();
      const presetPopover = document.getElementById('singleAgentPicker');
      const presetBounds = presetPopover.getBoundingClientRect();
      if (!presetPopover.matches(':popover-open') || presetBounds.left < 0 || presetBounds.right > innerWidth || presetBounds.top < 0 || presetBounds.bottom > innerHeight) throw new Error('Compact model picker outside viewport');
      presetPopover.hidePopover();
    })()`);
    await window.webContents.executeJavaScript(`(async () => {
      const waitFor = async (check, step = '') => {
        const deadline = Date.now() + 5000;
        while (!check()) {
          if (Date.now() > deadline) throw new Error('Conversation action did not complete' + (step ? ': ' + step : ''));
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      };
      // Archive and Delete stay disabled while the previous conversation request finishes, and a pushed
      // state update can redraw the sidebar before that, so wait for the button before each click.
      const clickWhenEnabled = async id => {
        await waitFor(() => !document.getElementById(id).disabled, id + ' stayed disabled');
        document.getElementById(id).click();
      };
      await clickWhenEnabled('archiveRoom');
      await waitFor(() => document.querySelectorAll('#archiveList button').length === 1, 'archived chat not listed');
      document.querySelector('#archiveList button').click();
      if (document.getElementById('archiveRoom').textContent !== 'Restore' || !document.querySelector('.compose-area').hidden) throw new Error('Archive did not open read-only');
      await clickWhenEnabled('archiveRoom');
      await waitFor(() => document.querySelectorAll('#archiveList button').length === 0, 'restored chat still listed');
      // A pushed state update can redraw the sidebar before the restore request returns and re-renders the composer.
      await waitFor(() => !document.querySelector('.compose-area').hidden).catch(() => { throw new Error('Restore did not enable composer'); });
      await clickWhenEnabled('deleteRoom');
      if (!document.getElementById('deleteRoomDialog').open) throw new Error('Delete confirmation missing');
      document.getElementById('cancelDeleteRoom').click();
      if (document.getElementById('roomTitle').textContent !== 'Chat') throw new Error('Cancel deleted conversation');
      await clickWhenEnabled('deleteRoom');
      document.getElementById('deleteRoomForm').requestSubmit();
      await waitFor(() => !document.getElementById('deleteRoomDialog').open);
      // Deleting a conversation returns to the new-chat screen.
      await waitFor(() => !document.getElementById('chatHero').hidden);
      document.querySelector('#roomList button').click();
      await clickWhenEnabled('deleteRoom');
      document.getElementById('deleteRoomForm').requestSubmit();
      await waitFor(() => !document.getElementById('chatHero').hidden && !document.querySelector('#roomList button'));
      document.getElementById('addRoom').click();
      document.getElementById('newRoomName').value = 'Chat';
      document.getElementById('roomForm').requestSubmit();
      await waitFor(() => document.getElementById('roomTitle').textContent === 'Chat');
      if (document.querySelector('.compose-area').hidden) throw new Error('Cannot start chat after deleting all conversations');
    })()`);
    // Exercise actual room navigation and reload, rather than only checking storage contents.
    await window.webContents.executeJavaScript(`(async () => {
      const response = await fetch('/api/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Preset regression' }) });
      if (!response.ok) throw new Error('Could not create preset regression chat');
    })()`);
    await new Promise(resolve => { window.webContents.once('did-finish-load', resolve); window.reload(); });
    const presetNavigation = await window.webContents.executeJavaScript(`(async () => { try {
      const deadline = Date.now() + 8000;
      while (!document.querySelector('#roomList button') || document.getElementById('chatModel').options.length < 3) {
        if (Date.now() > deadline) throw new Error('Preset regression UI did not load');
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      const openRoom = title => [...document.querySelectorAll('#roomList button')].find(button => button.querySelector('.item-name')?.textContent === title).click();
      const choosePreset = index => document.querySelectorAll('#modelSliderStops button')[index].click();
      const assertSelection = (runtime, preset, effort) => {
        const company = { codex: 'openai', claude: 'claude', 'cursor-agent': 'cursor' }[runtime];
        for (const id of ['modelPillIcon', 'modelPresetIcon']) {
          const icon = document.getElementById(id);
          if (icon.hidden || icon.getAttribute('src') !== '/icons/' + company + '.svg') throw new Error('Wrong company icon for ' + runtime);
        }
        if (document.getElementById('chatRuntime').value !== runtime || document.getElementById('modelPresetName').textContent !== preset || document.getElementById('chatEffort').value !== effort) throw new Error('Chat did not restore ' + runtime + ' / ' + preset);
      };
      openRoom('Chat'); choosePreset(0);
      const model = document.getElementById('chatModel').value;
      assertSelection('codex', 'Light', 'low');
      openRoom('Preset regression'); choosePreset(1);
      assertSelection('claude', 'Standard', 'medium');
      openRoom('Chat'); assertSelection('codex', 'Light', 'low');
      if (document.getElementById('chatModel').value !== model) throw new Error('Chat did not restore preset model');
      const picker = document.getElementById('chatRuntime');
      picker.value = 'claude'; picker.dispatchEvent(new Event('change'));
      openRoom('Preset regression'); assertSelection('claude', 'Standard', 'medium');
      openRoom('Chat'); assertSelection('claude', 'Custom', '');
      choosePreset(0);
      return { model };
    } catch (error) { return { smokeError: error.stack }; } })()`);
    if (presetNavigation.smokeError) throw new Error(presetNavigation.smokeError);
    await new Promise(resolve => { window.webContents.once('did-finish-load', resolve); window.reload(); });
    const presetReload = await window.webContents.executeJavaScript(`(async () => {
      const deadline = Date.now() + 8000;
      while (document.getElementById('chatModel').options.length < 3) {
        if (Date.now() > deadline) return { smokeError: 'Preset reload UI did not load' };
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      // Reload intentionally opens a fresh draft; reopen the saved chat before checking its selections.
      const savedRoom = [...document.querySelectorAll('#roomList button')].find(button => button.querySelector('.item-name')?.textContent === 'Chat');
      if (!savedRoom) return { smokeError: 'Saved chat missing after reload' };
      savedRoom.click();
      return { runtime: document.getElementById('chatRuntime').value, preset: document.getElementById('modelPresetName').textContent, effort: document.getElementById('chatEffort').value, model: document.getElementById('chatModel').value };
    })()`);
    if (presetReload.runtime !== 'codex' || presetReload.preset !== 'Light' || presetReload.effort !== 'low' || presetReload.model !== presetNavigation.model) throw new Error('Preset did not survive reload: ' + JSON.stringify(presetReload));
    console.log('Per-chat preset and custom agent selection survived navigation and reload');
    if (integratedTitleBar) {
      const toggled = await window.webContents.executeJavaScript(`(async () => {
        const button = document.getElementById('windowMaximize');
        const waitFor = async label => {
          const deadline = Date.now() + 3000;
          while (button.getAttribute('aria-label') !== label) {
            if (Date.now() > deadline) return false;
            await new Promise(resolve => setTimeout(resolve, 30));
          }
          return true;
        };
        button.click();
        if (!await waitFor('Restore')) return 'did not maximize';
        button.click();
        if (!await waitFor('Maximize')) return 'did not restore';
        return '';
      })()`);
      if (toggled) throw new Error('Maximize button ' + toggled);
    }
    await verifyBackgroundRuntime(terminalRepo);
    await verifyHeadlessAttach();
    console.log('Desktop smoke test passed:', JSON.stringify(result));
    smokeStage('quitting');
    app.quit();
  }
}

if (!app.requestSingleInstanceLock()) {
  // A smoke run has its own profile, so another instance holding the lock means something is wrong.
  if (smokeTest) fail(new Error('Another Convoke instance holds the single-instance lock'));
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const link = promptLinkArg(argv);
    if (window) { showMain(); deliverPromptLink(link); }
    else { if (link) pendingPromptLink = link; if (baseUrl) void openWindow().catch(fail); }
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    const link = promptLinkArg([url]);
    if (window) { showMain(); deliverPromptLink(link); } else if (link) pendingPromptLink = link;
  });
  pendingPromptLink = promptLinkArg(process.argv);
  if (!smokeTest) {
    try {
      if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient('convoke', process.execPath, [path.resolve(process.argv[1])]);
      else app.setAsDefaultProtocolClient('convoke');
    } catch (error) { console.error('Could not register convoke:// links:', error.message); }
  }
  smokeStage('waiting for Electron to be ready');
  app.whenReady().then(async () => {
    smokeStage('Electron ready; writing the test workspace');
    app.setAppUserModelId('com.convoke.workspace');
    const dataDir = smokeTest ? path.join(app.getPath('temp'), `convoke-smoke-${process.pid}`) : app.getPath('userData');
    await mkdir(dataDir, { recursive: true });
    const dataFile = path.join(dataDir, 'state.json');
    if (!smokeTest) {
      // Copy once; never replace an existing desktop workspace or change the original.
      try {
        await copyFile(path.join(app.getAppPath(), '.local', 'state.json'), dataFile, constants.COPYFILE_EXCL);
      } catch (error) { if (!['ENOENT', 'EEXIST'].includes(error.code)) throw error; }
    }
    if (smokeTest) {
      const fixture = new Store(dataFile);
      fixture.data.conversations = [
        { id: 'smoke-room', type: 'chat', title: 'Smoke room' },
        { id: 'smoke-chat', type: 'chat', title: 'Chat' },
        { id: 'smoke-artifacts', type: 'chat', title: 'Artifacts', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' },
      ];
      fixture.data.messages = [
        { id: 'smoke-artifact-prompt', conversationId: 'smoke-artifacts', senderId: 'you', body: 'Make a page', mode: 'ask', createdAt: '2020-01-01T00:00:00.000Z' },
        { id: 'smoke-artifact-reply', conversationId: 'smoke-artifacts', senderId: 'local:claude', runtimeId: 'claude', replyToId: 'smoke-artifact-prompt', body: 'Here:\n\n[Example](https://example.com/convoke?from=chat#links)\n\n```html\n<title>Smoke page</title><h1>Hello</h1>\n```\n\n```jsx\nimport React, { useState, useEffect } from "react";\nimport { Check } from "lucide-react";\nexport default function Counter() {\n  const [count, setCount] = useState(0);\n  useEffect(() => {\n    if (count < 2) document.querySelector("button").click();\n    else parent.postMessage({ reactCount: count, placeholder: Boolean(document.querySelector("[data-convoke-placeholder]")), text: document.body.textContent }, "*");\n  }, [count]);\n  return <button onClick={() => setCount(c => c + 1)}><Check />Clicked {count}</button>;\n}\n```', createdAt: '2020-01-01T00:00:01.000Z' },
      ];
      for (let day = 0; day < 30; day++) {
        if (![1, 2, 9, 10, 18, 24, 25, 27, 29].includes(day)) continue;
        for (const [runtimeId, model, factor] of [['codex', 'gpt-6.1-sol', 1], ['claude', 'claude-opus-5-5', .7], ['antigravity', 'gemini-3.8-flash', .15]]) {
          const input = Math.round((day % 7 + 1) * 250000 * factor);
          recordTokenUsage(fixture.data, { model, usage: { input_tokens: input, cached_input_tokens: Math.round(input * .85), output_tokens: Math.round(input * .02) } }, { runtimeId, conversationId: day % 2 ? 'smoke-room' : 'smoke-chat', createdAt: new Date(Date.now() - (29 - day) * 86400000).toISOString() });
        }
      }
      // A plugin that exercises the panel bridge: context, storage, the composer, and refused access.
      const smokePlugin = path.join(dataDir, 'plugins', 'smoke-panel');
      await mkdir(smokePlugin, { recursive: true });
      await writeFile(path.join(smokePlugin, 'convoke-plugin.json'), JSON.stringify({ id: 'smoke-panel', name: 'Smoke panel', panels: [{ id: 'main', title: 'Smoke', entry: 'panel.html' }], permissions: ['conversation', 'composer', 'storage'] }));
      await writeFile(path.join(smokePlugin, 'panel.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Smoke</title></head><body><p>Smoke panel</p><script src="panel.js"></script></body></html>');
      await writeFile(path.join(smokePlugin, 'panel.js'), [
        '(async function () {',
        '  try {',
        '    var context = await convoke.getContext();',
        '    await convoke.storage.set("visits", 1);',
        '    var visits = await convoke.storage.get("visits");',
        '    var api = await fetch("/api/state").then(function () { return "reached"; }, function () { return "blocked"; });',
        '    var commands = await convoke.runCommand("echo hi").then(function () { return "ran"; }, function (error) { return /permission/.test(error.message) ? "denied" : error.message; });',
        '    await convoke.insertDraft("smoke plugin " + (context.conversation && context.conversation.title) + " visits=" + visits + " api=" + api + " commands=" + commands + " origin=" + window.origin);',
        '  } catch (error) { convoke.insertDraft("smoke plugin error " + error.message); }',
        '})();',
      ].join('\n'));
      fixture.data.pluginSettings = { 'smoke-panel': { enabled: true, permissions: ['conversation', 'composer', 'storage'], network: [] } };
      fixture.save();
    }
    let accessToken;
    if (!smokeTest) {
      profileDir = dataDir;
      const hostConfig = await readHostConfig(dataDir);
      let runtime = null;
      if (hostConfig.kind === 'remote') {
        try {
          await probeRemoteHost(hostConfig);
          runtime = { url: hostConfig.url, token: hostConfig.token, remote: true };
          runtimeHost = { kind: 'remote', url: hostConfig.url, label: hostConfig.label };
        } catch (error) {
          runtimeHostError = `${hostConfig.label} is unreachable (${error.message}). Convoke is using this computer until it is back.`;
        }
      }
      runtime ||= await attachRuntime(app, dataDir);
      runtimeConnection = runtime;
      accessToken = runtime.token;
      baseUrl = runtime.url;
      runtimeAvatars = await runtimeAvatarClient(runtime);
    } else {
      accessToken = randomBytes(32).toString('hex');
      server = createApp({ desktopAvatars: true, env: { ...process.env, DATA_FILE: dataFile, ...(smokeTest ? { CONVOKE_ANTIGRAVITY_HOME: path.join(dataDir, 'antigravity'), CONVOKE_AVATAR_ART: smokeAvatarArt } : {}) }, accessToken,
      // The renderer is sandboxed and has no file access, so the native folder dialog is opened from here.
      pickFolderImpl: async () => {
        const options = { title: 'Choose a project folder', buttonLabel: 'Use this folder', properties: ['openDirectory'] };
        const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
        return picked.canceled ? null : picked.filePaths[0] || null;
      },
      ...(smokeTest ? {
        // Agent Room wake and join prompts never reach real ChatGPT, Claude or Grok Bot windows here.
        agentRoomDesktopImpl: async (_agent, { probe = false } = {}) => (probe ? 'ready' : 'sent'),
        // Team sharing listens on loopback in the smoke test, so no firewall prompt appears.
        teamInterfacesImpl: () => [{ address: '127.0.0.1', netmask: '255.255.255.255' }],
        ghImpl: async (_cwd, args) => {
          const repo = 'https://github.com/example/smoke';
          if (args[0] === 'repo') return JSON.stringify({ defaultBranchRef: { name: 'main' }, url: repo });
          if (args[0] === 'api') return JSON.stringify([{ path: 'app.js', line: 29, body: 'Use a stable key', user: { login: 'reviewer' } }]);
          if (args[0] === 'run') return 'Smoke test failed';
          if (args[1] === 'list') return '[]';
          if (args[1] === 'create') return repo + '/pull/27';
          if (args[1] === 'view') return JSON.stringify({ title: 'Smoke candidate', state: 'OPEN', reviewDecision: 'CHANGES_REQUESTED',
            headRefOid: 'a'.repeat(40), statusCheckRollup: [{ name: 'Run tests', conclusion: 'FAILURE', detailsUrl: repo + '/actions/runs/123/job/456' }] });
          throw new Error('Unexpected smoke GitHub CLI command');
        },
        readClaudePlanUsageImpl: async () => ({ runtimeId: 'claude', status: 'available', windows: [{ id: 'five_hour', label: '5-hour', bucket: 'Claude', usedPercent: 25, resetsAt: new Date(Date.now() + 3600000).toISOString() }], updatedAt: new Date().toISOString(), source: 'Claude account usage' }),
        readCursorPlanUsageImpl: async () => ({ runtimeId: 'cursor-agent', status: 'available', windows: [{ id: 'total', label: 'Monthly included', bucket: 'Cursor', usedPercent: 12, resetsAt: new Date(Date.now() + 86400000).toISOString() }], updatedAt: new Date().toISOString(), source: 'Cursor account usage' }),
        readPlanUsageImpl: async () => ({ runtimeId: 'codex', plan: 'plus', status: 'available', windows: [{ id: 'primary', label: '5-hour', bucket: 'Codex', usedPercent: 39, resetsAt: new Date(Date.now() + 3600000).toISOString() }, { id: 'secondary', label: 'Weekly', bucket: 'Codex', usedPercent: 6, resetsAt: new Date(Date.now() + 86400000).toISOString() }], updatedAt: new Date().toISOString(), source: 'Codex account rate limits' }),
        discoverChatModelsImpl: async () => ({ codex: [{ id: 'test-codex-choice', label: 'Test Codex model' }], claude: [{ id: 'sonnet', label: 'Sonnet' }], 'cursor-agent': [{ id: 'test-cursor-choice', label: 'Test Cursor model' }] }),
        detectRuntimesImpl: async () => ({ platform: process.platform, scannedAt: new Date().toISOString(), runtimes: RUNTIMES.map(runtime => ({ ...runtime, enabled: ['codex', 'claude', 'cursor-agent'].includes(runtime.id), installed: ['codex', 'claude', 'cursor-agent'].includes(runtime.id), selected: ['codex', 'claude', 'cursor-agent'].includes(runtime.id), executablePath: ['codex', 'claude', 'cursor-agent'].includes(runtime.id) ? process.execPath : null, configuredPath: '' })) }),
        runLocalAgentImpl: async ({ runtime, messages, history, onMetadata, onActivity, onApproval }) => {
          // In a discussion the stub agents stay silent unless they are mentioned.
          if (messages[0].content.includes('group chat')) {
            await new Promise(resolve => setTimeout(resolve, 700));
            return { content: messages[1].content.includes('must reply') ? `Desktop discussion reply from ${runtime.id}` : '[pass]', runtimeId: runtime.id, runtimeName: runtime.name };
          }
          const model = runtime.model ? runtime.id === 'codex' ? null : runtime.model : `test-model-${runtime.id}`;
          if (model) onMetadata?.({ model });
          if (history?.at(-1)?.body === 'Desktop streaming smoke request') {
            const step = { kind: 'step', action: 'command', label: 'Command', status: 'done', output: 'Output from the test command' };
            const firstUpdate = 'First live update\n\n' + 'A paragraph for the scrolling test.\n\n'.repeat(8);
            onActivity?.({ entries: [step, { kind: 'text', text: firstUpdate }], changedFiles: [] });
            await new Promise(resolve => setTimeout(resolve, 750));
            onActivity?.({ entries: [step, { kind: 'text', text: firstUpdate + 'Second live update' }], changedFiles: [] });
            const decision = await onApproval({ kind: 'tool', title: 'Run command', detail: 'echo smoke test', options: [{ optionId: 'deny', kind: 'reject_once' }] });
            if (decision !== 'deny') throw new Error('Streaming smoke test did not deny the command');
          }
          await new Promise(resolve => setTimeout(resolve, { codex: 1400, claude: 2400, 'cursor-agent': 3300 }[runtime.id]));
          return { content: `Desktop test reply from ${runtime.id}`, runtimeId: runtime.id, runtimeName: runtime.name, model, rateLimitEvents: runtime.id === 'claude' ? [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.25, resetsAt: Math.floor(Date.now() / 1000) + 3600 } }] : [] };
        },
      } : {}),
    });
    smokeStage('starting the workspace server');
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    smokeStage(`workspace server listening at ${baseUrl}`);
    }
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${baseUrl}/*`] }, (details, callback) => {
      if (URL.parse(details.url)?.origin !== baseUrl) return callback({ requestHeaders: details.requestHeaders });
      callback({ requestHeaders: { ...details.requestHeaders, 'X-Convoke-Token': accessToken } });
    });
    // Roles stay registered so copy, paste, undo, and zoom still have shortcuts.
    // The bar itself is hidden on Windows and Linux; macOS only keeps the app menu beside Edit and View.
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    ]));
    desktopAvatars = createDesktopAvatars({ server: runtimeAvatars || server, baseUrl, openMain: showMain, show: !smokeTest });
    await openWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) openWindow().catch(fail); });
  }).catch(fail);
}

function fail(error) {
  console.error(error);
  if (!smokeTest) dialog.showErrorBox('Convoke could not start', error.message);
  process.exitCode = 1;
  app.exit(1);
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  runtimeAvatars?.dispose();
  if (!server || closing) return;
  event.preventDefault();
  closing = true;
  server.cancelRuns();
  server.close(() => app.quit());
  server.closeAllConnections();
});
