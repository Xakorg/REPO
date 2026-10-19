import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Xakteir Desktop theme system.
 *
 * Themes are declared as a small set of semantic colours. The provider turns
 * them into CSS custom properties (`--ds-*`) scoped to `.xak-desktop[data-theme]`
 * so every part of the shell (and the rebuilt settings) can be themed live.
 */

export type ThemeKind = 'dark' | 'light';

export interface ThemeColors {
  bg: string;
  surface: string;
  surface2: string;
  elevated: string;
  border: string;
  text: string;
  muted: string;
  primary: string;
  primary2: string;
  onPrimary: string;
  accent: string;
}

export interface DesktopTheme {
  id: string;
  name: string;
  kind: ThemeKind;
  colors: ThemeColors;
}

const darkBase = (
  base: Partial<ThemeColors> & Pick<ThemeColors, 'bg' | 'surface' | 'primary'>,
): ThemeColors => ({
  surface2: base.surface,
  elevated: base.surface,
  border: 'rgba(255,255,255,0.09)',
  text: '#f5f5f8',
  muted: 'rgba(245,245,248,0.55)',
  primary2: base.primary,
  onPrimary: '#0b0a12',
  accent: base.primary,
  ...base,
});

const lightBase = (
  base: Partial<ThemeColors> & Pick<ThemeColors, 'bg' | 'surface' | 'primary'>,
): ThemeColors => ({
  surface2: '#ffffff',
  elevated: '#ffffff',
  border: 'rgba(15,23,42,0.10)',
  text: '#0f172a',
  muted: 'rgba(15,23,42,0.55)',
  primary2: base.primary,
  onPrimary: '#ffffff',
  accent: base.primary,
  ...base,
});

