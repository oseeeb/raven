import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeTheme,
  shell,
  WebContentsView,
  type ContextMenuParams,
  type Input,
  type MenuItemConstructorOptions,
  type WebContents,
  type WebPreferences,
} from 'electron';
import path from 'node:path';
import crypto from 'node:crypto';
import { store } from './store';
import * as db from './db';
import { getSession, wipePrivateSession, RENDERER_DIR } from './sessions';
import { proxyManager } from './proxy';
import { networkFilter } from './network';
import { downloads } from './downloads';
import { translate, resolveLang, inputToUrl, SEARCH_ENGINES, type I18nKey } from '../shared/i18n';
import { GROUP_COLORS } from '../shared/types';
import type { Infobar, Lang, SecurityState, TabState, WindowState, ChromeLayout, TabGroup, GroupColor, SessionWindow } from '../shared/types';

const PRELOAD_DIR = path.join(__dirname, '..', 'preload');
export const ICON_PATH = path.join(__dirname, '..', '..', 'build', 'icon.png');
const NEW_TAB = 'raven://newtab/';
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const PROXY_ERRORS = new Set([-130, -111, -115, -127, -336, -215, -129]);

export function lang(): Lang {
  return resolveLang(store.get().lang, app.getLocale());
}
export const t = (k: I18nKey, vars?: Record<string, string | number>) => translate(lang(), k, vars);

export const windows = new Set<BrowserWindowCtl>();
let lastFocused: BrowserWindowCtl | null = null;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

const faviconCache = new Map<string, string>();

function securityOf(url: string, certError: boolean): SecurityState {
  if (certError) return 'error';
  if (url.startsWith('https:') || url.startsWith('wss:')) return 'secure';
  if (url.startsWith('raven:') || url.startsWith('about:') || url.startsWith('devtools:')) return 'internal';
  if (url.startsWith('file:')) return 'file';
  return 'insecure';
}

function overlayColors(isPrivate: boolean) {
  if (isPrivate) return { color: '#25163f', symbolColor: '#f1eaff', bg: '#1b1030' };
  return nativeTheme.shouldUseDarkColors
    ? { color: '#1d1f25', symbolColor: '#e8e9ee', bg: '#121317' }
    : { color: '#e7e9ef', symbolColor: '#1f2330', bg: '#ffffff' };
}

// ============================================================================ Tab
export class Tab {
  readonly view: WebContentsView;
  win: BrowserWindowCtl;
  title = '';
  favicon?: string;
  loading = false;
  audible = false;
  blocked = 0;
  private visitId: number | null = null;
  errorFor: string | null = null;
  certError = false;
  /** Groupe d'onglets auquel appartient l'onglet. */
  groupId?: string;
  /** URL passée automatiquement en HTTPS : en cas d'échec, on réessaie en HTTP. */
  httpsUpgrade: string | null = null;

  constructor(win: BrowserWindowCtl, viewOptions?: Electron.WebContentsViewConstructorOptions) {
    this.win = win;
    const prefs: WebPreferences = {
      session: getSession(win.isPrivate),
      preload: path.join(PRELOAD_DIR, 'tab.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: store.get().javascript,
      spellcheck: true,
      safeDialogs: true,
    };
    this.view = new WebContentsView(viewOptions?.webContents ? viewOptions : { webPreferences: prefs });
    // Fond blanc par défaut pour les pages web (comme Chrome) ; les pages internes ont leur propre fond.
    this.view.setBackgroundColor('#ffffff');
    this.bindEvents();
  }

  get wc(): WebContents {
    return this.view.webContents;
  }

  get id(): number {
    return this.wc.id;
  }

  /** Adresse affichée dans la barre d'adresse. */
  displayUrl(): string {
    const url = this.wc.getURL();
    if (this.errorFor && url.startsWith('raven://error')) return this.errorFor;
    return url;
  }

  load(url: string, opts: { upgraded?: boolean } = {}) {
    this.errorFor = null;
    this.httpsUpgrade = opts.upgraded ? url : null;
    void this.wc.loadURL(url).catch(() => undefined);
  }

  state(): TabState {
    const url = this.displayUrl();
    return {
      id: this.id,
      title: this.title || (url.startsWith('raven://newtab') ? t('newTab') : url),
      url,
      favicon: this.favicon,
      loading: this.loading,
      audible: this.audible,
      muted: this.wc.isAudioMuted(),
      canGoBack: this.wc.navigationHistory.canGoBack(),
      canGoForward: this.wc.navigationHistory.canGoForward(),
      security: this.errorFor ? 'error' : securityOf(url, this.certError),
      blocked: this.blocked,
      zoom: Math.round(this.wc.getZoomFactor() * 100),
      bookmarked: /^https?:/.test(url) && !!db.findBookmark(url),
      groupId: this.groupId,
    };
  }

  private changed() {
    this.win.scheduleState();
  }

  private async loadFavicon(url: string) {
    const cached = faviconCache.get(url);
    if (cached) return this.setFavicon(cached);
    try {
      const res = await this.wc.session.fetch(url);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!res.ok || buf.length > 200_000) return;
      const type = res.headers.get('content-type')?.split(';')[0] || 'image/x-icon';
      if (!/^image\//.test(type)) return;
      const data = `data:${type};base64,${buf.toString('base64')}`;
      if (faviconCache.size > 300) faviconCache.clear();
      faviconCache.set(url, data);
      this.setFavicon(data);
    } catch {
      /* favicon indisponible */
    }
  }

  private setFavicon(data: string) {
    this.favicon = data;
    const host = hostOf(this.wc.getURL());
    if (!this.win.isPrivate && host) db.saveFavicon(host, data);
    this.changed();
  }

  private applyZoom() {
    const host = hostOf(this.wc.getURL());
    const z = store.get().zoom[host] ?? 1;
    if (Math.abs(this.wc.getZoomFactor() - z) > 0.001) this.wc.setZoomFactor(z);
  }

  zoom(dir: 'in' | 'out' | 'reset') {
    const cur = this.wc.getZoomFactor();
    let next = 1;
    if (dir === 'in') next = ZOOM_STEPS.find((s) => s > cur + 0.001) ?? ZOOM_STEPS.at(-1)!;
    if (dir === 'out') next = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001) ?? ZOOM_STEPS[0];
    this.wc.setZoomFactor(next);
    const host = hostOf(this.wc.getURL());
    if (host && !this.win.isPrivate)
      store.update((s) => {
        if (next === 1) delete s.zoom[host];
        else s.zoom[host] = next;
      }, false);
    this.changed();
  }

