import { app } from 'electron';
import path from 'node:path';
import type { DatabaseSync as DB } from 'node:sqlite';
import type { BookmarkNode, DownloadInfo, HistoryEntry, Suggestion } from '../shared/types';

// node:sqlite est fourni par le Node.js embarqué d'Electron (aucun module natif à compiler).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

export const BAR_FOLDER = 1;
export const OTHER_FOLDER = 2;

let db: DB;

export function openDb() {
  db = new DatabaseSync(path.join(app.getPath('userData'), 'raven.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      host TEXT NOT NULL DEFAULT '',
      visit_time INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history_time ON history(visit_time);
    CREATE INDEX IF NOT EXISTS history_url ON history(url);
    CREATE TABLE IF NOT EXISTS bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER,
      title TEXT NOT NULL DEFAULT '',
      url TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bookmarks_url ON bookmarks(url);
    CREATE TABLE IF NOT EXISTS favicons (host TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS downloads (
      id TEXT PRIMARY KEY, url TEXT, filename TEXT, path TEXT,
      total INTEGER, received INTEGER, state TEXT, start_time INTEGER
    );
  `);
  const roots = db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE id IN (1, 2)').get() as { n: number };
  if (roots.n < 2) {
    const now = Date.now();
    db.prepare("INSERT OR IGNORE INTO bookmarks(id, parent_id, title, url, position, created) VALUES (1, NULL, 'bar', NULL, 0, ?)").run(now);
    db.prepare("INSERT OR IGNORE INTO bookmarks(id, parent_id, title, url, position, created) VALUES (2, NULL, 'other', NULL, 1, ?)").run(now);
  }
}

export function closeDb() {
  try {
    db?.close();
  } catch {
    /* déjà fermée */
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- Historique
export function addVisit(url: string, title: string): number {
  const r = db.prepare('INSERT INTO history(url, title, host, visit_time) VALUES (?, ?, ?, ?)').run(url, title, hostOf(url), Date.now());
  return Number(r.lastInsertRowid);
}

export function updateVisitTitle(id: number, title: string) {
  db.prepare('UPDATE history SET title = ? WHERE id = ?').run(title, id);
}

export function listHistory(query: string, offset: number, limit = 100): HistoryEntry[] {
  const q = `%${query}%`;
  return db
    .prepare(
      `SELECT id, url, title, visit_time AS visitTime FROM history
       WHERE (? = '' OR url LIKE ? OR title LIKE ?)
       ORDER BY visit_time DESC LIMIT ? OFFSET ?`,
    )
    .all(query, q, q, limit, offset) as unknown as HistoryEntry[];
}

export function deleteHistory(ids: number[]) {
  const st = db.prepare('DELETE FROM history WHERE id = ?');
  for (const id of ids) st.run(id);
}

export function clearHistorySince(since: number) {
  db.prepare('DELETE FROM history WHERE visit_time >= ?').run(since);
}

export function topSites(limit = 8): { url: string; title: string; host: string }[] {
  const since = Date.now() - 30 * 24 * 3600 * 1000;
  return db
    .prepare(
      `SELECT host, COUNT(*) AS n, MAX(visit_time) AS last,
         (SELECT url FROM history h2 WHERE h2.host = h.host ORDER BY visit_time DESC LIMIT 1) AS url,
         (SELECT title FROM history h3 WHERE h3.host = h.host ORDER BY visit_time DESC LIMIT 1) AS title
       FROM history h WHERE visit_time > ? AND host != '' GROUP BY host ORDER BY n DESC, last DESC LIMIT ?`,
    )
    .all(since, limit) as unknown as { url: string; title: string; host: string }[];
}

export function suggest(text: string, limit = 6): Suggestion[] {
  const q = `%${text}%`;
  const bms = db
    .prepare('SELECT url, title FROM bookmarks WHERE url IS NOT NULL AND (url LIKE ? OR title LIKE ?) LIMIT 3')
    .all(q, q) as unknown as { url: string; title: string }[];
  const hist = db
    .prepare(
      `SELECT url, MAX(title) AS title, COUNT(*) AS n FROM history WHERE url LIKE ? OR title LIKE ?
       GROUP BY url ORDER BY n DESC, MAX(visit_time) DESC LIMIT ?`,
    )
    .all(q, q, limit) as unknown as { url: string; title: string }[];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const b of bms) if (!seen.has(b.url)) (seen.add(b.url), out.push({ ...b, kind: 'bookmark' }));
  for (const h of hist) if (!seen.has(h.url)) (seen.add(h.url), out.push({ ...h, kind: 'history' }));
  return out.slice(0, limit);
}

// ---------------------------------------------------------------- Favicons
export function saveFavicon(host: string, data: string) {
  db.prepare('INSERT OR REPLACE INTO favicons(host, data) VALUES (?, ?)').run(host, data);
}

export function getFavicons(hosts: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const st = db.prepare('SELECT data FROM favicons WHERE host = ?');
  for (const h of new Set(hosts)) {
    const r = st.get(h) as { data: string } | undefined;
    if (r) out[h] = r.data;
  }
  return out;
}

// ---------------------------------------------------------------- Favoris
const BM_COLS = 'id, parent_id AS parentId, title, url, position, created';

export function listBookmarks(parentId: number): BookmarkNode[] {
  return db.prepare(`SELECT ${BM_COLS} FROM bookmarks WHERE parent_id = ? ORDER BY position, id`).all(parentId) as unknown as BookmarkNode[];
}

export function allFolders(): BookmarkNode[] {
  return db.prepare(`SELECT ${BM_COLS} FROM bookmarks WHERE url IS NULL ORDER BY parent_id, position`).all() as unknown as BookmarkNode[];
}

export function findBookmark(url: string): BookmarkNode | undefined {
  return db.prepare(`SELECT ${BM_COLS} FROM bookmarks WHERE url = ? LIMIT 1`).get(url) as unknown as BookmarkNode | undefined;
}

export function addBookmark(parentId: number, title: string, url: string | null): number {
  const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM bookmarks WHERE parent_id = ?').get(parentId) as { p: number };
  const r = db
    .prepare('INSERT INTO bookmarks(parent_id, title, url, position, created) VALUES (?, ?, ?, ?, ?)')
    .run(parentId, title, url, pos.p, Date.now());
  return Number(r.lastInsertRowid);
}

export function updateBookmark(id: number, patch: { title?: string; url?: string; parentId?: number }) {
  if (id === BAR_FOLDER || id === OTHER_FOLDER) return;
  const cur = db.prepare(`SELECT ${BM_COLS} FROM bookmarks WHERE id = ?`).get(id) as unknown as BookmarkNode | undefined;
  if (!cur) return;
  let position = cur.position;
  if (patch.parentId !== undefined && patch.parentId !== cur.parentId) {
    if (isDescendant(patch.parentId, id)) return; // pas de dossier dans lui-même
    const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM bookmarks WHERE parent_id = ?').get(patch.parentId) as { p: number };
    position = pos.p;
  }
  db.prepare('UPDATE bookmarks SET title = ?, url = ?, parent_id = ?, position = ? WHERE id = ?').run(
    patch.title ?? cur.title,
    cur.url === null ? null : (patch.url ?? cur.url),
    patch.parentId ?? cur.parentId,
    position,
    id,
  );
}

function isDescendant(nodeId: number, ancestorId: number): boolean {
  let cur: number | null = nodeId;
  const st = db.prepare('SELECT parent_id AS p FROM bookmarks WHERE id = ?');
  while (cur !== null) {
    if (cur === ancestorId) return true;
    const r = st.get(cur) as { p: number | null } | undefined;
    cur = r ? r.p : null;
  }
  return false;
}

export function moveBookmark(id: number, parentId: number, index: number) {
  updateBookmark(id, { parentId });
  const siblings = listBookmarks(parentId).filter((b) => b.id !== id);
  const moved = db.prepare(`SELECT ${BM_COLS} FROM bookmarks WHERE id = ?`).get(id) as unknown as BookmarkNode;
  if (!moved) return;
  siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, moved);
  const st = db.prepare('UPDATE bookmarks SET position = ? WHERE id = ?');
  siblings.forEach((b, i) => st.run(i, b.id));
}

export function deleteBookmark(id: number) {
  if (id === BAR_FOLDER || id === OTHER_FOLDER) return;
  for (const child of listBookmarks(id)) deleteBookmark(child.id);
  db.prepare('DELETE FROM bookmarks WHERE id = ?').run(id);
}

export function deleteBookmarksByUrl(url: string) {
  db.prepare('DELETE FROM bookmarks WHERE url = ?').run(url);
}

export function bookmarkTree(parentId: number): (BookmarkNode & { children?: unknown[] })[] {
  return listBookmarks(parentId).map((b) => (b.url === null ? { ...b, children: bookmarkTree(b.id) } : b));
}

// ---------------------------------------------------------------- Téléchargements
export function saveDownload(d: DownloadInfo) {
  db.prepare('INSERT OR REPLACE INTO downloads(id, url, filename, path, total, received, state, start_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    d.id,
    d.url,
    d.filename,
    d.path,
    d.total,
    d.received,
    d.state,
    d.startTime,
  );
}

export function listDownloads(): DownloadInfo[] {
  const rows = db
    .prepare('SELECT id, url, filename, path, total, received, state, start_time AS startTime FROM downloads ORDER BY start_time DESC LIMIT 500')
    .all() as unknown as DownloadInfo[];
  return rows.map((r) => ({ ...r, private: false, state: r.state === 'progressing' || r.state === 'paused' ? 'interrupted' : r.state }));
}

export function deleteDownload(id: string) {
  db.prepare('DELETE FROM downloads WHERE id = ?').run(id);
}

export function clearDownloads() {
  db.prepare("DELETE FROM downloads WHERE state NOT IN ('progressing', 'paused')").run();
}
