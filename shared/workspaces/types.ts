/** Workspace constants and DTOs. No runtime dependencies (used by main, preload-free pages and the chrome UI). */

/** Lucide icon names a workspace may use (kebab-case, as stored). Anything else is rejected. */
export const WORKSPACE_ICONS = [
  'user', 'code', 'briefcase', 'search', 'graduation-cap', 'home', 'star', 'heart', 'book-open', 'globe', 'rocket',
  'shopping-cart', 'music', 'camera', 'gamepad-2', 'wrench', 'flask-conical', 'palette', 'coffee', 'building-2', 'plane', 'lightbulb',
] as const;
export type WorkspaceIcon = (typeof WORKSPACE_ICONS)[number];

/** Fixed colour palette (uppercase #RRGGBB). The five seeded workspaces use the first five. */
export const WORKSPACE_COLORS = [
  '#3D8BFF', '#8B5CF6', '#3DDC97', '#FFB547', '#FF5D6C', '#22C7E6', '#F472B6', '#A3E635', '#FB923C', '#94A3B8',
] as const;
export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

export const DEFAULT_PARTITION = 'persist:default';
export const WORKSPACE_NAME_MAX = 64;
/** Hard cap so a runaway UI cannot create thousands of partitions. */
export const MAX_WORKSPACES = 24;

export function isWorkspaceIcon(v: string): v is WorkspaceIcon {
  return (WORKSPACE_ICONS as readonly string[]).includes(v);
}
export function isWorkspaceColor(v: string): v is WorkspaceColor {
  return (WORKSPACE_COLORS as readonly string[]).includes(v.toUpperCase());
}

/** Partition for a workspace: isolated -> its own persistent partition, otherwise the shared browsing partition. */
export function partitionFor(id: string, isolated: boolean): string {
  return isolated ? `persist:ws-${id}` : DEFAULT_PARTITION;
}

export interface WorkspaceDto {
  id: string;
  name: string;
  icon: WorkspaceIcon;
  color: WorkspaceColor;
  isolated: boolean;
  partition: string;
  position: number;
  isDefault: boolean;
  /** Per-workspace default search engine id (null = global default). */
  searchEngineId: string | null;
}

export interface WorkspacesState {
  workspaces: WorkspaceDto[];
  activeId: string;
}

export interface WorkspaceOptions {
  icons: readonly string[];
  colors: readonly string[];
}

/** What happens to the data a deleted workspace owns. Explicit: there is no silent default. */
export type WorkspaceDeleteTarget = { mode: 'move'; targetId: string } | { mode: 'delete' };
