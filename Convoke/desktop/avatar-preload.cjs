const { contextBridge, ipcRenderer } = require('electron');

// Each avatar window may only move itself, ask for its menu, and bring the main window forward.
contextBridge.exposeInMainWorld('convokeAvatar', {
  setInteractive(interactive) { ipcRenderer.send('avatar:interactive', Boolean(interactive)); },
  dragStart() { ipcRenderer.send('avatar:drag-start'); },
  drag() { ipcRenderer.send('avatar:drag'); },
  dragEnd() { ipcRenderer.send('avatar:drag-end'); },
  menu() { ipcRenderer.send('avatar:menu'); },
  open(conversationId) { ipcRenderer.send('avatar:open', conversationId); },
});
