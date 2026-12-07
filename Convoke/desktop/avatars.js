import { BrowserWindow, ipcMain, Menu, screen } from 'electron';
import { fileURLToPath } from 'node:url';
import { PET_SIZES, petHomePosition, petWindowSize, placePetWindow } from '../src/pet.js';

import { createPetInteractions } from '../src/pet-interactions.js';

// Desktop avatars: a small transparent always-on-top window per enabled chat agent.
// `server.avatars` holds their settings; the server emits 'avatars-changed' when settings or agents change.
export function createDesktopAvatars({ server, baseUrl, openMain, show = true }) {
  // agent id -> { window, name }
  const avatars = new Map();
  let drag = null;
  const director = createPetInteractions();
  const cast = () => Object.fromEntries([...avatars].filter(([, item]) => !item.window.isDestroyed()).map(([id, item]) => {
    const rect = item.window.getBounds();
    return [id, { ...rect, name: item.name, display: screen.getDisplayMatching(rect).id }];
  }));
  function deliver(cues) {
    for (const cue of cues) {
      const window = avatars.get(cue.id)?.window;
      if (window && !window.isDestroyed()) window.webContents.send('avatar:scene', cue);
    }
  }
  function gesture(kind, id) {
    if (settings().interactions) deliver(director.gesture(kind, id, server.avatars.activity(), cast(), Date.now()));
  }
  const sceneTimer = setInterval(() => {
    deliver(director.update(server.avatars.activity(), cast(), Date.now(), settings().interactions));
  }, 500);
  sceneTimer.unref();
  server.once('close', () => clearInterval(sceneTimer));
  let syncing = Promise.resolve();
  // Linux cannot forward mouse moves through an ignored window, so avatars there stay fully clickable.
  const clickThrough = process.platform !== 'linux';
  const workAreas = () => {
    const primary = screen.getPrimaryDisplay();
    return [primary, ...screen.getAllDisplays().filter(display => display.id !== primary.id)].map(display => display.workArea);
  };
  const find = event => [...avatars.entries()].find(([, avatar]) => !avatar.window.isDestroyed() && avatar.window.webContents === event.sender);
  const settings = () => server.avatars.settings();

  // Where an avatar stands: where it was dragged to, or its place in the row.
  function bounds(id, index) {
    const { size, positions } = settings();
    const window = petWindowSize(size);
    const areas = workAreas();
    return { ...placePetWindow(window, positions[id] || petHomePosition(index, size, areas[0]), areas), ...window };
  }
  function moveTo(window, x, y) {
    const size = petWindowSize(settings().size);
    // Setting the size with the position keeps Windows from resizing a transparent window on scaled displays.
    window.setBounds({ ...placePetWindow(size, { x, y }, workAreas()), ...size });
  }
  function open(id, name, art, index) {
    const window = new BrowserWindow({
      ...bounds(id, index), title: `${name} avatar`, show: false,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true,
      webPreferences: {
        preload: fileURLToPath(new URL('./avatar-preload.cjs', import.meta.url)),
        nodeIntegration: false, contextIsolation: true, sandbox: true,
      },
    });
    window.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    else window.setMenuBarVisibility(false);
    if (clickThrough) window.setIgnoreMouseEvents(true, { forward: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.once('ready-to-show', () => { if (show && !window.isDestroyed()) window.showInactive(); });
    window.on('closed', () => { if (avatars.get(id)?.window === window) avatars.delete(id); });
    avatars.set(id, { window, name, art });
    window.loadURL(`${baseUrl}/pet?agent=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}&art=${art === 'character' ? 'character' : 'builtin'}`).catch(() => {});
  }
  function close(id) {
    const avatar = avatars.get(id);
    avatars.delete(id);
    if (avatar && !avatar.window.isDestroyed()) avatar.window.destroy();
  }
  function closeAll() { for (const id of [...avatars.keys()]) close(id); }

  // Opens, closes and places windows to match the settings and the enabled agents.
  async function apply() {
    const current = settings();
    if (!current.interactions) for (const { window } of avatars.values()) {
      if (!window.isDestroyed()) window.webContents.send('avatar:scene', null);
    }
    const agents = current.enabled ? await server.avatars.agents() : [];
    // A window whose artwork changed (a runtime restarted with other art) opens again with the new art.
    for (const id of [...avatars.keys()]) if (!agents.some(agent => agent.id === id && agent.art === avatars.get(id).art)) close(id);
    agents.forEach((agent, index) => {
      const avatar = avatars.get(agent.id);
      if (!avatar) return open(agent.id, agent.name, agent.art, index);
      const next = bounds(agent.id, index);
      const now = avatar.window.getBounds();
      if (current.positions[agent.id] && now.height !== next.height) {
        // A size change keeps a dragged character's feet where they were.
        moveTo(avatar.window, now.x + Math.round((now.width - next.width) / 2), now.y + now.height - next.height);
        const [x, y] = avatar.window.getPosition();
        server.avatars.setPosition(agent.id, { x, y });
      } else avatar.window.setBounds(next);
    });
  }
  // Changes arrive one after another; each waits for the one before it.
  function sync() {
    syncing = syncing.then(apply).catch(error => console.error('Could not update desktop avatars:', error));
    return syncing;
  }
  server.on('avatars-changed', sync);
  screen.on('display-removed', sync);
  screen.on('display-metrics-changed', sync);

  ipcMain.on('avatar:interactive', (event, interactive) => {
    const found = find(event);
    if (found && clickThrough) found[1].window.setIgnoreMouseEvents(!interactive, { forward: true });
  });
  // Dragging follows the real cursor, so the page never supplies coordinates.
  ipcMain.on('avatar:drag-start', event => {
    const found = find(event);
    if (!found) return;
    const cursor = screen.getCursorScreenPoint();
    const [x, y] = found[1].window.getPosition();
    drag = { id: found[0], dx: cursor.x - x, dy: cursor.y - y };
  });
  ipcMain.on('avatar:drag', event => {
    const found = find(event);
    if (!found || drag?.id !== found[0]) return;
    const cursor = screen.getCursorScreenPoint();
    moveTo(found[1].window, cursor.x - drag.dx, cursor.y - drag.dy);
  });
  ipcMain.on('avatar:drag-end', event => {
    const found = find(event);
    if (!found || drag?.id !== found[0]) return;
    drag = null;
    const [x, y] = found[1].window.getPosition();
    server.avatars.setPosition(found[0], { x, y });
    gesture('greeting', found[0]);
  });
  ipcMain.on('avatar:petted', event => {
    const found = find(event);
    if (found) gesture('petted', found[0]);
  });
  ipcMain.on('avatar:open', (event, conversationId) => {
    if (find(event)) openMain(typeof conversationId === 'string' && /^[\w-]{1,100}$/.test(conversationId) ? conversationId : null);
  });
  ipcMain.on('avatar:menu', event => {
    const found = find(event);
    if (!found) return;
    const current = settings();
    Menu.buildFromTemplate([
      { label: 'Open Convoke', click: () => openMain(null) },
      { type: 'separator' },
      { label: 'Size', submenu: Object.keys(PET_SIZES).map(size => ({
        label: size[0].toUpperCase() + size.slice(1), type: 'radio', checked: current.size === size,
        click: () => server.avatars.update({ size }),
      })) },
      { label: 'Avatar interactions', type: 'checkbox', checked: current.interactions, click: () => server.avatars.update({ interactions: !current.interactions }) },
      { label: 'Agent-chosen expressions', type: 'checkbox', checked: current.expressions, click: () => server.avatars.update({ expressions: !current.expressions }) },
      { label: 'Line up avatars', click: () => server.avatars.update({ lineUp: true }) },
      { type: 'separator' },
      { label: 'Hide avatars', click: () => server.avatars.update({ enabled: false }) },
    ]).popup({ window: found[1].window });
  });

  return {
    sync,
    closeAll,
    // Where every avatar currently stands, for behaviour that involves more than one of them.
    positions: () => Object.fromEntries([...avatars].filter(([, avatar]) => !avatar.window.isDestroyed()).map(([id, avatar]) => [id, avatar.window.getBounds()])),
    windows: () => new Map([...avatars].map(([id, avatar]) => [id, avatar.window])),
  };
}