export const DESKTOP_THEMES: DesktopTheme[] = [
  {
    id: 'xak',
    name: 'Xakteir Dark',
    kind: 'dark',
    colors: darkBase({ bg: '#0b0a12', surface: '#161324', surface2: '#1e1a30', elevated: '#26203d', primary: '#a78bfa', primary2: '#7c3aed', accent: '#f472b6' }),
  },
  {
    id: 'light',
    name: 'Daylight',
    kind: 'light',
    colors: lightBase({ bg: '#f4f5f7', surface: '#ffffff', surface2: '#eef0f4', elevated: '#ffffff', primary: '#7c3aed', primary2: '#6d28d9', accent: '#db2777' }),
  },
  {
    id: 'amoled',
    name: 'AMOLED',
    kind: 'dark',
    colors: darkBase({ bg: '#000000', surface: '#070707', surface2: '#0e0e0e', elevated: '#141414', primary: '#8b5cf6', accent: '#22d3ee', border: 'rgba(255,255,255,0.07)' }),
  },
  {
    id: 'midnight',
    name: 'Midnight',
    kind: 'dark',
    colors: darkBase({ bg: '#060b18', surface: '#0d1629', surface2: '#13203b', elevated: '#182a4d', primary: '#3b82f6', primary2: '#2563eb', accent: '#22d3ee' }),
  },
  {
    id: 'nord',
    name: 'Nord',
    kind: 'dark',
    colors: darkBase({ bg: '#2e3440', surface: '#3b4252', surface2: '#434c5e', elevated: '#4c566a', primary: '#88c0d0', primary2: '#81a1c1', accent: '#b48ead', text: '#eceff4', muted: 'rgba(236,239,244,0.6)' }),
  },
  {
    id: 'dracula',
    name: 'Dracula',
    kind: 'dark',
    colors: darkBase({ bg: '#21222c', surface: '#282a36', surface2: '#343746', elevated: '#3c3f58', primary: '#bd93f9', primary2: '#8be9fd', accent: '#ff79c6' }),
  },
  {
    id: 'synthwave',
    name: 'Synthwave',
    kind: 'dark',
    colors: darkBase({ bg: '#1a0b2e', surface: '#241041', surface2: '#33175c', elevated: '#411d74', primary: '#ff2e97', primary2: '#b026ff', accent: '#00e5ff' }),
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk',
    kind: 'dark',
    colors: darkBase({ bg: '#0a0612', surface: '#140a24', surface2: '#1d0f33', elevated: '#28144a', primary: '#fcee0a', primary2: '#ff003c', accent: '#00f0ff', text: '#f5f0ff' }),
  },
  {
    id: 'matrix',
    name: 'Matrix',
    kind: 'dark',
    colors: darkBase({ bg: '#000600', surface: '#04140a', surface2: '#062011', elevated: '#0a2e18', primary: '#22c55e', primary2: '#16a34a', accent: '#4ade80' }),
  },
  {
    id: 'solarized-dark',
    name: 'Solarized Dark',
    kind: 'dark',
    colors: darkBase({ bg: '#002b36', surface: '#073642', surface2: '#0b4654', elevated: '#11535f', primary: '#268bd2', primary2: '#2aa198', accent: '#b58900', text: '#eee8d5', muted: 'rgba(238,232,213,0.6)' }),
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    kind: 'light',
    colors: lightBase({ bg: '#fdf6e3', surface: '#ffffff', surface2: '#f4ecd8', elevated: '#ffffff', text: '#073642', muted: 'rgba(7,54,66,0.6)', primary: '#268bd2', primary2: '#2aa198', accent: '#cb4b16', border: 'rgba(7,54,66,0.12)' }),
  },
  {
    id: 'forest',
    name: 'Forest',
    kind: 'dark',
    colors: darkBase({ bg: '#07160f', surface: '#0f2418', surface2: '#163321', elevated: '#1e422b', primary: '#34d399', primary2: '#10b981', accent: '#a3e635' }),
  },
  {
    id: 'ocean',
    name: 'Ocean',
    kind: 'dark',
    colors: darkBase({ bg: '#04141f', surface: '#0a2435', surface2: '#0e3248', elevated: '#124160', primary: '#38bdf8', primary2: '#0ea5e9', accent: '#22d3ee' }),
  },
  {
    id: 'sunset',
    name: 'Sunset',
    kind: 'dark',
    colors: darkBase({ bg: '#1a0d12', surface: '#2a1420', surface2: '#3a1c2c', elevated: '#4a2438', primary: '#fb923c', primary2: '#f97316', accent: '#f43f5e' }),
  },
  {
    id: 'rose',
    name: 'Rosé',
    kind: 'light',
    colors: lightBase({ bg: '#fff1f4', surface: '#ffffff', surface2: '#ffe4ea', elevated: '#ffffff', text: '#3f1020', muted: 'rgba(63,16,32,0.55)', primary: '#e11d48', primary2: '#be123c', accent: '#f97316', border: 'rgba(63,16,32,0.10)' }),
  },
  {
    id: 'coffee',
    name: 'Coffee',
    kind: 'dark',
    colors: darkBase({ bg: '#1b140f', surface: '#2a1f16', surface2: '#3a2b1e', elevated: '#4a3826', primary: '#d4a373', primary2: '#b08968', accent: '#faedcd', text: '#f5ede2', muted: 'rgba(245,237,226,0.6)' }),
  },
  {
    id: 'mono',
    name: 'Monochrome',
    kind: 'dark',
    colors: darkBase({ bg: '#111111', surface: '#1b1b1b', surface2: '#262626', elevated: '#333333', primary: '#e5e5e5', primary2: '#a3a3a3', accent: '#737373', onPrimary: '#111111' }),
  },
  {
    id: 'grape',
    name: 'Grape',
    kind: 'dark',
    colors: darkBase({ bg: '#160b26', surface: '#221038', surface2: '#2e1750', elevated: '#3c1f68', primary: '#c084fc', primary2: '#9333ea', accent: '#e879f9' }),
  },
  {
    id: 'amber',
    name: 'Amber',
    kind: 'dark',
    colors: darkBase({ bg: '#18130a', surface: '#261d0f', surface2: '#352916', elevated: '#45351d', primary: '#fbbf24', primary2: '#f59e0b', accent: '#f97316' }),
  },
  {
    id: 'crimson',
    name: 'Crimson',
    kind: 'dark',
    colors: darkBase({ bg: '#180a0d', surface: '#271013', surface2: '#37161b', elevated: '#471d23', primary: '#ef4444', primary2: '#dc2626', accent: '#f97316' }),
  },
  {
    id: 'sky',
    name: 'Sky',
    kind: 'light',
    colors: lightBase({ bg: '#eff6ff', surface: '#ffffff', surface2: '#dbeafe', elevated: '#ffffff', text: '#0c1a3a', muted: 'rgba(12,26,58,0.55)', primary: '#0ea5e9', primary2: '#0284c7', accent: '#6366f1', border: 'rgba(12,26,58,0.10)' }),
  },
  {
    id: 'mint',
    name: 'Mint',
    kind: 'light',
    colors: lightBase({ bg: '#ecfdf5', surface: '#ffffff', surface2: '#d1fae5', elevated: '#ffffff', text: '#052e26', muted: 'rgba(5,46,38,0.55)', primary: '#10b981', primary2: '#059669', accent: '#14b8a6', border: 'rgba(5,46,38,0.10)' }),
  },
  {
    id: 'slate',
    name: 'Slate',
    kind: 'light',
    colors: lightBase({ bg: '#f1f5f9', surface: '#ffffff', surface2: '#e2e8f0', elevated: '#ffffff', text: '#0f172a', muted: 'rgba(15,23,42,0.55)', primary: '#475569', primary2: '#334155', accent: '#0ea5e9', onPrimary: '#ffffff', border: 'rgba(15,23,42,0.10)' }),
  },
  {
    id: 'lavender',
    name: 'Lavender',
    kind: 'light',
    colors: lightBase({ bg: '#f5f3ff', surface: '#ffffff', surface2: '#ede9fe', elevated: '#ffffff', text: '#1e1b4b', muted: 'rgba(30,27,75,0.55)', primary: '#8b5cf6', primary2: '#7c3aed', accent: '#d946ef', border: 'rgba(30,27,75,0.10)' }),
  },
  {
    id: 'terminal',
    name: 'Terminal',
    kind: 'dark',
    colors: darkBase({ bg: '#0c0c0c', surface: '#131313', surface2: '#1c1c1c', elevated: '#262626', primary: '#33ff66', primary2: '#00cc44', accent: '#00d9ff', text: '#c8ffd4', muted: 'rgba(200,255,212,0.55)' }),
  },
];

