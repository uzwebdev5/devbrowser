import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { WorkspaceDto } from '../../../shared/workspaces/types';
import { WorkspaceBadge, WORKSPACE_ICON_COMPONENTS } from '../../components/workspace-icons';
import { Btn, ErrorNote, cleanError, inputClass, useLoader } from '../common/ui';

const api = window.devbrowserPage.workspaces;

interface Draft {
  name: string;
  icon: string;
  color: string;
  isolated: boolean;
  searchEngineId: string | null;
}

function IconPicker({ icons, value, onChange }: { icons: readonly string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Icon">
      {icons.map((n) => {
        const Icon = WORKSPACE_ICON_COMPONENTS[n as keyof typeof WORKSPACE_ICON_COMPONENTS];
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={n}
            title={n}
            data-testid="ws-icon-option"
            data-icon={n}
            onClick={() => onChange(n)}
            className={`flex h-8 w-8 items-center justify-center rounded-lg border ${value === n ? 'border-primary bg-hover' : 'border-line hover:bg-hover'}`}
          >
            {Icon ? <Icon size={16} /> : null}
          </button>
        );
      })}
    </div>
  );
}

function ColorPicker({ colors, value, onChange }: { colors: readonly string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value.toUpperCase() === c}
          aria-label={c}
          title={c}
          data-testid="ws-color-option"
          data-color={c}
          onClick={() => onChange(c)}
          className={`h-7 w-7 rounded-full border-2 ${value.toUpperCase() === c ? 'border-fg' : 'border-transparent'}`}
          style={{ background: c }}
        />
      ))}
    </div>
  );
}

function WorkspaceForm({
  initial,
  options,
  engines,
  submitLabel,
  allowIsolated,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  options: { icons: readonly string[]; colors: readonly string[] };
  engines: { id: string; name: string }[];
  submitLabel: string;
  allowIsolated: boolean;
  onSubmit: (d: Draft) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  return (
    <form
      className="mt-3 space-y-3 rounded-lg border border-line bg-elevated p-4"
      data-testid="workspace-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(d);
      }}
    >
      <label className="block">
        <span className="mb-1 block text-[12px] text-muted">Name</span>
        <input className={`${inputClass} w-full`} value={d.name} maxLength={64} onChange={(e) => setD({ ...d, name: e.target.value })} aria-label="Workspace name" data-testid="ws-name" autoFocus />
      </label>
      <div>
        <span className="mb-1 block text-[12px] text-muted">Icon</span>
        <IconPicker icons={options.icons} value={d.icon} onChange={(icon) => setD({ ...d, icon })} />
      </div>
      <div>
        <span className="mb-1 block text-[12px] text-muted">Colour</span>
        <ColorPicker colors={options.colors} value={d.color} onChange={(color) => setD({ ...d, color })} />
      </div>
      <label className="block">
        <span className="mb-1 block text-[12px] text-muted">Search engine for this workspace</span>
        <select className={inputClass} value={d.searchEngineId ?? ''} onChange={(e) => setD({ ...d, searchEngineId: e.target.value || null })} aria-label="Search engine" data-testid="ws-engine">
          <option value="">Same as everywhere (global default)</option>
          {engines.map((en) => (
            <option key={en.id} value={en.id}>
              {en.name}
            </option>
          ))}
        </select>
      </label>
      {allowIsolated && (
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" checked={d.isolated} onChange={(e) => setD({ ...d, isolated: e.target.checked })} data-testid="ws-isolated" />
          <span>
            Isolated session
            <span className="block text-[12px] text-muted">Own cookies, logins and site data, not shared with any other workspace.</span>
          </span>
        </label>
      )}
      <div className="flex gap-2">
        <button type="submit" className="h-8 rounded-lg bg-primary px-3 text-[13px] font-semibold text-white" data-testid="ws-submit">
          {submitLabel}
        </button>
        <Btn onClick={onCancel}>Cancel</Btn>
      </div>
    </form>
  );
}

