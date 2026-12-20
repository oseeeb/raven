import { app, nativeTheme, Notification, protocol, BrowserWindow } from 'electron';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { store } from './store';
import { openDb, closeDb } from './db';
import { proxyManager } from './proxy';
import { networkFilter } from './network';
import { downloads } from './downloads';
import { setupDefaultSession, setPermissionPrompter } from './sessions';
import { registerApi, broadcast } from './api';
import { BrowserWindowCtl, broadcastAll, findTab, openUrlExternal, windows, ICON_PATH, t } from './windows';

app.setName('Raven');
// Tests automatisés : dossier de profil isolé et accès aux modules internes.
if (process.env.RAVEN_TEST) {
  if (process.env.RAVEN_USER_DATA) app.setPath('userData', process.env.RAVEN_USER_DATA);
  if (process.env.RAVEN_IGNORE_CERTS) app.commandLine.appendSwitch('ignore-certificate-errors');
}
if (process.platform === 'win32') app.setAppUserModelId('com.raven.browser');

protocol.registerSchemesAsPrivileged([
  { scheme: 'raven', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** Extrait les URL ou fichiers passés en ligne de commande (liens ouverts depuis Windows). */
function urlsFromArgv(argv: string[]): string[] {
  const args = argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && a !== '.');
  const out: string[] = [];
  for (const a of args) {
    if (/^(https?|raven|ftp):/i.test(a)) out.push(a);
    else if (/\.(html?|xhtml|pdf|svg|txt)$/i.test(a) && fs.existsSync(a)) out.push(pathToFileURL(a).toString());
  }
  return out;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const urls = urlsFromArgv(argv);
    if (urls.length) urls.forEach((u) => openUrlExternal(u));
    else {
      const w = [...windows].find((x) => !x.isPrivate);
      if (w) {
        if (w.win.isMinimized()) w.win.restore();
        w.win.focus();
      } else new BrowserWindowCtl();
    }
  });

  app.whenReady().then(() => {
    store.load();
    openDb();
    nativeTheme.themeSource = store.get().theme;
    setupDefaultSession();
    proxyManager.init();
    networkFilter.initIpc();
    registerApi();
    setPermissionPrompter((wc, permission, origin) => {
      const tab = findTab(wc);
      if (!tab) return Promise.resolve({ allow: false, remember: false });
      return tab.win.askPermission(tab, permission, origin);
    });

    store.on('changed', () => {
      nativeTheme.themeSource = store.get().theme;
      broadcast('settings', store.view());
      broadcastAll();
    });
    proxyManager.on('changed', () => {
      broadcast('proxy');
      broadcastAll();
    });
    networkFilter.on('changed', () => broadcastAll());
    networkFilter.on('blocked', (wcId: number) => {
      store.update((s) => s.stats.blockedTotal++, false);
      for (const w of windows) {
        const tab = w.tabs.find((x) => x.id === wcId);
        if (tab) {
          tab.blocked++;
          w.scheduleState();
        }
      }
    });
    downloads.on('changed', () => {
      broadcast('downloads');
      broadcastAll();
    });
    downloads.on('done', (info, wc) => {
      if (info.state !== 'completed') return;
      const tab = wc ? findTab(wc) : undefined;
      const w = tab?.win ?? [...windows][0];
      w?.showDownloadDone(info.filename, info.id);
      if (!BrowserWindow.getFocusedWindow() && Notification.isSupported()) {
        new Notification({ title: 'Raven', body: t('downloadDone', { name: info.filename }), icon: ICON_PATH }).show();
      }
    });
    nativeTheme.on('updated', () => broadcastAll());

    if (process.env.RAVEN_TEST) Object.assign(globalThis, { __raven: { windows, store, proxyManager, networkFilter, downloads, BrowserWindowCtl } });
    void networkFilter.loadEngine();
    setInterval(() => void networkFilter.loadEngine(), 6 * 3600 * 1000);

    // Fenêtres de démarrage
    const s = store.get();
    const extra = urlsFromArgv(process.argv);
    if (s.startup === 'restore' && s.lastSession.length) {
      s.lastSession.forEach((session, i) => new BrowserWindowCtl({ session, urls: i === 0 ? extra : undefined }));
    } else {
      const start = s.startup === 'homepage' ? s.homepage : 'raven://newtab/';
      new BrowserWindowCtl({ urls: extra.length ? extra : [start] });
    }
    if (s.firstRun) {
      [...windows][0]?.addTab({ url: 'raven://welcome/' });
      store.update((st) => (st.firstRun = false), false);
    }
    // Scénario de test automatisé exécuté dans le processus principal.
    if (process.env.RAVEN_TEST && process.env.RAVEN_TEST_SCRIPT) {
      Promise.resolve()
        .then(() => {
          const run = createRequire(__filename)(process.env.RAVEN_TEST_SCRIPT!) as (raven: unknown) => Promise<number>;
          return run((globalThis as unknown as { __raven: unknown }).__raven);
        })
        .catch((e) => (console.error(e), 1))
        .then((code) => app.exit(code));
    }
  });

  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (e) => e.preventDefault());
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    store.saveNow();
    closeDb();
  });
}
