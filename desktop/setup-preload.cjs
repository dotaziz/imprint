const { contextBridge, ipcRenderer } = require('electron');

// The setup page's only powers: look again for the assistants, copy a command, open a guide, carry on.
contextBridge.exposeInMainWorld('imprintSetup', {
  platform: process.platform,
  check: () => ipcRenderer.invoke('setup:check'),
  copy: text => ipcRenderer.invoke('setup:copy', String(text)),
  openGuide: id => ipcRenderer.invoke('setup:guide', String(id)),
  proceed: () => ipcRenderer.invoke('setup:proceed'),
});
