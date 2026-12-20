import { useEffect, useRef, useState, useCallback } from 'react';
import { translate, resolveLang, type I18nKey } from '../../shared/i18n';
import type { Lang } from '../../shared/types';

interface RavenBridge {
  call(method: string, ...args: unknown[]): Promise<unknown>;
  on(cb: (event: string, payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    raven: RavenBridge;
  }
}

export function call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  return window.raven.call(method, ...args) as Promise<T>;
}

/** S'abonne aux événements poussés par le processus principal. */
export function useRavenEvent(handler: (event: string, payload: unknown) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => window.raven.on((e, p) => ref.current(e, p)), []);
}

export function useTranslator(lang: Lang) {
  return useCallback((k: I18nKey, vars?: Record<string, string | number>) => translate(lang, k, vars), [lang]);
}

export function systemLang(pref: 'auto' | Lang): Lang {
  return resolveLang(pref, navigator.language || 'fr');
}

/** Charge une donnée et la recharge sur certains événements. */
export function useLoad<T>(loader: () => Promise<T>, events: string[] = [], deps: unknown[] = []): [T | undefined, () => void] {
  const [data, setData] = useState<T>();
  const reload = useCallback(() => {
    loader().then(setData).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(reload, [reload]);
  useRavenEvent((e) => {
    if (events.includes(e)) reload();
  });
  return [data, reload];
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function formatBytes(n: number): string {
  if (!n || n < 0) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`;
}
