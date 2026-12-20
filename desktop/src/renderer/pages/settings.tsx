import { useEffect, useState } from 'react';
import { call, useLoad } from '../shared/api';
import * as I from '../shared/icons';
import { Shell, Row, Switch, Logo, usePage } from './common';
import { SEARCH_ENGINES } from '../../shared/i18n';
import type { ProxyInput, ProxyServerView, ProxyTestResult, ProxyType, SettingsView } from '../../shared/types';

interface ProxyPayload {
  servers: ProxyServerView[];
  selected: string;
  bypass: string[];
  status: { enabled: boolean; busy: boolean; activeId?: string; error?: string };
}

const SECTIONS = ['general', 'appearance', 'proxy', 'privacy', 'clear', 'downloads', 'about'] as const;

function set(patch: Record<string, unknown>) {
  return call<SettingsView>('settings.set', patch);
}

export function Settings() {
  const { t } = usePage();
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    document.title = t('settings');
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [t]);
  useEffect(() => {
    const id = hash.replace('#', '').replace('-add', '');
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }, [hash]);

  const labels: Record<(typeof SECTIONS)[number], string> = {
    general: t('general'),
    appearance: t('appearance'),
    proxy: t('proxy'),
    privacy: t('privacy'),
    clear: t('clearDataTitle'),
    downloads: t('downloads'),
    about: t('about'),
  };
  const sub = (
    <div className="folder-tree">
      {SECTIONS.map((s) => (
        <a key={s} className={`folder ${hash === `#${s}` ? 'active' : ''}`} href={`#${s}`}>
          {labels[s]}
        </a>
      ))}
    </div>
  );

  return (
    <Shell current="settings" sub={sub}>
      <header className="page-head">
        <h1>{t('settings')}</h1>
      </header>
      <General />
      <Appearance />
      <ProxySection openAdd={hash === '#proxy-add'} />
      <Privacy />
      <ClearData />
      <DownloadSettings />
      <About />
    </Shell>
  );
}