export function Workspaces() {
  const { data, error: loadError, reload } = useLoader(() => api.list());
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceDto | null>(null);
  const [deleteMode, setDeleteMode] = useState<'move' | 'delete'>('move');
  const [deleteTarget, setDeleteTarget] = useState('');
  const [isoAsk, setIsoAsk] = useState<{ ws: WorkspaceDto; isolated: boolean; openTabs: number } | null>(null);
  const fail = (e: unknown): void => setError(cleanError(e));
  const done = (msg?: string): void => {
    setError(null);
    setNote(msg ?? null);
    setEditing(null);
    reload();
  };
  if (!data) return <ErrorNote message={error ?? loadError} />;
  const { workspaces, activeId, options, engines } = data;
  const only = workspaces.length <= 1;

  const toggleIsolated = (ws: WorkspaceDto, isolated: boolean): void => {
    api.setIsolated(ws.id, isolated).then((r) => {
      if (r.needsConfirmation) setIsoAsk({ ws, isolated, openTabs: r.openTabs });
      else done(isolated ? `${ws.name} now has its own isolated session.` : `${ws.name} now uses the shared session.`);
    }, fail);
  };

  return (
    <div data-testid="workspaces-page">
      <ErrorNote message={error ?? loadError} />
      {note && (
        <p className="mb-3 rounded-lg border border-line px-3 py-2 text-[13px] text-muted" data-testid="workspace-note">
          {note}
        </p>
      )}
      <section className="mb-6 rounded-xl border border-line bg-surface p-5">
        <div className="mb-2 flex items-center">
          <h2 className="flex-1 text-[15px] font-semibold">Your workspaces</h2>
          <Btn onClick={() => setEditing('new')} data-testid="ws-new">
            <Plus size={13} className="mr-1 inline" />
            New workspace
          </Btn>
        </div>
        <p className="mb-3 text-[12px] text-muted">
          Each workspace keeps its own open tabs (switching saves and restores them) and can have its own bookmarks and search engine. Switch with the button in the tab bar or Ctrl+Shift+1 to 9.
        </p>
        {editing === 'new' && (
          <WorkspaceForm
            initial={{ name: '', icon: 'globe', color: options.colors[0] as string, isolated: false, searchEngineId: null }}
            options={options}
            engines={engines}
            submitLabel="Create workspace"
            allowIsolated
            onCancel={() => setEditing(null)}
            onSubmit={(d) => api.create({ name: d.name, icon: d.icon, color: d.color, isolated: d.isolated, searchEngineId: d.searchEngineId }).then(() => done('Workspace created.'), fail)}
          />
        )}
        <ul className="divide-y divide-line" data-testid="workspace-list">
          {workspaces.map((w) => (
            <li key={w.id} className="py-3" data-testid="workspace-row" data-workspace-id={w.id} data-active={w.id === activeId ? 'true' : 'false'}>
              <div className="flex items-center gap-3">
                <WorkspaceBadge icon={w.icon} color={w.color} size={18} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium" data-testid="workspace-name">
                    {w.name}
                    {w.id === activeId && <span className="ml-2 rounded-full bg-primary/20 px-2 py-0.5 text-[11px] text-primary">Active</span>}
                    {w.isolated && <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">Isolated session</span>}
                  </div>
                  <div className="truncate text-[12px] text-muted">
                    {w.searchEngineId ? `Search: ${engines.find((e) => e.id === w.searchEngineId)?.name ?? w.searchEngineId}` : 'Global search engine'}
                  </div>
                </div>
                <Btn disabled={w.id === activeId} onClick={() => api.activate(w.id).then(() => done(`Switched to ${w.name}.`), fail)} data-testid="ws-switch">
                  Switch
                </Btn>
                <Btn aria-label={`Edit ${w.name}`} onClick={() => setEditing(editing === w.id ? null : w.id)} data-testid="ws-edit">
                  <Pencil size={13} />
                </Btn>
                <Btn
                  danger
                  aria-label={`Delete ${w.name}`}
                  disabled={only}
                  title={only ? 'The last workspace cannot be deleted' : 'Delete workspace'}
                  data-testid="ws-delete"
                  onClick={() => {
                    setDeleting(w);
                    setDeleteMode('move');
                    setDeleteTarget((workspaces.find((o) => o.id !== w.id) as WorkspaceDto).id);
                  }}
                >
                  <Trash2 size={13} />
                </Btn>
              </div>
              {editing === w.id && (
                <>
                  <WorkspaceForm
                    initial={{ name: w.name, icon: w.icon, color: w.color, isolated: w.isolated, searchEngineId: w.searchEngineId }}
                    options={options}
                    engines={engines}
                    submitLabel="Save"
                    allowIsolated={false}
                    onCancel={() => setEditing(null)}
                    onSubmit={(d) => api.update({ id: w.id, name: d.name, icon: d.icon, color: d.color, searchEngineId: d.searchEngineId }).then(() => done('Saved.'), fail)}
                  />
                  <label className="mt-3 flex items-start gap-2 text-[13px]">
                    <input type="checkbox" checked={w.isolated} onChange={(e) => toggleIsolated(w, e.target.checked)} data-testid="ws-isolated-toggle" />
                    <span>
                      Isolated session
                      <span className="block text-[12px] text-muted">
                        Uses its own partition, so cookies and logins are never shared with other workspaces. Changing this reloads this workspace's open tabs in the other session; existing cookies are not copied over.
                      </span>
                    </span>
                  </label>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>

      {isoAsk && (
        <div role="alertdialog" aria-label="Change session" className="mb-6 rounded-xl border border-warn bg-surface p-5" data-testid="isolation-confirm">
          <h3 className="mb-1 font-semibold">{isoAsk.isolated ? 'Give' : 'Take away'} the isolated session of {isoAsk.ws.name}?</h3>
          <p className="mb-3 text-[13px] text-muted">
            {isoAsk.openTabs} open tab(s) will reload in the {isoAsk.isolated ? 'new isolated' : 'shared'} session. You will be signed out of sites that were logged in there; cookies and site data are not copied between sessions.
            {isoAsk.isolated ? '' : ' Data already stored in the isolated session stays on disk until the workspace is deleted.'}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="h-8 rounded-lg bg-primary px-3 text-[13px] font-semibold text-white"
              data-testid="isolation-confirm-yes"
              onClick={() => api.setIsolated(isoAsk.ws.id, isoAsk.isolated, true).then(() => { setIsoAsk(null); done('Session changed; tabs reloaded.'); }, fail)}
            >
              Change and reload tabs
            </button>
            <Btn onClick={() => setIsoAsk(null)}>Cancel</Btn>
          </div>
        </div>
      )}

      {deleting && (
        <div role="alertdialog" aria-label="Delete workspace" className="mb-6 rounded-xl border border-danger bg-surface p-5" data-testid="delete-confirm">
          <h3 className="mb-1 font-semibold">Delete workspace "{deleting.name}"?</h3>
          <p className="mb-3 text-[13px] text-muted">
            Decide what happens to the bookmarks and saved tabs that belong only to this workspace. History stays in your history list.
            {deleting.isolated ? ' Its isolated session (cookies, logins, site data) is erased.' : ''}
          </p>
          <label className="mb-2 flex items-center gap-2 text-[13px]">
            <input type="radio" name="del-mode" checked={deleteMode === 'move'} onChange={() => setDeleteMode('move')} data-testid="delete-mode-move" />
            Move them to
            <select className={inputClass} value={deleteTarget} onChange={(e) => setDeleteTarget(e.target.value)} disabled={deleteMode !== 'move'} aria-label="Move data to" data-testid="delete-target">
              {workspaces
                .filter((o) => o.id !== deleting.id)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="mb-3 flex items-center gap-2 text-[13px]">
            <input type="radio" name="del-mode" checked={deleteMode === 'delete'} onChange={() => setDeleteMode('delete')} data-testid="delete-mode-delete" />
            Delete them permanently
          </label>
          <div className="flex gap-2">
            <Btn
              danger
              data-testid="delete-confirm-yes"
              onClick={() =>
                api.delete(deleteMode === 'move' ? { id: deleting.id, mode: 'move', targetId: deleteTarget } : { id: deleting.id, mode: 'delete' }).then(
                  () => {
                    setDeleting(null);
                    done('Workspace deleted.');
                  },
                  fail,
                )
              }
            >
              Delete workspace
            </Btn>
            <Btn onClick={() => setDeleting(null)}>Cancel</Btn>
          </div>
        </div>
      )}

      <section className="rounded-xl border border-line bg-surface p-5 text-[13px]">
        <h2 className="mb-2 text-[15px] font-semibold">What is separate, what is shared</h2>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>Open tabs and the saved tab set: separate per workspace.</li>
          <li>Bookmarks: each one is saved for "this workspace" or for "all workspaces" (choose on the bookmarks page). Folders are shared.</li>
          <li>Search engine: per workspace, or the global default.</li>
          <li>Cookies and site data: shared with the default session, unless the workspace is isolated.</li>
          <li>History, downloads, DevShield site settings and site permissions are global (one list for everything).</li>
        </ul>
      </section>
    </div>
  );
}
