"use client";

import { useState } from 'react';
import { Settings, Moon, Sun, LogOut, User as UserIcon, ChevronRight } from 'lucide-react';
import type { DesktopApp } from './desktop-apps';
import { useDesktopStore, getTheme } from '@/lib/desktop-theme';

interface SidebarProps {
  apps: DesktopApp[];
  activeId: string | null;
  onSelect: (id: string) => void;
  isAdmin: boolean;
  displayName: string;
  initial: string;
  photoURL?: string;
  onSignOut: () => void;
}

export function DesktopSidebar({
  apps,
  activeId,
  onSelect,
  displayName,
  initial,
  photoURL,
  onSignOut,
}: SidebarProps) {
  const { showLabels, sidebarSide, theme, setTheme } = useDesktopStore();
  const [menuOpen, setMenuOpen] = useState(false);

  const kind = getTheme(theme).kind;
  const toggleLight = () => setTheme(kind === 'light' ? 'xak' : 'light');

  const borderSide = sidebarSide === 'left' ? { borderRight: '1px solid var(--ds-border)' } : { borderLeft: '1px solid var(--ds-border)' };
  const width = showLabels ? 92 : 76;

  return (
    <aside
      className="ds-no-drag relative z-30 flex h-full shrink-0 flex-col items-center gap-1 py-3"
      style={{
        width,
        ...borderSide,
        background: 'color-mix(in srgb, var(--ds-surface) 82%, transparent)',
        backdropFilter: 'blur(20px)',
      }}
    >
      {/* Brand */}
      <button
        onClick={() => onSelect('home')}
        title="Home"
        className="mb-2 flex items-center justify-center rounded-2xl text-xl font-black italic transition-transform hover:scale-105"
        style={{ width: 48, height: 48, background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
      >
        X
      </button>

      <div className="my-1 h-px w-8" style={{ background: 'var(--ds-border)' }} />

      {/* Apps */}
      <nav className="ds-scroll flex w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto px-2 py-1">
        {apps.map((app) => {
          const active = activeId === app.id;
          return (
            <button
              key={app.id}
              onClick={() => onSelect(app.id)}
              title={app.name}
              className="group relative flex w-full flex-col items-center gap-1 rounded-2xl py-2 transition-all"
              style={{
                background: active ? `color-mix(in srgb, ${app.color} 20%, transparent)` : 'transparent',
              }}
            >
              {active && (
                <span
                  className="absolute left-0 top-1/2 h-6 w-1 -translate-y-1/2 rounded-full"
                  style={{ background: app.color, left: sidebarSide === 'left' ? undefined : 0, right: sidebarSide === 'left' ? 0 : undefined }}
                />
              )}
              <span
                className="flex items-center justify-center rounded-2xl transition-transform group-hover:scale-110"
                style={{
                  width: 44,
                  height: 44,
                  background: active ? app.color : 'var(--ds-surface2)',
                  color: active ? '#fff' : app.color,
                  boxShadow: active ? `0 8px 24px color-mix(in srgb, ${app.color} 45%, transparent)` : 'none',
                }}
              >
                <app.icon className="h-5 w-5" />
              </span>
              {showLabels && (
                <span
                  className="max-w-full truncate px-1 text-[9px] font-black uppercase tracking-wider"
                  style={{ color: active ? 'var(--ds-text)' : 'var(--ds-muted)' }}
                >
                  {app.name}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="my-1 h-px w-8" style={{ background: 'var(--ds-border)' }} />

      {/* Utilities */}
      <div className="flex flex-col items-center gap-1.5">
        <SidebarButton
          title={kind === 'light' ? 'Switch to dark' : 'Switch to light'}
          onClick={toggleLight}
          active={false}
        >
          {kind === 'light' ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
        </SidebarButton>

        <SidebarButton
          title="Settings"
          onClick={() => onSelect('settings')}
          active={activeId === 'settings'}
          iconColor="var(--ds-primary)"
        >
          <Settings className="h-5 w-5" />
        </SidebarButton>

        <div className="relative">
          <button
            onClick={() => setMenuOpen((v) => !v)}
            title={displayName}
            className="mt-1 flex items-center justify-center overflow-hidden rounded-full text-sm font-black transition-transform hover:scale-105"
            style={{ width: 40, height: 40, background: 'var(--ds-surface2)', border: '2px solid var(--ds-border)', color: 'var(--ds-text)' }}
          >
            {photoURL ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photoURL} alt={displayName} className="h-full w-full object-cover" />
            ) : (
              initial
            )}
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div
                className="ds-pop absolute z-50 w-56 overflow-hidden rounded-2xl p-1.5 shadow-2xl"
                style={
                  {
                    bottom: 0,
                    ...(sidebarSide === 'left' ? { left: 52 } : { right: 52 }),
                    background: 'var(--ds-elevated)',
                    border: '1px solid var(--ds-border)',
                  } as React.CSSProperties
                }
              >
                <div className="flex items-center gap-3 rounded-xl px-3 py-3" style={{ borderBottom: '1px solid var(--ds-border)' }}>
                  <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full text-sm font-black" style={{ background: 'var(--ds-surface2)', color: 'var(--ds-text)' }}>
                    {photoURL ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={photoURL} alt={displayName} className="h-full w-full object-cover" />
                    ) : (
                      initial
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold" style={{ color: 'var(--ds-text)' }}>{displayName}</div>
                    <div className="truncate text-[11px]" style={{ color: 'var(--ds-muted)' }}>Signed in</div>
                  </div>
                </div>
                <button
                  onClick={() => { setMenuOpen(false); onSelect('settings'); }}
                  className="mt-1 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-bold uppercase tracking-wider transition-colors hover:brightness-125"
                  style={{ color: 'var(--ds-text)' }}
                >
                  <UserIcon className="h-4 w-4" style={{ color: 'var(--ds-primary)' }} /> Account settings
                  <ChevronRight className="ml-auto h-4 w-4 opacity-40" />
                </button>
                <button
                  onClick={onSignOut}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-bold uppercase tracking-wider text-rose-500 transition-colors hover:bg-rose-500/10"
                >
                  <LogOut className="h-4 w-4" /> Sign out
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </aside>
  );
}

function SidebarButton({
  children,
  title,
  onClick,
  active,
  iconColor,
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
  active: boolean;
  iconColor?: string;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="flex items-center justify-center rounded-2xl transition-all hover:brightness-125"
      style={{
        width: 44,
        height: 44,
        background: active ? 'color-mix(in srgb, var(--ds-primary) 22%, transparent)' : 'var(--ds-surface2)',
        color: iconColor || 'var(--ds-muted)',
      }}
    >
      {children}
    </button>
  );
}
