"use client";

import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles, Image as ImageIcon, FileCode2, FileText,
  Loader2, Wand2, RefreshCw, FileVideo,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";

interface TagResult {
  id: string;
  category: string;
  color: string;
  tags: string[];
}

interface SmartOrganizerProps {
  files: any[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The server accepts at most this many files per request. */
const BATCH_SIZE = 200;
/** Rows rendered at once; the list can be long. */
const RENDER_LIMIT = 60;

const FALLBACK_COLOR = "#71717a";

function iconFor(file: any) {
  const t = file?.type ?? "";
  if (t.startsWith("image/")) return ImageIcon;
  if (t.startsWith("video/")) return FileVideo;
  if (t.startsWith("text/") || /\.(js|ts|jsx|tsx|py|go|rs|java|c|cpp|html|css|sql|json)$/i.test(file?.name ?? "")) {
    return FileCode2;
  }
  return FileText;
}

export default function SmartOrganizer({ files, open, onOpenChange }: SmartOrganizerProps) {
  const { toast } = useToast();

  const [analyzing, setAnalyzing] = useState(false);
  const [analyzedCount, setAnalyzedCount] = useState(0);
  const [results, setResults] = useState<Record<string, TagResult>>({});

  const candidates = useMemo(() => files.filter((f) => !f.isFolder), [files]);

  // Never leave stale results pointing at files that are no longer listed.
  useEffect(() => {
    if (!open) return;
    setResults({});
    setAnalyzedCount(0);
  }, [open]);

  const analyze = async () => {
    if (candidates.length === 0) return;
    setAnalyzing(true);
    setResults({});
    setAnalyzedCount(0);

    try {
      // Chunked so a large Drive doesn't blow past the per-request cap or
      // time out the model call.
      const chunks: string[][] = [];
      for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
        chunks.push(candidates.slice(i, i + BATCH_SIZE).map((f) => f.id));
      }

      const merged: Record<string, TagResult> = {};
      let done = 0;

      for (const chunk of chunks) {
        const res = await fetch("/api/drive/auto-tag", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileIds: chunk }),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Tagging failed");

        for (const r of data.results as TagResult[]) {
          merged[r.id] = r;
        }
        done += chunk.length;
        setResults({ ...merged });
        setAnalyzedCount(done);
      }

      toast({
        title: `Categorised ${done} file${done !== 1 ? "s" : ""}! 🎯`,
        description: "Tags are saved and visible in the file list.",
      });
    } catch (err: any) {
      console.error(err);
      toast({
        variant: "destructive",
        title: "Auto-tagging failed",
        description: err.message,
      });
    } finally {
      setAnalyzing(false);
    }
  };

  const summary = useMemo(() => {
    const byCategory = new Map<string, { color: string; count: number }>();
    for (const r of Object.values(results)) {
      const entry = byCategory.get(r.category);
      if (entry) entry.count++;
      else byCategory.set(r.category, { color: r.color, count: 1 });
    }
    return Array.from(byCategory.entries()).sort((a, b) => b[1].count - a[1].count);
  }, [results]);

  const taggedCount = Object.keys(results).length;
  const total = candidates.length;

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
            className="bg-zinc-950 border border-white/10 rounded-2xl shadow-2xl w-[600px] max-h-[85vh] overflow-hidden flex flex-col"
          >
            {/* Header */}
            <div className="px-6 py-4 border-b border-white/5 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-600/20 to-blue-600/20 flex items-center justify-center shrink-0">
                  <Sparkles className="w-5 h-5 text-purple-400" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-bold">AI Smart Organizer</h2>
                  <p className="text-xs text-zinc-500">
                    {total} file{total !== 1 ? "s" : ""} in this view
                    {total > BATCH_SIZE && ` · processed in batches of ${BATCH_SIZE}`}
                  </p>
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
            </div>

            {/* Action bar */}
            <div className="px-6 py-3 border-b border-white/5 flex items-center gap-3 shrink-0">
              <Button
                onClick={analyze}
                disabled={analyzing || total === 0}
                className="bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-500 hover:to-blue-500 shrink-0"
              >
                {analyzing ? (
                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Analyzing…</>
                ) : (
                  <><Wand2 className="w-4 h-4 mr-2" /> Categorise with AI</>
                )}
              </Button>

