// Isolated Per-Teammate Electron Browser Sessions & WebView Guard (Milestone 2.1).
// Generalizes desktop/project-preview.js so each Teammate gets its own isolated
// Electron partition (`persist:teammate-<id>`), strict domain allowlist enforcement,
// zero popups/downloads, and no shared cookies or localStorage across teammates.

import { ipcMain, session } from 'electron';
import { isDomainAllowed, parseTeammatePartition, teammateBrowserPartition } from '../src/teammate-browser.js';

const configuredPartitions = new Set();
const policyByTeammate = new Map(); // teammateId -> { allowedDomains: string[] }

function configureTeammateSession(partition, teammateId, appOrigin) {
  if (configuredPartitions.has(partition)) return;
  configuredPartitions.add(partition);
  const ses = session.fromPartition(partition);
  // Enforce domain allowlist on EVERY request in this isolated session (including subframes & SWs).
  ses.webRequest.onBeforeRequest(({ url }, done) => {
    const policy = policyByTeammate.get(teammateId);
    const allowed = isDomainAllowed(url, policy?.allowedDomains || [], { appOrigin });
    done({ cancel: !allowed });
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  ses.on('will-download', event => event.preventDefault());
}

export function setTeammateBrowserPolicy(teammateId, { allowedDomains = [] } = {}) {
  policyByTeammate.set(teammateId, {
    allowedDomains: Array.isArray(allowedDomains) ? [...allowedDomains] : [],
  });
}

export function getTeammateBrowserPolicy(teammateId) {
  return policyByTeammate.get(teammateId) || { allowedDomains: [] };
}

export function installTeammateBrowser(contents, appUrl) {
  const appOrigin = URL.parse(appUrl)?.origin || null;

  contents.on('will-attach-webview', (event, preferences, params) => {
    const teammateId = parseTeammatePartition(params.partition);
    if (!teammateId) return; // Not a teammate browser webview; let project-preview handle its own partitions.

    const policy = getTeammateBrowserPolicy(teammateId);
    if (!isDomainAllowed(params.src, policy.allowedDomains, { appOrigin })) {
      event.preventDefault();
      return;
    }

    configureTeammateSession(params.partition, teammateId, appOrigin);
    delete preferences.preload;
    delete preferences.preloadURL;
    Object.assign(preferences, {
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      disableDialogs: true,
    });
    params.allowpopups = false;
  });

  contents.on('did-attach-webview', (_event, guest) => {
    const partition = guest.session?.storagePath ? null : null; // partition checked via guest URL/session
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    guest.on('will-navigate', (event, url) => {
      // Find teammate owning this guest session if registered.
      for (const [teammateId, policy] of policyByTeammate) {
        if (session.fromPartition(teammateBrowserPartition(teammateId)) === guest.session) {
          if (!isDomainAllowed(url, policy.allowedDomains, { appOrigin })) {
            event.preventDefault();
          }
          break;
        }
      }
    });
    void partition;
  });
}

let ipcRegistered = false;
// allowSender decides whether an IPC call comes from the app's own page in its main window.
export function registerTeammateBrowserIpc(appUrl, { allowSender = () => false } = {}) {
  if (ipcRegistered) return;
  ipcRegistered = true;
  const appOrigin = URL.parse(appUrl)?.origin || null;

  ipcMain.handle('teammate-browser:configure', (event, { teammateId, allowedDomains } = {}) => {
    if (!allowSender(event) || typeof teammateId !== 'string') return { ok: false };
    const partition = teammateBrowserPartition(teammateId);
    setTeammateBrowserPolicy(teammateId, { allowedDomains });
    configureTeammateSession(partition, teammateId, appOrigin);
    return { ok: true, partition, allowedDomains: getTeammateBrowserPolicy(teammateId).allowedDomains };
  });

  ipcMain.handle('teammate-browser:clear', async (event, { teammateId } = {}) => {
    if (!allowSender(event) || typeof teammateId !== 'string') return { ok: false };
    const partition = teammateBrowserPartition(teammateId);
    const ses = session.fromPartition(partition);
    await ses.clearStorageData();
    return { ok: true };
  });
}
