import { Globe, Loader2, Pin, Plus, X } from 'lucide-react';
import { useState, type DragEvent, type MouseEvent } from 'react';
import type { TabDto } from '../../shared/browser/types';
import { useBrowserStore } from '../stores/browser-store';
import { WorkspaceBadge } from './workspace-icons';

function tabLabel(tab: TabDto): string {
  if (tab.title) return tab.title;
  return tab.url === 'devbrowser://newtab' ? 'New Tab' : tab.url || 'New Tab';
}

function Favicon({ tab }: { tab: TabDto }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (tab.loading) return <Loader2 size={14} className="shrink-0 animate-spin text-primary" aria-label="Loading" />;
  if (tab.faviconUrl && failedUrl !== tab.faviconUrl) {
    return (
      <img
        src={tab.faviconUrl}
        alt=""
        width={14}
        height={14}
        className="h-3.5 w-3.5 shrink-0 rounded-sm"
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(tab.faviconUrl)}
      />
    );
  }
  return <Globe size={14} className="shrink-0 text-muted" />;
}

export function TabStrip() {
  const tabs = useBrowserStore((s) => s.tabs);
  const activeId = useBrowserStore((s) => s.activeId);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const api = window.devbrowser;
  const activeWorkspace = useBrowserStore((s) => s.workspaces.workspaces.find((w) => w.id === s.workspaces.activeId));

  const report = (p: Promise<unknown>): void => {
    p.catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
  };

  const onDragStart = (e: DragEvent, id: string): void => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-devbrowser-tab', id);
    setDragId(id);
  };
  const onDragOver = (e: DragEvent, index: number): void => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverIndex(index);
  };
  const onDrop = (e: DragEvent, index: number): void => {
    e.preventDefault();
    if (dragId) report(api.tabs.move(dragId, index));
    setDragId(null);
    setOverIndex(null);
  };
  const endDrag = (): void => {
    setDragId(null);
    setOverIndex(null);
  };

  const onAuxClick = (e: MouseEvent, id: string): void => {
    if (e.button === 1) {
      e.preventDefault();
      report(api.tabs.close(id));
    }
  };

  return (
    <div className="flex min-w-0 flex-1 items-end gap-0.5 pl-2" role="tablist" aria-label="Tabs">
      {activeWorkspace && (
        <button
          type="button"
          aria-label={`Workspace: ${activeWorkspace.name}. Click to switch (Ctrl+Shift+1-9)`}
          title={`Workspace: ${activeWorkspace.name}${activeWorkspace.isolated ? ' (isolated session)' : ''}\nClick to switch workspace`}
          data-testid="workspace-switcher"
          data-workspace-id={activeWorkspace.id}
          data-workspace-name={activeWorkspace.name}
          className="no-drag mb-0.5 mr-1 flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-[12px] text-fg hover:bg-hover"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            report(api.workspaces.openMenu(r.left, r.bottom + 2));
          }}
        >
          <WorkspaceBadge icon={activeWorkspace.icon} color={activeWorkspace.color} size={16} />
          <span className="max-w-[96px] truncate">{activeWorkspace.name}</span>
        </button>
      )}
      {tabs.map((tab, index) => {
        const active = tab.id === activeId;
        const dropping = overIndex === index && dragId !== null && dragId !== tab.id;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            draggable
            title={tab.discarded ? `${tabLabel(tab)}\n(unloaded to save memory; reloads when you open it)` : tabLabel(tab)}
            data-discarded={tab.discarded ? 'true' : undefined}
            data-testid="tab"
            onDragStart={(e) => onDragStart(e, tab.id)}
            onDragOver={(e) => onDragOver(e, index)}
            onDrop={(e) => onDrop(e, index)}
            onDragEnd={endDrag}
            onMouseDown={(e) => {
              if (e.button === 0) report(api.tabs.activate(tab.id));
            }}
            onAuxClick={(e) => onAuxClick(e, tab.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              report(api.menu.openTab(tab.id, e.clientX, e.clientY));
            }}
            className={`no-drag group relative flex h-8 min-w-0 items-center gap-2 rounded-t-lg px-2.5 text-[12px] transition-colors ${
              tab.pinned ? 'w-10 shrink-0 justify-center px-0' : 'max-w-[220px] flex-1 basis-0'
            } ${active ? 'bg-surface text-fg' : 'text-muted hover:bg-hover hover:text-fg'} ${dragId === tab.id ? 'opacity-40' : tab.discarded ? 'opacity-60' : ''} ${
              dropping ? 'outline outline-2 outline-primary' : ''
            }`}
          >
            {active && <span className="absolute inset-x-2 top-0 h-0.5 rounded-b bg-gradient-to-r from-primary to-secondary" />}
            <Favicon tab={tab} />
            {!tab.pinned && (
              <>
                <span className="min-w-0 flex-1 truncate">{tabLabel(tab)}</span>
                <button
                  type="button"
                  aria-label={`Close tab ${tabLabel(tab)}`}
                  title="Close tab"
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded opacity-0 hover:bg-line focus-visible:opacity-100 group-hover:opacity-100 data-[active=true]:opacity-100"
                  data-active={active}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => report(api.tabs.close(tab.id))}
                >
                  <X size={12} />
                </button>
              </>
            )}
            {tab.pinned && <Pin size={9} className="absolute right-1 top-1 text-secondary" aria-label="Pinned" />}
          </div>
        );
      })}
      <button
        type="button"
        aria-label="New tab"
        title="New tab (Ctrl+T)"
        className="no-drag mb-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
        onClick={() => report(api.tabs.create({ activate: true }))}
      >
        <Plus size={15} />
      </button>
    </div>
  );
}
