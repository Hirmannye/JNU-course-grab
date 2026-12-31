const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jnuDesktop', {
  isDesktop: true,
  openTextFile: (options) => ipcRenderer.invoke('jnu:open-text-file', options || {}),
  saveTextFile: (options) => ipcRenderer.invoke('jnu:save-text-file', options || {}),
  getPaths: () => ipcRenderer.invoke('jnu:get-paths'),
  // 外壳配色同时染系统标题栏（自绘标题栏 + 原生窗口按钮覆盖）。
  setShellColor: (color) => ipcRenderer.send('jnu:shell-color', color),
});
