import { session } from 'electron';
import { projectPreviewPartition, projectPreviewUrl } from '../public/project-preview-url.js';
import { parseTeammatePartition } from '../src/teammate-browser.js';

const configured = new WeakSet();

function configurePreviewSession(previewSession, url) {
  if (configured.has(previewSession)) return;
  configured.add(previewSession);
  const websocketOrigin = url.origin.replace(/^http/, 'ws');
  // Scope requests for the entire guest session, including requests from service workers.
  previewSession.webRequest.onBeforeRequest(({ url: request }, done) => {
    const origin = URL.parse(request)?.origin;
    done({ cancel: origin !== url.origin && origin !== websocketOrigin });
  });
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  previewSession.on('will-download', event => event.preventDefault());
}

// Only a live preview guest attached to the given window may be captured for it.
export function isProjectPreviewGuest(guest, host) {
  return Boolean(guest && !guest.isDestroyed() && configured.has(guest.session) && guest.hostWebContents === host);
}

export function installProjectPreview(contents, appUrl) {
  contents.on('will-attach-webview', (event, preferences, params) => {
    // Teammate browser webviews are validated and isolated by desktop/teammate-browser.js.
    if (parseTeammatePartition(params.partition)) return;
    const url = projectPreviewUrl(params.src, appUrl);
    if (!url || params.partition !== projectPreviewPartition(url)) {
      event.preventDefault();
      return;
    }
    configurePreviewSession(session.fromPartition(params.partition), url);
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
    if (!configured.has(guest.session)) return;
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    // The request policy also covers redirects. This guard handles non-network navigations.
    guest.on('will-frame-navigate', event => {
      if (event.isMainFrame && URL.parse(event.url)?.origin !== URL.parse(guest.getURL())?.origin) event.preventDefault();
    });
  });
}
