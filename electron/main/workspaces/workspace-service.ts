import type { WorkspaceRepository } from '../../../database/repositories';
import { AppError } from '../../../database/errors';
import {
  MAX_WORKSPACES,
  WORKSPACE_NAME_MAX,
  isWorkspaceColor,
  isWorkspaceIcon,
  type WorkspaceDeleteTarget,
  type WorkspaceDto,
} from '../../../shared/workspaces/types';
import type { SettingsService } from '../settings/settings-service';

export interface WorkspaceInput {
  name: string;
  icon: string;
  color: string;
  isolated?: boolean;
  searchEngineId?: string | null;
}

/** Collapses whitespace and rejects empty / over-long / control-character names. */
export function cleanWorkspaceName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const n = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (n.length < 1) throw new AppError('INVALID', 'A workspace needs a name');
  if (n.length > WORKSPACE_NAME_MAX) throw new AppError('INVALID', `The name can have at most ${WORKSPACE_NAME_MAX} characters`);
  return n;
}

/**
 * Workspace rules (pure given its repository): validated create/rename/icon/colour, the isolation flag, the active
 * workspace pointer (`workspace.active` setting) and delete with an EXPLICIT choice for the data it owns. The
 * last workspace can never be deleted. Electron-side effects (sessions, tabs, clearing partitions) are the
 * caller's job (WorkspaceController).
 */
export class WorkspaceService {
  private listeners = new Set<() => void>();

  constructor(
    private readonly repo: WorkspaceRepository,
    private readonly settings: SettingsService,
    private readonly engineExists: (id: string) => boolean = () => true,
  ) {}

  list(): WorkspaceDto[] {
    return this.repo.list();
  }

  get(id: string): WorkspaceDto | undefined {
    return this.repo.get(id);
  }

  default(): WorkspaceDto {
    const all = this.repo.list();
    const d = all.find((w) => w.isDefault) ?? all[0];
    if (!d) throw new AppError('NOT_FOUND', 'No workspace exists');
    return d;
  }

  /** The active workspace; a stale pointer (deleted workspace) falls back to the default one. */
  active(): WorkspaceDto {
    const id = this.settings.get('workspace.active');
    return (id && this.repo.get(id)) || this.default();
  }

  activeId(): string {
    return this.active().id;
  }

  create(input: WorkspaceInput): WorkspaceDto {
    if (this.repo.count() >= MAX_WORKSPACES) throw new AppError('INVALID', `At most ${MAX_WORKSPACES} workspaces are allowed`);
    const ws = this.repo.create({
      name: cleanWorkspaceName(input.name),
      icon: this.icon(input.icon),
      color: this.color(input.color),
      isolated: input.isolated === true,
      searchEngineId: this.engine(input.searchEngineId ?? null),
    });
    this.emit();
    return ws;
  }

  update(id: string, patch: { name?: string; icon?: string; color?: string; searchEngineId?: string | null }): WorkspaceDto {
    const ws = this.repo.update(id, {
      ...(patch.name !== undefined ? { name: cleanWorkspaceName(patch.name) } : {}),
      ...(patch.icon !== undefined ? { icon: this.icon(patch.icon) } : {}),
      ...(patch.color !== undefined ? { color: this.color(patch.color) } : {}),
      ...(patch.searchEngineId !== undefined ? { searchEngineId: this.engine(patch.searchEngineId) } : {}),
    });
    this.emit();
    return ws;
  }

  /** Persists the flag (no side effects). Existing cookies are NOT migrated between partitions. */
  setIsolated(id: string, isolated: boolean): WorkspaceDto {
    const ws = this.repo.setIsolated(id, isolated);
    this.emit();
    return ws;
  }

  setActive(id: string): WorkspaceDto {
    const ws = this.repo.get(id);
    if (!ws) throw new AppError('NOT_FOUND', 'Workspace not found');
    this.settings.set('workspace.active', id);
    this.repo.touch(id);
    this.emit();
    return ws;
  }

  /** Where the active workspace goes if `id` is deleted: the explicit target, else the default / first other one. */
  fallbackFor(id: string, target: WorkspaceDeleteTarget): WorkspaceDto {
    const others = this.repo.list().filter((w) => w.id !== id);
    if (others.length === 0) throw new AppError('INVALID', 'The last workspace cannot be deleted');
    if (target.mode === 'move') {
      const t = others.find((w) => w.id === target.targetId);
      if (!t) throw new AppError('INVALID', 'Choose another workspace to move the data to');
      return t;
    }
    return others.find((w) => w.isDefault) ?? (others[0] as WorkspaceDto);
  }

  /**
   * Deletes the workspace. `target.mode === 'move'` moves its scoped bookmarks and saved tabs to the target,
   * 'delete' removes them. The caller must already have switched away from it and have the user's confirmation.
   */
  delete(id: string, target: WorkspaceDeleteTarget): { deleted: WorkspaceDto; fallback: WorkspaceDto } {
    const ws = this.repo.get(id);
    if (!ws) throw new AppError('NOT_FOUND', 'Workspace not found');
    const fallback = this.fallbackFor(id, target);
    this.repo.delete(id, { targetId: target.mode === 'move' ? target.targetId : null, newDefaultId: ws.isDefault ? fallback.id : null });
    if (this.settings.get('workspace.active') === id) this.settings.set('workspace.active', fallback.id);
    this.emit();
    return { deleted: ws, fallback };
  }

  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  private icon(v: string): string {
    if (!isWorkspaceIcon(v)) throw new AppError('INVALID', 'Unknown workspace icon');
    return v;
  }
  private color(v: string): string {
    if (!isWorkspaceColor(v)) throw new AppError('INVALID', 'Colour is not in the palette');
    return v.toUpperCase();
  }
  private engine(id: string | null): string | null {
    if (id !== null && !this.engineExists(id)) throw new AppError('INVALID', 'Unknown search engine');
    return id;
  }
}
