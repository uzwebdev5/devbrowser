import { useEffect, useRef } from 'react';
import { FindBar } from '../components/FindBar';
import { TabStrip } from '../components/TabStrip';
import { Toolbar } from '../components/Toolbar';
import { RecoveryBar } from '../components/RecoveryBar';
import { TranslateBar } from '../components/TranslateBar';
import { selectActiveTab, useBrowserStore } from '../stores/browser-store';

/** Space reserved on the right of the tab strip for the native window controls overlay. */
const WINDOW_CONTROLS_WIDTH = 140;

export function App() {
  const headerRef = useRef<HTMLDivElement>(null);
  const findOpen = useBrowserStore((s) => s.findOpen);
  const fullscreen = useBrowserStore((s) => s.fullscreen);
  const tab = useBrowserStore(selectActiveTab);
  const loading = tab?.loading ?? false;
  const incognito = new URLSearchParams(window.location.search).get('incognito') === '1';

  // Private window: dark violet accent (CSS variables switch on this attribute).
  useEffect(() => {
    document.documentElement.toggleAttribute('data-incognito', incognito);
  }, [incognito]);

  // Subscribe to main-owned state.
  useEffect(() => {
    const api = window.devbrowser;
    const store = useBrowserStore.getState();
    const offs = [
      api.on('tabs:state', (s) => store.setTabs(s.tabs, s.activeId, s.canReopenClosed)),
      api.on('find:result', (r) => store.setFindResult(r)),
      api.on('window:state', (w) => store.setFullscreen(w.fullscreen)),
      api.on('settings:changed', (s) => store.setSettings(s)),
      api.on('downloads:summary', (d) => store.setDownloads(d)),
      api.on('workspaces:state', (w) => store.setWorkspaces(w)),
      api.on('translate:bar', (b) => store.setTranslateBar(b)),
      api.on('ai:sidebarOpen', (o) => store.setSidebarOpen(o)),
      api.on('vpn:state', (v) => store.setVpn(v)),
      api.on('session:recovery', (r) => store.setRecovery(r)),
      api.on('ui:command', (c) => {
        if (c === 'focus-address') useBrowserStore.getState().requestAddressFocus();
        else useBrowserStore.getState().openFind();
      }),
    ];
    api.tabs.list().then((s) => store.setTabs(s.tabs, s.activeId, s.canReopenClosed)).catch(console.error);
    api.settings.get().then((s) => store.setSettings(s)).catch(console.error);
    if (!incognito) api.session.recoveryGet().then((r) => store.setRecovery(r)).catch(console.error);
    api.vpn.get().then((v) => store.setVpn(v)).catch(console.error);
    api.downloads.summary().then((d) => store.setDownloads(d)).catch(console.error);
    if (!incognito) api.workspaces.get().then((w) => store.setWorkspaces(w)).catch(console.error);
    return () => offs.forEach((off) => off());
  }, [incognito]);

  // Report the chrome height to main, which owns view geometry.
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const report = (): void => {
      window.devbrowser.layout.setInsets(Math.ceil(el.getBoundingClientRect().height)).catch(console.error);
    };
    const ro = new ResizeObserver(report);
    ro.observe(el);
    report();
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={headerRef} className="relative flex flex-col bg-bg" data-testid="chrome-header" data-incognito={incognito ? 'true' : 'false'}>
      <div className="drag flex h-[38px] items-end bg-bg" style={{ paddingRight: fullscreen ? 0 : WINDOW_CONTROLS_WIDTH }}>
        <TabStrip />
      </div>
      <Toolbar />
      {findOpen && <FindBar />}
      <RecoveryBar />
      <TranslateBar />
      {loading && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden">
          <div className="load-bar h-full w-1/3 bg-gradient-to-r from-primary to-secondary" />
        </div>
      )}
    </div>
  );
}
