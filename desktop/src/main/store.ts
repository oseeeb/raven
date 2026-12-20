import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { Settings, SettingsView } from '../shared/types';

function defaults(): Settings {
  return {
    lang: 'auto',
    theme: 'system',
    searchEngine: 'google',
    homepage: 'raven://newtab/',
    startup: 'newtab',
    showBookmarksBar: false,
    javascript: true,
    blockThirdPartyCookies: true,
    doNotTrack: true,
    blockPopups: true,
    adblock: { enabled: true, whitelist: [], lastUpdate: 0 },
    proxy: { enabled: false, selected: 'auto', bypass: [], servers: [] },
    downloads: { dir: app.getPath('downloads'), ask: false },
    zoom: {},
    sitePermissions: {},
    popupAllow: [],
    stats: { blockedTotal: 0 },
    firstRun: true,
    lastSession: [],
  };
}

class SettingsStore extends EventEmitter {
  // Résolu à l'usage : le dossier de profil peut être changé au démarrage.
  private get file() {
    return path.join(app.getPath('userData'), 'settings.json');
  }
  private timer: NodeJS.Timeout | null = null;
  data: Settings = defaults();

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const d = defaults();
      this.data = {
        ...d,
        ...raw,
        adblock: { ...d.adblock, ...raw.adblock },
        proxy: { ...d.proxy, ...raw.proxy },
        downloads: { ...d.downloads, ...raw.downloads },
        stats: { ...d.stats, ...raw.stats },
        // Ancien format de session (v0.1) : une liste d'URL par fenêtre.
        lastSession: Array.isArray(raw.lastSession)
          ? raw.lastSession.map((w: unknown) => (Array.isArray(w) ? { tabs: w.map((url: string) => ({ url })), groups: [] } : w))
          : [],
      };
    } catch {
      this.data = defaults();
    }
  }

  get(): Settings {
    return this.data;
  }

  /** Applique une mise à jour partielle et notifie les abonnés. */
  update(mut: (s: Settings) => void, notify = true) {
    mut(this.data);
    this.scheduleSave();
    if (notify) this.emit('changed', this.data);
  }

  /** Version sans secrets, destinée aux interfaces. */
  view(): SettingsView {
    const s = this.data;
    return {
      ...s,
      proxy: {
        ...s.proxy,
        servers: s.proxy.servers.map(({ passwordEnc, ...rest }) => ({ ...rest, hasPassword: !!passwordEnc })),
      },
    };
  }

  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.saveNow(), 500);
  }

  saveNow() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }
}

export const store = new SettingsStore();

/** Chiffre un secret avec DPAPI (Windows) ; repli en clair si indisponible (tests Linux). */
export function encryptSecret(plain: string): string {
  if (safeStorage.isEncryptionAvailable()) return 'dpapi:' + safeStorage.encryptString(plain).toString('base64');
  return 'plain:' + Buffer.from(plain, 'utf8').toString('base64');
}

export function decryptSecret(enc: string | undefined): string | undefined {
  if (!enc) return undefined;
  try {
    if (enc.startsWith('dpapi:')) return safeStorage.decryptString(Buffer.from(enc.slice(6), 'base64'));
    if (enc.startsWith('plain:')) return Buffer.from(enc.slice(6), 'base64').toString('utf8');
  } catch {
    /* secret illisible : ignoré */
  }
  return undefined;
}
