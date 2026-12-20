import { app, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import { store } from './store';
import * as db from './db';
import { proxyManager } from './proxy';
import { networkFilter } from './network';
import { downloads } from './downloads';
import { getSession } from './sessions';
import { windows, findTab, findChromeWindow, openInternal, broadcastAll, BrowserWindowCtl, t } from './windows';
import { SEARCH_ENGINES } from '../shared/i18n';
import type { ChromeLayout, ProxyInput, ProxyType, Settings } from '../shared/types';

type Ctx = { win: BrowserWindowCtl; kind: 'chrome' | 'page' };
type Handler = (ctx: Ctx, ...args: never[]) => unknown;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescapeHtml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

function exportBookmarksHtml(): string {
  const render = (parent: number, indent: string): string =>
    db
      .listBookmarks(parent)
      .map((b) =>
        b.url === null
          ? `${indent}<DT><H3>${escapeHtml(b.title)}</H3>\n${indent}<DL><p>\n${render(b.id, indent + '    ')}${indent}</DL><p>\n`
          : `${indent}<DT><A HREF="${escapeHtml(b.url)}" ADD_DATE="${Math.floor(b.created / 1000)}">${escapeHtml(b.title)}</A>\n`,
      )
      .join('');
  return (
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n' +
    `    <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">${escapeHtml(t('bookmarksBar'))}</H3>\n    <DL><p>\n${render(db.BAR_FOLDER, '        ')}    </DL><p>\n` +
    render(db.OTHER_FOLDER, '    ') +
    '</DL><p>\n'
  );
}

function importBookmarksHtml(html: string): number {
  const root = db.addBookmark(db.OTHER_FOLDER, `Import ${new Date().toLocaleDateString()}`, null);
  const stack: number[] = [];
  let pending: number | null = null;
  let current = root;
  let count = 0;
  const re = /<DL\b|<\/DL>|<H3[^>]*>([\s\S]*?)<\/H3>|<A\s[^>]*?HREF="([^"]*)"[^>]*>([\s\S]*?)<\/A>/gi;
  let first = true;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) {
    const tok = m[0].slice(0, 3).toUpperCase();
    if (tok === '<DL') {
      if (first) {
        first = false; // liste racine du fichier
        continue;
      }
      stack.push(current);
      current = pending ?? current;
      pending = null;
    } else if (tok === '</D') {
      current = stack.pop() ?? root;
    } else if (m[1] !== undefined) {
      pending = db.addBookmark(current, unescapeHtml(m[1].trim()), null);
    } else if (m[2]) {
      const url = unescapeHtml(m[2]);
      if (/^(https?|ftp|file):/i.test(url)) {
        db.addBookmark(current, unescapeHtml(m[3].replace(/<[^>]+>/g, '').trim()) || url, url);
        count++;
      }
    }
  }
  return count;
}

const SETTABLE: (keyof Settings)[] = [
  'lang',
  'theme',
  'searchEngine',
  'homepage',
  'startup',
  'showBookmarksBar',
  'javascript',
  'blockThirdPartyCookies',
  'doNotTrack',
  'blockPopups',
  'popupAllow',
  'sitePermissions',
  'firstRun',
];

function proxyPayload() {
  const st = proxyManager.status();
  return { servers: store.view().proxy.servers, selected: store.get().proxy.selected, bypass: store.get().proxy.bypass, status: { enabled: st.enabled, busy: st.busy, activeId: st.active?.id, error: st.error } };
}

