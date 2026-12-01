const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pcResourceWatch', {
  getInitialData: () => ipcRenderer.invoke('monitor:get-initial'),
  setStartupEnabled: (enabled) => ipcRenderer.invoke('monitor:set-startup', enabled),
  scanTempFiles: () => ipcRenderer.invoke('cleanup:scan'),
  cleanTempFiles: () => ipcRenderer.invoke('cleanup:run'),
  openStartupSettings: () => ipcRenderer.invoke('startup:open-settings'),
  onUpdate: (callback) => {
    ipcRenderer.on('monitor:update', (_event, snapshot) => callback(snapshot));
  }
});
