import { BookOpen, Briefcase, Building2, Camera, Code, Coffee, FlaskConical, Gamepad2, Globe, GraduationCap, Heart, House, Lightbulb, Music, Palette, Plane, Rocket, Search, ShoppingCart, Star, User, Wrench, type LucideIcon } from 'lucide-react';
import type { WorkspaceIcon } from '../../shared/workspaces/types';

/** One component per allowlisted icon name (WORKSPACE_ICONS). Unknown names fall back to a globe. */
export const WORKSPACE_ICON_COMPONENTS: Record<WorkspaceIcon, LucideIcon> = {
  user: User,
  code: Code,
  briefcase: Briefcase,
  search: Search,
  'graduation-cap': GraduationCap,
  home: House,
  star: Star,
  heart: Heart,
  'book-open': BookOpen,
  globe: Globe,
  rocket: Rocket,
  'shopping-cart': ShoppingCart,
  music: Music,
  camera: Camera,
  'gamepad-2': Gamepad2,
  wrench: Wrench,
  'flask-conical': FlaskConical,
  palette: Palette,
  coffee: Coffee,
  'building-2': Building2,
  plane: Plane,
  lightbulb: Lightbulb,
};

export function WorkspaceBadge({ icon, color, size = 18, className = '' }: { icon: string; color: string; size?: number; className?: string }) {
  const Icon = WORKSPACE_ICON_COMPONENTS[icon as WorkspaceIcon] ?? Globe;
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-md text-white ${className}`}
      style={{ width: size + 8, height: size + 8, background: color }}
    >
      <Icon size={size - 2} />
    </span>
  );
}
