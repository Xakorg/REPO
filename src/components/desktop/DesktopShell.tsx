"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import { useUser, useFirestore, useDoc, useMemoFirebase, useAuth } from '@/firebase';
import { doc } from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import { Chrome, House, Minus, Square, X as CloseIcon, Loader2, PanelTop } from 'lucide-react';
import { DESKTOP_APPS, ADMIN_EMAILS, type DesktopApp } from './desktop-apps';
import { DesktopSidebar } from './DesktopSidebar';
import { DesktopSettings } from './DesktopSettings';
import { useDesktopStore } from '@/lib/desktop-theme';

function useElectron() {
  const [api, setApi] = useState<any>(null);
  useEffect(() => {
    setApi((window as any).electron || null);
  }, []);
  return api;
}

function Welcome() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000 * 30);
    return () => clearInterval(id);
  }, []);

  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center gap-8 px-8 text-center">
      <div className="ds-fade-in flex flex-col items-center gap-4">
        <h1 className="text-6xl font-black italic tracking-tighter sm:text-7xl" style={{ color: 'var(--ds-text)' }}>
          X A K T E I R
        </h1>
        <p className="text-[11px] font-black uppercase tracking-[0.6em]" style={{ color: 'var(--ds-muted)' }}>
          Choose an app to begin
        </p>
      </div>

      <div className="ds-fade-in flex flex-col items-center">
        <div className="text-7xl font-black tracking-tighter sm:text-8xl" style={{ color: 'var(--ds-text)' }}>
          {time}
        </div>
        <div className="mt-2 text-sm font-semibold uppercase tracking-[0.3em]" style={{ color: 'var(--ds-muted)' }}>
          {date}
        </div>
      </div>
    </div>
  );
}

