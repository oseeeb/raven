import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { call, useRavenEvent, useTranslator, hostOf } from '../shared/api';
import * as I from '../shared/icons';
import logoUrl from '../shared/raven.svg';
import type { BookmarkNode, GroupColor, ProxyServerView, Suggestion, TabGroup, TabState, WindowState } from '../../shared/types';
import type { I18nKey } from '../../shared/i18n';

type T = (k: I18nKey, vars?: Record<string, string | number>) => string;

interface ProxyPayload {
  servers: ProxyServerView[];
  selected: string;
  status: { enabled: boolean; busy: boolean; activeId?: string; error?: string };
}

const isPrivate = new URLSearchParams(location.search).has('private');
if (isPrivate) document.documentElement.classList.add('private');

function displayUrl(url: string): string {
  if (!url || url.startsWith('raven://newtab')) return '';
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

export function latencyClass(ms?: number | null) {
  if (ms == null) return '';
  return ms < 400 ? 'good' : ms < 1200 ? 'mid' : 'bad';
}

// ============================================================================ App
export default function App() {
  const [st, setSt] = useState<WindowState | null>(null);
  const [panel, setPanel] = useState<null | 'proxy' | 'adblock'>(null);
  const [suggesting, setSuggesting] = useState(false);
  const topRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const t = useTranslator(st?.lang ?? 'fr');

  useRavenEvent((e, p) => {
    if (e === 'state') setSt(p as WindowState);
    if (e === 'focus-address') {
      setPanel(null);
      addressRef.current?.focus();
      addressRef.current?.select();
    }
    if (e === 'focus-find') setTimeout(() => (findRef.current?.focus(), findRef.current?.select()), 30);
  });

  const overlay = panel !== null || suggesting;
  useLayoutEffect(() => {
    const el = topRef.current;
    if (!el) return;
    const report = () => void call('layout', { top: el.offsetHeight, overlay });
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [overlay, !!st]);

  if (!st) return null;
  const active = st.tabs.find((x) => x.id === st.activeId);

  return (
    <>
      <div className="top" ref={topRef}>
        <TabStrip st={st} t={t} />
        <div className="toolbar">
          <button className="icon-btn" title={`${t('back')} (Alt+←)`} disabled={!active?.canGoBack} onClick={() => call('nav.back')}>
            <I.IconBack />
          </button>
          <button className="icon-btn" title={`${t('forward')} (Alt+→)`} disabled={!active?.canGoForward} onClick={() => call('nav.forward')}>
            <I.IconForward />
          </button>
          {active?.loading ? (
            <button className="icon-btn" title={t('stop')} onClick={() => call('nav.stop')}>
              <I.IconClose />
            </button>
          ) : (
            <button className="icon-btn" title={`${t('reload')} (F5)`} onClick={() => call('nav.reload')}>
              <I.IconReload />
            </button>
          )}
          <button className="icon-btn" title={t('home')} onClick={() => call('nav.home')}>
            <I.IconHome />
          </button>
          <AddressBar tab={active} st={st} t={t} inputRef={addressRef} onSuggesting={setSuggesting} />
          <button
            className={`tool-pill adblock ${!st.adblock.enabled || st.adblock.siteDisabled ? 'off' : ''}`}
            title={t('adblock')}
            onClick={() => setPanel(panel === 'adblock' ? null : 'adblock')}
          >
            {st.adblock.enabled && !st.adblock.siteDisabled ? <I.IconShield /> : <I.IconShieldOff />}
            {st.adblock.enabled && !st.adblock.siteDisabled && (active?.blocked ?? 0) > 0 && <span className="count">{active!.blocked > 99 ? '99+' : active!.blocked}</span>}
          </button>
          <button
            className={`tool-pill proxy ${st.proxy.enabled ? 'on' : ''}`}
            title={st.proxy.enabled ? `${t('proxyOn')} : ${st.proxy.name}` : t('proxyOff')}
            onClick={() => setPanel(panel === 'proxy' ? null : 'proxy')}
          >
            {st.proxy.busy ? <span className="spinner" /> : <I.IconGlobe />}
            <span className="label">{st.proxy.enabled ? st.proxy.country || st.proxy.type?.toUpperCase() : 'OFF'}</span>
          </button>
          {st.downloadsActive > 0 && (
            <button className="icon-btn dl-active" title={t('downloads')} onClick={() => call('openInternal', 'downloads')}>
              <I.IconDownload />
              <span className="badge">{st.downloadsActive}</span>
            </button>
          )}
          <button
            className="icon-btn"
            title={t('settings')}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              void call('menu.main', r.right - 260, r.bottom + 2);
            }}
          >
            <I.IconMenu />
          </button>
        </div>
        {st.showBookmarksBar && <BookmarksBar items={st.bookmarksBar} t={t} />}
        {st.infobars.map((ib) => (
          <div className={`infobar ${ib.kind}`} key={ib.id}>
            {ib.kind === 'proxy-failed' ? <I.IconAlert /> : ib.kind === 'download' ? <I.IconDownload /> : <I.IconInfo />}
            <span className="text">{ib.text}</span>
            {ib.actions.map((a) => (
              <button key={a.id} className={`btn small ${a.primary ? 'primary' : ''}`} onClick={() => call('infobar', ib.id, a.id)}>
                {a.label}
              </button>
            ))}
            <button className="icon-btn" title={t('close')} onClick={() => call('infobar', ib.id, 'dismiss')}>
              <I.IconClose size={14} />
            </button>
          </div>
        ))}
        {st.find.active && <FindBar st={st} t={t} inputRef={findRef} />}
      </div>
      {overlay && <div className="backdrop" onMouseDown={() => setPanel(null)} />}
      {panel === 'proxy' && <ProxyPanel st={st} t={t} close={() => setPanel(null)} />}
      {panel === 'adblock' && <AdblockPanel st={st} tab={active} t={t} />}
    </>
  );
}