  private bindEvents() {
    const wc = this.wc;
    wc.on('did-start-loading', () => ((this.loading = true), this.changed()));
    wc.on('did-stop-loading', () => ((this.loading = false), this.changed()));
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        this.certError = false;
        if (!details.url.startsWith('raven://error')) this.errorFor = null;
      }
    });
    wc.on('did-navigate', (_e, url) => {
      if (url.startsWith('raven://error') && this.errorFor) {
        // La page d'erreur remplace l'entrée en échec dans l'historique de l'onglet.
        const h = wc.navigationHistory;
        const prev = h.getActiveIndex() - 1;
        if (prev >= 0 && h.getEntryAtIndex(prev)?.url === this.errorFor) h.removeEntryAtIndex(prev);
      }
      if (this.httpsUpgrade && url !== this.httpsUpgrade) this.httpsUpgrade = null;
      this.blocked = 0;
      this.favicon = undefined;
      this.applyZoom();
      if (!this.win.isPrivate && /^https?:/.test(url)) this.visitId = db.addVisit(url, wc.getTitle());
      else this.visitId = null;
      this.changed();
      this.win.persistSessionSoon();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      if (!this.win.isPrivate && /^https?:/.test(url)) this.visitId = db.addVisit(url, wc.getTitle());
      this.changed();
    });
    wc.on('page-title-updated', (_e, title) => {
      this.title = title;
      if (this.visitId !== null) db.updateVisitTitle(this.visitId, title);
      this.changed();
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      const url = favicons.find((f) => /^(https?|data):/.test(f));
      if (url) void this.loadFavicon(url);
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || url.startsWith('raven:')) return;
      if (this.httpsUpgrade === url && code !== -105 && !PROXY_ERRORS.has(code)) {
        // Le site ne répond pas en HTTPS : repli en HTTP (comme Chrome).
        this.httpsUpgrade = null;
        void wc.loadURL(url.replace(/^https:/, 'http:')).catch(() => undefined);
        return;
      }
      if (code <= -200 && code > -300) this.certError = true;
      this.errorFor = url;
      const q = new URLSearchParams({ code: String(code), desc, url });
      void wc.loadURL(`raven://error/?${q}`).catch(() => undefined);
      if (PROXY_ERRORS.has(code) && proxyManager.status().enabled) this.win.showProxyFailure(this);
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      this.errorFor = this.errorFor ?? wc.getURL();
      const q = new URLSearchParams({ code: 'crashed', desc: details.reason, url: this.errorFor });
      setTimeout(() => void wc.loadURL(`raven://error/?${q}`).catch(() => undefined), 50);
    });
    wc.on('audio-state-changed', (e) => ((this.audible = e.audible), this.changed()));
    wc.on('found-in-page', (_e, r) => this.win.onFindResult(this, r.matches, r.activeMatchOrdinal));
    wc.on('enter-html-full-screen', () => this.win.setFullscreen(true));
    wc.on('leave-html-full-screen', () => this.win.setFullscreen(false));
    wc.on('zoom-changed', (_e, dir) => this.zoom(dir));
    wc.on('context-menu', (_e, params) => showContextMenu(this, params));
    wc.on('before-input-event', (e, input) => {
      if (handleShortcut(this.win, input)) e.preventDefault();
    });
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    wc.setWindowOpenHandler((details) => {
      const { url, disposition, features } = details;
      const host = hostOf(wc.getURL());
      const isPopup = disposition === 'new-window' && !!features;
      if (isPopup && store.get().blockPopups && !store.get().popupAllow.includes(host)) {
        this.win.showPopupBlocked(this, url);
        return { action: 'deny' };
      }
      const background = disposition === 'background-tab';
      return {
        action: 'allow',
        createWindow: (options) => {
          const tab = this.win.addTab({ viewOptions: options as Electron.WebContentsViewConstructorOptions, active: !background, after: this });
          return tab.wc;
        },
      };
    });
    const policy = () => wc.setWebRTCIPHandlingPolicy(proxyManager.status().enabled ? 'disable_non_proxied_udp' : 'default_public_interface_only');
    policy();
    proxyManager.on('changed', policy);
    wc.once('destroyed', () => proxyManager.off('changed', policy));
  }
}

// ============================================================================ Window
export class BrowserWindowCtl {
  readonly win: BrowserWindow;
  readonly chrome: WebContentsView;
  readonly isPrivate: boolean;
  tabs: Tab[] = [];
  groups: TabGroup[] = [];
  activeId = -1;
  private closed: { url: string; index: number }[] = [];
  private infobars: (Infobar & { resolve?: (action: string) => void })[] = [];
  private layoutState: ChromeLayout = { top: 82, overlay: false };
  private fullscreen = false;
  private find = { active: false, matches: 0, current: 0 };
  private stateTimer: NodeJS.Timeout | null = null;
  private infobarSeq = 0;

