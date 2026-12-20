import { contextBridge, ipcRenderer } from 'electron';

// API de la barre du navigateur (onglets, barre d'outils, panneaux).
contextBridge.exposeInMainWorld('raven', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('raven:call', method, args),
  on: (cb: (event: string, payload: unknown) => void) => {
    const listener = (_e: unknown, event: string, payload: unknown) => cb(event, payload);
    ipcRenderer.on('raven:event', listener);
    return () => ipcRenderer.off('raven:event', listener);
  },
});
