import { useEffect, useMemo, useState } from 'react';
import { call, useLoad, hostOf, formatBytes } from '../shared/api';
import * as I from '../shared/icons';
import { Shell, Favicon, usePage } from './common';
import type { BookmarkNode, DownloadInfo, HistoryEntry } from '../../shared/types';

function useFavicons(urls: string[]) {
  const [icons, setIcons] = useState<Record<string, string>>({});
  const key = useMemo(() => [...new Set(urls.map(hostOf))].sort().join(','), [urls]);
  useEffect(() => {
    if (key) call<Record<string, string>>('favicons', key.split(',')).then(setIcons);
  }, [key]);
  return icons;
}

// ============================================================================ Historique
export function History() {
  const { t, lang } = usePage();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [more, setMore] = useState(false);
  const icons = useFavicons(items.map((i) => i.url));

  const load = (reset: boolean) => {
    const offset = reset ? 0 : items.length;
    call<HistoryEntry[]>('history.list', q, offset).then((rows) => {
      setItems(reset ? rows : [...items, ...rows]);
      setMore(rows.length === 100);
    });
  };
  useEffect(() => {
    document.title = t('history');
  }, [t]);
  useEffect(() => {
    const id = setTimeout(() => load(true), 150);
    return () => clearTimeout(id);
  }, [q]);

  const groups = useMemo(() => {
    const out: { label: string; rows: HistoryEntry[] }[] = [];
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86400e3).toDateString();
    for (const it of items) {
      const d = new Date(it.visitTime);
      const ds = d.toDateString();
      const label = ds === today ? t('today') : ds === yesterday ? t('yesterday') : d.toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      if (out.at(-1)?.label !== label) out.push({ label, rows: [] });
      out.at(-1)!.rows.push(it);
    }
    return out;
  }, [items, lang, t]);

  return (
    <Shell current="history">
      <header className="page-head">
        <h1>{t('history')}</h1>
        <div className="search-field">
          <I.IconSearch size={15} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('historySearch')} />
        </div>
        <button
          className="btn danger"
          disabled={!items.length}
          onClick={() => {
            if (confirm(t('historyClearAll') + ' ?')) call('history.clearAll').then(() => load(true));
          }}
        >
          {t('historyClearAll')}
        </button>
      </header>
      {!items.length && <p className="empty-state muted">{t('historyEmpty')}</p>}
      {groups.map((g) => (
        <section key={g.label} className="card list">
          <h2 className="group-label">{g.label}</h2>
          {g.rows.map((it) => (
            <div className="list-row" key={it.id}>
              <span className="time muted">{new Date(it.visitTime).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}</span>
              <Favicon src={icons[hostOf(it.url)]} />
              <a className="row-title" href={it.url} title={it.url}>
                {it.title || it.url}
              </a>
              <span className="row-host muted">{hostOf(it.url)}</span>
              <button
                className="icon-btn row-action"
                title={t('delete')}
                onClick={() => call('history.delete', [it.id]).then(() => setItems(items.filter((x) => x.id !== it.id)))}
              >
                <I.IconClose size={15} />
              </button>
            </div>
          ))}
        </section>
      ))}
      {more && (
        <button className="btn load-more" onClick={() => load(false)}>
          {t('loadMore')}
        </button>
      )}
    </Shell>
  );
}

// ============================================================================ Favoris
const BAR = 1;
const OTHER = 2;