  constructor(opts: { private?: boolean; urls?: string[]; adopt?: Tab; session?: SessionWindow } = {}) {
    this.isPrivate = !!opts.private;
    const c = overlayColors(this.isPrivate);
    const focused = BrowserWindow.getFocusedWindow();
    const bounds = focused && !focused.isMaximized() ? focused.getBounds() : undefined;
    this.win = new BrowserWindow({
      width: 1280,
      height: 820,
      x: bounds ? bounds.x + 30 : undefined,
      y: bounds ? bounds.y + 30 : undefined,
      minWidth: 520,
      minHeight: 360,
      show: false,
      title: 'Raven',
      icon: ICON_PATH,
      backgroundColor: c.bg,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: c.color, symbolColor: c.symbolColor, height: 38 },
    });
    this.chrome = new WebContentsView({
      webPreferences: { preload: path.join(PRELOAD_DIR, 'chrome.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
    });
    this.chrome.setBackgroundColor('#00000000');
    this.win.contentView.addChildView(this.chrome);
    void this.chrome.webContents.loadFile(path.join(RENDERER_DIR, 'chrome.html'), { query: this.isPrivate ? { private: '1' } : {} });
    this.chrome.webContents.on('before-input-event', (e, input) => {
      if (handleShortcut(this, input, true)) e.preventDefault();
    });
    this.chrome.webContents.on('did-finish-load', () => this.sendState());
    this.chrome.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.chrome.webContents.on('will-navigate', (e) => e.preventDefault());

    this.win.on('resize', () => this.layout());
    this.win.on('focus', () => (lastFocused = this));
    this.win.on('enter-full-screen', () => this.layout());
    this.win.on('leave-full-screen', () => {
      if (this.fullscreen) {
        this.fullscreen = false;
        this.active()?.wc.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => undefined);
      }
      this.layout();
      this.sendState();
    });
    this.win.on('app-command', (_e, cmd) => {
      if (cmd === 'browser-backward') this.active()?.wc.navigationHistory.goBack();
      if (cmd === 'browser-forward') this.active()?.wc.navigationHistory.goForward();
    });
    this.win.on('close', () => {
      const others = [...windows].filter((w) => w !== this && !w.isPrivate);
      if (!this.isPrivate && others.length === 0) persistSession(true);
    });
    this.win.on('closed', () => {
      windows.delete(this);
      if (lastFocused === this) lastFocused = null;
      for (const tab of this.tabs) if (!tab.wc.isDestroyed()) tab.wc.close();
      for (const ib of this.infobars) ib.resolve?.('dismiss');
      this.chrome.webContents.close();
      if (!this.isPrivate) persistSession();
      if (this.isPrivate && ![...windows].some((w) => w.isPrivate)) void wipePrivateSession();
    });
    this.win.once('ready-to-show', () => this.win.show());
    windows.add(this);
    lastFocused = this;

    if (opts.adopt) this.adoptTab(opts.adopt);
    else if (opts.session?.tabs.length) {
      // Restauration : on recrée les groupes puis les onglets dans leur ordre.
      const known = new Set(opts.session.groups.map((g) => g.id));
      this.groups = opts.session.groups.map((g) => ({ ...g }));
      opts.session.tabs.forEach((t, i) => {
        const tab = this.addTab({ url: t.url, active: i === 0 });
        if (t.group && known.has(t.group)) tab.groupId = t.group;
      });
      if (opts.urls) opts.urls.forEach((u) => this.addTab({ url: u }));
    } else {
      const urls = opts.urls?.length ? opts.urls : [NEW_TAB];
      urls.forEach((u, i) => this.addTab({ url: u, active: i === 0 }));
    }
    this.win.show();
  }

