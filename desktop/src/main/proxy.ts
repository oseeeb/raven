import { app, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { SocksClient } from 'socks';
import { store, encryptSecret, decryptSecret } from './store';
import type { ProxyInput, ProxyServer, ProxyTestResult, ProxyType } from '../shared/types';

const TEST_HOST = 'api.country.is';
const TEST_TIMEOUT = 10_000;

/** Pont local HTTP -> SOCKS (Chromium ne gère pas l'authentification SOCKS). */
class SocksBridge {
  private server: http.Server | null = null;
  port = 0;
  readonly user = crypto.randomBytes(8).toString('hex');
  readonly pass = crypto.randomBytes(16).toString('hex');
  private target: ProxyServer | null = null;
  private targetPass?: string;

  async start(target: ProxyServer, password?: string): Promise<number> {
    this.target = target;
    this.targetPass = password;
    if (this.server) return this.port;
    const expected = 'Basic ' + Buffer.from(`${this.user}:${this.pass}`).toString('base64');
    const authorized = (req: http.IncomingMessage) => req.headers['proxy-authorization'] === expected;
    const server = http.createServer((req, res) => {
      // Requête HTTP en clair au format proxy (URL absolue).
      if (!authorized(req)) {
        res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="raven"' }).end();
        return;
      }
      let url: URL;
      try {
        url = new URL(req.url ?? '');
      } catch {
        res.writeHead(400).end();
        return;
      }
      this.open(url.hostname, Number(url.port) || 80)
        .then((socket) => {
          const headers = { ...req.headers };
          delete headers['proxy-authorization'];
          delete headers['proxy-connection'];
          const upstream = http.request(
            { createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers },
            (up) => {
              res.writeHead(up.statusCode ?? 502, up.headers);
              up.pipe(res);
            },
          );
          upstream.on('error', () => res.destroy());
          req.pipe(upstream);
        })
        .catch(() => res.writeHead(502).end());
    });
    server.on('connect', (req, clientSocket: net.Socket, head) => {
      if (!authorized(req)) {
        clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="raven"\r\n\r\n');
        return;
      }
      const [host, port] = splitHostPort(req.url ?? '', 443);
      this.open(host, port)
        .then((remote) => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head?.length) remote.write(head);
          remote.pipe(clientSocket).pipe(remote);
          remote.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => remote.destroy());
        })
        .catch(() => clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.server = server;
    this.port = (server.address() as net.AddressInfo).port;
    return this.port;
  }

  private async open(host: string, port: number): Promise<net.Socket> {
    const t = this.target;
    if (!t) throw new Error('no target');
    const { socket } = await SocksClient.createConnection({
      proxy: { host: t.host, port: t.port, type: t.type === 'socks4' ? 4 : 5, userId: t.username, password: this.targetPass },
      command: 'connect',
      destination: { host, port },
      timeout: TEST_TIMEOUT,
    });
    return socket;
  }

  stop() {
    this.server?.close();
    this.server = null;
    this.port = 0;
  }
}

function splitHostPort(s: string, def: number): [string, number] {
  const m = s.match(/^\[?([^\]]+?)\]?(?::(\d+))?$/);
  return m ? [m[1], Number(m[2]) || def] : [s, def];
}

