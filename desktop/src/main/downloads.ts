import { shell, type DownloadItem, type Session, type WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { store } from './store';
import * as db from './db';
import type { DownloadInfo } from '../shared/types';

function uniquePath(dir: string, filename: string): string {
  const safe = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download';
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  let candidate = path.join(dir, safe);
  for (let i = 1; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}

class Downloads extends EventEmitter {
  private live = new Map<string, { item: DownloadItem; info: DownloadInfo; ses: Session }>();
  private privateDone = new Map<string, DownloadInfo>();
  private lastEmit = 0;

  attach(ses: Session, isPrivate: boolean) {
    ses.on('will-download', (_e, item, wc) => this.onDownload(ses, item, wc, isPrivate));
  }

  private onDownload(ses: Session, item: DownloadItem, wc: WebContents | undefined, isPrivate: boolean) {
    const s = store.get().downloads;
    const dir = fs.existsSync(s.dir) ? s.dir : path.dirname(s.dir);
    if (s.ask) item.setSaveDialogOptions({ defaultPath: path.join(dir, item.getFilename()) });
    else item.setSavePath(uniquePath(dir, item.getFilename()));

    const info: DownloadInfo = {
      id: crypto.randomUUID(),
      url: item.getURL(),
      filename: item.getFilename(),
      path: item.getSavePath(),
      total: item.getTotalBytes(),
      received: 0,
      state: 'progressing',
      startTime: Date.now(),
      private: isPrivate,
    };
    this.live.set(info.id, { item, info, ses });
    this.emit('started', info, wc);
    this.changed(true);

    item.on('updated', (_ev, state) => {
      info.path = item.getSavePath() || info.path;
      info.filename = path.basename(info.path) || info.filename;
      info.received = item.getReceivedBytes();
      info.total = item.getTotalBytes();
      info.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      this.changed();
    });
    item.once('done', (_ev, state) => {
      info.path = item.getSavePath() || info.path;
      info.filename = path.basename(info.path) || info.filename;
      info.received = item.getReceivedBytes();
      info.state = state;
      this.live.delete(info.id);
      if (isPrivate) this.privateDone.set(info.id, info);
      else if (info.path) db.saveDownload(info);
      this.emit('done', info, wc);
      this.changed(true);
    });
  }

  private changed(force = false) {
    const now = Date.now();
    if (!force && now - this.lastEmit < 250) return;
    this.lastEmit = now;
    this.emit('changed');
  }

  activeCount(): number {
    return [...this.live.values()].filter((d) => d.info.state === 'progressing').length;
  }

  list(includePrivate: boolean): DownloadInfo[] {
    const live = [...this.live.values()].map((d) => ({ ...d.info })).filter((d) => includePrivate || !d.private);
    const priv = includePrivate ? [...this.privateDone.values()] : [];
    const stored = db.listDownloads().filter((d) => !this.live.has(d.id));
    return [...live, ...priv, ...stored].sort((a, b) => b.startTime - a.startTime);
  }

  pause(id: string) {
    this.live.get(id)?.item.pause();
    this.changed(true);
  }

  resume(id: string) {
    const d = this.live.get(id);
    if (d?.item.canResume()) d.item.resume();
    this.changed(true);
  }

  cancel(id: string) {
    this.live.get(id)?.item.cancel();
  }

  retry(id: string, ses: Session) {
    const info = this.list(true).find((d) => d.id === id);
    if (!info) return;
    this.remove(id);
    ses.downloadURL(info.url);
  }

  open(id: string) {
    const d = this.list(true).find((x) => x.id === id);
    if (d?.path && fs.existsSync(d.path)) void shell.openPath(d.path);
  }

  show(id: string) {
    const d = this.list(true).find((x) => x.id === id);
    if (d?.path) shell.showItemInFolder(d.path);
  }

  remove(id: string) {
    this.privateDone.delete(id);
    db.deleteDownload(id);
    this.changed(true);
  }

  clear() {
    this.privateDone.clear();
    db.clearDownloads();
    this.changed(true);
  }

  /** Oublie les téléchargements privés (fermeture de la dernière fenêtre privée). */
  forgetPrivate() {
    this.privateDone.clear();
    this.changed(true);
  }
}

export const downloads = new Downloads();
