// Gives the page the same tiny bridge the Windows host provides: postMessage('exit') ends the saver.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lightsOutHost', {
  postMessage: (msg) => ipcRenderer.send('host-message', String(msg))
});