// ============================================================================ Onglets
export const GROUP_HEX: Record<GroupColor, string> = {
  grey: '#5f6368',
  blue: '#1a73e8',
  red: '#d93025',
  yellow: '#f9ab00',
  green: '#1e8e3e',
  pink: '#d01884',
  purple: '#9334e6',
  cyan: '#007b83',
  orange: '#fa903e',
};
const DARK_TEXT = new Set<GroupColor>(['yellow', 'orange']);

function TabStrip({ st, t }: { st: WindowState; t: T }) {
  const [dragId, setDragId] = useState<number | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  useRavenEvent((e, p) => {
    if (e === 'edit-group') setEditing(p as string);
  });
  const groups = new Map(st.groups.map((g) => [g.id, g]));
  const items: React.ReactNode[] = [];
  st.tabs.forEach((tab, i) => {
    const g = tab.groupId ? groups.get(tab.groupId) : undefined;
    if (g && st.tabs[i - 1]?.groupId !== g.id) {
      const count = st.tabs.filter((x) => x.groupId === g.id).length;
      items.push(
        <GroupChip
          key={`g-${g.id}`}
          group={g}
          count={count}
          editing={editing === g.id}
          t={t}
          onDone={() => setEditing(null)}
          onEdit={() => setEditing(g.id)}
          onDragOver={(e) => {
            if (dragId === null) return;
            e.preventDefault();
            if (dragId !== tab.id) void call('tab.move', dragId, i);
          }}
        />,
      );
    }
    if (g?.collapsed) return;
    items.push(
      <div
        key={tab.id}
        role="tab"
        aria-selected={tab.id === st.activeId}
        className={`tab ${tab.id === st.activeId ? 'active' : ''} ${dragId === tab.id ? 'dragging' : ''} ${g ? 'grouped' : ''}`}
        style={g ? ({ '--group': GROUP_HEX[g.color] } as React.CSSProperties) : undefined}
        title={g ? `${tab.title}\n${g.title || t('groupUnnamed')}` : tab.title}
        draggable
        onDragStart={(e) => {
          setDragId(tab.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => setDragId(null)}
        onDragOver={(e) => {
          if (dragId === null) return;
          e.preventDefault();
          if (dragId !== tab.id) void call('tab.move', dragId, i);
        }}
        onMouseDown={(e) => {
          if (e.button === 0) void call('tab.activate', tab.id);
        }}
        onAuxClick={(e) => {
          if (e.button === 1) void call('tab.close', tab.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          void call('tab.menu', tab.id, e.clientX, e.clientY);
        }}
      >
        <TabIcon tab={tab} />
        <span className="tab-title">{tab.title}</span>
        {(tab.audible || tab.muted) && (
          <button
            className="tab-audio"
            title={tab.muted ? t('unmuteTab') : t('muteTab')}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => call('tab.mute', tab.id)}
          >
            {tab.muted ? <I.IconMute size={14} /> : <I.IconVolume size={14} />}
          </button>
        )}
        <button
          className="tab-close"
          title={`${t('closeTab')} (Ctrl+W)`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => call('tab.close', tab.id)}
        >
          <I.IconClose size={13} />
        </button>
      </div>,
    );
  });
  return (
    <div className="strip">
      {st.private && (
        <div className="private-badge" title={t('privateWindow')}>
          <I.IconMask size={18} />
        </div>
      )}
      <div className="tabs" role="tablist">
        {items}
        <button className="icon-btn newtab" title={`${t('newTab')} (Ctrl+T)`} onClick={() => call('tab.new')}>
          <I.IconPlus />
        </button>
      </div>
      <div className="drag-space" />
    </div>
  );
}

/** Étiquette d'un groupe : clic = réduire/développer, double-clic = renommer, clic droit = menu. */
function GroupChip({
  group,
  count,
  editing,
  t,
  onDone,
  onEdit,
  onDragOver,
}: {
  group: TabGroup;
  count: number;
  editing: boolean;
  t: T;
  onDone: () => void;
  onEdit: () => void;
  onDragOver: (e: React.DragEvent) => void;
}) {
  const [value, setValue] = useState(group.title);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) {
      setValue(group.title);
      setTimeout(() => (inputRef.current?.focus(), inputRef.current?.select()), 20);
    }
  }, [editing]);
  const style = { background: GROUP_HEX[group.color], color: DARK_TEXT.has(group.color) ? '#202124' : '#fff' };
  const label = group.title;
  const commit = () => {
    void call('group.rename', group.id, value);
    onDone();
  };
  return (
    <div
      className={`group-chip ${group.collapsed ? 'collapsed' : ''} ${label ? '' : 'empty'}`}
      style={{ '--group': GROUP_HEX[group.color] } as React.CSSProperties}
      onDragOver={onDragOver}
    >
      {editing ? (
        <input
          ref={inputRef}
          className="group-input"
          style={style}
          value={value}
          placeholder={t('groupNamePlaceholder')}
          aria-label={t('groupRename')}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') onDone();
          }}
        />
      ) : (
        <button
          className="group-label"
          style={style}
          title={`${group.title || t('groupUnnamed')} — ${t('groupTabs', { n: count })}\n${group.collapsed ? t('groupExpand') : t('groupCollapse')}`}
          aria-expanded={!group.collapsed}
          onClick={() => call('group.toggle', group.id)}
          onDoubleClick={(e) => {
            e.preventDefault();
            onEdit();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            void call('group.menu', group.id, e.clientX, e.clientY);
          }}
        >
          {label}
          {group.collapsed && <span className="group-count">{count}</span>}
        </button>
      )}
    </div>
  );
}

