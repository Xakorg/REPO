"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X, Copy, Shield, Link as LinkIcon, CheckCircle2, Loader2, Clock, KeyRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";

interface SecureShareProps {
  file: any;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const EXPIRY_OPTIONS = [
  { value: "1h", label: "1 Hour" },
  { value: "24h", label: "24 Hours" },
  { value: "7d", label: "7 Days" },
  { value: "30d", label: "30 Days" },
];

const inputClass = "bg-black/50 border-white/10";

export default function SecureShare({ file, open, onOpenChange }: SecureShareProps) {
  const { toast } = useToast();

  const [passwordProtected, setPasswordProtected] = useState(false);
  const [password, setPassword] = useState("");
  const [expiryEnabled, setExpiryEnabled] = useState(false);
  const [expiryDuration, setExpiryDuration] = useState("24h");
  const [generatedUrl, setGeneratedUrl] = useState("");
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);

  // Reset whenever a different file is opened so state never leaks between files.
  useEffect(() => {
    if (!open) return;
    setGeneratedUrl("");
    setExpiresAt(null);
    setCopied(false);
    setPassword("");
  }, [open, file?.id]);

  const passwordError =
    passwordProtected && password.length > 0 && password.length < 4
      ? "Use at least 4 characters"
      : "";

  const generateShareLink = async () => {
    if (!file?.id) return;
    if (passwordProtected && password.length < 4) {
      toast({ variant: "destructive", title: "Password must be at least 4 characters" });
      return;
    }

    setGenerating(true);
    try {
      const res = await fetch("/api/share/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileId: file.id,
          passwordProtected,
          password: passwordProtected ? password : undefined,
          expiryDuration: expiryEnabled ? expiryDuration : undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        toast({ variant: "destructive", title: "Could not create link", description: data.error });
        return;
      }

      setGeneratedUrl(data.url);
      setExpiresAt(data.expiresAt);
      setPassword("");
      toast({ title: "Secure share link created! 🔒" });
    } catch {
      toast({ variant: "destructive", title: "Could not reach the server" });
    } finally {
      setGenerating(false);
    }
  };

  const copyLink = async () => {
    if (!generatedUrl) return;
    try {
      await navigator.clipboard.writeText(generatedUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ variant: "destructive", title: "Clipboard blocked by the browser" });
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => onOpenChange(false)}
        >
          <motion.div
            initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
            className="bg-zinc-950 border border-white/10 rounded-2xl shadow-2xl w-[500px] max-h-[85vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between p-6 border-b border-white/5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-green-600/20 flex items-center justify-center shrink-0">
                  <Shield className="w-5 h-5 text-green-400" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-bold">Secure Share</h2>
                  <p className="text-xs text-zinc-500 truncate">{file?.name}</p>
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>

            <div className="p-6 space-y-4">
              {/* Password */}
              <Card className="bg-zinc-900/50 border-white/5 p-4">
                <Label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={passwordProtected}
                    onChange={(e) => setPasswordProtected(e.target.checked)}
                    className="w-4 h-4 mt-0.5 accent-purple-500"
                  />
                  <div>
                    <span className="text-sm font-medium flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-purple-400" /> Password protection
                    </span>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      The password is hashed with scrypt on the server and never sent to the browser again.
                    </p>
                  </div>
                </Label>

                <AnimatePresence initial={false}>
                  {passwordProtected && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="pt-3">
                        <Input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Choose an access password"
                          className={inputClass}
                        />
                        {passwordError && (
                          <p className="text-xs text-amber-400 mt-1.5">{passwordError}</p>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </Card>

              {/* Expiry */}
              <Card className="bg-zinc-900/50 border-white/5 p-4">
                <Label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={expiryEnabled}
                    onChange={(e) => setExpiryEnabled(e.target.checked)}
                    className="w-4 h-4 mt-0.5 accent-orange-500"
                  />
                  <div>
                    <span className="text-sm font-medium flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-orange-400" /> Link expiry
                    </span>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      The link stops resolving automatically once it expires.
                    </p>
                  </div>
                </Label>

                <AnimatePresence initial={false}>
                  {expiryEnabled && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="pt-3 grid grid-cols-4 gap-2">
                        {EXPIRY_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            onClick={() => setExpiryDuration(opt.value)}
                            className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                              expiryDuration === opt.value
                                ? "bg-orange-600/20 border-orange-500/50 text-orange-400"
                                : "border-white/5 text-zinc-400 hover:bg-white/5"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </Card>

              <Button
                onClick={generateShareLink}
                disabled={generating || !file?.id || Boolean(passwordError)}
                className="w-full bg-gradient-to-r from-green-600 to-emerald-500 hover:from-green-500 hover:to-emerald-400"
                size="lg"
              >
                {generating ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Creating…</>
                ) : (
                  <><Shield className="w-4 h-4 mr-2" /> Generate Secure Link</>
                )}
              </Button>

              {/* Result */}
              <AnimatePresence>
                {generatedUrl && (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    className="space-y-3"
                  >
                    <Card className="bg-zinc-900/80 border border-white/10 p-4 space-y-3">
                      <div className="flex items-center gap-2">
                        <LinkIcon className="w-4 h-4 text-green-400" />
                        <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                          Share Link
                        </span>
                        <div className="ml-auto flex items-center gap-1.5">
                          {passwordProtected && (
                            <Badge className="bg-purple-600/20 text-purple-400 hover:bg-purple-600/20">
                              <KeyRound className="w-3 h-3 mr-1" /> Password
                            </Badge>
                          )}
                          {expiresAt && (
                            <Badge className="bg-orange-600/20 text-orange-400 hover:bg-orange-600/20">
                              <Clock className="w-3 h-3 mr-1" /> Expires
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex gap-2">
                        <Input
                          value={generatedUrl}
                          readOnly
                          className={`${inputClass} text-xs flex-1 font-mono`}
                          onFocus={(e) => e.currentTarget.select()}
                        />
                        <Button onClick={copyLink} variant="outline" className="border-white/10 shrink-0">
                          {copied
                            ? <CheckCircle2 className="w-4 h-4 text-green-400" />
                            : <Copy className="w-4 h-4" />}
                        </Button>
                      </div>

                      {expiresAt && (
                        <p className="text-[11px] text-zinc-500">
                          Expires {new Date(expiresAt).toLocaleString()}. Each link is independent —
                          generating a new one does not invalidate this one.
                        </p>
                      )}
                    </Card>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
