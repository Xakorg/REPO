"use client";

import { useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ShieldCheck, Lock, Download, FileText, FileArchive, Image as ImageIcon,
  FileCode2, FileAudio, FileVideo, Loader2, KeyRound, AlertTriangle,
  CheckCircle2, Clock, ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type State = "loading" | "locked" | "ready" | "error";

interface ShareMeta {
  fileName: string;
  fileType: string;
  fileSize: string | null;
  passwordProtected: boolean;
  expired: boolean;
  expiresAt: string | null;
  authorized: boolean;
  url?: string;
}

function iconFor(name: string, mime: string) {
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(ext)) return ImageIcon;
  if (mime.startsWith("video/") || /\.(mp4|mov|avi|mkv|webm)$/.test(ext)) return FileVideo;
  if (mime.startsWith("audio/") || /\.(mp3|wav|flac|aac|ogg)$/.test(ext)) return FileAudio;
  if (/\.(zip|tar|gz|rar|7z)$/.test(ext)) return FileArchive;
  if (/\.(js|ts|jsx|tsx|py|go|rs|java|c|cpp|html|css|sql|json)$/.test(ext)) return FileCode2;
  return FileText;
}

export default function SharePage({ params }: { params: { shareId: string } }) {
  const [state, setState] = useState<State>("loading");
  const [meta, setMeta] = useState<ShareMeta | null>(null);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState("");

  const load = useCallback(async () => {
    setState("loading");
    try {
      const res = await fetch(`/api/share/${params.shareId}`, { cache: "no-store" });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? "This link is unavailable");
        setState("error");
        return;
      }

      setMeta(data);
      setState(data.authorized ? "ready" : "locked");
    } catch {
      setError("Could not reach the server");
      setState("error");
    }
  }, [params.shareId]);

  useEffect(() => {
    load();
  }, [load]);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setUnlocking(true);
    setUnlockError("");
    try {
      const res = await fetch(`/api/share/${params.shareId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();

      if (!res.ok) {
        setUnlockError(data.error ?? "Could not unlock");
        return;
      }
      setMeta((prev) => ({ ...(prev as ShareMeta), ...data, authorized: true }));
      setState("ready");
    } catch {
      setUnlockError("Could not reach the server");
    } finally {
      setUnlocking(false);
    }
  };

  const Icon = meta ? iconFor(meta.fileName, meta.fileType) : FileText;

  return (
    <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center p-4">
      <div className="w-full max-w-lg">
        {/* Brand */}
        <div className="flex items-center justify-center gap-2 mb-6">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-white" />
          </div>
          <span className="font-bold tracking-tight">Xakteir Drive</span>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-zinc-900/60 border border-white/10 rounded-2xl backdrop-blur-xl overflow-hidden"
        >
          {/* File header */}
          <div className="p-6 border-b border-white/5 flex items-center gap-4">
            <div className="w-14 h-14 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
              {state === "loading" ? (
                <Loader2 className="w-6 h-6 animate-spin text-zinc-500" />
              ) : (
                <Icon className="w-6 h-6 text-blue-400" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="font-semibold truncate">
                {state === "error" ? "Link unavailable" : (meta?.fileName ?? "Loading…")}
              </h1>
              <p className="text-xs text-zinc-500 mt-0.5 flex items-center gap-2">
                {meta?.fileSize && <span>{meta.fileSize}</span>}
                {meta?.expiresAt && !meta.expired && (
                  <><span>•</span><span className="flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Expires {new Date(meta.expiresAt).toLocaleString()}
                  </span></>
                )}
              </p>
            </div>
          </div>

          {/* Body */}
          <div className="p-6">
            <AnimatePresence mode="wait">
              {state === "loading" && (
                <motion.div
                  key="loading"
                  initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                  className="py-8 text-center text-sm text-zinc-500"
                >
                  Checking link…
                </motion.div>
              )}

              {state === "error" && (
                <motion.div
                  key="error"
                  initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                  className="text-center py-6"
                >
                  <AlertTriangle className="w-10 h-10 text-red-400 mx-auto mb-3" />
                  <p className="text-sm text-zinc-300">{error}</p>
                  <Button variant="outline" onClick={load} className="mt-4 border-white/10">
                    Try again
                  </Button>
                </motion.div>
              )}

              {state === "locked" && (
                <motion.form
                  key="locked"
                  initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                  onSubmit={unlock}
                >
                  <div className="flex items-center gap-2 mb-4 text-sm text-zinc-400">
                    <Lock className="w-4 h-4 text-amber-400" />
                    This file is password protected.
                  </div>

                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setUnlockError(""); }}
                    placeholder="Enter the access password"
                    className="bg-black/50 border-white/10"
                    autoFocus
                  />

                  {unlockError && (
                    <p className="text-xs text-red-400 mt-2 flex items-center gap-1.5">
                      <AlertTriangle className="w-3 h-3" /> {unlockError}
                    </p>
                  )}

                  <Button
                    type="submit"
                    disabled={unlocking || !password}
                    className="w-full mt-4 bg-blue-600 hover:bg-blue-500"
                  >
                    {unlocking
                      ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Verifying…</>
                      : <><KeyRound className="w-4 h-4 mr-2" /> Unlock file</>}
                  </Button>
                </motion.form>
              )}

              {state === "ready" && meta && (
                <motion.div
                  key="ready"
                  initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                  className="space-y-4"
                >
                  {meta.passwordProtected && (
                    <div className="flex items-center gap-2 text-sm text-green-400">
                      <CheckCircle2 className="w-4 h-4" /> Access granted
                    </div>
                  )}

                  <a href={meta.url} download={meta.fileName} target="_blank" rel="noopener noreferrer">
                    <Button className="w-full bg-blue-600 hover:bg-blue-500" size="lg">
                      <Download className="w-4 h-4 mr-2" /> Download file
                    </Button>
                  </a>

                  <div className="flex items-center gap-2 text-xs text-zinc-500">
                    <ShieldCheck className="w-3.5 h-3.5 text-green-500 shrink-0" />
                    <span>
                      This link is served by Xakteir Drive. Access is logged for the file owner.
                    </span>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>

        <p className="text-center text-xs text-zinc-600 mt-6 flex items-center justify-center gap-1.5">
          Powered by Xakteir
          <ExternalLink className="w-3 h-3" />
        </p>
      </div>
    </div>
  );
}