/** Ouvre un tunnel TCP vers host:port à travers le proxy donné. */
async function tunnel(p: ProxyServer, password: string | undefined, host: string, port: number): Promise<net.Socket> {
  if (p.type === 'socks4' || p.type === 'socks5') {
    const { socket } = await SocksClient.createConnection({
      proxy: { host: p.host, port: p.port, type: p.type === 'socks4' ? 4 : 5, userId: p.username, password },
      command: 'connect',
      destination: { host, port },
      timeout: TEST_TIMEOUT,
    });
    return socket;
  }
  const raw: net.Socket =
    p.type === 'https'
      ? tls.connect({ host: p.host, port: p.port, servername: net.isIP(p.host) ? undefined : p.host })
      : net.connect({ host: p.host, port: p.port });
  return new Promise((resolve, reject) => {
    const fail = (e: Error) => (raw.destroy(), reject(e));
    raw.setTimeout(TEST_TIMEOUT, () => fail(new Error('timeout')));
    raw.once('error', fail);
    raw.once(p.type === 'https' ? 'secureConnect' : 'connect', () => {
      let req = `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n`;
      if (p.username) req += `Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${password ?? ''}`).toString('base64')}\r\n`;
      raw.write(req + '\r\n');
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        raw.off('data', onData);
        const status = Number(buf.subarray(0, end).toString().split(' ')[1]);
        if (status === 200) {
          raw.setTimeout(0);
          raw.off('error', fail);
          resolve(raw);
        } else fail(new Error(status === 407 ? 'auth' : `HTTP ${status}`));
      };
      raw.on('data', onData);
    });
  });
}

function decodeChunked(body: string): string {
  let out = '';
  let rest = body;
  for (;;) {
    const nl = rest.indexOf('\r\n');
    if (nl < 0) break;
    const size = parseInt(rest.slice(0, nl), 16);
    if (!size) break;
    out += rest.slice(nl + 2, nl + 2 + size);
    rest = rest.slice(nl + 2 + size + 2);
  }
  return out;
}

/** Service de vérification d'IP (remplaçable en test par RAVEN_IPCHECK=http://hôte:port/chemin). */
function ipCheckTarget() {
  const u = new URL((process.env.RAVEN_TEST && process.env.RAVEN_IPCHECK) || `https://${TEST_HOST}/`);
  const secure = u.protocol === 'https:';
  return { host: u.hostname, port: Number(u.port) || (secure ? 443 : 80), path: u.pathname + u.search, secure };
}

export async function testProxy(p: ProxyServer): Promise<ProxyTestResult> {
  const start = Date.now();
  const password = decryptSecret(p.passwordEnc);
  const target = ipCheckTarget();
  try {
    const sock = await tunnel(p, password, target.host, target.port);
    const text = await new Promise<string>((resolve, reject) => {
      const t: net.Socket = target.secure ? tls.connect({ socket: sock, servername: target.host }) : sock;
      const timer = setTimeout(() => (t.destroy(), reject(new Error('timeout'))), TEST_TIMEOUT);
      let data = '';
      const send = () =>
        t.write(`GET ${target.path} HTTP/1.1\r\nHost: ${target.host}\r\nUser-Agent: Raven\r\nAccept: application/json\r\nConnection: close\r\n\r\n`);
      if (target.secure) t.on('secureConnect', send);
      else send();
      t.on('data', (c) => (data += c.toString()));
      t.on('end', () => (clearTimeout(timer), resolve(data)));
      t.on('close', () => (clearTimeout(timer), resolve(data)));
      t.on('error', (e) => (clearTimeout(timer), reject(e)));
    });
    const latency = Date.now() - start;
    const sep = text.indexOf('\r\n\r\n');
    const head = text.slice(0, sep);
    let body = text.slice(sep + 4);
    if (/transfer-encoding:\s*chunked/i.test(head)) body = decodeChunked(body);
    const json = JSON.parse(body) as { ip?: string; country?: string };
    return { ok: true, latency, ip: json.ip, country: json.country };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
}

export function parseProxyList(text: string, defaultType: ProxyType): ProxyInput[] {
  const out: ProxyInput[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    let type = defaultType;
    let rest = line;
    const scheme = line.match(/^(https?|socks5h?|socks4a?|socks):\/\//i);
    if (scheme) {
      const s = scheme[1].toLowerCase();
      type = s.startsWith('socks4') ? 'socks4' : s.startsWith('socks') ? 'socks5' : (s as ProxyType);
      rest = line.slice(scheme[0].length);
    }
    let username: string | undefined;
    let password: string | undefined;
    let host: string;
    let port: number;
    const at = rest.lastIndexOf('@');
    if (at >= 0) {
      const cred = rest.slice(0, at);
      const ci = cred.indexOf(':');
      username = ci >= 0 ? cred.slice(0, ci) : cred;
      password = ci >= 0 ? cred.slice(ci + 1) : undefined;
      [host, port] = splitHostPort(rest.slice(at + 1).replace(/\/$/, ''), 0);
    } else {
      const parts = rest.replace(/\/$/, '').split(':');
      if (parts.length < 2) continue;
      host = parts[0];
      port = Number(parts[1]);
      if (parts.length >= 4) {
        username = parts[2];
        password = parts.slice(3).join(':');
      }
    }
    if (!host || !port || port > 65535) continue;
    out.push({ name: `${host}:${port}`, type, host, port, username: username ? decodeURIComponent(username) : undefined, password: password ? decodeURIComponent(password) : undefined });
  }
  return out;
}

export interface ProxyStatus {
  enabled: boolean;
  busy: boolean;
  active?: ProxyServer;
  error?: string;
}

class ProxyManager extends EventEmitter {
  private sessions = new Set<Session>();
  private bridge = new SocksBridge();
  private activeId: string | null = null;
  busy = false;
  lastError?: string;
  private authAttempts = new Map<string, { n: number; t: number }>();

  init() {
    app.on('login', (event, _wc, _details, authInfo, callback) => {
      if (!authInfo.isProxy) return; // l'authentification des sites est gérée ailleurs
      event.preventDefault();
      const key = `${authInfo.host}:${authInfo.port}`;
      const now = Date.now();
      const a = this.authAttempts.get(key);
      const n = a && now - a.t < 10_000 ? a.n + 1 : 1;
      this.authAttempts.set(key, { n, t: now });
      if (n > 3) return callback(); // identifiants refusés : on abandonne
      if (this.bridge.port && authInfo.port === this.bridge.port && authInfo.host === '127.0.0.1') {
        return callback(this.bridge.user, this.bridge.pass);
      }
      const p = this.active();
      if (p && p.host === authInfo.host && p.username) return callback(p.username, decryptSecret(p.passwordEnc) ?? '');
      callback();
    });
    const s = store.get().proxy;
    if (s.enabled) {
      // Au démarrage, on réutilise directement le serveur choisi (pas de test bloquant).
      const p = s.selected === 'auto' ? this.fastest() : s.servers.find((x) => x.id === s.selected);
      if (p) this.activeId = p.id;
      else store.update((st) => (st.proxy.enabled = false), false);
    }
  }

  /** Ajoute une session (normale ou privée) qui doit suivre la configuration proxy. */
  async register(ses: Session) {
    this.sessions.add(ses);
    await this.applyTo(ses);
  }

  unregister(ses: Session) {
    this.sessions.delete(ses);
  }

  servers(): ProxyServer[] {
    return store.get().proxy.servers;
  }

  active(): ProxyServer | undefined {
    if (!store.get().proxy.enabled || !this.activeId) return undefined;
    return this.servers().find((p) => p.id === this.activeId);
  }

  status(): ProxyStatus {
    return { enabled: store.get().proxy.enabled && !!this.active(), busy: this.busy, active: this.active(), error: this.lastError };
  }

  private fastest(exclude?: string): ProxyServer | undefined {
    const list = this.servers().filter((p) => p.id !== exclude);
    const tested = list.filter((p) => typeof p.lastLatency === 'number').sort((a, b) => a.lastLatency! - b.lastLatency!);
    return tested[0] ?? list.find((p) => p.lastLatency !== null) ?? list[0];
  }

  private async rules(): Promise<Electron.ProxyConfig> {
    const p = this.active();
    // Proxy désactivé : on suit les réglages proxy de Windows (réseaux d'entreprise).
    if (!p) return { mode: 'system' };
    const bypass = ['<local>', ...store.get().proxy.bypass].join(',');
    const password = decryptSecret(p.passwordEnc);
    let proxyRules: string;
    if ((p.type === 'socks5' || p.type === 'socks4') && p.username) {
      const port = await this.bridge.start(p, password);
      proxyRules = `http://127.0.0.1:${port}`;
    } else {
      this.bridge.stop();
      proxyRules = `${p.type}://${p.host.includes(':') ? `[${p.host}]` : p.host}:${p.port}`;
    }
    return { mode: 'fixed_servers', proxyRules, proxyBypassRules: bypass };
  }

  private async applyTo(ses: Session) {
    const cfg = await this.rules();
    await ses.setProxy(cfg);
    await ses.closeAllConnections(); // évite que d'anciennes connexions contournent le nouveau réglage
  }

  async applyAll() {
    this.authAttempts.clear();
    const cfg = await this.rules();
    if (cfg.mode === 'system') this.bridge.stop();
    await Promise.all(
      [...this.sessions].map(async (s) => {
        await s.setProxy(cfg);
        await s.closeAllConnections();
      }),
    );
    this.emit('changed');
  }

  private recordTest(id: string, r: ProxyTestResult) {
    store.update((s) => {
      const p = s.proxy.servers.find((x) => x.id === id);
      if (!p) return;
      p.lastTested = Date.now();
      p.lastLatency = r.ok ? (r.latency ?? null) : null;
      p.lastError = r.ok ? undefined : r.error;
      if (r.ok) {
        p.lastIp = r.ip;
        if (r.country) p.country = r.country.toUpperCase();
      }
    });
  }

  async test(id: string): Promise<ProxyTestResult> {
    const p = this.servers().find((x) => x.id === id);
    if (!p) return { ok: false, error: 'not found' };
    const r = await testProxy(p);
    this.recordTest(id, r);
    this.emit('changed');
    return r;
  }

  async testAll(): Promise<void> {
    await Promise.all(this.servers().map((p) => this.test(p.id)));
  }

  private setBusy(b: boolean) {
    this.busy = b;
    this.emit('changed');
  }

  /** Active le proxy (sélection courante, ou le plus rapide en mode automatique). */
  async enable(selected?: string, exclude?: string): Promise<ProxyStatus> {
    this.lastError = undefined;
    if (selected) store.update((s) => (s.proxy.selected = selected));
    const sel = store.get().proxy.selected;
    if (!this.servers().length) {
      this.lastError = 'no-servers';
      return this.status();
    }
    let target: ProxyServer | undefined;
    if (sel === 'auto') {
      this.setBusy(true);
      try {
        const candidates = this.servers().filter((p) => p.id !== exclude);
        const results = await Promise.all(candidates.map(async (p) => ({ p, r: await testProxy(p) })));
        for (const { p, r } of results) this.recordTest(p.id, r);
        const ok = results.filter((x) => x.r.ok).sort((a, b) => a.r.latency! - b.r.latency!);
        target = ok[0]?.p;
        if (!target) this.lastError = 'all-failed';
      } finally {
        this.busy = false;
      }
    } else {
      target = this.servers().find((p) => p.id === sel);
    }
    if (!target) {
      store.update((s) => (s.proxy.enabled = false));
      await this.applyAll();
      return this.status();
    }
    this.activeId = target.id;
    store.update((s) => (s.proxy.enabled = true));
    await this.applyAll();
    return this.status();
  }

  async disable() {
    this.lastError = undefined;
    this.activeId = null;
    store.update((s) => (s.proxy.enabled = false));
    await this.applyAll();
  }

  /** Bascule vers un autre serveur après une panne. */
  async failover() {
    const failed = this.activeId ?? undefined;
    if (failed) this.recordTest(failed, { ok: false, error: 'failed' });
    if (store.get().proxy.selected !== 'auto') store.update((s) => (s.proxy.selected = 'auto'));
    return this.enable('auto', failed);
  }

  save(input: ProxyInput): ProxyServer {
    let saved!: ProxyServer;
    store.update((s) => {
      const existing = input.id ? s.proxy.servers.find((p) => p.id === input.id) : undefined;
      const base: ProxyServer = existing ?? { id: crypto.randomUUID(), name: '', type: 'http', host: '', port: 0 };
      base.name = input.name?.trim() || `${input.host}:${input.port}`;
      base.type = input.type;
      base.host = input.host.trim();
      base.port = Math.trunc(Number(input.port));
      base.username = input.username?.trim() || undefined;
      if (input.password !== undefined) base.passwordEnc = input.password ? encryptSecret(input.password) : undefined;
      if (input.country !== undefined) base.country = input.country.trim().toUpperCase().slice(0, 2) || undefined;
      if (existing) {
        base.lastLatency = undefined;
        base.lastError = undefined;
      } else s.proxy.servers.push(base);
      saved = base;
    });
    if (saved.id === this.activeId) void this.applyAll();
    else this.emit('changed');
    return saved;
  }

  importList(text: string, defaultType: ProxyType): number {
    const items = parseProxyList(text, defaultType);
    const known = new Set(this.servers().map((p) => `${p.type}|${p.host}|${p.port}|${p.username ?? ''}`));
    let n = 0;
    for (const it of items) {
      const k = `${it.type}|${it.host}|${it.port}|${it.username ?? ''}`;
      if (known.has(k)) continue;
      known.add(k);
      this.save(it);
      n++;
    }
    return n;
  }

  async remove(id: string) {
    store.update((s) => {
      s.proxy.servers = s.proxy.servers.filter((p) => p.id !== id);
      if (s.proxy.selected === id) s.proxy.selected = 'auto';
    });
    if (id === this.activeId) await this.disable();
    else this.emit('changed');
  }

  async setBypass(list: string[]) {
    store.update((s) => (s.proxy.bypass = list.map((x) => x.trim()).filter(Boolean)));
    await this.applyAll();
  }
}

export const proxyManager = new ProxyManager();
