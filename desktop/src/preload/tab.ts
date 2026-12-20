import { contextBridge, ipcRenderer } from 'electron';

// Chargé dans tous les onglets, mais l'API n'est exposée qu'aux pages internes raven://.
// Le processus principal revérifie l'origine de chaque appel.
if (location.protocol === 'raven:' && window.top === window) {
  contextBridge.exposeInMainWorld('raven', {
    call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('raven:call', method, args),
    on: (cb: (event: string, payload: unknown) => void) => {
      const listener = (_e: unknown, event: string, payload: unknown) => cb(event, payload);
      ipcRenderer.on('raven:event', listener);
      return () => ipcRenderer.off('raven:event', listener);
    },
  });
}
