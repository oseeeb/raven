import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/base.css';
import './pages.css';
import { call, useRavenEvent, useTranslator, systemLang } from '../shared/api';
import { Ctx } from './common';
import { NewTab, Welcome, ErrorPage } from './simple';
import { History, Bookmarks, Downloads } from './lists';
import { Settings } from './settings';
import type { SettingsView } from '../../shared/types';

const PAGES: Record<string, () => React.ReactNode> = {
  newtab: NewTab,
  welcome: Welcome,
  error: ErrorPage,
  history: History,
  bookmarks: Bookmarks,
  downloads: Downloads,
  settings: Settings,
};

function App() {
  const [settings, setSettings] = useState<SettingsView>();
  const [isPrivate, setIsPrivate] = useState(false);
  useEffect(() => {
    call<SettingsView>('settings.get').then(setSettings);
    call<boolean>('window.isPrivate').then((p) => {
      setIsPrivate(p);
      document.documentElement.classList.toggle('private', p);
    });
  }, []);
  useRavenEvent((e, p) => e === 'settings' && setSettings(p as SettingsView));
  const lang = systemLang(settings?.lang ?? 'auto');
  const t = useTranslator(lang);
  useEffect(() => void (document.documentElement.lang = lang), [lang]);
  if (!settings) return null;
  const Page = PAGES[location.hostname] ?? NewTab;
  return (
    <Ctx.Provider value={{ t, lang, settings, isPrivate }}>
      <Page />
    </Ctx.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
