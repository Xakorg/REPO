"use client";

import { useState, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeftRight, X, Loader2, CheckCircle2, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { doc, writeBatch } from "firebase/firestore";
import { useFirestore, useUser } from "@/firebase";

type RenameMode = "prefix" | "suffix" | "replace" | "regex";

interface BulkRenameProps {
  selectedFiles: any[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRenameComplete?: () => void;
}

const MODES: { key: RenameMode; label: string; hint: string }[] = [
  { key: "prefix", label: "Add Prefix", hint: "Project_" },
  { key: "suffix", label: "Add Suffix", hint: "_v2" },
  { key: "replace", label: "Find & Replace", hint: "old" },
  { key: "regex", label: "Regex", hint: "(photo)_\\d+" },
];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function applyRename(name: string, mode: RenameMode, pattern: string, replacement: string): string {
  if (!pattern) return name;

  if (mode === "prefix") return pattern + name;

  if (mode === "suffix") {
    const dot = name.lastIndexOf(".");
    const hasExt = dot > 0;
    return hasExt
      ? `${name.slice(0, dot)}${pattern}${name.slice(dot)}`
      : `${name}${pattern}`;
  }

  if (mode === "replace") {
    return name.replace(new RegExp(escapeRegExp(pattern), "gi"), replacement);
  }

  // regex
  try {
    return name.replace(new RegExp(pattern, "gi"), replacement);
  } catch {
    return name;
  }
}

export default function BulkRename({ selectedFiles, open, onOpenChange, onRenameComplete }: BulkRenameProps) {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();

  const [mode, setMode] = useState<RenameMode>("prefix");
  const [pattern, setPattern] = useState("");
  const [replacement, setReplacement] = useState("");
  const [loading, setLoading] = useState(false);

  // Derived previews — recompute automatically instead of relying on manual clicks
  const previews = useMemo(() => {
    if (!pattern) return [];
    return selectedFiles.map((f) => applyRename(f.name, mode, pattern, replacement));
  }, [selectedFiles, mode, pattern, replacement]);

  const invalidRegex = useMemo(() => {
    if (mode !== "regex" || !pattern) return false;
    try {
      new RegExp(pattern, "gi");
      return false;
    } catch {
      return true;
    }
  }, [mode, pattern]);

  const changedCount = previews.filter((p, i) => p !== selectedFiles[i]?.name).length;

  const execute = async () => {
    if (!user?.uid || !firestore || changedCount === 0 || invalidRegex) return;
    setLoading(true);
    try {
      // Only docs whose name actually changes are written, batched in chunks of
      // 500 (the Firestore batch limit) so large selections stay fast.
      const pending = previews
        .map((nextName, i) => ({ nextName, file: selectedFiles[i] }))
        .filter(({ nextName, file }) => file && nextName !== file.name);

      const CHUNK = 500;
      for (let start = 0; start < pending.length; start += CHUNK) {
        const batch = writeBatch(firestore);
        for (const { nextName, file } of pending.slice(start, start + CHUNK)) {
          batch.update(doc(firestore, "users", user.uid, "drive_files", file.id), { name: nextName });
        }
        await batch.commit();
      }

      toast({ title: `Renamed ${pending.length} file${pending.length !== 1 ? "s" : ""}! 🎉` });
      setPattern("");
      setReplacement("");
      onRenameComplete?.();
      onOpenChange(false);
    } catch (err: any) {
      console.error(err);
      toast({ variant: "destructive", title: "Bulk rename failed", description: err.message });
    } finally {
      setLoading(false);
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
            className="bg-zinc-950 border border-white/10 rounded-2xl shadow-2xl w-[560px] max-h-[85vh] flex flex-col"
          >
            {/* Header */}
            <div className="px-6 py-4 border-b border-white/5 flex items-center justify-between shrink-0">
              <div>
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <ArrowLeftRight className="w-5 h-5 text-blue-400" />
                  Bulk Rename
                </h2>
                <p className="text-xs text-zinc-500 mt-0.5">
                  {selectedFiles.length} item{selectedFiles.length !== 1 ? "s" : ""} selected
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Body */}
            <ScrollArea className="flex-1 max-h-[58vh]">
              <div className="p-6 space-y-5">
                {/* Mode */}
                <div>
                  <Label className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2 block">
                    Rename Mode
                  </Label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {MODES.map((m) => (
                      <button
                        key={m.key}
                        onClick={() => setMode(m.key)}
                        className={cn(
                          "px-3 py-2 rounded-lg text-xs font-medium transition-all border",
                          mode === m.key
                            ? "bg-blue-600/20 border-blue-500/50 text-blue-400"
                            : "border-white/5 text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                        )}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Pattern */}
                <div>
                  <Label className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2 block">
                    {mode === "regex" ? "Regex Pattern" : mode === "replace" ? "Find What" : "Text to Add"}
                  </Label>
                  <Input
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value)}
                    placeholder={MODES.find((m) => m.key === mode)?.hint}
                    className="bg-black/50 border-white/10 font-mono text-sm"
                    autoFocus
                  />
                  {invalidRegex && (
                    <p className="text-xs text-red-400 mt-1.5 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" /> Invalid regular expression
                    </p>
                  )}
                </div>

                {/* Replacement */}
                {(mode === "replace" || mode === "regex") && (
                  <div>
                    <Label className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2 block">
                      Replace With
                    </Label>
                    <Input
                      value={replacement}
                      onChange={(e) => setReplacement(e.target.value)}
                      placeholder="(leave empty to strip)"
                      className="bg-black/50 border-white/10 font-mono text-sm"
                    />
                    {mode === "regex" && replacement.includes("$") && (
                      <p className="text-[10px] text-zinc-500 mt-1.5">
                        Use <code className="text-blue-400">$1</code>,{" "}
                        <code className="text-blue-400">$2</code> to insert capture groups.
                      </p>
                    )}
                  </div>
                )}

                {/* Preview */}
                {pattern && !invalidRegex && (
                  <Card className="bg-zinc-900/50 border-white/5 overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-white/5 flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                        Preview
                      </span>
                      <span className="text-[11px] text-blue-400 font-medium">
                        {changedCount} will change
                      </span>
                    </div>
                    <ScrollArea className="max-h-48">
                      <div className="p-3 space-y-1.5">
                        {previews.map((nextName, i) => {
                          const isChanged = nextName !== selectedFiles[i]?.name;
                          return (
                            <div key={selectedFiles[i]?.id ?? i} className="flex items-center gap-2 text-xs">
                              <span className="text-zinc-600 truncate flex-1 min-w-0 line-through">
                                {selectedFiles[i]?.name}
                              </span>
                              <ArrowLeftRight className="w-3 h-3 text-zinc-700 shrink-0" />
                              <span
                                className={cn(
                                  "font-mono truncate flex-1 min-w-0",
                                  isChanged ? "text-green-400" : "text-zinc-600"
                                )}
                              >
                                {nextName}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </ScrollArea>
                  </Card>
                )}
              </div>
            </ScrollArea>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-white/5 flex items-center gap-3 shrink-0">
              <Button
                variant="outline"
                onClick={() => onOpenChange(false)}
                className="border-white/10 text-zinc-400"
              >
                Cancel
              </Button>
              <Button
                onClick={execute}
                disabled={loading || changedCount === 0 || invalidRegex || !pattern}
                className="flex-1 bg-blue-600 hover:bg-blue-500 text-white"
              >
                {loading ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Renaming…</>
                ) : (
                  <><CheckCircle2 className="w-4 h-4 mr-2" /> Apply to {changedCount} item{changedCount !== 1 ? "s" : ""}</>
                )}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