  active(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.activeId);
  }

  tab(id: number): Tab | undefined {
    return this.tabs.find((t) => t.id === id);
  }

  addTab(opts: {
    url?: string;
    active?: boolean;
    after?: Tab;
    index?: number;
    groupId?: string;
    viewOptions?: Electron.WebContentsViewConstructorOptions;
  }): Tab {
    const tab = new Tab(this, opts.viewOptions);
    // Un onglet ouvert depuis un onglet groupé rejoint son groupe (comme Chrome).
    tab.groupId = opts.groupId ?? opts.after?.groupId;
    let index = this.tabs.length;
    if (opts.index !== undefined) index = opts.index;
    else if (opts.after) {
      index = this.tabs.indexOf(opts.after) + 1;
      // Les onglets ouverts depuis un même onglet se suivent.
      while (index < this.tabs.length && this.tabs[index].wc.opener && this.tabs[index].wc.opener === opts.after.wc.mainFrame) index++;
    }
    this.tabs.splice(index, 0, tab);
    if (opts.url) tab.load(opts.url);
    if (opts.active !== false || this.tabs.length === 1) this.activate(tab.id);
    else this.scheduleState();
    tab.wc.once('destroyed', () => this.onTabDestroyed(tab));
    return tab;
  }

  /** Accueille un onglet venant d'une autre fenêtre. */
  adoptTab(tab: Tab) {
    tab.win = this;
    tab.groupId = undefined;
    this.tabs.push(tab);
    tab.wc.removeAllListeners('before-input-event');
    tab.wc.on('before-input-event', (e, input) => {
      if (handleShortcut(tab.win, input)) e.preventDefault();
    });
    tab.wc.once('destroyed', () => this.onTabDestroyed(tab));
    this.activate(tab.id);
  }

  /** Retire un onglet sans le détruire (déplacement vers une autre fenêtre). */
  private detachTab(tab: Tab) {
    const idx = this.tabs.indexOf(tab);
    if (idx < 0) return;
    this.tabs.splice(idx, 1);
    this.win.contentView.removeChildView(tab.view);
    if (this.activeId === tab.id) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      if (next) this.activate(next.id);
    }
    if (!this.tabs.length) this.win.close();
    this.scheduleState();
  }

  moveTabToNewWindow(id: number) {
    const tab = this.tab(id);
    if (!tab || this.tabs.length < 2) return;
    this.detachTab(tab);
    new BrowserWindowCtl({ private: this.isPrivate, adopt: tab });
  }

  private onTabDestroyed(tab: Tab) {
    if (tab.win !== this) return;
    const idx = this.tabs.indexOf(tab);
    if (idx >= 0) this.tabs.splice(idx, 1);
    this.infobars = this.infobars.filter((ib) => {
      if (ib.tabId === tab.id) ib.resolve?.('dismiss');
      return ib.tabId !== tab.id;
    });
    if (!this.tabs.length) {
      if (!this.win.isDestroyed()) this.win.close();
      return;
    }
    this.scheduleState();
  }

  activate(id: number) {
    const tab = this.tab(id);
    if (!tab) return;
    const prev = this.active();
    if (prev && prev !== tab) {
      this.win.contentView.removeChildView(prev.view);
      if (this.find.active) prev.wc.stopFindInPage('clearSelection');
    }
    this.activeId = id;
    const g = this.group(tab.groupId);
    if (g?.collapsed) g.collapsed = false;
    this.find = { active: false, matches: 0, current: 0 };
    this.win.contentView.addChildView(tab.view, 0);
    this.layout();
    if (!tab.wc.getURL().startsWith('raven://newtab')) tab.wc.focus();
    else this.sendChrome('focus-address');
    this.scheduleState();
  }

  closeTab(id: number) {
    const tab = this.tab(id);
    if (!tab) return;
    const idx = this.tabs.indexOf(tab);
    const url = tab.displayUrl();
    if (!this.isPrivate && url && !url.startsWith('raven://newtab')) {
      this.closed.push({ url, index: idx });
      if (this.closed.length > 25) this.closed.shift();
    }
    if (this.activeId === id && this.tabs.length > 1) {
      const next = this.tabs[idx + 1] ?? this.tabs[idx - 1];
      this.activate(next.id);
    }
    this.win.contentView.removeChildView(tab.view);
    tab.wc.close();
  }

  closeOtherTabs(id: number) {
    for (const tab of [...this.tabs]) if (tab.id !== id) this.closeTab(tab.id);
  }

  reopenClosed() {
    const c = this.closed.pop();
    if (c) this.addTab({ url: c.url, index: Math.min(c.index, this.tabs.length) });
  }

  moveTab(id: number, index: number) {
    const tab = this.tab(id);
    if (!tab) return;
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    this.tabs.splice(Math.max(0, Math.min(index, this.tabs.length)), 0, tab);
    this.normalizeGroup(tab);
    this.scheduleState();
    this.persistSessionSoon();
  }

  // ------------------------------------------------------------------ Groupes d'onglets
  group(id: string | undefined): TabGroup | undefined {
    return id ? this.groups.find((g) => g.id === id) : undefined;
  }

  /** Après un déplacement : l'onglet rejoint le groupe qui l'entoure, ou quitte le sien s'il en est sorti. */
  private normalizeGroup(tab: Tab) {
    const i = this.tabs.indexOf(tab);
    const left = this.tabs[i - 1]?.groupId;
    const right = this.tabs[i + 1]?.groupId;
    if (left && left === right) tab.groupId = left;
    else if (tab.groupId && left !== tab.groupId && right !== tab.groupId) tab.groupId = undefined;
  }

  /** Place l'onglet juste après le dernier onglet du groupe (les groupes restent contigus). */
  private moveIntoGroupBlock(tab: Tab, groupId: string) {
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    let last = -1;
    this.tabs.forEach((t, i) => t.groupId === groupId && (last = i));
    this.tabs.splice(last >= 0 ? last + 1 : this.tabs.length, 0, tab);
    tab.groupId = groupId;
  }

  createGroup(tabIds: number[], title = '', color?: GroupColor): TabGroup | undefined {
    const tabs = tabIds.map((id) => this.tab(id)).filter((t): t is Tab => !!t);
    if (!tabs.length) return undefined;
    const used = new Set(this.groups.map((g) => g.color));
    const g: TabGroup = {
      id: crypto.randomUUID(),
      title,
      color: color ?? GROUP_COLORS.find((c) => !used.has(c)) ?? GROUP_COLORS[this.groups.length % GROUP_COLORS.length],
      collapsed: false,
    };
    this.groups.push(g);
    // Le groupe prend la place du premier onglet sélectionné.
    const anchor = Math.min(...tabs.map((t) => this.tabs.indexOf(t)));
    tabs.forEach((t) => this.tabs.splice(this.tabs.indexOf(t), 1));
    this.tabs.splice(Math.min(anchor, this.tabs.length), 0, ...tabs);
    tabs.forEach((t) => (t.groupId = g.id));
    this.scheduleState();
    this.persistSessionSoon();
    return g;
  }

  addToGroup(tabId: number, groupId: string) {
    const tab = this.tab(tabId);
    if (!tab || !this.group(groupId)) return;
    this.moveIntoGroupBlock(tab, groupId);
    this.scheduleState();
    this.persistSessionSoon();
  }

  removeFromGroup(tabId: number) {
    const tab = this.tab(tabId);
    if (!tab?.groupId) return;
    const gid = tab.groupId;
    // L'onglet sort à droite du groupe.
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    let last = -1;
    this.tabs.forEach((t, i) => t.groupId === gid && (last = i));
    this.tabs.splice(last + 1, 0, tab);
    tab.groupId = undefined;
    this.scheduleState();
    this.persistSessionSoon();
  }

  renameGroup(id: string, title: string) {
    const g = this.group(id);
    if (!g) return;
    g.title = title.trim().slice(0, 60);
    this.scheduleState();
    this.persistSessionSoon();
  }

  setGroupColor(id: string, color: GroupColor) {
    const g = this.group(id);
    if (!g || !GROUP_COLORS.includes(color)) return;
    g.color = color;
    this.scheduleState();
    this.persistSessionSoon();
  }

  toggleGroup(id: string) {
    const g = this.group(id);
    if (!g) return;
    if (!g.collapsed && this.active()?.groupId === id) {
      // On ne peut pas masquer l'onglet affiché : on passe au premier onglet hors du groupe.
      const outside = this.tabs.find((t) => t.groupId !== id);
      if (!outside) return;
      g.collapsed = true;
      this.activate(outside.id);
    } else g.collapsed = !g.collapsed;
    this.scheduleState();
    this.persistSessionSoon();
  }

  ungroup(id: string) {
    for (const t of this.tabs) if (t.groupId === id) t.groupId = undefined;
    this.groups = this.groups.filter((g) => g.id !== id);
    this.scheduleState();
    this.persistSessionSoon();
  }

  closeGroup(id: string) {
    const ids = this.tabs.filter((t) => t.groupId === id).map((t) => t.id);
    if (ids.length === this.tabs.length) this.addTab({ url: NEW_TAB });
    ids.forEach((tid) => this.closeTab(tid));
  }

  newTabInGroup(id: string) {
    const members = this.tabs.filter((t) => t.groupId === id);
    if (!members.length) return;
    const g = this.group(id);
    if (g) g.collapsed = false;
    this.addTab({ url: NEW_TAB, index: this.tabs.indexOf(members[members.length - 1]) + 1, groupId: id });
  }

  /** Supprime les groupes devenus vides. */
  private pruneGroups() {
    this.groups = this.groups.filter((g) => this.tabs.some((t) => t.groupId === g.id));
  }

  showGroupMenu(id: string, x: number, y: number) {
    const g = this.group(id);
    if (!g) return;
    const tpl: MenuItemConstructorOptions[] = [
      { label: t('groupRename'), click: () => this.sendChrome('edit-group', id) },
      {
        label: t('groupColor'),
        submenu: GROUP_COLORS.map((c) => ({
          label: t(`color_${c}` as I18nKey),
          type: 'radio' as const,
          checked: g.color === c,
          click: () => this.setGroupColor(id, c),
        })),
      },
      { label: g.collapsed ? t('groupExpand') : t('groupCollapse'), click: () => this.toggleGroup(id) },
      { type: 'separator' },
      { label: t('groupNewTab'), click: () => this.newTabInGroup(id) },
      { label: t('groupUngroup'), click: () => this.ungroup(id) },
      { label: t('groupClose'), click: () => this.closeGroup(id) },
    ];
    Menu.buildFromTemplate(tpl).popup({ window: this.win, x: Math.round(x), y: Math.round(y) });
  }

  cycleTab(delta: number) {
    const idx = this.tabs.findIndex((t) => t.id === this.activeId);
    const next = this.tabs[(idx + delta + this.tabs.length) % this.tabs.length];
    if (next) this.activate(next.id);
  }

  navigate(input: string, tabId?: number) {
    const tab = tabId !== undefined ? this.tab(tabId) : this.active();
    if (!tab) return;
    const url = inputToUrl(input, store.get().searchEngine);
    const upgraded = url.startsWith('https://') && !/^https:\/\//i.test(input.trim()) && !url.includes('/search?') && !url.includes('/?q=');
    tab.load(url, { upgraded });
    tab.wc.focus();
  }

  reload(hard = false) {
    const tab = this.active();
    if (!tab) return;
    if (tab.errorFor) tab.load(tab.errorFor);
    else if (hard) tab.wc.reloadIgnoringCache();
    else tab.wc.reload();
  }

  goHome() {
    this.active()?.load(store.get().homepage || NEW_TAB);
  }

  setLayout(l: ChromeLayout) {
    this.layoutState = l;
    this.layout();
  }

  layout() {
    if (this.win.isDestroyed()) return;
    const { width, height } = this.win.getContentBounds();
    const top = this.fullscreen ? 0 : Math.round(this.layoutState.top);
    this.chrome.setVisible(!this.fullscreen);
    this.chrome.setBounds({ x: 0, y: 0, width, height: this.layoutState.overlay ? height : top });
    this.active()?.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  }

  setFullscreen(on: boolean) {
    this.fullscreen = on;
    this.win.setFullScreen(on);
    this.layout();
    this.scheduleState();
  }

  toggleFullscreen() {
    this.setFullscreen(!this.win.isFullScreen());
  }

  // ------------------------------------------------------------------ Recherche
  findInPage(text: string, forward = true, findNext = false) {
    const tab = this.active();
    if (!tab) return;
    this.find.active = true;
    if (!text) {
      tab.wc.stopFindInPage('clearSelection');
      this.find = { active: true, matches: 0, current: 0 };
      this.scheduleState();
      return;
    }
    tab.wc.findInPage(text, { forward, findNext });
  }

  stopFind() {
    this.active()?.wc.stopFindInPage('keepSelection');
    this.find = { active: false, matches: 0, current: 0 };
    this.scheduleState();
  }

  openFind() {
    this.find.active = true;
    this.scheduleState();
    this.sendChrome('focus-find');
  }

  onFindResult(tab: Tab, matches: number, current: number) {
    if (tab.id !== this.activeId) return;
    this.find = { active: true, matches, current };
    this.scheduleState();
  }

  // ------------------------------------------------------------------ Bandeaux
  addInfobar(ib: Omit<Infobar, 'id'>, resolve?: (action: string) => void): string {
    const id = `ib${++this.infobarSeq}`;
    // Un seul bandeau du même type par onglet.
    this.infobars = this.infobars.filter((x) => {
      const dup = x.kind === ib.kind && x.tabId === ib.tabId && ib.kind !== 'permission';
      if (dup) x.resolve?.('dismiss');
      return !dup;
    });
    this.infobars.push({ ...ib, id, resolve });
    this.scheduleState();
    return id;
  }

  infobarAction(id: string, action: string) {
    const ib = this.infobars.find((x) => x.id === id);
    if (!ib) return;
    this.infobars = this.infobars.filter((x) => x.id !== id);
    ib.resolve?.(action);
    this.scheduleState();
  }

  askPermission(tab: Tab, permission: string, origin: string): Promise<{ allow: boolean; remember: boolean }> {
    const known = ['media', 'geolocation', 'notifications', 'midiSysex', 'clipboard-read', 'display-capture', 'openExternal'];
    const label = t(known.includes(permission) ? (`perm_${permission}` as I18nKey) : 'perm_other');
    return new Promise((resolve) => {
      this.addInfobar(
        {
          kind: 'permission',
          tabId: tab.id,
          text: t('permAsk', { host: hostOf(origin) || origin, perm: label }),
          actions: [
            { id: 'allow', label: t('permAllow'), primary: true },
            { id: 'deny', label: t('permDeny') },
          ],
        },
        (action) => resolve({ allow: action === 'allow', remember: action !== 'dismiss' }),
      );
    });
  }

  showPopupBlocked(tab: Tab, url: string) {
    const host = hostOf(tab.wc.getURL());
    this.addInfobar(
      {
        kind: 'popup',
        tabId: tab.id,
        text: t('popupBlocked', { host }),
        actions: [
          { id: 'open', label: t('popupOpen') },
          { id: 'always', label: t('popupAlways') },
        ],
      },
      (action) => {
        if (action === 'open' || action === 'always') this.addTab({ url, after: tab });
        if (action === 'always') store.update((s) => s.popupAllow.push(host));
      },
    );
  }

  showProxyFailure(tab: Tab) {
    const name = proxyManager.status().active?.name ?? '';
    this.addInfobar(
      {
        kind: 'proxy-failed',
        tabId: tab.id,
        text: t('proxyFailed', { name }),
        actions: [
          { id: 'switch', label: t('proxyTryAnother'), primary: true },
          { id: 'disable', label: t('proxyDisable') },
        ],
      },
      (action) => {
        const reload = () => (tab.wc.isDestroyed() ? undefined : tab.errorFor && tab.load(tab.errorFor));
        if (action === 'switch') void proxyManager.failover().then(reload);
        if (action === 'disable') void proxyManager.disable().then(reload);
      },
    );
  }

  showDownloadDone(filename: string, id: string) {
    this.addInfobar(
      {
        kind: 'download',
        text: t('downloadDone', { name: filename }),
        actions: [
          { id: 'open', label: t('downloadOpen'), primary: true },
          { id: 'show', label: t('downloadShow') },
        ],
      },
      (action) => {
        if (action === 'open') downloads.open(id);
        if (action === 'show') downloads.show(id);
      },
    );
  }

  // ------------------------------------------------------------------ Favoris
  toggleBookmark() {
    const tab = this.active();
    if (!tab) return;
    const url = tab.displayUrl();
    if (!/^https?:/.test(url)) return;
    if (db.findBookmark(url)) db.deleteBookmarksByUrl(url);
    else db.addBookmark(db.BAR_FOLDER, tab.title || url, url);
    broadcastAll();
  }

  showBookmarkFolderMenu(folderId: number, x: number, y: number) {
    const build = (parent: number): MenuItemConstructorOptions[] => {
      const items = db.listBookmarks(parent).map<MenuItemConstructorOptions>((b) =>
        b.url === null
          ? { label: b.title, submenu: build(b.id) }
          : { label: b.title.slice(0, 60) || b.url, click: () => this.active()?.load(b.url!) },
      );
      return items.length ? items : [{ label: t('bookmarksEmpty'), enabled: false }];
    };
    Menu.buildFromTemplate(build(folderId)).popup({ window: this.win, x: Math.round(x), y: Math.round(y) });
  }

  // ------------------------------------------------------------------ Menus
  showMainMenu(x: number, y: number) {
    const tab = this.active();
    const zoom = tab ? Math.round(tab.wc.getZoomFactor() * 100) : 100;
    const tpl: MenuItemConstructorOptions[] = [
      { label: t('newTab'), accelerator: 'CmdOrCtrl+T', click: () => this.addTab({ url: NEW_TAB }) },
      { label: t('newWindow'), accelerator: 'CmdOrCtrl+N', click: () => new BrowserWindowCtl() },
      { label: t('newPrivateWindow'), accelerator: 'CmdOrCtrl+Shift+N', click: () => new BrowserWindowCtl({ private: true }) },
      { type: 'separator' },
      { label: t('history'), accelerator: 'CmdOrCtrl+H', click: () => openInternal(this, 'history') },
      { label: t('downloads'), accelerator: 'CmdOrCtrl+J', click: () => openInternal(this, 'downloads') },
      { label: t('bookmarks'), accelerator: 'CmdOrCtrl+Shift+O', click: () => openInternal(this, 'bookmarks') },
      {
        label: t('showBookmarksBar'),
        type: 'checkbox',
        checked: store.get().showBookmarksBar,
        accelerator: 'CmdOrCtrl+Shift+B',
        click: () => toggleBookmarksBar(),
      },
      { type: 'separator' },
      {
        label: `${t('zoom')} (${zoom} %)`,
        submenu: [
          { label: '+', accelerator: 'CmdOrCtrl+=', click: () => tab?.zoom('in') },
          { label: '−', accelerator: 'CmdOrCtrl+-', click: () => tab?.zoom('out') },
          { label: '100 %', accelerator: 'CmdOrCtrl+0', click: () => tab?.zoom('reset') },
        ],
      },
      { label: t('find'), accelerator: 'CmdOrCtrl+F', click: () => this.openFind() },
      { label: t('print'), accelerator: 'CmdOrCtrl+P', click: () => tab?.wc.print() },
      { label: t('savePage'), accelerator: 'CmdOrCtrl+S', click: () => tab && void savePage(this, tab) },
      { label: t('fullscreen'), accelerator: 'F11', click: () => this.toggleFullscreen() },
      { type: 'separator' },
      { label: t('settings'), click: () => openInternal(this, 'settings') },
      { label: t('clearData'), accelerator: 'CmdOrCtrl+Shift+Delete', click: () => openInternal(this, 'settings', '#clear') },
      { label: t('devtools'), accelerator: 'F12', click: () => tab?.wc.toggleDevTools() },
      { label: t('about'), click: () => openInternal(this, 'settings', '#about') },
      { type: 'separator' },
      { label: t('quit'), click: () => app.quit() },
    ];
    Menu.buildFromTemplate(tpl).popup({ window: this.win, x: Math.round(x), y: Math.round(y) });
  }

  showTabMenu(id: number, x: number, y: number) {
    const tab = this.tab(id);
    if (!tab) return;
    const tpl: MenuItemConstructorOptions[] = [
      { label: t('newTab'), click: () => this.addTab({ url: NEW_TAB, after: tab }) },
      { label: t('reload'), click: () => tab.wc.reload() },
      { label: t('duplicateTab'), click: () => this.addTab({ url: tab.displayUrl(), after: tab }) },
      { label: tab.wc.isAudioMuted() ? t('unmuteTab') : t('muteTab'), click: () => this.toggleMute(id) },
      { label: t('moveToNewWindow'), enabled: this.tabs.length > 1, click: () => this.moveTabToNewWindow(id) },
      { type: 'separator' },
      {
        label: t('groupNew'),
        click: () => {
          const g = this.createGroup([id]);
          if (g) this.sendChrome('edit-group', g.id);
        },
      },
      ...(this.groups.some((g) => g.id !== tab.groupId)
        ? [
            {
              label: t('groupAddTo'),
              submenu: this.groups
                .filter((g) => g.id !== tab.groupId)
                .map((g) => ({ label: g.title || t('groupUnnamed'), click: () => this.addToGroup(id, g.id) })),
            },
          ]
        : []),
      ...(tab.groupId ? [{ label: t('groupRemove'), click: () => this.removeFromGroup(id) }] : []),
      { type: 'separator' },
      { label: t('closeTab'), click: () => this.closeTab(id) },
      { label: t('closeOtherTabs'), enabled: this.tabs.length > 1, click: () => this.closeOtherTabs(id) },
      { label: t('reopenClosedTab'), enabled: this.closed.length > 0, click: () => this.reopenClosed() },
    ];
    Menu.buildFromTemplate(tpl).popup({ window: this.win, x: Math.round(x), y: Math.round(y) });
  }

  toggleMute(id: number) {
    const tab = this.tab(id);
    if (!tab) return;
    tab.wc.setAudioMuted(!tab.wc.isAudioMuted());
    this.scheduleState();
  }

  // ------------------------------------------------------------------ État
  sendChrome(event: string, payload?: unknown) {
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.send('raven:event', event, payload);
  }

  scheduleState() {
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.sendState();
    }, 16);
  }

  buildState(): WindowState {
    const s = store.get();
    const st = proxyManager.status();
    const active = this.active();
    return {
      private: this.isPrivate,
      tabs: this.tabs.map((tab) => tab.state()),
      groups: this.groups.map((g) => ({ ...g })),
      activeId: this.activeId,
      fullscreen: this.fullscreen,
      infobars: this.infobars.filter((ib) => ib.tabId === undefined || ib.tabId === this.activeId).map(({ resolve: _r, ...ib }) => ib),
      find: this.find,
      proxy: { enabled: st.enabled, busy: st.busy, name: st.active?.name, country: st.active?.country, type: st.active?.type },
      adblock: {
        enabled: s.adblock.enabled,
        ready: !!networkFilter.blocker,
        siteDisabled: active ? networkFilter.isSiteDisabled(active.displayUrl()) : false,
        total: s.stats.blockedTotal,
      },
      bookmarksBar: s.showBookmarksBar ? db.listBookmarks(db.BAR_FOLDER) : [],
      showBookmarksBar: s.showBookmarksBar,
      downloadsActive: downloads.activeCount(),
      lang: lang(),
      platform: process.platform,
    };
  }

  sendState() {
    if (this.win.isDestroyed()) return;
    this.pruneGroups();
    const c = overlayColors(this.isPrivate);
    try {
      this.win.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: 38 });
    } catch {
      /* non pris en charge sur cette plateforme */
    }
    this.win.setBackgroundColor(c.bg);
    const active = this.active();
    this.win.setTitle(active ? `${active.state().title} - Raven` : 'Raven');
    this.sendChrome('state', this.buildState());
  }

  persistSessionSoon() {
    if (!this.isPrivate) persistSessionDebounced();
  }
}