              {analyzing ? (
                <div className="flex-1 min-w-0">
                  <div className="h-1.5 bg-zinc-800 rounded overflow-hidden">
                    <motion.div
                      className="h-full bg-gradient-to-r from-purple-500 to-blue-500 rounded"
                      animate={{ width: `${total ? (analyzedCount / total) * 100 : 0}%` }}
                      transition={{ duration: 0.3 }}
                    />
                  </div>
                  <p className="text-[10px] text-zinc-500 mt-1">
                    {analyzedCount} of {total} analysed
                  </p>
                </div>
              ) : (
                taggedCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setResults({})}
                    className="border-white/10 text-zinc-400"
                  >
                    <RefreshCw className="w-3 h-3 mr-1" /> Clear
                  </Button>
                )
              )}
            </div>

            {/* Category summary */}
            {summary.length > 0 && (
              <div className="px-6 py-3 border-b border-white/5 flex flex-wrap gap-2 shrink-0">
                {summary.map(([category, { color, count }]) => (
                  <Badge
                    key={category}
                    className="px-2 py-1 text-xs hover:bg-transparent"
                    style={{ backgroundColor: color + "20", color, borderColor: color + "40" }}
                  >
                    {category} ({count})
                  </Badge>
                ))}
              </div>
            )}

            {/* List */}
            <ScrollArea className="flex-1">
              <div className="p-4 space-y-2">
                {total === 0 && (
                  <div className="flex flex-col items-center justify-center py-12 text-zinc-500">
                    <Sparkles className="w-12 h-12 mb-3 opacity-30" />
                    <p className="text-sm">No files to organise</p>
                    <p className="text-xs mt-1">Open a folder that contains files and try again</p>
                  </div>
                )}

                {candidates.slice(0, RENDER_LIMIT).map((file) => {
                  const result = results[file.id];
                  const storedColor = file.aiCategoryColor ?? FALLBACK_COLOR;
                  const Icon = iconFor(file);

                  return (
                    <motion.div
                      key={file.id}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      className="flex items-center gap-3 p-3 bg-zinc-900/30 rounded-lg hover:bg-zinc-900/50 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-lg bg-zinc-800 flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4 text-zinc-400" />
                      </div>

                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-zinc-300 truncate">{file.name}</p>
                        {(result ?? (file.aiCategory ? { category: file.aiCategory } : null)) && (
                          <Badge
                            className="mt-0.5 text-[10px] px-1.5 py-0 hover:bg-transparent"
                            style={{
                              backgroundColor: (result?.color ?? storedColor) + "20",
                              color: result?.color ?? storedColor,
                            }}
                          >
                            {result?.category ?? file.aiCategory}
                          </Badge>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0 max-w-[45%] overflow-hidden">
                        {result ? (
                          result.tags.length > 0 ? (
                            result.tags.slice(0, 3).map((tag) => (
                              <span
                                key={tag}
                                className="text-[10px] px-1.5 py-0.5 rounded border bg-zinc-800/60 text-zinc-400 border-white/5 truncate"
                              >
                                {tag}
                              </span>
                            ))
                          ) : (
                            <span className="text-[10px] text-zinc-600">no tags</span>
                          )
                        ) : (
                          <span className="text-[10px] text-zinc-600">
                            {analyzing ? "…" : "—"}
                          </span>
                        )}
                      </div>
                    </motion.div>
                  );
                })}

                {total > RENDER_LIMIT && (
                  <p className="text-xs text-zinc-500 text-center py-2">
                    Showing first {RENDER_LIMIT} of {total} files. All {total} were analysed.
                  </p>
                )}
              </div>
            </ScrollArea>

            <div className="px-6 py-3 border-t border-white/5 text-[11px] text-zinc-600 shrink-0">
              Categories come from Gemini and are written to each file record, so they
              persist across devices.
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
