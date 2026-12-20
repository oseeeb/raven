import { createContext, useContext, type ReactNode } from 'react';
import type { I18nKey } from '../../shared/i18n';
import type { Lang, SettingsView } from '../../shared/types';
import * as I from '../shared/icons';
import logoUrl from '../shared/raven.svg';

export type T = (k: I18nKey, vars?: Record<string, string | number>) => string;

export interface PageCtx {
  t: T;
  lang: Lang;
  settings: SettingsView;
  isPrivate: boolean;
}

export const Ctx = createContext<PageCtx>(null as unknown as PageCtx);
export const usePage = () => useContext(Ctx);

export function Logo({ size = 48 }: { size?: number }) {
  return <img src={logoUrl} width={size} height={size} alt="Raven" draggable={false} />;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button className="switch" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function Row({ label, desc, children }: { label: ReactNode; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="row">
      <div className="row-text">
        <div>{label}</div>
        {desc && <div className="muted small">{desc}</div>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  );
}

const NAV: { page: string; key: I18nKey; icon: (p: { size?: number }) => ReactNode }[] = [
  { page: 'history', key: 'history', icon: I.IconHistory },
  { page: 'bookmarks', key: 'bookmarks', icon: I.IconStar },
  { page: 'downloads', key: 'downloads', icon: I.IconDownload },
  { page: 'settings', key: 'settings', icon: I.IconMenu },
];

/** Mise en page commune des pages de gestion (barre latérale + contenu). */
export function Shell({ current, children, sub }: { current: string; children: ReactNode; sub?: ReactNode }) {
  const { t } = usePage();
  return (
    <div className="shell">
      <nav className="side">
        <a className="brand" href="raven://newtab/">
          <Logo size={28} />
          <span>Raven</span>
        </a>
        {NAV.map((n) => (
          <a key={n.page} href={`raven://${n.page}/`} className={`nav-item ${current === n.page ? 'active' : ''}`}>
            <n.icon size={17} />
            {t(n.key)}
          </a>
        ))}
        {sub && <div className="side-sub">{sub}</div>}
      </nav>
      <main className="content">{children}</main>
    </div>
  );
}

export function Favicon({ src, size = 16 }: { src?: string; size?: number }) {
  return src ? <img className="fav" src={src} width={size} height={size} alt="" /> : <I.IconGlobe size={size} className="fav" />;
}
