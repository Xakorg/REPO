"use client";

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Loader2, LogIn, ShieldCheck, XCircle } from 'lucide-react';
import { useUser } from '@/firebase';

type State = 'loading' | 'needs-auth' | 'approving' | 'done' | 'error';

function LinkContent() {
  const { user, isUserLoading } = useUser();
  const searchParams = useSearchParams();
  const code = searchParams?.get('code') || '';
  const [state, setState] = useState<State>('loading');
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (isUserLoading) return;
    if (!user) {
      setState('needs-auth');
      return;
    }
    if (state === 'done') return;

    if (startedRef.current) return;
    startedRef.current = true;
    setState('approving');

    (async () => {
      try {
        const idToken = await user.getIdToken();
        const res = await fetch('/api/desktop/device/approve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, idToken }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not link this device.');
        setState('done');
      } catch (e: any) {
        setState('error');
        setError(e?.message || 'Something went wrong.');
      }
    })();
  }, [user, isUserLoading, code, state]);

  const goToSignIn = () => {
    const source = `desktop/link?code=${encodeURIComponent(code)}`;
    window.location.href = `/auth?source=${encodeURIComponent(source)}`;
  };

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden px-6">
      <div className="ds-wallpaper" />
      <div className="relative z-10 w-full max-w-md text-center">
        <div
          className="mx-auto mb-8 flex h-16 w-16 items-center justify-center rounded-2xl text-2xl font-black italic"
          style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
        >
          X
        </div>

        {(state === 'loading' || state === 'approving') && (
          <>
            <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin" style={{ color: 'var(--ds-primary)' }} />
            <h1 className="text-2xl font-black italic uppercase tracking-tight" style={{ color: 'var(--ds-text)' }}>
              {state === 'approving' ? 'Approving this device…' : 'Loading…'}
            </h1>
          </>
        )}

        {state === 'needs-auth' && (
          <>
            <h1 className="mb-3 text-2xl font-black italic uppercase tracking-tight" style={{ color: 'var(--ds-text)' }}>
              Connect this device
            </h1>
            <p className="mb-8 text-sm font-semibold" style={{ color: 'var(--ds-muted)' }}>
              Sign in to approve the Xakteir desktop app. You will be returned here automatically.
            </p>
            <button
              onClick={goToSignIn}
              className="flex h-14 w-full items-center justify-center gap-3 rounded-2xl text-sm font-black uppercase tracking-widest transition-transform hover:scale-[1.02]"
              style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
            >
              <LogIn className="h-5 w-5" /> Sign in
            </button>
            {code && (
              <div className="mt-6 flex items-center justify-center gap-2 text-[11px] font-bold uppercase tracking-widest" style={{ color: 'var(--ds-muted)' }}>
                <ShieldCheck className="h-4 w-4" /> Code {code}
              </div>
            )}
          </>
        )}

        {state === 'done' && (
          <>
            <CheckCircle2 className="mx-auto mb-4 h-12 w-12 text-emerald-500" />
            <h1 className="mb-3 text-2xl font-black italic uppercase tracking-tight" style={{ color: 'var(--ds-text)' }}>
              Device connected
            </h1>
            <p className="text-sm font-semibold" style={{ color: 'var(--ds-muted)' }}>
              You can close this tab and return to the Xakteir desktop app.
            </p>
          </>
        )}

        {state === 'error' && (
          <>
            <XCircle className="mx-auto mb-4 h-12 w-12 text-rose-500" />
            <h1 className="mb-3 text-2xl font-black italic uppercase tracking-tight" style={{ color: 'var(--ds-text)' }}>
              Couldn&apos;t connect
            </h1>
            <p className="mb-6 text-sm font-semibold text-rose-500">{error}</p>
            <button
              onClick={goToSignIn}
              className="flex h-14 w-full items-center justify-center rounded-2xl text-sm font-black uppercase tracking-widest"
              style={{ background: 'var(--ds-surface2)', color: 'var(--ds-text)' }}
            >
              Start again
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function DesktopLinkPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-full w-full items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin" style={{ color: 'var(--ds-primary)' }} />
        </div>
      }
    >
      <LinkContent />
    </Suspense>
  );
}