// ============================================================================ Helpers
let persistTimer: NodeJS.Timeout | null = null;
function persistSessionDebounced() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => persistSession(), 1000);
}

export function persistSession(force = false) {
  const normal = [...windows].filter((w) => !w.isPrivate && !w.win.isDestroyed());
  if (!normal.length && !force) return;
  const data: SessionWindow[] = normal.map((w) => {
    const tabs = w.tabs
      .map((tab) => ({ url: tab.displayUrl(), group: tab.groupId }))
      .filter((t) => /^(https?|raven):/.test(t.url));
    const used = new Set(tabs.map((t) => t.group));
    return { tabs, groups: w.groups.filter((g) => used.has(g.id)).map((g) => ({ ...g })) };
  });
  if (data.length) store.update((s) => (s.lastSession = data), false);
}

export function broadcastAll() {
  for (const w of windows) w.scheduleState();
}

export function getLastWindow(isPrivate = false): BrowserWindowCtl | undefined {
  if (lastFocused && !lastFocused.win.isDestroyed() && lastFocused.isPrivate === isPrivate) return lastFocused;
  return [...windows].reverse().find((w) => w.isPrivate === isPrivate);
}

export function findTab(wc: WebContents): Tab | undefined {
  for (const w of windows) for (const tab of w.tabs) if (tab.wc === wc) return tab;
  return undefined;
}