function TabIcon({ tab }: { tab: TabState }) {
  if (tab.loading) return <span className="spinner tab-icon" />;
  if (tab.url.startsWith('raven://')) return <img className="tab-icon" src={logoUrl} alt="" />;
  if (tab.favicon) return <img className="tab-icon" src={tab.favicon} alt="" />;
  return <I.IconGlobe className="tab-icon" size={16} />;
}

// ============================================================================ Barre d'adresse
function AddressBar({
  tab,
  st,
  t,
  inputRef,
  onSuggesting,
}: {
  tab?: TabState;
  st: WindowState;
  t: T;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onSuggesting: (v: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [sel, setSel] = useState(-1);
  const url = tab?.url ?? '';

  useEffect(() => {
    if (!editing) setText(displayUrl(url));
  }, [url, editing, tab?.id]);

  const items = useMemo<Suggestion[]>(() => {
    const q = text.trim();
    if (!editing || !q) return [];
    return [{ url: q, title: q, kind: 'search' }, ...suggestions.filter((s) => s.url !== q)];
  }, [editing, text, suggestions]);

  useEffect(() => onSuggesting(items.length > 1), [items.length > 1]);

  const go = (value: string, newTab = false) => {
    setEditing(false);
    setSuggestions([]);
    inputRef.current?.blur();
    void call(newTab ? 'nav.newTabWith' : 'nav.go', value);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const s = sel > 0 ? items[sel] : undefined;
      go(s ? s.url : text, e.altKey);
    } else if (e.key === 'Escape') {
      setEditing(false);
      setText(displayUrl(url));
      setSuggestions([]);
      inputRef.current?.blur();
      void call('focusPage');
    } else if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault();
      setSel((s) => Math.min(items.length - 1, s + 1));
    } else if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    }
  };

  const insecure = tab?.security === 'insecure';
  const secIcon =
    tab?.security === 'secure' ? (
      <span className="sec secure" title={t('securitySecure')}>
        <I.IconLock size={14} />
      </span>
    ) : tab?.security === 'internal' ? (
      <span className="sec" title={t('securityInternal')}>
        <img src={logoUrl} width={16} height={16} alt="" />
      </span>
    ) : insecure || tab?.security === 'error' ? (
      <span className={`sec ${tab?.security === 'error' ? 'error' : 'insecure'}`} title={st.proxy.enabled && insecure ? t('proxyHttpWarning') : t('securityInsecure')}>
        <I.IconAlert size={14} />
      </span>
    ) : (
      <span className="sec">
        <I.IconSearch size={14} />
      </span>
    );

  const bookmarkable = /^https?:/.test(url);
  return (
    <div className={`address ${editing ? 'editing' : ''}`}>
      {editing ? <span className="sec"><I.IconSearch size={14} /></span> : secIcon}
      <input
        ref={inputRef}
        value={text}
        spellCheck={false}
        placeholder={t('searchOrUrl')}
        aria-label={t('searchOrUrl')}
        onFocus={(e) => {
          setEditing(true);
          e.currentTarget.select();
        }}
        onBlur={() => {
          setEditing(false);
          setSuggestions([]);
        }}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          setSel(0);
          call<Suggestion[]>('suggest', v).then(setSuggestions);
        }}
        onKeyDown={onKey}
      />
      {tab && tab.zoom !== 100 && !editing && (
        <button className="zoom-chip" title="Ctrl+0" onClick={() => call('zoom', 'reset')}>
          {tab.zoom} %
        </button>
      )}
      {bookmarkable && !editing && (
        <button className={`icon-btn star ${tab?.bookmarked ? 'on' : ''}`} title={`${tab?.bookmarked ? t('removeBookmark') : t('bookmarkPage')} (Ctrl+D)`} onClick={() => call('bookmark.toggle')}>
          <I.IconStar filled={tab?.bookmarked} size={15} />
        </button>
      )}
      {items.length > 1 && (
        <div className="suggestions" role="listbox">
          {items.map((s, i) => (
            <div
              key={s.kind + s.url}
              role="option"
              aria-selected={i === sel}
              className={`suggestion ${i === sel ? 'sel' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                go(s.url);
              }}
              onMouseEnter={() => setSel(i)}
            >
              {s.kind === 'search' ? <I.IconSearch size={15} /> : s.kind === 'bookmark' ? <I.IconStar size={15} /> : <I.IconHistory size={15} />}
              <span className="s-title">{s.kind === 'search' ? s.title : s.title || s.url}</span>
              {s.kind !== 'search' && <span className="s-url">{displayUrl(s.url)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================ Favoris
function BookmarksBar({ items, t }: { items: BookmarkNode[]; t: T }) {
  const [icons, setIcons] = useState<Record<string, string>>({});
  useEffect(() => {
    const hosts = items.filter((b) => b.url).map((b) => hostOf(b.url!));
    if (hosts.length) call<Record<string, string>>('favicons', hosts).then(setIcons);
  }, [items]);
  return (
    <div className="bookmarks-bar">
      {items.length === 0 && <span className="muted empty">{t('bookmarksEmpty')}</span>}
      {items.map((b) =>
        b.url === null ? (
          <button
            key={b.id}
            className="bm"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              void call('bookmark.folderMenu', b.id, r.left, r.bottom);
            }}
          >
            <I.IconFolder size={14} />
            <span>{b.title}</span>
          </button>
        ) : (
          <button
            key={b.id}
            className="bm"
            title={`${b.title}\n${b.url}`}
            onClick={(e) => call('bookmark.open', b.url, e.ctrlKey)}
            onAuxClick={(e) => e.button === 1 && call('bookmark.open', b.url, true)}
          >
            {icons[hostOf(b.url)] ? <img src={icons[hostOf(b.url)]} width={14} height={14} alt="" /> : <I.IconGlobe size={14} />}
            <span>{b.title || b.url}</span>
          </button>
        ),
      )}
    </div>
  );
}

// ============================================================================ Recherche dans la page
function FindBar({ st, t, inputRef }: { st: WindowState; t: T; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const [text, setText] = useState('');
  const close = () => {
    void call('find.stop');
    void call('focusPage');
  };
  return (
    <div className="findbar">
      <I.IconSearch size={14} />
      <input
        ref={inputRef}
        autoFocus
        value={text}
        placeholder={t('findPlaceholder')}
        onChange={(e) => {
          setText(e.target.value);
          void call('find', e.target.value, true, false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void call('find', text, !e.shiftKey, true);
          if (e.key === 'Escape') close();
        }}
      />
      <span className="find-count muted">{text ? (st.find.matches ? `${st.find.current}/${st.find.matches}` : t('findNoResult')) : ''}</span>
      <button className="icon-btn" onClick={() => call('find', text, false, true)} disabled={!text}>
        <I.IconUp size={15} />
      </button>
      <button className="icon-btn" onClick={() => call('find', text, true, true)} disabled={!text}>
        <I.IconDown size={15} />
      </button>
      <button className="icon-btn" title={t('close')} onClick={close}>
        <I.IconClose size={15} />
      </button>
    </div>
  );
}

// ============================================================================ Panneau proxy
function ProxyPanel({ st, t, close }: { st: WindowState; t: T; close: () => void }) {
  const [data, setData] = useState<ProxyPayload>();
  const [testing, setTesting] = useState(false);
  const load = () => call<ProxyPayload>('proxy.list').then(setData);
  useEffect(() => void load(), []);
  useRavenEvent((e) => e === 'proxy' && void load());
  if (!data) return null;

  const enabled = data.status.enabled;
  const active = data.servers.find((p) => p.id === data.status.activeId);
  const select = (id: string) => call<ProxyPayload>('proxy.enable', id).then(setData);
  const manage = (hash = '#proxy') => {
    void call('openInternal', 'settings', hash);
    close();
  };

  return (
    <div className="popover proxy-panel" role="dialog" aria-label={t('proxy')}>
      <div className="pp-head">
        <div>
          <div className="pp-title">{t('proxy')}</div>
          <div className="muted small">{enabled && active ? `${active.name}${active.lastIp ? ' · ' + active.lastIp : ''}` : t('proxyOff')}</div>
        </div>
        {data.status.busy && <span className="spinner" />}
        <button
          className="switch"
          role="switch"
          aria-checked={enabled}
          aria-label={t('proxy')}
          disabled={data.status.busy || !data.servers.length}
          onClick={() => (enabled ? call<ProxyPayload>('proxy.disable') : call<ProxyPayload>('proxy.enable')).then(setData)}
        />
      </div>
      {data.status.error === 'all-failed' && <div className="pp-error"><I.IconAlert size={14} /> {t('errorProxyText')}</div>}
      {data.servers.length === 0 ? (
        <div className="pp-empty">
          <p className="muted">{t('proxyNone')}</p>
          <button className="btn primary" onClick={() => manage('#proxy-add')}>
            <I.IconPlus size={14} /> {t('proxyAdd')}
          </button>
        </div>
      ) : (
        <div className="pp-list" role="radiogroup">
          <button className={`pp-row ${data.selected === 'auto' ? 'sel' : ''}`} role="radio" aria-checked={data.selected === 'auto'} onClick={() => select('auto')}>
            <span className="cc">
              <I.IconZap size={12} />
            </span>
            <span className="pp-name">{t('proxyAuto')}</span>
            {enabled && data.selected === 'auto' && <I.IconCheck size={15} className="pp-check" />}
          </button>
          {data.servers.map((p) => (
            <button
              key={p.id}
              className={`pp-row ${data.selected === p.id ? 'sel' : ''}`}
              role="radio"
              aria-checked={data.selected === p.id}
              onClick={() => select(p.id)}
              title={`${p.type}://${p.host}:${p.port}`}
            >
              <span className="cc">{p.country || '??'}</span>
              <span className="pp-name">{p.name}</span>
              <span className={`latency ${p.lastError ? 'bad' : latencyClass(p.lastLatency)}`}>
                {p.lastError ? '✕' : p.lastLatency != null ? `${p.lastLatency} ms` : '—'}
              </span>
              {enabled && data.status.activeId === p.id && <I.IconCheck size={15} className="pp-check" />}
            </button>
          ))}
        </div>
      )}
      <div className="pp-foot">
        <button
          className="btn small"
          disabled={testing || !data.servers.length}
          onClick={() => {
            setTesting(true);
            call<ProxyPayload>('proxy.testAll').then((d) => (setData(d), setTesting(false)));
          }}
        >
          {testing ? t('proxyTesting') : t('proxyTestAll')}
        </button>
        <button className="btn small" onClick={() => manage()}>
          {t('proxyManage')}
        </button>
      </div>
      <p className="muted small pp-note">{t('proxyOnlyRaven')}</p>
    </div>
  );
}

