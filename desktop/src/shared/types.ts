export type ProxyType = 'http' | 'https' | 'socks5' | 'socks4';

export interface ProxyServer {
  id: string;
  name: string;
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  /** Mot de passe chiffré (DPAPI via safeStorage), jamais envoyé au renderer. */
  passwordEnc?: string;
  /** Code pays ISO à 2 lettres (saisi ou détecté). */
  country?: string;
  lastLatency?: number | null;
  lastIp?: string;
  lastTested?: number;
  lastError?: string;
}

/** Vue d'un proxy exposée aux interfaces (sans mot de passe). */
export type ProxyServerView = Omit<ProxyServer, 'passwordEnc'> & { hasPassword: boolean };

export interface ProxyInput {
  id?: string;
  name: string;
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  /** undefined = conserver le mot de passe existant ; '' = le supprimer. */
  password?: string;
  country?: string;
}

export interface ProxyTestResult {
  ok: boolean;
  latency?: number;
  ip?: string;
  country?: string;
  error?: string;
}

export type SearchEngineId = 'google' | 'duckduckgo' | 'bing' | 'qwant' | 'startpage';
export type Lang = 'fr' | 'en';
export type PermissionDecision = 'allow' | 'deny';

export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

export interface TabGroup {
  id: string;
  title: string;
  color: GroupColor;
  collapsed: boolean;
}

/** Fenêtre sauvegardée pour la restauration de session. */
export interface SessionWindow {
  tabs: { url: string; group?: string }[];
  groups: TabGroup[];
}

export interface Settings {
  lang: 'auto' | Lang;
  theme: 'system' | 'light' | 'dark';
  searchEngine: SearchEngineId;
  homepage: string;
  startup: 'newtab' | 'homepage' | 'restore';
  showBookmarksBar: boolean;
  javascript: boolean;
  blockThirdPartyCookies: boolean;
  doNotTrack: boolean;
  blockPopups: boolean;
  adblock: { enabled: boolean; whitelist: string[]; lastUpdate: number };
  proxy: { enabled: boolean; selected: string; bypass: string[]; servers: ProxyServer[] };
  downloads: { dir: string; ask: boolean };
  zoom: Record<string, number>;
  sitePermissions: Record<string, Record<string, PermissionDecision>>;
  popupAllow: string[];
  stats: { blockedTotal: number };
  firstRun: boolean;
  lastSession: SessionWindow[];
}

/** Paramètres exposés aux interfaces (les serveurs sont exposés sans secrets). */
export type SettingsView = Omit<Settings, 'proxy'> & {
  proxy: { enabled: boolean; selected: string; bypass: string[]; servers: ProxyServerView[] };
};

export type SecurityState = 'secure' | 'insecure' | 'internal' | 'file' | 'error';

export interface TabState {
  id: number;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  audible: boolean;
  muted: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  security: SecurityState;
  blocked: number;
  zoom: number;
  bookmarked: boolean;
  groupId?: string;
}

export interface Infobar {
  id: string;
  kind: 'permission' | 'popup' | 'proxy-failed' | 'download' | 'info';
  tabId?: number;
  text: string;
  actions: { id: string; label: string; primary?: boolean }[];
}

export interface BookmarkNode {
  id: number;
  parentId: number | null;
  title: string;
  url: string | null;
  position: number;
  created: number;
}

export interface WindowState {
  private: boolean;
  tabs: TabState[];
  groups: TabGroup[];
  activeId: number;
  fullscreen: boolean;
  infobars: Infobar[];
  find: { active: boolean; matches: number; current: number };
  proxy: { enabled: boolean; name?: string; country?: string; type?: ProxyType; busy: boolean };
  adblock: { enabled: boolean; siteDisabled: boolean; ready: boolean; total: number };
  bookmarksBar: BookmarkNode[];
  showBookmarksBar: boolean;
  downloadsActive: number;
  lang: Lang;
  platform: string;
}

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  visitTime: number;
}

export interface DownloadInfo {
  id: string;
  url: string;
  filename: string;
  path: string;
  total: number;
  received: number;
  state: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';
  startTime: number;
  private: boolean;
}

export interface Suggestion {
  url: string;
  title: string;
  kind: 'history' | 'bookmark' | 'search';
}

export interface ChromeLayout {
  /** Hauteur de la zone du navigateur (onglets + barre d'outils + barres annexes). */
  top: number;
  /** Vrai si un panneau ou une liste déroulante recouvre la page. */
  overlay: boolean;
}