function General() {
  const { t, settings: s } = usePage();
  const [home, setHome] = useState(s.homepage);
  const [isWin, setIsWin] = useState(false);
  useEffect(() => void call<{ platform: string }>('app.info').then((i) => setIsWin(i.platform === 'win32')), []);
  return (
    <section className="card" id="general">
      <h2>{t('general')}</h2>
      <Row label={t('searchEngine')}>
        <select className="field" value={s.searchEngine} onChange={(e) => set({ searchEngine: e.target.value })}>
          {Object.entries(SEARCH_ENGINES).map(([id, e]) => (
            <option key={id} value={id}>
              {e.name}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t('startupPage')}>
        <select className="field" value={s.startup} onChange={(e) => set({ startup: e.target.value })}>
          <option value="newtab">{t('startupNewTab')}</option>
          <option value="homepage">{t('startupHomepage')}</option>
          <option value="restore">{t('startupRestore')}</option>
        </select>
      </Row>
      <Row label={t('homepage')}>
        <input className="field wide" value={home} onChange={(e) => setHome(e.target.value)} onBlur={() => set({ homepage: home.trim() || 'raven://newtab/' })} />
      </Row>
      <Row label={t('language')}>
        <select className="field" value={s.lang} onChange={(e) => set({ lang: e.target.value })}>
          <option value="auto">{t('langAuto')}</option>
          <option value="fr">Français</option>
          <option value="en">English</option>
        </select>
      </Row>
      <Row label={t('defaultBrowser')} desc={t('defaultBrowserText')}>
        <button className="btn" disabled={!isWin} onClick={() => call('defaultBrowser.open')}>
          {t('defaultBrowserButton')}
        </button>
      </Row>
    </section>
  );
}

function Appearance() {
  const { t, settings: s } = usePage();
  return (
    <section className="card" id="appearance">
      <h2>{t('appearance')}</h2>
      <Row label={t('theme')}>
        <div className="segmented">
          {(['system', 'light', 'dark'] as const).map((th) => (
            <button key={th} className={s.theme === th ? 'on' : ''} onClick={() => set({ theme: th })}>
              {t(th === 'system' ? 'themeSystem' : th === 'light' ? 'themeLight' : 'themeDark')}
            </button>
          ))}
        </div>
      </Row>
      <Row label={t('showBookmarksBar')}>
        <Switch checked={s.showBookmarksBar} label={t('showBookmarksBar')} onChange={(v) => set({ showBookmarksBar: v })} />
      </Row>
    </section>
  );
}

// ============================================================================ Proxy
const EMPTY: ProxyInput = { name: '', type: 'http', host: '', port: 8080, username: '', password: '', country: '' };

function ProxySection({ openAdd }: { openAdd: boolean }) {
  const { t } = usePage();
  const [data, reload] = useLoad<ProxyPayload>(() => call('proxy.list'), ['proxy']);
  const [form, setForm] = useState<ProxyInput | null>(null);
  const [importing, setImporting] = useState(false);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [bypass, setBypass] = useState<string | null>(null);

  useEffect(() => {
    if (openAdd) setForm({ ...EMPTY });
  }, [openAdd]);
  if (!data) return <section className="card" id="proxy" />;

  const test = (id: string) => {
    setTesting((x) => ({ ...x, [id]: true }));
    call<ProxyTestResult>('proxy.test', id).finally(() => setTesting((x) => ({ ...x, [id]: false })));
  };

  return (
    <section className="card" id="proxy">
      <h2>{t('proxy')}</h2>
      <Row label={data.status.enabled ? t('proxyOn') : t('proxyOff')} desc={t('proxyOnlyRaven')}>
        <select className="field" value={data.selected} onChange={(e) => call('proxy.enable', e.target.value).then(reload)} disabled={!data.servers.length}>
          <option value="auto">{t('proxyAuto')}</option>
          {data.servers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <Switch
          checked={data.status.enabled}
          disabled={!data.servers.length || data.status.busy}
          label={t('proxy')}
          onChange={(v) => call(v ? 'proxy.enable' : 'proxy.disable').then(reload)}
        />
      </Row>
      {data.status.error === 'all-failed' && (
        <p className="notice error">
          <I.IconAlert size={14} /> {t('errorProxyText')}
        </p>
      )}

      <div className="proxy-table">
        {data.servers.map((p) =>
          form?.id === p.id ? (
            <ProxyForm key={p.id} initial={form} hasPassword={p.hasPassword} onDone={() => (setForm(null), reload())} />
          ) : (
            <div className={`proxy-row ${data.status.activeId === p.id ? 'active' : ''}`} key={p.id}>
              <span className="cc">{p.country || '??'}</span>
              <div className="pr-main">
                <div className="pr-name">
                  {p.name} {data.status.activeId === p.id && <span className="tag">{t('proxyOn')}</span>}
                </div>
                <div className="muted small mono">
                  {p.type}://{p.username ? `${p.username}@` : ''}
                  {p.host}:{p.port}
                </div>
              </div>
              <div className="pr-test small">
                {testing[p.id] ? (
                  <span className="muted">{t('proxyTesting')}</span>
                ) : p.lastError ? (
                  <span className="latency bad" title={p.lastError}>
                    ✕ {p.lastError}
                  </span>
                ) : p.lastLatency != null ? (
                  <span>
                    <span className={`latency ${p.lastLatency < 400 ? 'good' : p.lastLatency < 1200 ? 'mid' : 'bad'}`}>{p.lastLatency} ms</span>
                    {p.lastIp && <span className="muted"> · {t('proxyMyIp')} {p.lastIp}</span>}
                  </span>
                ) : null}
              </div>
              <button className="btn small" disabled={testing[p.id]} onClick={() => test(p.id)}>
                {t('proxyTest')}
              </button>
              <button
                className="icon-btn"
                title={t('edit')}
                onClick={() => setForm({ id: p.id, name: p.name, type: p.type, host: p.host, port: p.port, username: p.username ?? '', password: undefined, country: p.country ?? '' })}
              >
                <I.IconEdit size={15} />
              </button>
              <button className="icon-btn" title={t('delete')} onClick={() => confirm(t('proxyDeleteConfirm')) && call('proxy.remove', p.id).then(reload)}>
                <I.IconTrash size={15} />
              </button>
            </div>
          ),
        )}
        {!data.servers.length && !form && <p className="empty-state muted">{t('proxyNone')}</p>}
      </div>

      {form && !form.id && <ProxyForm initial={form} hasPassword={false} onDone={() => (setForm(null), reload())} />}
      {importing && <ImportForm onDone={() => (setImporting(false), reload())} />}

      <div className="actions-row">
        <button className="btn primary" onClick={() => (setForm({ ...EMPTY }), setImporting(false))}>
          <I.IconPlus size={14} /> {t('proxyAdd')}
        </button>
        <button className="btn" onClick={() => (setImporting(true), setForm(null))}>
          {t('proxyImport')}
        </button>
        <button className="btn" disabled={!data.servers.length} onClick={() => call('proxy.testAll').then(reload)}>
          {t('proxyTestAll')}
        </button>
      </div>

      <div className="sub-block">
        <label className="block-label">{t('proxyBypass')}</label>
        <textarea
          className="field"
          rows={3}
          placeholder={t('proxyBypassHint')}
          value={bypass ?? data.bypass.join('\n')}
          onChange={(e) => setBypass(e.target.value)}
          onBlur={() => bypass !== null && call('proxy.setBypass', bypass.split(/\r?\n/)).then(() => (setBypass(null), reload()))}
        />
      </div>

      <div className="tip">
        <I.IconInfo size={16} />
        <div>
          <strong>{t('proxyFreeTitle')}</strong>
          <p className="muted">{t('proxyFreeText')}</p>
        </div>
      </div>
    </section>
  );
}

function ProxyForm({ initial, hasPassword, onDone }: { initial: ProxyInput; hasPassword: boolean; onDone: () => void }) {
  const { t } = usePage();
  const [f, setF] = useState<ProxyInput>(initial);
  const [error, setError] = useState('');
  const up = (patch: Partial<ProxyInput>) => setF({ ...f, ...patch });
  return (
    <form
      className="editor proxy-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!f.host.trim() || !f.port || f.port > 65535) return setError(`${t('proxyHost')} / ${t('proxyPort')}`);
        const payload: ProxyInput = { ...f, port: Number(f.port) };
        if (f.id && !f.password) delete payload.password; // conserver le mot de passe existant
        call('proxy.save', payload).then(onDone);
      }}
    >
      <label>
        {t('proxyName')}
        <input className="field" value={f.name} placeholder="Webshare FR 1" onChange={(e) => up({ name: e.target.value })} />
      </label>
      <label>
        {t('proxyType')}
        <select className="field" value={f.type} onChange={(e) => up({ type: e.target.value as ProxyType })}>
          <option value="http">HTTP</option>
          <option value="https">HTTPS</option>
          <option value="socks5">SOCKS5</option>
          <option value="socks4">SOCKS4</option>
        </select>
      </label>
      <label className="grow">
        {t('proxyHost')}
        <input className="field" required value={f.host} placeholder="203.0.113.10" onChange={(e) => up({ host: e.target.value })} />
      </label>
      <label className="port">
        {t('proxyPort')}
        <input className="field" required type="number" min={1} max={65535} value={f.port || ''} onChange={(e) => up({ port: Number(e.target.value) })} />
      </label>
      <label>
        {t('proxyUser')}
        <input className="field" value={f.username ?? ''} autoComplete="off" onChange={(e) => up({ username: e.target.value })} />
      </label>
      <label>
        {t('proxyPass')}
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          value={f.password ?? ''}
          placeholder={hasPassword ? t('proxyPassKeep') : ''}
          onChange={(e) => up({ password: e.target.value })}
        />
      </label>
      <label className="port">
        {t('proxyCountry')}
        <input className="field" maxLength={2} value={f.country ?? ''} placeholder="FR" onChange={(e) => up({ country: e.target.value.toUpperCase() })} />
      </label>
      {error && <p className="notice error full">{error}</p>}
      <div className="editor-actions full">
        <button type="button" className="btn" onClick={onDone}>
          {t('cancel')}
        </button>
        <button className="btn primary">{t('save')}</button>
      </div>
    </form>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const { t } = usePage();
  const [text, setText] = useState('');
  const [type, setType] = useState<ProxyType>('http');
  const [msg, setMsg] = useState('');
  return (
    <div className="editor">
      <label className="full">
        {t('proxyImportHint')}
        <textarea className="field" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={'198.51.100.7:8080:user:pass\nsocks5://user:pass@203.0.113.5:1080'} />
      </label>
      <label>
        {t('proxyImportType')}
        <select className="field" value={type} onChange={(e) => setType(e.target.value as ProxyType)}>
          <option value="http">HTTP</option>
          <option value="https">HTTPS</option>
          <option value="socks5">SOCKS5</option>
          <option value="socks4">SOCKS4</option>
        </select>
      </label>
      {msg && <p className="notice full">{msg}</p>}
      <div className="editor-actions full">
        <button className="btn" onClick={onDone}>
          {t('close')}
        </button>
        <button className="btn primary" disabled={!text.trim()} onClick={() => call<number>('proxy.import', text, type).then((n) => (setMsg(t('proxyImported', { n })), setText('')))}>
          {t('proxyImport')}
        </button>
      </div>
    </div>
  );
}

// ============================================================================ Confidentialité
function Privacy() {
  const { t, settings: s, lang } = usePage();
  const [wl, setWl] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const perms = Object.entries(s.sitePermissions);
  return (
    <section className="card" id="privacy">
      <h2>{t('privacy')}</h2>
      <Row
        label={t('adblockEnable')}
        desc={s.adblock.lastUpdate ? t('adblockUpdated', { date: new Date(s.adblock.lastUpdate).toLocaleString(lang) }) : t('adblockLoading')}
      >
        <button className="btn small" disabled={updating} onClick={() => (setUpdating(true), call('adblock.update').finally(() => setUpdating(false)))}>
          {updating ? <span className="spinner" /> : null} {t('adblockUpdate')}
        </button>
        <Switch checked={s.adblock.enabled} label={t('adblockEnable')} onChange={(v) => set({ adblockEnabled: v })} />
      </Row>
      <div className="sub-block">
        <label className="block-label">{t('adblockWhitelist')}</label>
        <textarea
          className="field"
          rows={3}
          placeholder="exemple.fr"
          value={wl ?? s.adblock.whitelist.join('\n')}
          onChange={(e) => setWl(e.target.value)}
          onBlur={() => wl !== null && set({ adblockWhitelist: wl.split(/\r?\n/) }).then(() => setWl(null))}
        />
      </div>
      <Row label={t('thirdPartyCookies')}>
        <Switch checked={s.blockThirdPartyCookies} label={t('thirdPartyCookies')} onChange={(v) => set({ blockThirdPartyCookies: v })} />
      </Row>
      <Row label={t('dnt')}>
        <Switch checked={s.doNotTrack} label={t('dnt')} onChange={(v) => set({ doNotTrack: v })} />
      </Row>
      <Row label={t('blockPopups')} desc={s.popupAllow.length ? s.popupAllow.join(', ') : undefined}>
        {s.popupAllow.length > 0 && (
          <button className="btn small" onClick={() => set({ popupAllow: [] })}>
            {t('delete')}
          </button>
        )}
        <Switch checked={s.blockPopups} label={t('blockPopups')} onChange={(v) => set({ blockPopups: v })} />
      </Row>
      <Row label={t('javascript')}>
        <Switch checked={s.javascript} label={t('javascript')} onChange={(v) => set({ javascript: v })} />
      </Row>
      <div className="sub-block">
        <label className="block-label">{t('sitePermissions')}</label>
        {!perms.length && <p className="muted small">{t('noSitePermissions')}</p>}
        {perms.map(([origin, map]) => (
          <div className="perm-row" key={origin}>
            <span className="mono">{origin}</span>
            <span className="muted small">
              {Object.entries(map)
                .map(([p, d]) => `${t(`perm_${p}` as never) || p} : ${d === 'allow' ? t('permAllow') : t('permDeny')}`)
                .join(' · ')}
            </span>
            <button
              className="icon-btn"
              title={t('delete')}
              onClick={() => {
                const next = { ...s.sitePermissions };
                delete next[origin];
                void set({ sitePermissions: next });
              }}
            >
              <I.IconClose size={14} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function ClearData() {
  const { t } = usePage();
  const [o, setO] = useState({ range: 'hour', history: true, cookies: true, cache: true, downloads: false, permissions: false });
  const [done, setDone] = useState(false);
  const keys = ['history', 'cookies', 'cache', 'downloads', 'permissions'] as const;
  return (
    <section className="card" id="clear">
      <h2>{t('clearDataTitle')}</h2>
      <Row label={t('clearRange')} desc={t('clearRangeNote')}>
        <select className="field" value={o.range} onChange={(e) => setO({ ...o, range: e.target.value })}>
          {(['hour', 'day', 'week', 'all'] as const).map((r) => (
            <option key={r} value={r}>
              {t(`range_${r}`)}
            </option>
          ))}
        </select>
      </Row>
      <div className="checks">
        {keys.map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />
            {t(`clear_${k}`)}
          </label>
        ))}
      </div>
      <div className="actions-row">
        <button className="btn primary" onClick={() => call('clearData', o).then(() => setDone(true))}>
          {t('clearButton')}
        </button>
        {done && (
          <span className="ok-text">
            <I.IconCheck size={14} /> {t('cleared')}
          </span>
        )}
      </div>
    </section>
  );
}

function DownloadSettings() {
  const { t, settings: s } = usePage();
  return (
    <section className="card" id="downloads">
      <h2>{t('downloads')}</h2>
      <Row label={t('downloadDir')} desc={<span className="mono">{s.downloads.dir}</span>}>
        <button className="btn" onClick={() => call('downloads.chooseDir')}>
          {t('change')}
        </button>
      </Row>
      <Row label={t('downloadAsk')}>
        <Switch checked={s.downloads.ask} label={t('downloadAsk')} onChange={(v) => set({ downloadsAsk: v })} />
      </Row>
    </section>
  );
}

function About() {
  const { t } = usePage();
  const [info] = useLoad<{ version: string; chrome: string; electron: string }>(() => call('app.info'));
  return (
    <section className="card about" id="about">
      <Logo size={56} />
      <div>
        <h2>Raven</h2>
        <p className="muted">{info && t('version', { v: info.version })}</p>
        <p>{info && t('aboutText', { chrome: info.chrome })}</p>
      </div>
    </section>
  );
}
