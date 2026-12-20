import { app, ipcMain, net, type Session, type IpcMainInvokeEvent } from 'electron';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { getDomain } from 'tldts';
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { store } from './store';

const CACHE_FILE = () => path.join(app.getPath('userData'), 'adblock-engine.bin');
const MAX_AGE = 7 * 24 * 3600 * 1000;

function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function isWhitelisted(host: string): boolean {
  if (!host) return false;
  return store.get().adblock.whitelist.some((h) => host === h || host.endsWith('.' + h));
}

function isThirdParty(requestUrl: string, topUrl: string | undefined): boolean {
  if (!topUrl) return false;
  const a = getDomain(requestUrl);
  const b = getDomain(topUrl);
  return !!a && !!b && a !== b;
}

/** Bloqueur (moteur Ghostery, listes EasyList/EasyPrivacy) + filtres de confidentialité. */
class NetworkFilter extends EventEmitter {
  blocker: ElectronBlocker | null = null;
  loading = false;
  private preloadPath = require.resolve('@ghostery/adblocker-electron-preload');

  /** Charge le moteur depuis le cache, ou télécharge les listes si absent/périmé. */
  async loadEngine(force = false) {
    if (this.loading) return;
    this.loading = true;
    this.emit('changed');
    const file = CACHE_FILE();
    try {
      const fresh = !force && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < MAX_AGE;
      if (fresh) {
        this.blocker = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(file)));
      } else {
        // Téléchargement via la session par défaut (suit le proxy actif).
        const fetchFn = ((url: string) => net.fetch(url)) as unknown as typeof fetch;
        const engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetchFn);
        fs.writeFileSync(file, engine.serialize());
        this.blocker = engine;
        store.update((s) => (s.adblock.lastUpdate = Date.now()));
      }
    } catch (e) {
      console.error('[adblock] chargement des listes impossible :', e);
      if (!this.blocker && fs.existsSync(file)) {
        try {
          this.blocker = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(file)));
        } catch {
          /* cache corrompu */
        }
      }
    } finally {
      this.loading = false;
      this.emit('changed');
    }
  }

  /** Enregistre les gestionnaires IPC du filtrage cosmétique (une seule fois). */
  initIpc() {
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event: IpcMainInvokeEvent, url: string, msg?: unknown) => {
      if (!this.blocker || !store.get().adblock.enabled) return;
      if (isWhitelisted(hostOf(event.sender.getURL()))) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (this.blocker as any).onInjectCosmeticFilters(event, url, msg);
    });
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', () => this.blocker?.config.enableMutationObserver ?? false);
  }

  /** Branche le filtrage sur une session de navigation. */
  attach(ses: Session) {
    ses.registerPreloadScript({ type: 'frame', filePath: this.preloadPath });

    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const s = store.get();
      if (!this.blocker || !s.adblock.enabled || details.resourceType === 'mainFrame' || !/^(https?|wss?):/.test(details.url)) {
        return callback({});
      }
      const top = details.webContents?.getURL();
      if (isWhitelisted(hostOf(top))) return callback({});
      this.blocker.onBeforeRequest(details, (resp) => {
        if (resp.cancel || resp.redirectURL) this.emit('blocked', details.webContentsId);
        callback(resp);
      });
    });

    ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
      const s = store.get();
      const headers = details.requestHeaders;
      if (s.doNotTrack) {
        headers['DNT'] = '1';
        headers['Sec-GPC'] = '1';
      }
      if (s.blockThirdPartyCookies && details.resourceType !== 'mainFrame' && isThirdParty(details.url, details.webContents?.getURL())) {
        delete headers['Cookie'];
      }
      callback({ requestHeaders: headers });
    });

    ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
      const s = store.get();
      let headers = details.responseHeaders;
      let modified = false;
      if (headers && s.blockThirdPartyCookies && details.resourceType !== 'mainFrame' && isThirdParty(details.url, details.webContents?.getURL())) {
        headers = { ...headers };
        for (const k of Object.keys(headers)) if (k.toLowerCase() === 'set-cookie') (delete headers[k], (modified = true));
      }
      const top = details.webContents?.getURL() ?? details.url;
      if (this.blocker && s.adblock.enabled && !isWhitelisted(hostOf(top))) {
        this.blocker.onHeadersReceived({ ...details, responseHeaders: headers }, (resp) => {
          if (resp.responseHeaders) callback(resp);
          else callback(modified ? { responseHeaders: headers } : {});
        });
        return;
      }
      callback(modified ? { responseHeaders: headers } : {});
    });
  }

  isSiteDisabled(url: string): boolean {
    return isWhitelisted(hostOf(url));
  }

  toggleSite(url: string) {
    const host = hostOf(url).replace(/^www\./, '');
    if (!host) return;
    store.update((s) => {
      const wl = s.adblock.whitelist;
      const existing = wl.find((h) => host === h || host.endsWith('.' + h));
      s.adblock.whitelist = existing ? wl.filter((h) => h !== existing) : [...wl, host];
    });
  }
}

export const networkFilter = new NetworkFilter();
