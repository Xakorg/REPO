"use client";

import { useUser } from '@/firebase';
import { DesktopShell } from '@/components/desktop/DesktopShell';
import { SignInGate } from '@/components/desktop/SignInGate';

function Splash() {
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      <div className="ds-wallpaper" />
      <div className="relative z-10 flex flex-col items-center gap-6">
        <div
          className="flex h-20 w-20 items-center justify-center rounded-[1.6rem] text-3xl font-black italic"
          style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
        >
          X
        </div>
        <div
          className="h-1.5 w-40 overflow-hidden rounded-full"
          style={{ background: 'var(--ds-surface2)' }}
        >
          <div
            className="h-full w-1/2 animate-pulse rounded-full"
            style={{ background: 'var(--ds-primary)' }}
          />
        </div>
      </div>
    </div>
  );
}

export default function DesktopPage() {
  const { user, isUserLoading } = useUser();

  if (isUserLoading) return <Splash />;
  if (!user) return <SignInGate />;
  return <DesktopShell />;
}
