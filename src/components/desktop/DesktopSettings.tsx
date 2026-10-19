"use client";

import { useMemo, useState } from 'react';
import {
  Palette,
  PanelRightOpen,
  LayoutGrid,
  UserCog,
  Info,
  Check,
  Eye,
  EyeOff,
  ChevronUp,
  ChevronDown,
  Monitor,
  Sparkles,
} from 'lucide-react';
import { DESKTOP_APPS, ADMIN_EMAILS, type DesktopApp } from './desktop-apps';
import { DESKTOP_THEMES, WALLPAPERS, useDesktopStore } from '@/lib/desktop-theme';
import { APP_SETTINGS_SCHEMA, type SettingField } from './app-settings-schema';
import { useUser } from '@/firebase';

type SectionId = 'appearance' | 'sidebar' | 'apps' | 'account' | 'about';

const SECTIONS: { id: SectionId; label: string; icon: React.ElementType }[] = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'sidebar', label: 'Sidebar', icon: PanelRightOpen },
  { id: 'apps', label: 'App settings', icon: LayoutGrid },
  { id: 'account', label: 'Account', icon: UserCog },
  { id: 'about', label: 'About', icon: Info },
];

export function DesktopSettings({ isAdmin }: { isAdmin: boolean }) {
  const [section, setSection] = useState<SectionId>('appearance');
  const { user } = useUser();

  const visibleApps = useMemo(
    () => DESKTOP_APPS.filter((a) => isAdmin || !a.adminOnly),
    [isAdmin],
  );

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Settings nav */}
      <div
        className="ds-scroll flex w-56 shrink-0 flex-col gap-1 overflow-y-auto p-4"
        style={{ borderRight: '1px solid var(--ds-border)', background: 'color-mix(in srgb, var(--ds-surface) 55%, transparent)' }}
      >
        <h2 className="px-3 pb-3 text-lg font-black italic tracking-tighter" style={{ color: 'var(--ds-text)' }}>
          Settings
        </h2>
        {SECTIONS.map((s) => {
          const active = section === s.id;
          return (
            <button
              key={s.id}
              onClick={() => setSection(s.id)}
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-black uppercase tracking-wider transition-colors"
              style={{
                background: active ? 'color-mix(in srgb, var(--ds-primary) 20%, transparent)' : 'transparent',
                color: active ? 'var(--ds-primary)' : 'var(--ds-muted)',
              }}
            >
              <s.icon className="h-4 w-4" />
              {s.label}
            </button>
          );
        })}
      </div>

      {/* Settings content */}
      <div className="ds-scroll flex-1 overflow-y-auto p-8">
        <div className="mx-auto max-w-3xl space-y-6">
          {section === 'appearance' && <AppearancePanel />}
          {section === 'sidebar' && <SidebarPanel apps={visibleApps} />}
          {section === 'apps' && <AppsPanel apps={visibleApps} />}
          {section === 'account' && <AccountPanel email={user?.email || ''} displayName={user?.displayName || ''} isAdmin={isAdmin} />}
          {section === 'about' && <AboutPanel />}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shared controls                                                     */
/* ------------------------------------------------------------------ */

function Card({ title, subtitle, icon: Icon, children }: { title: string; subtitle?: string; icon?: React.ElementType; children: React.ReactNode }) {
  return (
    <section
      className="rounded-3xl p-6"
      style={{ background: 'var(--ds-surface)', border: '1px solid var(--ds-border)' }}
    >
      <div className="mb-5 flex items-center gap-3">
        {Icon && (
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl" style={{ background: 'var(--ds-surface2)', color: 'var(--ds-primary)' }}>
            <Icon className="h-5 w-5" />
          </span>
        )}
        <div>
          <h3 className="text-base font-black uppercase italic tracking-tight" style={{ color: 'var(--ds-text)' }}>{title}</h3>
          {subtitle && <p className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ds-muted)' }}>{subtitle}</p>}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!checked)}
      className="relative h-6 w-11 shrink-0 rounded-full transition-colors"
      style={{ background: checked ? 'var(--ds-primary)' : 'var(--ds-surface2)', border: '1px solid var(--ds-border)' }}
      role="switch"
      aria-checked={checked}
    >
      <span
        className="absolute top-0.5 h-4 w-4 rounded-full transition-transform"
        style={{
          background: checked ? 'var(--ds-on-primary)' : 'var(--ds-muted)',
          transform: checked ? 'translateX(21px)' : 'translateX(3px)',
          left: 0,
        }}
      />
    </button>
  );
}

