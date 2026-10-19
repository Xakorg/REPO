"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import {
  History, RotateCcw, Clock, FileText, Package,
  Loader2, Camera, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { doc, updateDoc, getDoc, runTransaction } from "firebase/firestore";
import { useFirestore, useUser } from "@/firebase";

/** Snapshots are metadata records stored inline on the file doc. Firestore caps a
 *  document at 1 MiB, so the log is trimmed to the newest N entries. */
const MAX_SNAPSHOTS = 20;

interface Snapshot {
  id: string;
  name: string;
  size: string;
  savedAt: number;
  url?: string;
  type?: string;
}

interface Row extends Snapshot {
  isCurrent: boolean;
}

interface VersionHistoryProps {
  file: any;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestore?: (url: string, name: string) => void;
}

/** Blobs are evicted by Vercel's retention policy, so a stored URL can go
 *  stale. A cheap HEAD tells us whether the bytes are still there. */
async function blobExists(url: string) {
  try {
    const res = await fetch(url, { method: "HEAD" });
    return res.ok;
  } catch {
    return false;
  }
}

export default function VersionHistory({ file, open, onOpenChange, onRestore }: VersionHistoryProps) {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const fileId = file?.id ?? null;

  // The Drive page re-creates the file object on every snapshot, so we read the
  // latest one from a ref instead of depending on its identity — otherwise the
  // fetch effect below would re-run forever.
  const fileRef = useRef(file);
  fileRef.current = file;

  const fileDocRef = useMemo(() => {
    if (!firestore || !user?.uid || !fileId) return null;
    return doc(firestore, "users", user.uid, "drive_files", fileId);
  }, [firestore, user?.uid, fileId]);

  const load = useCallback(async () => {
    if (!fileDocRef || !fileId) return;
    setLoading(true);
    try {
      const snap = await getDoc(fileDocRef);
      const data = snap.data();
      const history: Snapshot[] = Array.isArray(data?.versionHistory) ? data.versionHistory : [];

      const live: Row = {
        id: "current",
        isCurrent: true,
        name: data?.name ?? "Untitled",
        size: data?.size ?? "",
        savedAt: data?.timestamp?.seconds ? data.timestamp.seconds * 1000 : Date.now(),
        url: data?.url,
        type: data?.type,
      };

      const past: Row[] = history
        .map((h: Snapshot) => ({ ...h, isCurrent: false }))
        .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
        .slice(0, MAX_SNAPSHOTS);

      setRows([live, ...past]);
    } catch (err) {
      console.error("VersionHistory load failed:", err);
      toast({ variant: "destructive", title: "Failed to load version history" });
    } finally {
      setLoading(false);
    }
  }, [fileDocRef, fileId, toast]);

  useEffect(() => {
    if (!open) return;
    load();
  }, [open, load]);

  // Clear the list when the dialog closes so it never flashes stale rows.
  useEffect(() => {
    if (!open) setRows([]);
  }, [open]);

  const saveSnapshot = async () => {
    if (!fileDocRef) return;
    const current = fileRef.current;
    if (!current?.id) return;

    setSaving(true);
    try {
      const snapshot: Snapshot = {
        id: `${Date.now()}`,
        name: current.name,
        size: current.size || "Unknown",
        savedAt: Date.now(),
        url: current.url,
        type: current.type,
      };

      // Read-modify-write inside a transaction so two rapid clicks can't
      // clobber each other, and so the cap is applied atomically.
      await runTransaction(firestore!, async (tx) => {
        const snap = await tx.get(fileDocRef);
        const existing: Snapshot[] = Array.isArray(snap.data()?.versionHistory)
          ? snap.data()!.versionHistory
          : [];

        // De-dupe on savedAt so a double-click doesn't produce two identical rows.
        const merged = [...existing.filter((s) => s.savedAt !== snapshot.savedAt), snapshot]
          .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
          .slice(0, MAX_SNAPSHOTS);

        tx.update(fileDocRef, { versionHistory: merged });
      });

      toast({ title: "Snapshot saved! 📸" });
      await load();
    } catch (err: any) {
      console.error(err);
      toast({ variant: "destructive", title: "Failed to save snapshot" });
    } finally {
      setSaving(false);
    }
  };

  const restoreVersion = async (row: Row) => {
    if (!fileDocRef) return;
    setBusyId(row.id);

    // Snapshot before overwriting, so a restore is itself reversible.
    try {
      const current = fileRef.current;
      if (current?.id) await saveSnapshotSilently(current);
    } catch (err) {
      console.error("Pre-restore snapshot failed:", err);
    }

    try {
      const stillThere = row.url ? await blobExists(row.url) : false;

      if (row.url && !stillThere) {
        // The blob was evicted, so a full restore is impossible. Be explicit
        // rather than silently pointing the file at a 404.
        await updateDoc(fileDocRef, { name: row.name, type: row.type ?? null });
        toast({
          variant: "destructive",
          title: "Snapshot restored (metadata only)",
          description: "The stored file for this version is no longer available, so only the name and type were restored.",
        });
      } else {
        await updateDoc(fileDocRef, {
          name: row.name,
          ...(row.url ? { url: row.url } : {}),
          ...(row.type ? { type: row.type } : {}),
          ...(row.size ? { size: row.size } : {}),
        });
        toast({ title: `Restored "${row.name}"! 🎉` });
        onRestore?.(row.url ?? "", row.name);
      }
      onOpenChange(false);
    } catch (err: any) {
      console.error(err);
      toast({ variant: "destructive", title: "Restore failed" });
    } finally {
      setBusyId(null);
    }
  };

  /** Same write as saveSnapshot but without the toast, for internal use. */
  const saveSnapshotSilently = async (current: any) => {
    const snapshot: Snapshot = {
      id: `${Date.now()}-pre`,
      name: current.name,
      size: current.size || "Unknown",
      savedAt: Date.now(),
      url: current.url,
      type: current.type,
    };
    await runTransaction(firestore!, async (tx) => {
      const snap = await tx.get(fileDocRef!);
      const existing: Snapshot[] = Array.isArray(snap.data()?.versionHistory)
        ? snap.data()!.versionHistory
        : [];
      const merged = [...existing, snapshot]
        .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
        .slice(0, MAX_SNAPSHOTS);
      tx.update(fileDocRef!, { versionHistory: merged });
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-zinc-950 border-white/10 text-white max-w-lg max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <History className="w-5 h-5 text-blue-400" />
            <span className="truncate">Version History</span>
          </DialogTitle>
        </DialogHeader>

        <ScrollArea className="flex-1 mt-4 max-h-[50vh] pr-3">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
            </div>
          ) : rows.length <= 1 ? (
            <div className="flex flex-col items-center justify-center py-12 text-zinc-500">
              <Package className="w-12 h-12 mb-3 opacity-30" />
              <p className="text-sm font-medium">No snapshots yet</p>
              <p className="text-xs mt-1 text-center max-w-[240px]">
                Save a snapshot before making changes so you can roll back any time.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {rows.map((row, idx) => (
                <motion.div
                  key={row.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(idx * 0.04, 0.3) }}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-xl border transition-all group",
                    row.isCurrent
                      ? "bg-blue-600/10 border-blue-500/30"
                      : "bg-zinc-900/50 border-white/5 hover:border-white/15"
                  )}
                >
                  <div className={cn(
                    "w-10 h-10 rounded-lg flex items-center justify-center shrink-0",
                    row.isCurrent ? "bg-blue-600/20" : "bg-zinc-800"
                  )}>
                    <FileText className={cn(
                      "w-5 h-5",
                      row.isCurrent ? "text-blue-400" : "text-zinc-400"
                    )} />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-zinc-200 truncate">{row.name}</p>
                      {row.isCurrent && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-600/20 text-blue-400 font-bold shrink-0">
                          CURRENT
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-zinc-500 mt-0.5">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{row.savedAt ? new Date(row.savedAt).toLocaleString() : "Just now"}</span>
                      {row.size && <><span>•</span><span>{row.size}</span></>}
                    </div>
                  </div>

                  {!row.isCurrent && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => restoreVersion(row)}
                      disabled={busyId === row.id}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity h-8 px-2 bg-blue-600/20 text-blue-400 hover:bg-blue-600/30 hover:text-blue-300"
                      title="Restore this version"
                    >
                      {busyId === row.id
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <RotateCcw className="w-4 h-4" />}
                    </Button>
                  )}
                </motion.div>
              ))}
            </div>
          )}
        </ScrollArea>

        <p className="flex items-start gap-1.5 text-[11px] text-zinc-600 mt-3">
          <AlertTriangle className="w-3 h-3 mt-px shrink-0" />
          Snapshots store metadata and the file reference, not a second copy of the data.
          The newest {MAX_SNAPSHOTS} are kept.
        </p>

        <DialogFooter className="mt-3 flex-row gap-2 sm:justify-between">
          <Button
            variant="outline"
            onClick={saveSnapshot}
            disabled={saving || !fileDocRef}
            className="border-white/10 text-zinc-300 hover:text-white hover:bg-white/5"
          >
            {saving
              ? <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              : <Camera className="w-4 h-4 mr-2" />}
            Save Snapshot
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} className="text-zinc-400">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