const shared: Record<string, Handler> = {
  'app.info': () => ({ version: app.getVersion(), chrome: process.versions.chrome, electron: process.versions.electron, platform: process.platform }),
  'window.isPrivate': (ctx) => ctx.win.isPrivate,
  'settings.get': () => store.view(),
  'settings.set': (_ctx, patch: Partial<Settings> & { adblockEnabled?: boolean; adblockWhitelist?: string[]; downloadsAsk?: boolean }) => {
    store.update((s) => {
      for (const k of SETTABLE) if (k in patch) (s as unknown as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
      if (patch.adblockEnabled !== undefined) s.adblock.enabled = patch.adblockEnabled;
      if (patch.adblockWhitelist) s.adblock.whitelist = patch.adblockWhitelist.map((h) => h.trim()).filter(Boolean);
      if (patch.downloadsAsk !== undefined) s.downloads.ask = patch.downloadsAsk;
    });
    return store.view();
  },
  'downloads.chooseDir': async (ctx) => {
    const r = await dialog.showOpenDialog(ctx.win.win, { defaultPath: store.get().downloads.dir, properties: ['openDirectory', 'createDirectory'] });
    if (!r.canceled && r.filePaths[0]) store.update((s) => (s.downloads.dir = r.filePaths[0]));
    return store.get().downloads.dir;
  },
  // Proxy
  'proxy.list': () => proxyPayload(),
  'proxy.save': (_ctx, input: ProxyInput) => (proxyManager.save(input), proxyPayload()),
  'proxy.remove': async (_ctx, id: string) => (await proxyManager.remove(id), proxyPayload()),
  'proxy.import': (_ctx, text: string, type: ProxyType) => proxyManager.importList(text, type),
  'proxy.test': (_ctx, id: string) => proxyManager.test(id),
  'proxy.testAll': async () => (await proxyManager.testAll(), proxyPayload()),
  'proxy.enable': async (_ctx, selected?: string) => (await proxyManager.enable(selected), proxyPayload()),
  'proxy.disable': async () => (await proxyManager.disable(), proxyPayload()),
  'proxy.setBypass': async (_ctx, list: string[]) => (await proxyManager.setBypass(list), proxyPayload()),
  // Bloqueur
  'adblock.update': async () => (await networkFilter.loadEngine(true), store.get().adblock.lastUpdate),
  'adblock.status': () => ({ ready: !!networkFilter.blocker, loading: networkFilter.loading, lastUpdate: store.get().adblock.lastUpdate }),
  // Historique
  'history.list': (_ctx, q: string, offset: number) => db.listHistory(q ?? '', offset ?? 0),
  'history.delete': (_ctx, ids: number[]) => db.deleteHistory(ids),
  'history.clearAll': () => db.clearHistorySince(0),
  // Favoris
  'bookmarks.list': (_ctx, parentId: number) => db.listBookmarks(parentId),
  'bookmarks.folders': () => db.allFolders(),
  'bookmarks.add': (_ctx, parentId: number, title: string, url: string | null) => (db.addBookmark(parentId, title, url), broadcastAll()),
  'bookmarks.update': (_ctx, id: number, patch: { title?: string; url?: string; parentId?: number }) => (db.updateBookmark(id, patch), broadcastAll()),
  'bookmarks.move': (_ctx, id: number, parentId: number, index: number) => (db.moveBookmark(id, parentId, index), broadcastAll()),
  'bookmarks.delete': (_ctx, id: number) => (db.deleteBookmark(id), broadcastAll()),
  'bookmarks.export': async (ctx) => {
    const r = await dialog.showSaveDialog(ctx.win.win, { defaultPath: 'raven-bookmarks.html', filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, exportBookmarksHtml());
    return true;
  },
  'bookmarks.import': async (ctx) => {
    const r = await dialog.showOpenDialog(ctx.win.win, { filters: [{ name: 'HTML', extensions: ['html', 'htm'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return -1;
    const n = importBookmarksHtml(fs.readFileSync(r.filePaths[0], 'utf8'));
    broadcastAll();
    return n;
  },
  'favicons': (_ctx, hosts: string[]) => db.getFavicons(hosts),
  // Téléchargements
  'downloads.list': (ctx) => downloads.list(ctx.win.isPrivate),
  'downloads.open': (_ctx, id: string) => downloads.open(id),
  'downloads.show': (_ctx, id: string) => downloads.show(id),
  'downloads.pause': (_ctx, id: string) => downloads.pause(id),
  'downloads.resume': (_ctx, id: string) => downloads.resume(id),
  'downloads.cancel': (_ctx, id: string) => downloads.cancel(id),
  'downloads.retry': (ctx, id: string) => downloads.retry(id, getSession(ctx.win.isPrivate)),
  'downloads.remove': (_ctx, id: string) => downloads.remove(id),
  'downloads.clear': () => downloads.clear(),
  // Page Nouvel onglet
  'newtab.data': (ctx) => {
    const sites = ctx.win.isPrivate ? [] : db.topSites(8);
    const icons = db.getFavicons(sites.map((s) => s.host));
    const engine = SEARCH_ENGINES[store.get().searchEngine] ?? SEARCH_ENGINES.google;
    const st = proxyManager.status();
    return {
      private: ctx.win.isPrivate,
      topSites: sites.map((s) => ({ ...s, favicon: icons[s.host] })),
      blockedTotal: store.get().stats.blockedTotal,
      engine: engine.name,
      proxy: { enabled: st.enabled, name: st.active?.name, country: st.active?.country },
      firstRun: store.get().firstRun,
    };
  },
  'nav.go': (ctx, input: string) => ctx.win.navigate(input),
  'openInternal': (ctx, page: string, hash?: string) => openInternal(ctx.win, page, hash),
  'window.newPrivate': () => void new BrowserWindowCtl({ private: true }),
  // Effacement des données
  'clearData': async (ctx, o: { range: 'hour' | 'day' | 'week' | 'all'; history: boolean; cookies: boolean; cache: boolean; downloads: boolean; permissions: boolean }) => {
    const ms = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, all: Infinity }[o.range] ?? Infinity;
    const since = ms === Infinity ? 0 : Date.now() - ms;
    const ses = getSession(ctx.win.isPrivate);
    if (o.history) db.clearHistorySince(since);
    if (o.cookies) await ses.clearStorageData();
    if (o.cache) await ses.clearCache();
    if (o.downloads) downloads.clear();
    if (o.permissions)
      store.update((s) => {
        s.sitePermissions = {};
        s.popupAllow = [];
        s.zoom = {};
      });
    return true;
  },
  'defaultBrowser.open': () => {
    if (process.platform === 'win32') void shell.openExternal('ms-settings:defaultapps?registeredAppUser=Raven');
    return process.platform === 'win32';
  },
};

const chromeOnly: Record<string, Handler> = {
  'layout': (ctx, l: ChromeLayout) => ctx.win.setLayout(l),
  'tab.new': (ctx, url?: string) => void ctx.win.addTab({ url: url ?? 'raven://newtab/' }),
  'tab.close': (ctx, id: number) => ctx.win.closeTab(id),
  'tab.activate': (ctx, id: number) => ctx.win.activate(id),
  'tab.move': (ctx, id: number, index: number) => ctx.win.moveTab(id, index),
  'tab.menu': (ctx, id: number, x: number, y: number) => ctx.win.showTabMenu(id, x, y),
  'tab.mute': (ctx, id: number) => ctx.win.toggleMute(id),
  'group.toggle': (ctx, id: string) => ctx.win.toggleGroup(id),
  'group.menu': (ctx, id: string, x: number, y: number) => ctx.win.showGroupMenu(id, x, y),
  'group.rename': (ctx, id: string, title: string) => ctx.win.renameGroup(id, String(title ?? '')),
  'nav.back': (ctx) => ctx.win.active()?.wc.navigationHistory.goBack(),
  'nav.forward': (ctx) => ctx.win.active()?.wc.navigationHistory.goForward(),
  'nav.reload': (ctx) => ctx.win.reload(),
  'nav.stop': (ctx) => ctx.win.active()?.wc.stop(),
  'nav.home': (ctx) => ctx.win.goHome(),
  'nav.newTabWith': (ctx, input: string) => {
    const tab = ctx.win.addTab({ url: 'about:blank' });
    ctx.win.navigate(input, tab.id);
  },
  'focusPage': (ctx) => ctx.win.active()?.wc.focus(),
  'menu.main': (ctx, x: number, y: number) => ctx.win.showMainMenu(x, y),
  'bookmark.toggle': (ctx) => ctx.win.toggleBookmark(),
  'bookmark.folderMenu': (ctx, id: number, x: number, y: number) => ctx.win.showBookmarkFolderMenu(id, x, y),
  'bookmark.open': (ctx, url: string, newTab: boolean) => (newTab ? void ctx.win.addTab({ url, active: false }) : ctx.win.active()?.load(url)),
  'find': (ctx, text: string, forward: boolean, next: boolean) => ctx.win.findInPage(text, forward, next),
  'find.stop': (ctx) => ctx.win.stopFind(),
  'infobar': (ctx, id: string, action: string) => ctx.win.infobarAction(id, action),
  'adblock.toggleSite': (ctx) => {
    const tab = ctx.win.active();
    if (!tab) return;
    networkFilter.toggleSite(tab.displayUrl());
    tab.wc.reload();
  },
  'adblock.toggle': () => store.update((s) => (s.adblock.enabled = !s.adblock.enabled)),
  'suggest': (_ctx, text: string) => (text.trim().length ? db.suggest(text.trim()) : []),
  'zoom': (ctx, dir: 'in' | 'out' | 'reset') => ctx.win.active()?.zoom(dir),
};

function resolveCtx(event: IpcMainInvokeEvent): Ctx | null {
  const win = findChromeWindow(event.sender);
  if (win) return { win, kind: 'chrome' };
  const tab = findTab(event.sender);
  const frameUrl = event.senderFrame?.url ?? '';
  // Seules les pages internes raven:// (cadre principal) ont accès à l'API.
  if (tab && frameUrl.startsWith('raven://') && event.senderFrame === event.sender.mainFrame) return { win: tab.win, kind: 'page' };
  return null;
}

export function registerApi() {
  ipcMain.handle('raven:call', async (event, method: string, args: unknown[]) => {
    const ctx = resolveCtx(event);
    if (!ctx) throw new Error('forbidden');
    const fn = shared[method] ?? (ctx.kind === 'chrome' ? chromeOnly[method] : undefined);
    if (!fn) throw new Error(`unknown method ${method}`);
    return (fn as (ctx: Ctx, ...a: unknown[]) => unknown)(ctx, ...(Array.isArray(args) ? args : []));
  });
}

/** Diffuse un événement aux barres de navigateur et aux pages internes ouvertes. */
export function broadcast(event: string, payload?: unknown) {
  for (const w of windows) {
    w.sendChrome(event, payload);
    for (const tab of w.tabs) if (tab.wc.getURL().startsWith('raven://')) tab.wc.send('raven:event', event, payload);
  }
}

export { hostOf };