export function findChromeWindow(wc: WebContents): BrowserWindowCtl | undefined {
  for (const w of windows) if (w.chrome.webContents === wc) return w;
  return undefined;
}

/** Ouvre une URL (lien externe, deuxième instance) dans la dernière fenêtre normale. */
export function openUrlExternal(url: string) {
  const w = getLastWindow(false);
  if (!w) return new BrowserWindowCtl({ urls: [url] });
  w.addTab({ url });
  if (w.win.isMinimized()) w.win.restore();
  w.win.focus();
  return w;
}

export function openInternal(w: BrowserWindowCtl, page: string, hash = '') {
  const url = `raven://${page}/${hash}`;
  const existing = w.tabs.find((tab) => tab.wc.getURL().startsWith(`raven://${page}/`));
  if (existing) {
    w.activate(existing.id);
    if (hash) existing.load(url);
    return;
  }
  const active = w.active();
  if (active && active.wc.getURL().startsWith('raven://newtab')) active.load(url);
  else w.addTab({ url });
}

export function toggleBookmarksBar() {
  store.update((s) => (s.showBookmarksBar = !s.showBookmarksBar));
}

async function savePage(w: BrowserWindowCtl, tab: Tab) {
  const name = (tab.title || 'page').replace(/[<>:"/\\|?*]/g, '_').slice(0, 100);
  const r = await dialog.showSaveDialog(w.win, {
    defaultPath: path.join(store.get().downloads.dir, `${name}.html`),
    filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
  });
  if (!r.canceled && r.filePath) await tab.wc.savePage(r.filePath, 'HTMLComplete').catch(() => undefined);
}

function showContextMenu(tab: Tab, p: ContextMenuParams) {
  const w = tab.win;
  const items: MenuItemConstructorOptions[] = [];
  const sep = () => items.length && items.at(-1)?.type !== 'separator' && items.push({ type: 'separator' });
  if (p.linkURL && /^(https?|raven|file):/.test(p.linkURL)) {
    items.push(
      { label: t('openLinkNewTab'), click: () => w.addTab({ url: p.linkURL, active: false, after: tab }) },
      { label: t('openLinkNewWindow'), click: () => new BrowserWindowCtl({ private: w.isPrivate, urls: [p.linkURL] }) },
      { label: t('openLinkPrivate'), click: () => new BrowserWindowCtl({ private: true, urls: [p.linkURL] }) },
      { label: t('saveLink'), click: () => tab.wc.downloadURL(p.linkURL) },
      { label: t('copyLink'), click: () => clipboard.writeText(p.linkURL) },
    );
  }
  if (p.mediaType === 'image' && p.srcURL) {
    sep();
    items.push(
      { label: t('openImageNewTab'), click: () => w.addTab({ url: p.srcURL, active: false, after: tab }) },
      { label: t('saveImage'), click: () => tab.wc.downloadURL(p.srcURL) },
      { label: t('copyImage'), click: () => tab.wc.copyImageAt(p.x, p.y) },
      { label: t('copyImageAddress'), click: () => clipboard.writeText(p.srcURL) },
    );
  }
  if (p.isEditable) {
    sep();
    for (const s of p.dictionarySuggestions.slice(0, 4)) items.push({ label: s, click: () => tab.wc.replaceMisspelling(s) });
    if (p.dictionarySuggestions.length) sep();
    items.push(
      { label: t('cut'), role: 'cut', enabled: p.editFlags.canCut },
      { label: t('copy'), role: 'copy', enabled: p.editFlags.canCopy },
      { label: t('paste'), role: 'paste', enabled: p.editFlags.canPaste },
      { label: t('selectAll'), role: 'selectAll' },
    );
  } else if (p.selectionText.trim()) {
    sep();
    const q = p.selectionText.trim().slice(0, 50);
    const engine = SEARCH_ENGINES[store.get().searchEngine] ?? SEARCH_ENGINES.google;
    items.push(
      { label: t('copy'), role: 'copy' },
      {
        label: t('searchFor', { q: q.length < p.selectionText.trim().length ? q + '…' : q }),
        click: () => w.addTab({ url: engine.url.replace('%s', encodeURIComponent(p.selectionText.trim())), after: tab }),
      },
    );
  }
  if (!items.length) {
    items.push(
      { label: t('back'), enabled: tab.wc.navigationHistory.canGoBack(), click: () => tab.wc.navigationHistory.goBack() },
      { label: t('forward'), enabled: tab.wc.navigationHistory.canGoForward(), click: () => tab.wc.navigationHistory.goForward() },
      { label: t('reload'), click: () => w.reload() },
      { type: 'separator' },
      { label: t('savePage'), click: () => void savePage(w, tab) },
      { label: t('print'), click: () => tab.wc.print() },
      { label: t('viewSource'), enabled: /^https?:/.test(tab.wc.getURL()), click: () => w.addTab({ url: `view-source:${tab.wc.getURL()}`, after: tab }) },
    );
  }
  sep();
  items.push({ label: t('inspect'), click: () => tab.wc.inspectElement(p.x, p.y) });
  Menu.buildFromTemplate(items).popup({ window: w.win });
}

/** Raccourcis clavier globaux du navigateur. Retourne vrai si la touche est consommée. */
export function handleShortcut(w: BrowserWindowCtl, input: Input, fromChrome = false): boolean {
  if (input.type !== 'keyDown') return false;
  const ctrl = input.control || input.meta;
  const { shift, alt } = input;
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const tab = w.active();
  const run = (fn: () => void) => (fn(), true);

  if (ctrl && !alt) {
    if (shift) {
      switch (key) {
        case 't': return run(() => w.reopenClosed());
        case 'n': return run(() => new BrowserWindowCtl({ private: true }));
        case 'b': return run(() => toggleBookmarksBar());
        case 'o': return run(() => openInternal(w, 'bookmarks'));
        case 'Delete': return run(() => openInternal(w, 'settings', '#clear'));
        case 'r': return run(() => w.reload(true));
        case 'i': return run(() => tab?.wc.toggleDevTools());
        case 'Tab': return run(() => w.cycleTab(-1));
      }
    } else {
      switch (key) {
        case 't': return run(() => w.addTab({ url: NEW_TAB }));
        case 'n': return run(() => new BrowserWindowCtl());
        case 'w': case 'F4': return run(() => tab && w.closeTab(tab.id));
        case 'Tab': return run(() => w.cycleTab(1));
        case 'PageDown': return run(() => w.cycleTab(1));
        case 'PageUp': return run(() => w.cycleTab(-1));
        case 'l': return run(() => w.sendChrome('focus-address'));
        case 'r': return run(() => w.reload());
        case 'f': return run(() => w.openFind());
        case 'p': return run(() => tab?.wc.print());
        case 's': return run(() => tab && void savePage(w, tab));
        case 'd': return run(() => w.toggleBookmark());
        case 'h': return run(() => openInternal(w, 'history'));
        case 'j': return run(() => openInternal(w, 'downloads'));
        case '=': case '+': return run(() => tab?.zoom('in'));
        case '-': return run(() => tab?.zoom('out'));
        case '0': return run(() => tab?.zoom('reset'));
        case 'F5': return run(() => w.reload(true));
      }
      if (/^[1-8]$/.test(key)) {
        const target = w.tabs[Number(key) - 1];
        return run(() => target && w.activate(target.id));
      }
      if (key === '9') return run(() => w.tabs.length && w.activate(w.tabs[w.tabs.length - 1].id));
    }
  }
  if (alt && !ctrl) {
    if (key === 'ArrowLeft') return run(() => tab?.wc.navigationHistory.goBack());
    if (key === 'ArrowRight') return run(() => tab?.wc.navigationHistory.goForward());
    if (key === 'Home') return run(() => w.goHome());
    if (key === 'd') return run(() => w.sendChrome('focus-address'));
  }
  if (!ctrl && !alt) {
    if (key === 'F5') return run(() => w.reload());
    if (key === 'F6') return run(() => w.sendChrome('focus-address'));
    if (key === 'F11') return run(() => w.toggleFullscreen());
    if (key === 'F12') return run(() => tab?.wc.toggleDevTools());
    if (key === 'Escape' && !fromChrome && tab?.loading) return run(() => tab.wc.stop());
  }
  return false;
}
