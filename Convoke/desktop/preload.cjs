const { contextBridge, ipcRenderer } = require('electron');

// A remote `convoke serve` host supplies this page. Features that work on this computer's screen,
// windows and local web pages are left out for it; the main process refuses them as well.
const remoteRuntime = process.argv.includes('--convoke-remote-runtime');

// An avatar on the desktop can ask the main window to show the conversation its agent is working in.
contextBridge.exposeInMainWorld('convokeNavigation', {
  onOpenConversation(listener) {
    const handler = (_event, conversationId) => listener(conversationId);
    ipcRenderer.on('desktop:open-conversation', handler);
    return () => ipcRenderer.removeListener('desktop:open-conversation', handler);
  },
  // convoke://prompt links: a pending one from launch, then any that arrive later.
  takePromptLink() { return ipcRenderer.invoke('desktop:take-prompt-link'); },
  onPromptLink(listener) {
    const handler = (_event, link) => listener(link);
    ipcRenderer.on('desktop:prompt-link', handler);
    return () => ipcRenderer.removeListener('desktop:prompt-link', handler);
  },
});

if (!remoteRuntime) {
  contextBridge.exposeInMainWorld('convokePreview', {
    capture(webContentsId, rect) { return ipcRenderer.invoke('desktop:preview-capture', webContentsId, rect); },
  });

  contextBridge.exposeInMainWorld('convokeCapture', {
    sources() { return ipcRenderer.invoke('desktop:capture-sources'); },
    capture(id) { return ipcRenderer.invoke('desktop:capture-source', id); },
  });
}

contextBridge.exposeInMainWorld('convokeNotifications', {
  supported: true,
  notify(payload) { return ipcRenderer.invoke('desktop:notify', payload); },
});

contextBridge.exposeInMainWorld('convokeFiles', {
  pickFolder() { return ipcRenderer.invoke('desktop:pick-folder'); },
});

contextBridge.exposeInMainWorld('convokeRoom', {
  prefillGrok(agentId) { return ipcRenderer.invoke('desktop:prefill-grok', agentId); },
});

contextBridge.exposeInMainWorld('convokeRuntimeHost', {
  get() { return ipcRenderer.invoke('desktop:runtime-host'); },
  attach(config) { return ipcRenderer.invoke('desktop:set-runtime-host', config); },
  useLocal() { return ipcRenderer.invoke('desktop:set-runtime-host', null); },
});

contextBridge.exposeInMainWorld('convokeBackground', {
  stop() { return ipcRenderer.invoke('desktop:stop-runtime'); },
});

if (!remoteRuntime) {
  contextBridge.exposeInMainWorld('convokeTeammateBrowser', {
    configure(teammateId, allowedDomains) {
      return ipcRenderer.invoke('teammate-browser:configure', { teammateId, allowedDomains });
    },
    clear(teammateId) {
      return ipcRenderer.invoke('teammate-browser:clear', { teammateId });
    },
  });
}

if (process.platform === 'win32') {
  contextBridge.exposeInMainWorld('convokeDesktop', {
    minimize() { ipcRenderer.send('desktop:minimize'); },
    toggleMaximize() { ipcRenderer.send('desktop:toggle-maximize'); },
    close() { ipcRenderer.send('desktop:close'); },
    isMaximized() { return ipcRenderer.invoke('desktop:is-maximized'); },
    onMaximized(listener) {
      const handler = (_event, maximized) => listener(maximized);
      ipcRenderer.on('desktop:maximized', handler);
      return () => ipcRenderer.removeListener('desktop:maximized', handler);
    },
  });
}
