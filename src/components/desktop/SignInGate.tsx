"use client";

import { useEffect, useRef, useState } from 'react';
import { Loader2, LogIn, RefreshCw, ShieldCheck, ExternalLink, Copy, Check } from 'lucide-react';
import { useAuth } from '@/firebase';
import { signInWithCustomToken } from 'firebase/auth';

type Phase = 'idle' | 'waiting' | 'error';

interface StartResponse {
  code?: string;
  verificationUrl?: string;
  expiresIn?: number;
  error?: string;
}

export function SignInGate() {
  const auth = useAuth();
  const [phase, setPhase] = useState<Phase>('idle');
  const [code, setCode] = useState<string | null>(null);
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const openInBrowser = (url: string) => {
    const electron = (window as any).electron;
    if (electron?.desktop?.openExternal) {
      electron.desktop.openExternal(url);
    } else if (electron?.invoke) {
      electron.invoke('desktop:openExternal', url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const runPoll = (deviceCode: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    let attempts = 0;
    pollRef.current = setInterval(async () => {
      attempts += 1;
      if (attempts > 300) {
        // ~10 minutes
        if (pollRef.current) clearInterval(pollRef.current);
        setPhase('error');
        setError('This sign-in request expired. Please try again.');
        return;
      }
      try {
        const res = await fetch(`/api/desktop/device/poll?code=${encodeURIComponent(deviceCode)}`, { cache: 'no-store' });
        const data = await res.json();
        if (data?.status === 'approved' && data?.customToken) {
          if (pollRef.current) clearInterval(pollRef.current);
          await signInWithCustomToken(auth, data.customToken);
        } else if (data?.status === 'expired' || data?.status === 'invalid') {
          if (pollRef.current) clearInterval(pollRef.current);
          setPhase('error');
          setError('This sign-in request expired. Please try again.');
        }
      } catch {
        /* keep polling */
      }
    }, 2000);
  };

  const start = async () => {
    setError(null);
    setPhase('waiting');
    try {
      const res = await fetch('/api/desktop/device/start', { method: 'POST' });
      const data: StartResponse = await res.json();
      if (!res.ok || !data.code || !data.verificationUrl) {
        throw new Error(data.error || 'Could not start sign-in.');
      }
      setCode(data.code);
      setVerificationUrl(data.verificationUrl);
      openInBrowser(data.verificationUrl);
      runPoll(data.code);
    } catch (e: any) {
      setPhase('error');
      setError(e?.message || 'Could not start sign-in. Please try again.');
    }
  };

  const copyCode = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* noop */
    }
  };

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden px-6">
      <div className="ds-wallpaper" />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'radial-gradient(800px 500px at 50% 0%, color-mix(in srgb, var(--ds-primary) 18%, transparent), transparent 70%)' }}
      />

      <div className="ds-fade-in relative z-10 flex w-full max-w-lg flex-col items-center text-center">
        <div
          className="mb-8 flex h-20 w-20 items-center justify-center rounded-[1.6rem] text-3xl font-black italic shadow-2xl"
          style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
        >
          X
        </div>

        <h1 className="text-3xl font-black italic uppercase tracking-tighter sm:text-4xl" style={{ color: 'var(--ds-text)' }}>
          Sign in to use
        </h1>
        <h2 className="mb-4 text-4xl font-black italic tracking-[0.3em] sm:text-5xl" style={{ color: 'var(--ds-primary)' }}>
          X A K T E I R
        </h2>

        {phase === 'idle' && (
          <>
            <p className="mb-8 max-w-sm text-sm font-semibold" style={{ color: 'var(--ds-muted)' }}>
              Your browser will open so you can sign in securely. Once approved, this app signs you in automatically.
            </p>
            <button
              onClick={start}
              className="group flex h-14 items-center gap-3 rounded-2xl px-8 text-sm font-black uppercase tracking-widest transition-transform hover:scale-[1.03]"
              style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
            >
              <LogIn className="h-5 w-5" />
              Sign in
            </button>
            <div className="mt-6 flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest" style={{ color: 'var(--ds-muted)' }}>
              <ShieldCheck className="h-4 w-4" /> Secure sign-in via browser
            </div>
          </>
        )}

        {phase === 'waiting' && (
          <div className="w-full max-w-sm">
            <div className="mb-6 flex items-center justify-center gap-3 text-sm font-bold" style={{ color: 'var(--ds-text)' }}>
              <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--ds-primary)' }} />
              Waiting for approval in your browser…
            </div>

            {code && (
              <div className="mb-6 rounded-2xl p-4" style={{ background: 'var(--ds-surface)', border: '1px solid var(--ds-border)' }}>
                <div className="mb-2 text-[10px] font-black uppercase tracking-widest" style={{ color: 'var(--ds-muted)' }}>
                  Confirmation code
                </div>
                <div className="flex items-center justify-center gap-3">
                  <span className="text-2xl font-black tracking-[0.3em]" style={{ color: 'var(--ds-text)' }}>{code}</span>
                  <button onClick={copyCode} className="rounded-lg p-2 transition-colors hover:brightness-125" style={{ background: 'var(--ds-surface2)', color: 'var(--ds-muted)' }} title="Copy">
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            )}

            {verificationUrl && (
              <button
                onClick={() => openInBrowser(verificationUrl)}
                className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-xs font-black uppercase tracking-widest"
                style={{ background: 'var(--ds-surface2)', color: 'var(--ds-text)' }}
              >
                <ExternalLink className="h-4 w-4" /> Reopen browser
              </button>
            )}

            <button onClick={start} className="text-[11px] font-black uppercase tracking-widest" style={{ color: 'var(--ds-muted)' }}>
              Start over
            </button>
          </div>
        )}

        {phase === 'error' && (
          <div className="w-full max-w-sm">
            <p className="mb-6 text-sm font-semibold text-rose-500">{error}</p>
            <button
              onClick={start}
              className="flex h-14 w-full items-center justify-center gap-3 rounded-2xl text-sm font-black uppercase tracking-widest transition-transform hover:scale-[1.02]"
              style={{ background: 'var(--ds-primary)', color: 'var(--ds-on-primary)' }}
            >
              <RefreshCw className="h-5 w-5" /> Try again
            </button>
          </div>
        )}

        <p className="mt-10 text-[10px] font-bold uppercase tracking-[0.3em]" style={{ color: 'var(--ds-muted)' }}>
          Xakteir Desktop
        </p>
      </div>
    </div>
  );
}