function Row({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-sm font-bold" style={{ color: 'var(--ds-text)' }}>{label}</div>
        {description && <div className="text-[11px]" style={{ color: 'var(--ds-muted)' }}>{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SelectInput({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="rounded-xl px-3 py-2 text-sm font-semibold outline-none"
      style={{ background: 'var(--ds-surface2)', color: 'var(--ds-text)', border: '1px solid var(--ds-border)' }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

/* ------------------------------------------------------------------ */
/* Panels                                                              */
/* ------------------------------------------------------------------ */

function AppearancePanel() {
  const { theme, setTheme, wallpaper, setWallpaper, uiScale, setUiScale, reduceMotion, setReduceMotion, showTopBar, setShowTopBar } =
    useDesktopStore();

  return (
    <>
      <Card title="Theme" subtitle="Dark, light and everything between" icon={Palette}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {DESKTOP_THEMES.map((t) => {
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTheme(t.id)}
                className="group relative overflow-hidden rounded-2xl p-3 text-left transition-transform hover:scale-[1.02]"
                style={{
                  background: 'var(--ds-surface2)',
                  border: active ? '2px solid var(--ds-primary)' : '2px solid transparent',
                }}
              >
                <div className="mb-2 flex gap-1.5">
                  <span className="h-6 w-6 rounded-lg" style={{ background: t.colors.bg, border: '1px solid var(--ds-border)' }} />
                  <span className="h-6 w-6 rounded-lg" style={{ background: t.colors.primary }} />
                  <span className="h-6 w-6 rounded-lg" style={{ background: t.colors.accent }} />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-black uppercase tracking-wider" style={{ color: 'var(--ds-text)' }}>{t.name}</span>
                  {active && <Check className="h-4 w-4" style={{ color: 'var(--ds-primary)' }} />}
                </div>
                <span className="text-[9px] font-bold uppercase tracking-widest" style={{ color: 'var(--ds-muted)' }}>{t.kind}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card title="Wallpaper" subtitle="Backdrop behind your apps" icon={Sparkles}>
        <div className="flex flex-wrap gap-3">
          {WALLPAPERS.map((w) => {
            const active = wallpaper === w.id;
            return (
              <button
                key={w.id}
                onClick={() => setWallpaper(w.id)}
                className="flex flex-col items-center gap-2"
              >
                <span
                  className="h-14 w-20 rounded-xl"
                  style={{
                    background: w.id === 'none' ? 'var(--ds-surface2)' : w.css,
                    backgroundSize: (w as any).size || 'cover',
                    border: active ? '2px solid var(--ds-primary)' : '2px solid var(--ds-border)',
                  }}
                />
                <span className="text-[10px] font-black uppercase tracking-wider" style={{ color: active ? 'var(--ds-primary)' : 'var(--ds-muted)' }}>{w.name}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card title="Interface" subtitle="Scale and motion" icon={Monitor}>
        <Row label="Interface scale" description={`${Math.round(uiScale * 100)}%`}>
          <input
            type="range"
            min={0.85}
            max={1.2}
            step={0.05}
            value={uiScale}
            onChange={(e) => setUiScale(parseFloat(e.target.value))}
            className="w-44 accent-[var(--ds-primary)]"
          />
        </Row>
        <Row label="Reduce motion" description="Minimise animations across the shell.">
          <Toggle checked={reduceMotion} onChange={setReduceMotion} />
        </Row>
        <Row label="Show top bar" description="Display the title bar with window controls.">
          <Toggle checked={showTopBar} onChange={setShowTopBar} />
        </Row>
      </Card>
    </>
  );
}

function SidebarPanel({ apps }: { apps: DesktopApp[] }) {
  const { sidebarSide, setSidebarSide, showLabels, setShowLabels, appOrder, setAppOrder, hiddenApps, toggleHiddenApp } = useDesktopStore();

  const ordered = useMemo(() => {
    const order = appOrder.length ? appOrder : DESKTOP_APPS.map((a) => a.id);
    const byId = new Map(DESKTOP_APPS.map((a) => [a.id, a]));
    const result = order.map((id) => byId.get(id)).filter(Boolean) as DesktopApp[];
    DESKTOP_APPS.forEach((a) => {
      if (!result.find((r) => r.id === a.id)) result.push(a);
    });
    return result.filter((a) => apps.find((v) => v.id === a.id));
  }, [appOrder, apps]);

  const move = (index: number, dir: -1 | 1) => {
    const next = [...ordered];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setAppOrder(next.map((a) => a.id));
  };

  return (
    <>
      <Card title="Position" subtitle="Where the app rail sits" icon={PanelRightOpen}>
        <div className="grid grid-cols-2 gap-3">
          {(['right', 'left'] as const).map((side) => {
            const active = sidebarSide === side;
            return (
              <button
                key={side}
                onClick={() => setSidebarSide(side)}
                className="relative flex h-20 items-center justify-center rounded-2xl transition-transform hover:scale-[1.02]"
                style={{ background: 'var(--ds-surface2)', border: active ? '2px solid var(--ds-primary)' : '2px solid transparent' }}
              >
                <span className="flex h-10 w-14 items-center gap-1 rounded-lg p-1" style={{ background: 'var(--ds-bg)' }}>
                  <span className="h-full flex-1 rounded" style={{ background: 'var(--ds-surface2)' }} />
                  <span className="h-full w-2.5 rounded" style={{ background: 'var(--ds-primary)', order: side === 'right' ? 2 : 0 }} />
                </span>
                <span className="absolute bottom-2 text-[10px] font-black uppercase tracking-widest" style={{ color: active ? 'var(--ds-primary)' : 'var(--ds-muted)' }}>
                  {side}
                </span>
              </button>
            );
          })}
        </div>
        <Row label="Show app labels" description="Display names beneath sidebar icons.">
          <Toggle checked={showLabels} onChange={setShowLabels} />
        </Row>
      </Card>

      <Card title="Sidebar apps" subtitle="Reorder or hide apps (this matches the pinned-apps editor)" icon={LayoutGrid}>
        <div className="space-y-2">
          {ordered.map((app, i) => {
            const hidden = hiddenApps.includes(app.id);
            return (
              <div
                key={app.id}
                className="flex items-center gap-3 rounded-2xl p-2.5"
                style={{ background: 'var(--ds-surface2)' }}
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl" style={{ background: `color-mix(in srgb, ${app.color} 22%, transparent)`, color: app.color }}>
                  <app.icon className="h-4 w-4" />
                </span>
                <span className="flex-1 text-sm font-bold" style={{ color: hidden ? 'var(--ds-muted)' : 'var(--ds-text)' }}>{app.name}</span>
                <button onClick={() => move(i, -1)} disabled={i === 0} className="rounded-lg p-1.5 transition-colors disabled:opacity-25" style={{ color: 'var(--ds-muted)' }} title="Move up">
                  <ChevronUp className="h-4 w-4" />
                </button>
                <button onClick={() => move(i, 1)} disabled={i === ordered.length - 1} className="rounded-lg p-1.5 transition-colors disabled:opacity-25" style={{ color: 'var(--ds-muted)' }} title="Move down">
                  <ChevronDown className="h-4 w-4" />
                </button>
                <button onClick={() => toggleHiddenApp(app.id)} className="rounded-lg p-1.5 transition-colors" style={{ color: hidden ? 'var(--ds-muted)' : 'var(--ds-primary)' }} title={hidden ? 'Show' : 'Hide'}>
                  {hidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            );
          })}
        </div>
      </Card>
    </>
  );
}

function AppsPanel({ apps }: { apps: DesktopApp[] }) {
  const { appSettings, setAppSetting } = useDesktopStore();
  const withSchema = apps.filter((a) => APP_SETTINGS_SCHEMA.some((s) => s.appId === a.id));

  if (!withSchema.length) {
    return <Card title="App settings" subtitle="No configurable apps"><p style={{ color: 'var(--ds-muted)' }}>Nothing to configure.</p></Card>;
  }

  return (
    <>
      <p className="text-xs" style={{ color: 'var(--ds-muted)' }}>
        Preferences are stored on this device and can be changed any time.
      </p>
      {withSchema.map((app) => {
        const schema = APP_SETTINGS_SCHEMA.find((s) => s.appId === app.id)!;
        const values = appSettings[app.id] || {};
        return (
          <Card key={app.id} title={app.name} subtitle="App settings" icon={app.icon}>
            {schema.fields.map((field) => (
              <div key={field.key}>
                <FieldControl
                  field={field}
                  value={values[field.key] ?? field.default}
                  onChange={(v) => setAppSetting(app.id, field.key, v)}
                />
              </div>
            ))}
          </Card>
        );
      })}
    </>
  );
}

function FieldControl({ field, value, onChange }: { field: SettingField; value: any; onChange: (v: string | number | boolean) => void }) {
  if (field.type === 'toggle') {
    return (
      <Row label={field.label} description={field.description}>
        <Toggle checked={!!value} onChange={onChange} />
      </Row>
    );
  }
  if (field.type === 'select') {
    return (
      <Row label={field.label} description={field.description}>
        <SelectInput value={String(value)} onChange={onChange} options={field.options} />
      </Row>
    );
  }
  return (
    <Row label={field.label} description={field.description}>
      <input
        type="range"
        min={field.min}
        max={field.max}
        step={field.step}
        value={Number(value)}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-44 accent-[var(--ds-primary)]"
      />
    </Row>
  );
}

function AccountPanel({ email, displayName, isAdmin }: { email: string; displayName: string; isAdmin: boolean }) {
  const cleanName = displayName?.replace(/^@+/, '') || email?.split('@')[0] || 'User';
  return (
    <>
      <Card title="Your account" subtitle="Signed in to Xakteir" icon={UserCog}>
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl text-xl font-black" style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}>
            {cleanName[0]?.toUpperCase()}
          </div>
          <div>
            <div className="text-base font-black" style={{ color: 'var(--ds-text)' }}>{cleanName}</div>
            <div className="text-xs" style={{ color: 'var(--ds-muted)' }}>{email}</div>
            {isAdmin && (
              <span className="mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-widest" style={{ background: 'color-mix(in srgb, #eab308 22%, transparent)', color: '#eab308' }}>
                Administrator
              </span>
            )}
          </div>
        </div>
      </Card>
      <Card title="Session" subtitle="Manage your sign-in">
        <Row label="Sign out" description="You will need to sign in again from the browser.">
          <button
            onClick={async () => {
              const { getAuth, signOut } = await import('firebase/auth');
              await signOut(getAuth());
              localStorage.removeItem('xakteir_accounts');
              localStorage.removeItem('xakteir_active_account_id');
              window.dispatchEvent(new Event('xakteir-accounts-changed'));
              window.location.reload();
            }}
            className="rounded-xl px-4 py-2 text-xs font-black uppercase tracking-widest text-rose-500"
            style={{ background: 'color-mix(in srgb, #f43f5e 14%, transparent)' }}
          >
            Sign out
          </button>
        </Row>
      </Card>
    </>
  );
}

function AboutPanel() {
  return (
    <Card title="Xakteir Desktop" subtitle="Version 1.0.0" icon={Info}>
      <p className="text-sm" style={{ color: 'var(--ds-muted)' }}>
        The focused desktop experience for Games, Plan, Archive, Art, Authenticator, Buddy and Translate.
      </p>
      <div className="flex flex-wrap gap-2 pt-2">
        {['Games', 'Plan', 'Archive', 'Art', 'Authenticator', 'Buddy', 'Translate'].map((a) => (
          <span key={a} className="rounded-full px-3 py-1 text-[10px] font-black uppercase tracking-widest" style={{ background: 'var(--ds-surface2)', color: 'var(--ds-muted)' }}>
            {a}
          </span>
        ))}
      </div>
      <p className="pt-2 text-[11px]" style={{ color: 'var(--ds-muted)' }}>
        Admin tools appear automatically for administrators ({ADMIN_EMAILS.join(', ')}).
      </p>
    </Card>
  );
}