export const DEFAULT_THEME_ID = 'xak';

export function getTheme(id: string): DesktopTheme {
  return DESKTOP_THEMES.find((t) => t.id === id) || DESKTOP_THEMES[0];
}

/** Builds the full stylesheet for every theme, scoped to the desktop shell. */
export function buildThemeCss(): string {
  return DESKTOP_THEMES.map((theme) => {
    const c = theme.colors;
    return `.xak-desktop[data-theme="${theme.id}"]{
      --ds-bg:${c.bg};
      --ds-surface:${c.surface};
      --ds-surface2:${c.surface2};
      --ds-elevated:${c.elevated};
      --ds-border:${c.border};
      --ds-text:${c.text};
      --ds-muted:${c.muted};
      --ds-primary:${c.primary};
      --ds-primary2:${c.primary2};
      --ds-on-primary:${c.onPrimary};
      --ds-accent:${c.accent};
      color-scheme:${theme.kind};
    }`;
  }).join('\n');
}

export type SidebarSide = 'left' | 'right';

export interface AppSettingValues {
  [key: string]: string | number | boolean;
}

export interface DesktopState {
  theme: string;
  setTheme: (theme: string) => void;

  sidebarSide: SidebarSide;
  setSidebarSide: (side: SidebarSide) => void;

  showLabels: boolean;
  setShowLabels: (value: boolean) => void;

  showTopBar: boolean;
  setShowTopBar: (value: boolean) => void;

  reduceMotion: boolean;
  setReduceMotion: (value: boolean) => void;

  uiScale: number;
  setUiScale: (value: number) => void;

  wallpaper: string;
  setWallpaper: (value: string) => void;

  /** Order of app ids in the sidebar. */
  appOrder: string[];
  setAppOrder: (order: string[]) => void;

  /** App ids hidden from the sidebar. */
  hiddenApps: string[];
  toggleHiddenApp: (appId: string) => void;

  /** Per-app preferences, keyed by app id. */
  appSettings: Record<string, AppSettingValues>;
  setAppSetting: (appId: string, key: string, value: string | number | boolean) => void;
}

export const useDesktopStore = create<DesktopState>()(
  persist(
    (set) => ({
      theme: DEFAULT_THEME_ID,
      setTheme: (theme) => set({ theme }),

      sidebarSide: 'right',
      setSidebarSide: (sidebarSide) => set({ sidebarSide }),

      showLabels: true,
      setShowLabels: (showLabels) => set({ showLabels }),

      showTopBar: true,
      setShowTopBar: (showTopBar) => set({ showTopBar }),

      reduceMotion: false,
      setReduceMotion: (reduceMotion) => set({ reduceMotion }),

      uiScale: 1,
      setUiScale: (uiScale) => set({ uiScale }),

      wallpaper: 'aurora',
      setWallpaper: (wallpaper) => set({ wallpaper }),

      appOrder: [],
      setAppOrder: (appOrder) => set({ appOrder }),

      hiddenApps: [],
      toggleHiddenApp: (appId) =>
        set((state) => ({
          hiddenApps: state.hiddenApps.includes(appId)
            ? state.hiddenApps.filter((id) => id !== appId)
            : [...state.hiddenApps, appId],
        })),

      appSettings: {},
      setAppSetting: (appId, key, value) =>
        set((state) => ({
          appSettings: {
            ...state.appSettings,
            [appId]: { ...(state.appSettings[appId] || {}), [key]: value },
          },
        })),
    }),
    { name: 'xakteir-desktop-storage', version: 1 },
  ),
);

export interface Wallpaper {
  id: string;
  name: string;
  css: string;
  size?: string;
}

export const WALLPAPERS: Wallpaper[] = [
  { id: 'none', name: 'Solid', css: 'none' },
  { id: 'aurora', name: 'Aurora', css: 'radial-gradient(1200px 800px at 15% 10%, color-mix(in srgb, var(--ds-primary) 45%, transparent), transparent 60%), radial-gradient(1000px 700px at 90% 90%, color-mix(in srgb, var(--ds-accent) 40%, transparent), transparent 55%)' },
  { id: 'mesh', name: 'Mesh', css: 'linear-gradient(135deg, color-mix(in srgb, var(--ds-primary) 35%, transparent), transparent 45%), linear-gradient(315deg, color-mix(in srgb, var(--ds-accent) 35%, transparent), transparent 45%)' },
  { id: 'glow', name: 'Top Glow', css: 'radial-gradient(900px 500px at 50% -10%, color-mix(in srgb, var(--ds-primary) 50%, transparent), transparent 70%)' },
  { id: 'grid', name: 'Grid', css: 'linear-gradient(var(--ds-border) 1px, transparent 1px), linear-gradient(90deg, var(--ds-border) 1px, transparent 1px)', size: '44px 44px' },
];
