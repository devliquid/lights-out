// Gives the page the same tiny bridge the Windows host provides (postMessage('exit') ends the saver),
// plus the settings that belong to the computer rather than to the page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lightsOutHost', {
  postMessage: msg => ipcRenderer.send('host-message', String(msg)),
  settings: () => ipcRenderer.sendSync('get-settings'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  update: () => ipcRenderer.invoke('update'),
  set: (key, value) => ipcRenderer.send('set-setting', String(key), Number(value))
});
