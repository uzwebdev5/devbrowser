import { ArrowLeft, ArrowRight, Download, EllipsisVertical, KeyRound, Network, RotateCw, Sparkles, ShieldAlert, ShieldCheck, Star, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { zoomPercent } from '../../shared/browser/zoom';
import { selectActiveTab, useBrowserStore } from '../stores/browser-store';
import { vpnHeadline, vpnTone } from '../services/vpn';
import { AddressBar } from './AddressBar';
import { IconButton } from './IconButton';

export function Toolbar() {
  const tab = useBrowserStore(selectActiveTab);
  const api = window.devbrowser;
  const downloads = useBrowserStore((st) => st.downloads);
  const sidebarOpen = useBrowserStore((st) => st.sidebarOpen);
  const vpn = useBrowserStore((st) => st.vpn);
  const vpnTitle = !vpn ? 'DevVPN' : !vpn.supported ? 'DevVPN requires Windows' : `DevVPN: ${vpnHeadline(vpn.state)}`;
  const vpnToneNow = vpn && vpn.supported ? vpnTone(vpn.state) : 'muted';
  const canBookmark = !!tab && /^https?:\/\//i.test(tab.url);
  const run = (p: Promise<unknown>): void => {
    p.catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
  };

  const openMenu = (e: MouseEvent<HTMLButtonElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    run(api.menu.openApp(r.right - 4, r.bottom + 2));
  };

  const openShield = (e: MouseEvent<HTMLButtonElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    run(api.shield.togglePopup(r.right + 4, r.bottom + 2));
  };
  const shieldApplies = !!tab && /^https?:\/\//i.test(tab.url);
  const incognito = new URLSearchParams(window.location.search).get('incognito') === '1';

  return (
    <div className="no-drag flex h-[42px] items-center gap-1 bg-surface px-2">
      <IconButton label="Back (Alt+Left)" disabled={!tab?.canGoBack} onClick={() => tab && run(api.nav.back(tab.id))}>
        <ArrowLeft size={17} />
      </IconButton>
      <IconButton label="Forward (Alt+Right)" disabled={!tab?.canGoForward} onClick={() => tab && run(api.nav.forward(tab.id))}>
        <ArrowRight size={17} />
      </IconButton>
      {tab?.loading ? (
        <IconButton label="Stop loading" onClick={() => run(api.nav.stop(tab.id))}>
          <X size={17} />
        </IconButton>
      ) : (
        <IconButton label="Reload (Ctrl+R)" disabled={!tab} onClick={() => tab && run(api.nav.reload(tab.id))}>
          <RotateCw size={16} />
        </IconButton>
      )}
      <AddressBar />
      {incognito && (
        <span
          className="no-drag shrink-0 rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-semibold text-white"
          data-testid="private-badge"
          title="Private window: history, cookies and site data are not kept"
        >
          Private
        </span>
      )}
      <IconButton
        label={
          !shieldApplies
            ? 'DevShield'
            : tab?.shieldOn
              ? `DevShield is on: ${tab.blocked} blocked on this page`
              : 'DevShield is off for this page'
        }
        onClick={openShield}
        disabled={!shieldApplies}
        className="relative"
        data-testid="shield-button"
        data-blocked={tab?.blocked ?? 0}
        data-shield-on={tab?.shieldOn ? 'true' : 'false'}
      >
        {tab && !tab.shieldOn ? <ShieldAlert size={16} className="text-muted" /> : <ShieldCheck size={16} className={tab && tab.blocked > 0 ? 'text-primary' : ''} />}
        {tab && tab.shieldOn && tab.blocked > 0 && (
          <span
            className="absolute -right-0.5 -top-0.5 min-w-[15px] rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-[15px] text-white"
            data-testid="shield-count"
          >
            {tab.blocked > 999 ? '999+' : tab.blocked}
          </span>
        )}
      </IconButton>
      <IconButton label="DevAI sidebar (Ctrl+Shift+Y)" onClick={() => run(api.ai.toggleSidebar())} data-testid="ai-button" data-open={sidebarOpen ? 'true' : 'false'} className={sidebarOpen ? 'bg-hover' : ''}>
        <Sparkles size={16} className={sidebarOpen ? 'text-primary' : ''} />
      </IconButton>
      <IconButton
        label={vpnTitle}
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          const r = e.currentTarget.getBoundingClientRect();
          run(api.vpn.togglePanel(r.right + 4, r.bottom + 2));
        }}
        className="relative"
        data-testid="vpn-button"
        data-vpn-phase={vpn?.state.phase ?? 'unknown'}
        data-vpn-verification={vpn?.state.verification ?? 'none'}
      >
        <Network size={16} className={vpnToneNow === 'ok' ? 'text-ok' : vpnToneNow === 'warn' ? 'text-warn' : vpnToneNow === 'danger' ? 'text-danger' : 'text-muted'} />
        {vpn?.supported && vpn.state.phase !== 'disconnected' && (
          <span
            className={`absolute right-1 top-1 h-2 w-2 rounded-full ${vpnToneNow === 'ok' ? 'bg-ok' : vpnToneNow === 'danger' ? 'bg-danger' : 'bg-warn'}`}
            data-testid="vpn-dot"
            aria-hidden="true"
          />
        )}
      </IconButton>
      <IconButton
        label="DevVault: saved logins for this page"
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          const r = e.currentTarget.getBoundingClientRect();
          run(api.vault.openMenu(r.right - 4, r.bottom + 2));
        }}
        data-testid="vault-button"
      >
        <KeyRound size={16} />
      </IconButton>
      <IconButton
        label={tab?.bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)'}
        disabled={!canBookmark}
        onClick={() => tab && run(api.bookmarks.toggleCurrent(tab.id))}
        data-testid="bookmark-star"
        data-bookmarked={tab?.bookmarked ? 'true' : 'false'}
      >
        <Star size={16} className={tab?.bookmarked ? 'fill-warn text-warn' : ''} />
      </IconButton>
      {tab && tab.zoom !== 1 && (
        <button
          type="button"
          title="Zoom level. Click to reset (Ctrl+0)"
          aria-label={`Zoom ${zoomPercent(tab.zoom)} percent, click to reset`}
          className="no-drag h-7 shrink-0 rounded-md bg-elevated px-2 text-[12px] text-fg hover:bg-hover"
          onClick={() => run(api.zoom.reset(tab.id))}
        >
          {zoomPercent(tab.zoom)}%
        </button>
      )}
      <IconButton
        label={downloads.active > 0 ? `Downloads: ${downloads.active} in progress (Ctrl+J)` : 'Downloads (Ctrl+J)'}
        onClick={() => run(api.app.openPage('downloads'))}
        className="relative"
        data-testid="downloads-indicator"
        data-active={downloads.active}
      >
        <Download size={16} className={downloads.active > 0 ? 'text-primary' : ''} />
        {downloads.active > 0 && (
          <span className="absolute inset-x-1.5 bottom-0.5 h-[3px] overflow-hidden rounded-full bg-line" aria-hidden="true">
            <span className="block h-full bg-primary" style={{ width: `${Math.round((downloads.progress ?? 0.15) * 100)}%` }} />
          </span>
        )}
        {downloads.active === 0 && downloads.completedUnseen > 0 && (
          <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-ok" aria-label="Download finished" />
        )}
      </IconButton>
      <IconButton label="Menu" onClick={openMenu}>
        <EllipsisVertical size={17} />
      </IconButton>
    </div>
  );
}
