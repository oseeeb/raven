import { useEffect, useState } from 'react';
import { call, useLoad, hostOf } from '../shared/api';
import * as I from '../shared/icons';
import { Logo, Favicon, usePage } from './common';

interface NewTabData {
  private: boolean;
  topSites: { url: string; title: string; host: string; favicon?: string }[];
  blockedTotal: number;
  engine: string;
  proxy: { enabled: boolean; name?: string; country?: string };
}

export function NewTab() {
  const { t } = usePage();
  const [data] = useLoad<NewTabData>(() => call('newtab.data'), ['proxy', 'settings']);
  const [q, setQ] = useState('');
  useEffect(() => {
    document.title = t('newTab');
  }, [t]);
  if (!data) return null;

  return (
    <div className={`newtab ${data.private ? 'is-private' : ''}`}>
      <div className="nt-center">
        {data.private ? (
          <div className="nt-private">
            <I.IconMask size={56} />
            <h1>{t('privateTitle')}</h1>
            <p>{t('privateText')}</p>
          </div>
        ) : (
          <div className="nt-logo">
            <Logo size={72} />
            <span>Raven</span>
          </div>
        )}
        <form
          className="nt-search"
          onSubmit={(e) => {
            e.preventDefault();
            if (q.trim()) void call('nav.go', q);
          }}
        >
          <I.IconSearch size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${t('newTabSearch')} — ${data.engine}`} aria-label={t('newTabSearch')} />
        </form>
        {data.topSites.length > 0 && (
          <div className="nt-sites" aria-label={t('topSites')}>
            {data.topSites.map((s) => (
              <a key={s.host} className="nt-site" href={s.url} title={s.title || s.url}>
                <span className="nt-site-icon">
                  <Favicon src={s.favicon} size={24} />
                </span>
                <span className="nt-site-title">{(s.title || s.host).replace(/^www\./, '')}</span>
              </a>
            ))}
          </div>
        )}
        <div className="nt-status">
          <span>
            <I.IconShield size={14} /> {t('blockedCount', { n: data.blockedTotal.toLocaleString() })}
          </span>
          <span className={data.proxy.enabled ? 'on' : ''}>
            <I.IconGlobe size={14} /> {data.proxy.enabled ? `${t('proxyOn')} · ${data.proxy.country ?? ''} ${data.proxy.name ?? ''}` : t('proxyOff')}
          </span>
        </div>
      </div>
    </div>
  );
}

export function Welcome() {
  const { t } = usePage();
  const [isWin, setIsWin] = useState(false);
  useEffect(() => {
    document.title = t('welcomeTitle');
    call<{ platform: string }>('app.info').then((i) => setIsWin(i.platform === 'win32'));
  }, [t]);
  const cards = [
    { icon: <I.IconGlobe size={26} />, title: t('welcomeProxyTitle'), text: t('welcomeProxyText') },
    { icon: <I.IconShield size={26} />, title: t('welcomeAdTitle'), text: t('welcomeAdText') },
    { icon: <I.IconMask size={26} />, title: t('welcomePrivateTitle'), text: t('welcomePrivateText') },
  ];
  return (
    <div className="welcome">
      <Logo size={96} />
      <h1>{t('welcomeTitle')}</h1>
      <div className="w-cards">
        {cards.map((c) => (
          <div className="w-card" key={c.title}>
            <div className="w-icon">{c.icon}</div>
            <h3>{c.title}</h3>
            <p className="muted">{c.text}</p>
          </div>
        ))}
      </div>
      <div className="w-actions">
        {isWin && (
          <button className="btn" onClick={() => call('defaultBrowser.open')}>
            {t('welcomeDefault')}
          </button>
        )}
        <a className="btn" href="raven://settings/#proxy-add">
          <I.IconPlus size={14} /> {t('welcomeAddProxy')}
        </a>
        <a className="btn primary" href="raven://newtab/">
          {t('welcomeStart')}
        </a>
      </div>
    </div>
  );
}

const PROXY_CODES = new Set([-130, -111, -115, -127, -336, -215, -129]);

export function ErrorPage() {
  const { t } = usePage();
  const p = new URLSearchParams(location.search);
  const code = p.get('code') ?? '';
  const url = p.get('url') ?? '';
  const desc = p.get('desc') ?? '';
  const n = Number(code);
  let title = t('errorTitle');
  let text = t('errorGeneric');
  let kind = 'generic';
  if (n <= -200 && n > -300) [title, text, kind] = [t('errorCert'), t('errorCertText'), 'cert'];
  else if (PROXY_CODES.has(n)) [title, text, kind] = [t('errorProxy'), t('errorProxyText'), 'proxy'];
  else if (n === -105 || n === -137) text = t('errorDns');
  else if (n === -106) text = t('errorOffline');
  useEffect(() => {
    document.title = hostOf(url) || title;
  }, [url, title]);
  return (
    <div className={`error-page ${kind}`}>
      <div className="err-icon">{kind === 'cert' ? <I.IconLock size={44} /> : <I.IconAlert size={44} />}</div>
      <h1>{title}</h1>
      <p className="err-host">{hostOf(url) || url}</p>
      <p className="muted">{text}</p>
      <code className="err-code">{desc || code}</code>
      <div className="w-actions">
        {kind === 'proxy' && (
          <a className="btn" href="raven://settings/#proxy">
            {t('proxyManage')}
          </a>
        )}
        {kind !== 'cert' && (
          <button className="btn primary" onClick={() => (location.href = url)}>
            {t('retry')}
          </button>
        )}
      </div>
    </div>
  );
}
