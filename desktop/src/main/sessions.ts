import { app, net, session, type Session, type WebContents } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { store } from './store';
import { proxyManager } from './proxy';
import { networkFilter } from './network';
import { downloads } from './downloads';
import type { PermissionDecision } from '../shared/types';

export const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const PRIVATE_PARTITION = 'raven-private';
const NORMAL_PARTITION = 'persist:raven';

/** Permissions demandées explicitement à l'utilisateur. */
const PROMPTED = new Set(['media', 'geolocation', 'notifications', 'midiSysex', 'clipboard-read', 'openExternal']);
/** Permissions accordées sans demande (sans risque pour la vie privée). */
const AUTO_ALLOWED = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'speaker-selection', 'keyboardLock']);

type Prompter = (wc: WebContents, permission: string, origin: string) => Promise<{ allow: boolean; remember: boolean }>;
let prompter: Prompter | null = null;
export function setPermissionPrompter(fn: Prompter) {
  prompter = fn;
}

const privateDecisions = new Map<string, PermissionDecision>();
const configured = new WeakSet<Session>();

export function cleanUserAgent(ua: string): string {
  return ua.replace(/ raven-browser\/\S+/i, '').replace(/ Raven\/\S+/, '').replace(/ Electron\/\S+/, '');
}

export function getSession(isPrivate: boolean): Session {
  const ses = session.fromPartition(isPrivate ? PRIVATE_PARTITION : NORMAL_PARTITION);
  if (!configured.has(ses)) {
    configured.add(ses);
    configure(ses, isPrivate);
  }
  return ses;
}

export function isPrivateSession(ses: Session): boolean {
  return ses === session.fromPartition(PRIVATE_PARTITION);
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function registerProtocol(ses: Session) {
  if (ses.protocol.isProtocolHandled('raven')) return;
  ses.protocol.handle('raven', (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (!rel.startsWith('/assets/')) rel = '/pages.html';
    const file = path.normalize(path.join(RENDERER_DIR, rel));
    if (!file.startsWith(RENDERER_DIR)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function configure(ses: Session, isPrivate: boolean) {
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  registerProtocol(ses);
  void proxyManager.register(ses);
  networkFilter.attach(ses);
  downloads.attach(ses, isPrivate);

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (AUTO_ALLOWED.has(permission)) return callback(true);
    if (!PROMPTED.has(permission) || !wc) return callback(false);
    const origin = originOf(details.requestingUrl ?? wc.getURL());
    if (origin.startsWith('raven:')) return callback(permission === 'notifications');
    const key = `${origin}|${permission}`;
    const saved = isPrivate ? privateDecisions.get(key) : store.get().sitePermissions[origin]?.[permission];
    if (saved) return callback(saved === 'allow');
    if (!prompter) return callback(false);
    prompter(wc, permission, origin)
      .then(({ allow, remember }) => {
        if (remember) {
          const decision: PermissionDecision = allow ? 'allow' : 'deny';
          if (isPrivate) privateDecisions.set(key, decision);
          else store.update((s) => (s.sitePermissions[origin] = { ...s.sitePermissions[origin], [permission]: decision }));
        }
        callback(allow);
      })
      .catch(() => callback(false));
  });

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (!PROMPTED.has(permission)) return true;
    const origin = originOf(requestingOrigin);
    const saved = isPrivate ? privateDecisions.get(`${origin}|${permission}`) : store.get().sitePermissions[origin]?.[permission];
    return saved === 'allow';
  });

  ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
}

/** Efface toutes les traces de la session privée. */
export async function wipePrivateSession() {
  const ses = session.fromPartition(PRIVATE_PARTITION);
  privateDecisions.clear();
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  await ses.clearHostResolverCache();
  downloads.forgetPrivate();
}

export function setupDefaultSession() {
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
  const ses = session.defaultSession;
  registerProtocol(ses);
  void proxyManager.register(ses);
  // La fenêtre du navigateur (onglets, barre d'outils) ne charge aucune ressource distante.
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
}
