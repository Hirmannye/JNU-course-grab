const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jnuDesktop', {
  isDesktop: true,
  openTextFile: (options) => ipcRenderer.invoke('jnu:open-text-file', options || {}),
  saveTextFile: (options) => ipcRenderer.invoke('jnu:save-text-file', options || {}),
  getPaths: () => ipcRenderer.invoke('jnu:get-paths'),
});