export function DesktopShell() {
  const { user } = useUser();
  const firestore = useFirestore();
  const auth = useAuth();
  const electron = useElectron();

  const {
    appOrder,
    hiddenApps,
    showTopBar,
    sidebarSide,
  } = useDesktopStore();

  const [activeId, setActiveId] = useState<string | null>(null);
  const [frameLoading, setFrameLoading] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const adminRoleRef = useMemoFirebase(() => {
    if (!firestore || !user) return null;
    return doc(firestore, 'admins', user.uid);
  }, [firestore, user]);
  const { data: adminRole } = useDoc(adminRoleRef);

  const isAdmin =
    ADMIN_EMAILS.includes(user?.email?.toLowerCase() || '') || !!adminRole;

  const visibleApps = useMemo<DesktopApp[]>(() => {
    const visible = DESKTOP_APPS.filter(
      (a) => !hiddenApps.includes(a.id) && (isAdmin || !a.adminOnly),
    );
    const order = appOrder.length ? appOrder : DESKTOP_APPS.map((a) => a.id);
    const byId = new Map(visible.map((a) => [a.id, a]));
    const ordered = order.map((id) => byId.get(id)).filter(Boolean) as DesktopApp[];
    visible.forEach((a) => {
      if (!ordered.find((o) => o.id === a.id)) ordered.push(a);
    });
    return ordered;
  }, [hiddenApps, isAdmin, appOrder]);

  const activeApp = useMemo(
    () => visibleApps.find((a) => a.id === activeId) || null,
    [visibleApps, activeId],
  );

  useEffect(() => {
    if (activeApp) setFrameLoading(true);
  }, [activeId, activeApp]);

  const openApp = (id: string) => setActiveId(id);

  const handleSignOut = async () => {
    try {
      await signOut(auth);
    } catch {
      /* noop */
    }
    localStorage.removeItem('xakteir_accounts');
    localStorage.removeItem('xakteir_active_account_id');
    window.dispatchEvent(new Event('xakteir-accounts-changed'));
    window.location.reload();
  };

  const displayName = user?.displayName?.replace(/^@+/, '') || user?.email?.split('@')[0] || 'User';
  const initial = (displayName || 'U')[0]?.toUpperCase();

  const rowDirection = sidebarSide === 'left' ? 'flex-row' : 'flex-row-reverse';

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div className="ds-wallpaper" />

      <div className={`relative z-10 flex h-full w-full ${rowDirection}`}>
        <DesktopSidebar
          apps={visibleApps}
          activeId={activeId}
          onSelect={openApp}
          isAdmin={isAdmin}
          displayName={displayName}
          initial={initial}
          photoURL={user?.photoURL || undefined}
          onSignOut={handleSignOut}
        />

        <main className="relative flex h-full min-w-0 flex-1 flex-col">
          {showTopBar && (
            <div
              className="ds-drag relative z-20 flex h-12 shrink-0 items-center justify-between px-4"
              style={{ borderBottom: '1px solid var(--ds-border)', background: 'color-mix(in srgb, var(--ds-surface) 70%, transparent)', backdropFilter: 'blur(18px)' }}
            >
              <div className="ds-no-drag flex items-center gap-3">
                <button
                  onClick={() => setActiveId(null)}
                  title="Home"
                  className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:brightness-110"
                  style={{ background: 'var(--ds-surface2)', color: 'var(--ds-muted)' }}
                >
                  <House className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-2 text-sm font-black uppercase italic tracking-widest" style={{ color: 'var(--ds-text)' }}>
                  {activeId === 'settings' ? (
                    <>
                      <PanelTop className="h-4 w-4" style={{ color: 'var(--ds-primary)' }} /> Settings
                    </>
                  ) : activeApp ? (
                    <>
                      <activeApp.icon className="h-4 w-4" style={{ color: activeApp.color }} /> {activeApp.name}
                    </>
                  ) : (
                    <>Xakteir Desktop</>
                  )}
                </div>
              </div>

              {electron && (
                <div className="ds-no-drag flex items-center gap-1">
                  <button
                    onClick={() => electron.window?.minimize?.()}
                    title="Minimize"
                    className="flex h-8 w-9 items-center justify-center rounded-lg transition-colors hover:brightness-125"
                    style={{ color: 'var(--ds-muted)' }}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => electron.window?.maximize?.()}
                    title="Maximize"
                    className="flex h-8 w-9 items-center justify-center rounded-lg transition-colors hover:brightness-125"
                    style={{ color: 'var(--ds-muted)' }}
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => electron.window?.close?.()}
                    title="Close"
                    className="flex h-8 w-9 items-center justify-center rounded-lg transition-colors hover:bg-rose-500 hover:text-white"
                    style={{ color: 'var(--ds-muted)' }}
                  >
                    <CloseIcon className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="relative min-h-0 flex-1">
            {activeId === 'settings' ? (
              <DesktopSettings isAdmin={isAdmin} />
            ) : activeApp ? (
              <div className="relative h-full w-full">
                {frameLoading && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center" style={{ background: 'var(--ds-bg)' }}>
                    <Loader2 className="h-8 w-8 animate-spin" style={{ color: 'var(--ds-primary)' }} />
                  </div>
                )}
                <iframe
                  ref={frameRef}
                  key={activeApp.id}
                  src={activeApp.route}
                  title={activeApp.name}
                  onLoad={() => setFrameLoading(false)}
                  allow="camera; microphone; clipboard-read; clipboard-write; fullscreen; gamepad; autoplay"
                  allowFullScreen
                  className="h-full w-full border-0 bg-transparent"
                />
              </div>
            ) : (
              <Welcome />
            )}
          </div>
        </main>
      </div>

      {/* Subtle "open in browser" hint for non-desktop usage */}
      {!electron && (
        <div
          className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full px-4 py-1.5 text-[10px] font-black uppercase tracking-widest"
          style={{ background: 'color-mix(in srgb, var(--ds-surface) 80%, transparent)', color: 'var(--ds-muted)', border: '1px solid var(--ds-border)' }}
        >
          <span className="inline-flex items-center gap-2"><Chrome className="h-3 w-3" /> Browser preview</span>
        </div>
      )}
    </div>
  );
}
