// Test de bout en bout exécuté DANS le processus principal de Raven (Linux + Xvfb).
// Tout est local : un mini-site, un proxy HTTP authentifié et un proxy SOCKS5 authentifié.
// Usage : npm run test:smoke   (captures dans test-results/ ou dans $RAVEN_SHOTS)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { session } = require('electron');

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// ------------------------------------------------------------------ Mini-site de test
async function startSite() {
  const bin = Buffer.alloc(2 * 1024 * 1024, 7);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/ip') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ip: '203.0.113.77', country: 'FR', host: req.headers.host }));
    }
    if (url.pathname === '/file.bin') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="rapport.bin"', 'content-length': bin.length });
      return res.end(bin);
    }
    if (url.pathname === '/popup') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<title>Popup</title><p>popup</p><script>setTimeout(() => window.open('/', 'x', 'width=300,height=300'), 300)</script>`);
    }
    if (url.pathname === '/notify') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<title>Notify</title><p>notify</p><script>Notification.requestPermission()</script>`);
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Page de test Raven</title>
      <h1>Page de test Raven</h1><p>Le proxy fonctionne. Un proxy, deux proxys.</p>
      <script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>
      <script src="https://securepubads.g.doubleclick.net/tag/js/gpt.js"></script>
      <img src="https://www.google-analytics.com/collect?v=1&t=pageview" width="1" height="1">
      <a href="/file.bin">télécharger</a>`);
  });
  return { server, port: await listen(server) };
}

// ------------------------------------------------------------------ Proxy HTTP (Basic alice:secret)
async function startHttpProxy(sitePort) {
  const stats = { hits: 0, authFailures: 0 };
  const ok = (req) => req.headers['proxy-authorization'] === 'Basic ' + Buffer.from('alice:secret').toString('base64');
  const server = http.createServer((req, res) => {
    if (!ok(req)) {
      stats.authFailures++;
      return res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' }).end();
    }
    stats.hits++;
    const u = new URL(req.url);
    const up = http.request({ host: '127.0.0.1', port: sitePort, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: u.host } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  });
  server.on('connect', (req, sock) => {
    if (!ok(req)) {
      stats.authFailures++;
      return sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n');
    }
    stats.hits++;
    const remote = net.connect(sitePort, '127.0.0.1', () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      remote.pipe(sock).pipe(remote);
    });
    remote.on('error', () => sock.destroy());
  });
  return { server, port: await listen(server), stats };
}

// ------------------------------------------------------------------ Proxy SOCKS5 (bob:pw)
async function startSocks5(sitePort) {
  const stats = { hits: 0 };
  const server = net.createServer((c) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    c.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]) {
        buf = buf.subarray(2 + buf[1]);
        c.write(Buffer.from([5, 2])); // authentification utilisateur/mot de passe
        stage = 1;
      }
      if (stage === 1 && buf.length >= 2) {
        const ul = buf[1];
        if (buf.length < 3 + ul) return;
        const pl = buf[2 + ul];
        if (buf.length < 3 + ul + pl) return;
        const user = buf.subarray(2, 2 + ul).toString();
        const pass = buf.subarray(3 + ul, 3 + ul + pl).toString();
        buf = buf.subarray(3 + ul + pl);
        const good = user === 'bob' && pass === 'pw';
        c.write(Buffer.from([1, good ? 0 : 1]));
        if (!good) return c.end();
        stage = 2;
      }
      if (stage === 2 && buf.length >= 7) {
        stats.hits++;
        const remote = net.connect(sitePort, '127.0.0.1', () => {
          c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          stage = 3;
          c.removeAllListeners('data');
          remote.pipe(c).pipe(remote);
        });
        remote.on('error', () => c.destroy());
      }
    });
    c.on('error', () => undefined);
  });
  return { server, port: await listen(server), stats };
}

module.exports = async function run(raven) {
  const outDir = process.env.RAVEN_SHOTS || path.join(__dirname, '..', 'test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push(!!ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  };
  const win = (i = 0) => [...raven.windows][i];
  // Capture de l'écran X réel (la page et la barre du navigateur sont des vues distinctes).
  const shot = async (name, i = 0) => {
    await sleep(150);
    const b = win(i).win.getContentBounds();
    const file = path.join(outDir, `${name}.png`);
    try {
      require('node:child_process').execFileSync('import', ['-window', 'root', '-crop', `${b.width}x${b.height}+${b.x}+${b.y}`, '+repage', file]);
    } catch {
      fs.writeFileSync(file, (await win(i).win.capturePage()).toPNG());
    }
  };
  const waitFor = async (fn, timeout = 10000) => {
    const start = Date.now();
    for (;;) {
      const v = await Promise.resolve().then(fn).catch(() => undefined);
      if (v) return v;
      if (Date.now() - start > timeout) return undefined;
      await sleep(200);
    }
  };
  const loadAndWait = async (input) => {
    win().navigate(input);
    await sleep(300);
    await waitFor(() => !win().active().wc.isLoading());
    await sleep(300);
    return win().active().displayUrl();
  };
  const text = () => win().active().wc.executeJavaScript('document.body ? document.body.innerText : ""');
  const chromeJs = (js) => win().chrome.webContents.executeJavaScript(js);
  const closePanels = () => chromeJs("document.querySelector('.backdrop')?.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}))");

  const site = await startSite();
  const hp = await startHttpProxy(site.port);
  const sp = await startSocks5(site.port);
  process.env.RAVEN_IPCHECK = 'http://raven.test/ip';
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'raven-dl-'));
  raven.store.update((s) => (s.downloads.dir = dlDir));
  const local = `http://127.0.0.1:${site.port}`;

  try {
    await waitFor(() => win() && win().tabs.length === 2);
    await sleep(1500);
    check('1er lancement : nouvel onglet + page de bienvenue', win().tabs.length === 2, win().tabs.map((t) => t.wc.getURL()).join(', '));
    await shot('01-welcome');
    win().activate(win().tabs[0].id);
    await sleep(800);
    await shot('02-newtab');

    // ---------------------------------------------------------------- Navigation
    const u1 = await loadAndWait(`127.0.0.1:${site.port}`);
    check('saisie d’une adresse → chargement de la page', /Page de test Raven/.test(await text()), u1);
    const search = await loadAndWait('raven navigateur proxy');
    check('saisie de mots → recherche avec le moteur choisi', /google\.com\/search\?q=raven%20navigateur%20proxy/.test(search), search);
    win().active().wc.navigationHistory.goBack();
    await sleep(800);
    check('bouton Précédent', /127\.0\.0\.1/.test(win().active().displayUrl()));

    // ---------------------------------------------------------------- Bloqueur
    check('bloqueur : listes de filtrage chargées', !!(await waitFor(() => raven.networkFilter.blocker, 60000)));
    await loadAndWait(local + '/');
    await sleep(800);
    const blocked = win().active().blocked;
    check('bloqueur : pubs/traqueurs bloqués (Google Ads, DoubleClick, Analytics)', blocked >= 3, `${blocked} requêtes bloquées`);
    await chromeJs("document.querySelector('.tool-pill.adblock').click()");
    await sleep(600);
    await shot('03-adblock-panel');
    await closePanels();
    raven.networkFilter.toggleSite(local + '/');
    await loadAndWait(local + '/');
    await sleep(800);
    check('bloqueur : désactivation par site', win().active().blocked === 0 && raven.networkFilter.isSiteDisabled(local + '/'));
    raven.networkFilter.toggleSite(local + '/');

    // ---------------------------------------------------------------- Proxy HTTP authentifié
    const httpId = raven.proxyManager.save({ name: 'Test HTTP', type: 'http', host: '127.0.0.1', port: hp.port, username: 'alice', password: 'secret', country: 'fr' }).id;
    const t1 = await raven.proxyManager.test(httpId);
    check('proxy HTTP : test (latence, IP visible, pays)', t1.ok && t1.ip === '203.0.113.77' && t1.country === 'FR', JSON.stringify(t1));
    const st1 = await raven.proxyManager.enable(httpId);
    check('proxy HTTP : activation', st1.enabled);
    const before = hp.stats.hits;
    await loadAndWait('http://raven.test/');
    const viaProxy = await text();
    check('proxy HTTP : navigation via le proxy avec authentification', /Page de test Raven/.test(viaProxy) && hp.stats.hits > before, `${hp.stats.hits - before} requêtes passées par le proxy`);
    await shot('04-proxy-on');
    await chromeJs("document.querySelector('.tool-pill.proxy').click()");
    await sleep(800);
    await shot('05-proxy-panel');
    await closePanels();

    // ---------------------------------------------------------------- Proxy SOCKS5 authentifié (pont local)
    const n = raven.proxyManager.importList(`socks5://bob:pw@127.0.0.1:${sp.port}\n198.51.100.7:8080:carol:pass\n203.0.113.9:3128\nligne invalide`, 'http');
    check('proxy : import d’une liste (3 formats, ligne invalide ignorée)', n === 3, `${n} importés`);
    const socks = raven.store.get().proxy.servers.find((s) => s.type === 'socks5');
    await raven.proxyManager.enable(socks.id);
    const sBefore = sp.stats.hits;
    await loadAndWait('http://raven.test/ip');
    check('proxy SOCKS5 avec identifiants (pont local)', /203\.0\.113\.77/.test(await text()) && sp.stats.hits > sBefore, `${sp.stats.hits - sBefore} connexions SOCKS`);
    const raw = JSON.stringify(raven.store.get().proxy.servers);
    const view = JSON.stringify(raven.store.view().proxy.servers);
    check('proxy : mots de passe jamais exposés à l’interface ni stockés en clair', !raw.includes('secret') && !raw.includes(':pw') && !view.includes('passwordEnc'));

    // Mode automatique : choisit le serveur le plus rapide parmi ceux qui répondent.
    const auto = await raven.proxyManager.enable('auto');
    check('proxy : mode automatique (serveur joignable le plus rapide)', auto.enabled && [httpId, socks.id].includes(auto.active.id), auto.active && auto.active.name);
    await raven.proxyManager.disable();
    check('proxy : désactivation', !raven.proxyManager.status().enabled);

    // ---------------------------------------------------------------- Téléchargement
    await loadAndWait(local + '/file.bin');
    const dl = await waitFor(() => raven.downloads.list(false).find((d) => d.state === 'completed'), 15000);
    check('téléchargement terminé dans le dossier choisi', dl && fs.existsSync(dl.path) && fs.statSync(dl.path).size === 2 * 1024 * 1024, dl && dl.path);
    await sleep(300);
    check('bandeau « téléchargement terminé »', win().buildState().infobars.some((i) => i.kind === 'download'));
    await shot('06-download-infobar');
    for (const ib of win().buildState().infobars) win().infobarAction(ib.id, 'dismiss');

    // ---------------------------------------------------------------- Pop-up et autorisations
    await loadAndWait(local + '/popup');
    await sleep(1200);
    const tabsBefore = win().tabs.length;
    check('pop-up bloquée + bandeau', win().buildState().infobars.some((i) => i.kind === 'popup') && win().tabs.length === tabsBefore);
    await shot('07-popup-blocked');
    for (const ib of win().buildState().infobars) win().infobarAction(ib.id, 'dismiss');
    await loadAndWait(local + '/notify');
    const perm = await waitFor(() => win().buildState().infobars.find((i) => i.kind === 'permission'), 5000);
    check('demande d’autorisation (notifications) affichée', !!perm, perm && perm.text);
    await shot('08-permission');
    if (perm) win().infobarAction(perm.id, 'allow');
    await sleep(300);
    check('autorisation mémorisée pour le site', raven.store.get().sitePermissions[local] && raven.store.get().sitePermissions[local].notifications === 'allow');

    // ---------------------------------------------------------------- Favoris, historique, suggestions, recherche
    await loadAndWait(local + '/');
    win().toggleBookmark();
    raven.store.update((s) => (s.showBookmarksBar = true));
    await sleep(300);
    check('favori ajouté', win().active().state().bookmarked);
    await loadAndWait('raven://history/');
    await sleep(800);
    check('historique enregistré', /Page de test Raven/.test(await text()));
    await shot('09-history');
    await loadAndWait('raven://bookmarks/');
    await sleep(600);
    check('page des favoris', /Page de test Raven/.test(await text()));
    await loadAndWait('raven://settings/#proxy');
    await sleep(1200);
    await shot('10-settings-proxy');

    win().chrome.webContents.focus();
    await sleep(200);
    await chromeJs(`(() => { const i = document.querySelector('.address input'); i.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'test'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(900);
    const sugg = await chromeJs("document.querySelectorAll('.suggestion').length");
    check('barre d’adresse : suggestions (historique + favoris)', sugg > 1, `${sugg} suggestions`);
    await shot('11-suggestions');
    await chromeJs("document.querySelector('.address input').blur()");

    await loadAndWait(local + '/');
    win().findInPage('proxy', true, false);
    await sleep(800);
    check('recherche dans la page', win().buildState().find.matches >= 2, `${win().buildState().find.matches} résultats`);
    await shot('12-find');
    win().stopFind();

    win().active().zoom('in');
    await sleep(200);
    check('zoom mémorisé par site', raven.store.get().zoom['127.0.0.1'] === 1.1);
    win().active().zoom('reset');

    // ---------------------------------------------------------------- Thème sombre, fenêtre privée
    raven.store.update((s) => (s.theme = 'dark'));
    await loadAndWait('raven://newtab/');
    await sleep(800);
    await shot('13-dark-newtab');

    const priv = new raven.BrowserWindowCtl({ private: true, urls: [local + '/'] });
    await sleep(2500);
    check('fenêtre privée', priv.isPrivate);
    await shot('14-private', [...raven.windows].indexOf(priv));
    const ses = session.fromPartition('raven-private');
    await ses.cookies.set({ url: local, name: 'secret', value: '1' });
    const histBefore = await win().active().wc.executeJavaScript('1');
    void histBefore;
    priv.win.close();
    await sleep(1500);
    const left = await ses.cookies.get({});
    check('fermeture de la fenêtre privée : cookies effacés', left.length === 0, `${left.length} cookies restants`);

    win().addTab({ url: local + '/' });
    win().addTab({ url: 'raven://downloads/' });
    await sleep(2000);
    check('plusieurs onglets', win().tabs.length >= 3, `${win().tabs.length} onglets`);
    await shot('15-tabs-downloads');
    const closedId = win().tabs[1].id;
    win().closeTab(closedId);
    await sleep(300);
    const count = win().tabs.length;
    win().reopenClosed();
    await sleep(500);
    check('rouvrir l’onglet fermé', win().tabs.length === count + 1);

    // ---------------------------------------------------------------- Groupes d'onglets
    raven.store.update((s) => (s.theme = 'light'));
    const w = win();
    while (w.tabs.length < 4) w.addTab({ url: local + '/', active: false });
    await sleep(1500);
    const ids = w.tabs.map((t) => t.id);
    const g = w.createGroup([ids[0], ids[2]], 'Travail', 'blue');
    const inGroup = () => w.tabs.map((t) => t.groupId === g.id);
    check('groupe créé, onglets rendus contigus', g && JSON.stringify(inGroup().slice(0, 3)) === '[true,true,false]', JSON.stringify(inGroup()));
    const child = w.addTab({ url: local + '/', after: w.tabs[1], active: false });
    check('un onglet ouvert depuis un onglet groupé rejoint le groupe', child.groupId === g.id && w.tabs.indexOf(child) === 2);
    const g2 = w.createGroup([w.tabs[w.tabs.length - 1].id]);
    check('deuxième groupe : couleur différente attribuée', g2 && g2.color !== g.color, g2 && g2.color);
    w.activate(w.tabs[0].id);
    await sleep(800);
    const chips = await chromeJs("[...document.querySelectorAll('.group-chip')].map(c => c.textContent)");
    check('étiquettes de groupe affichées dans la barre d’onglets', chips.length === 2 && chips[0] === 'Travail', JSON.stringify(chips));
    await shot('16-tab-groups');

    w.toggleGroup(g.id);
    await sleep(500);
    check('réduction du groupe affiché : bascule sur un onglet hors du groupe', w.group(g.id).collapsed && w.active().groupId !== g.id);
    const visibleTabs = await chromeJs("document.querySelectorAll('.tab').length");
    check('groupe réduit : ses onglets sont masqués', visibleTabs === w.tabs.length - 3, `${visibleTabs} onglets visibles`);
    await shot('17-group-collapsed');
    w.activate(w.tabs[0].id);
    check('activer un onglet d’un groupe réduit le développe', !w.group(g.id).collapsed);

    w.renameGroup(g.id, '  Recherches  ');
    w.setGroupColor(g.id, 'green');
    check('renommer et changer la couleur', w.group(g.id).title === 'Recherches' && w.group(g.id).color === 'green');

    w.removeFromGroup(child.id);
    check('retirer un onglet du groupe (il sort à droite du groupe)', child.groupId === undefined && w.tabs.indexOf(child) === 2);
    w.moveTab(w.tabs[0].id, w.tabs.length - 1);
    check('glisser un onglet hors de son groupe le retire du groupe', w.tabs[w.tabs.length - 1].groupId !== g.id);
    const anchorTab = w.tabs.find((t) => t.groupId === g.id);
    const extra = w.addTab({ url: local + '/', after: anchorTab, active: false });
    w.moveTab(child.id, w.tabs.indexOf(anchorTab) + 1);
    const ci = w.tabs.indexOf(child);
    check('glisser un onglet entre deux onglets d’un groupe l’y ajoute', child.groupId === g.id && w.tabs[ci - 1].groupId === g.id && w.tabs[ci + 1] === extra);

    await sleep(1500);
    const saved = raven.store.get().lastSession[0];
    check('groupes enregistrés dans la session', saved && saved.groups.some((x) => x.title === 'Recherches') && saved.tabs.some((x) => x.group === g.id), JSON.stringify(saved && saved.groups.map((x) => x.title)));

    w.ungroup(g2.id);
    w.scheduleState();
    await sleep(300);
    check('dissocier un groupe', !w.group(g2.id) && w.tabs.every((t) => t.groupId !== g2.id));
    const tabsBefore2 = w.tabs.length;
    const members = w.tabs.filter((t) => t.groupId === g.id).length;
    w.closeGroup(g.id);
    await sleep(800);
    check('fermer un groupe ferme ses onglets', w.tabs.length === tabsBefore2 - members && !w.group(g.id), `${tabsBefore2} → ${w.tabs.length}`);
  } catch (e) {
    check('scénario', false, e && e.stack);
  } finally {
    site.server.close();
    hp.server.close();
    sp.server.close();
    fs.rmSync(dlDir, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} vérifications réussies`);
  return failed ? 1 : 0;
};