export function Bookmarks() {
  const { t } = usePage();
  const [folder, setFolder] = useState(BAR);
  const [editing, setEditing] = useState<number | 'new-folder' | null>(null);
  const [msg, setMsg] = useState('');
  const [items, reload] = useLoad<BookmarkNode[]>(() => call('bookmarks.list', folder), [], [folder]);
  const [folders, reloadFolders] = useLoad<BookmarkNode[]>(() => call('bookmarks.folders'));
  const icons = useFavicons((items ?? []).filter((b) => b.url).map((b) => b.url!));
  useEffect(() => {
    document.title = t('bookmarks');
  }, [t]);

  const folderName = (f: BookmarkNode) => (f.id === BAR ? t('bookmarksBar') : f.id === OTHER ? t('otherBookmarks') : f.title);
  const refresh = () => (reload(), reloadFolders());

  const tree = useMemo(() => {
    const list = folders ?? [];
    const out: { f: BookmarkNode; depth: number }[] = [];
    const walk = (parent: number | null, depth: number) => {
      for (const f of list.filter((x) => x.parentId === parent)) {
        out.push({ f, depth });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [folders]);

  const sub = (
    <div className="folder-tree">
      {tree.map(({ f, depth }) => (
        <button key={f.id} className={`folder ${folder === f.id ? 'active' : ''}`} style={{ paddingLeft: 12 + depth * 14 }} onClick={() => (setFolder(f.id), setEditing(null))}>
          <I.IconFolder size={15} /> {folderName(f)}
        </button>
      ))}
    </div>
  );

  return (
    <Shell current="bookmarks" sub={sub}>
      <header className="page-head">
        <h1>{t('bookmarks')}</h1>
        <div className="spacer" />
        <button className="btn" onClick={() => setEditing('new-folder')}>
          <I.IconPlus size={14} /> {t('newFolder')}
        </button>
        <button className="btn" onClick={() => call<number>('bookmarks.import').then((n) => n >= 0 && (setMsg(t('bookmarksImported', { n })), refresh()))}>
          {t('bookmarksImport')}
        </button>
        <button className="btn" onClick={() => call('bookmarks.export')}>
          {t('bookmarksExport')}
        </button>
      </header>
      {msg && <p className="notice">{msg}</p>}
      <section className="card list">
        {editing === 'new-folder' && (
          <BookmarkEditor
            initial={{ title: '', url: null }}
            folders={tree}
            folderName={folderName}
            parentId={folder}
            onCancel={() => setEditing(null)}
            onSave={(title, _url, parentId) => call('bookmarks.add', parentId, title || t('newFolder'), null).then(() => (setEditing(null), refresh()))}
          />
        )}
        {items && !items.length && editing !== 'new-folder' && <p className="empty-state muted">{t('bookmarksEmpty')}</p>}
        {items?.map((b) =>
          editing === b.id ? (
            <BookmarkEditor
              key={b.id}
              initial={b}
              folders={tree.filter((x) => x.f.id !== b.id)}
              folderName={folderName}
              parentId={b.parentId ?? folder}
              onCancel={() => setEditing(null)}
              onSave={(title, url, parentId) => call('bookmarks.update', b.id, { title, url: url ?? undefined, parentId }).then(() => (setEditing(null), refresh()))}
            />
          ) : (
            <div className="list-row" key={b.id}>
              {b.url === null ? <I.IconFolder size={16} className="fav" /> : <Favicon src={icons[hostOf(b.url)]} />}
              {b.url === null ? (
                <button className="row-title linklike" onClick={() => setFolder(b.id)}>
                  {b.title}
                </button>
              ) : (
                <a className="row-title" href={b.url} title={b.url}>
                  {b.title || b.url}
                </a>
              )}
              <span className="row-host muted">{b.url ? hostOf(b.url) : ''}</span>
              <button className="icon-btn row-action" title={t('edit')} onClick={() => setEditing(b.id)}>
                <I.IconEdit size={15} />
              </button>
              <button className="icon-btn row-action" title={t('delete')} onClick={() => call('bookmarks.delete', b.id).then(refresh)}>
                <I.IconTrash size={15} />
              </button>
            </div>
          ),
        )}
      </section>
    </Shell>
  );
}

function BookmarkEditor({
  initial,
  folders,
  folderName,
  parentId,
  onSave,
  onCancel,
}: {
  initial: { title: string; url: string | null };
  folders: { f: BookmarkNode; depth: number }[];
  folderName: (f: BookmarkNode) => string;
  parentId: number;
  onSave: (title: string, url: string | null, parentId: number) => void;
  onCancel: () => void;
}) {
  const { t } = usePage();
  const [title, setTitle] = useState(initial.title);
  const [url, setUrl] = useState(initial.url ?? '');
  const [parent, setParent] = useState(parentId);
  return (
    <form
      className="editor"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(title.trim(), initial.url === null ? null : url.trim(), parent);
      }}
    >
      <label>
        {initial.url === null ? t('folderName') : t('title')}
        <input className="field" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      {initial.url !== null && (
        <label>
          {t('address')}
          <input className="field" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
      )}
      <label>
        {t('moveTo')}
        <select className="field" value={parent} onChange={(e) => setParent(Number(e.target.value))}>
          {folders.map(({ f, depth }) => (
            <option key={f.id} value={f.id}>
              {' '.repeat(depth * 3)}
              {folderName(f)}
            </option>
          ))}
        </select>
      </label>
      <div className="editor-actions">
        <button type="button" className="btn" onClick={onCancel}>
          {t('cancel')}
        </button>
        <button className="btn primary">{t('save')}</button>
      </div>
    </form>
  );
}

// ============================================================================ Téléchargements
export function Downloads() {
  const { t } = usePage();
  const [items] = useLoad<DownloadInfo[]>(() => call('downloads.list'), ['downloads']);
  useEffect(() => {
    document.title = t('downloads');
  }, [t]);
  return (
    <Shell current="downloads">
      <header className="page-head">
        <h1>{t('downloads')}</h1>
        <div className="spacer" />
        <button className="btn" disabled={!items?.length} onClick={() => call('downloads.clear')}>
          {t('downloadsClear')}
        </button>
      </header>
      {items && !items.length && <p className="empty-state muted">{t('downloadsEmpty')}</p>}
      {!!items?.length && (
        <section className="card list">
          {items.map((d) => {
            const pct = d.total > 0 ? Math.round((d.received / d.total) * 100) : 0;
            const live = d.state === 'progressing' || d.state === 'paused';
            return (
              <div className="dl-row" key={d.id}>
                <div className="dl-icon">
                  <I.IconDownload size={18} />
                </div>
                <div className="dl-main">
                  {d.state === 'completed' ? (
                    <button className="row-title linklike" onClick={() => call('downloads.open', d.id)}>
                      {d.filename}
                    </button>
                  ) : (
                    <span className={`row-title ${d.state === 'cancelled' || d.state === 'interrupted' ? 'strike' : ''}`}>{d.filename}</span>
                  )}
                  <div className="muted small">
                    {t(`dl_${d.state}`)} · {live ? `${formatBytes(d.received)} / ${formatBytes(d.total)}` : formatBytes(d.total || d.received)} · {hostOf(d.url)}
                  </div>
                  {live && (
                    <div className="progress">
                      <div style={{ width: `${d.total > 0 ? pct : 30}%` }} className={d.total > 0 ? '' : 'indeterminate'} />
                    </div>
                  )}
                </div>
                <div className="dl-actions">
                  {d.state === 'completed' && (
                    <button className="btn small" onClick={() => call('downloads.show', d.id)}>
                      {t('downloadShow')}
                    </button>
                  )}
                  {d.state === 'progressing' && (
                    <button className="btn small" onClick={() => call('downloads.pause', d.id)}>
                      {t('downloadPause')}
                    </button>
                  )}
                  {d.state === 'paused' && (
                    <button className="btn small" onClick={() => call('downloads.resume', d.id)}>
                      {t('downloadResume')}
                    </button>
                  )}
                  {live && (
                    <button className="btn small" onClick={() => call('downloads.cancel', d.id)}>
                      {t('downloadCancel')}
                    </button>
                  )}
                  {(d.state === 'interrupted' || d.state === 'cancelled') && (
                    <button className="btn small" onClick={() => call('downloads.retry', d.id)}>
                      {t('downloadRetry')}
                    </button>
                  )}
                  {!live && (
                    <button className="icon-btn" title={t('downloadRemove')} onClick={() => call('downloads.remove', d.id)}>
                      <I.IconClose size={15} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </Shell>
  );
}
