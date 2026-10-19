import type { LucideIcon } from 'lucide-react';
import {
  Gamepad2,
  CalendarDays,
  Archive,
  Palette,
  KeyRound,
  Bot,
  Languages,
  ShieldCheck,
  Settings,
} from 'lucide-react';

export interface DesktopApp {
  id: string;
  name: string;
  route: string;
  icon: LucideIcon;
  color: string;
  /** Only shown to administrators. */
  adminOnly?: boolean;
}

/**
 * The apps that appear in the desktop sidebar. This is intentionally a subset
 * of the full Xakteir catalogue — the desktop build stays focused.
 */
export const DESKTOP_APPS: DesktopApp[] = [
  { id: 'games', name: 'Games', route: '/games', icon: Gamepad2, color: '#8b5cf6' },
  { id: 'plan', name: 'Plan', route: '/plan', icon: CalendarDays, color: '#f59e0b' },
  { id: 'archive', name: 'Archive', route: '/archive', icon: Archive, color: '#f97316' },
  { id: 'art', name: 'Art', route: '/art', icon: Palette, color: '#ec4899' },
  { id: 'authenticator', name: 'Authenticator', route: '/authenticator', icon: KeyRound, color: '#14b8a6' },
  { id: 'buddy', name: 'Buddy', route: '/buddy', icon: Bot, color: '#fb7185' },
  { id: 'translate', name: 'Translate', route: '/translate', icon: Languages, color: '#60a5fa' },
  { id: 'admin', name: 'Admin', route: '/admin', icon: ShieldCheck, color: '#eab308', adminOnly: true },
];

export const SETTINGS_APP: DesktopApp = {
  id: 'settings',
  name: 'Settings',
  route: '/desktop',
  icon: Settings,
  color: '#a1a1aa',
};

export const ADMIN_EMAILS = ['admin@xakteir.com', 'admin2@xakteir.com'];