// ============================================================================ Panneau bloqueur
function AdblockPanel({ st, tab, t }: { st: WindowState; tab?: TabState; t: T }) {
  const host = tab ? hostOf(tab.url) : '';
  return (
    <div className="popover adblock-panel" role="dialog" aria-label={t('adblock')}>
      <div className="pp-head">
        <div>
          <div className="pp-title">{t('adblock')}</div>
          <div className="muted small">{!st.adblock.ready ? t('adblockLoading') : st.adblock.siteDisabled ? t('adblockSiteOff') : t('adblockOn')}</div>
        </div>
        <button className="switch" role="switch" aria-checked={st.adblock.enabled} aria-label={t('adblock')} onClick={() => call('adblock.toggle')} />
      </div>
      <div className="ab-stats">
        <div>
          <strong>{st.adblock.siteDisabled ? 0 : (tab?.blocked ?? 0)}</strong>
          <span className="muted">{t('adblockBlockedPage')}</span>
        </div>
        <div>
          <strong>{st.adblock.total.toLocaleString()}</strong>
          <span className="muted">{t('adblockBlockedTotal')}</span>
        </div>
      </div>
      {host && st.adblock.enabled && (
        <button className="btn" onClick={() => call('adblock.toggleSite')}>
          {st.adblock.siteDisabled ? t('adblockEnableSite') : t('adblockDisableSite')} — {host.replace(/^www\./, '')}
        </button>
      )}
    </div>
  );
}

