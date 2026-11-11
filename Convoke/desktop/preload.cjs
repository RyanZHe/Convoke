const { contextBridge, ipcRenderer } = require('electron');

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
