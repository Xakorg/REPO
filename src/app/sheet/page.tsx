"use client";

import { useState, useRef } from "react";
import { Sheet, Save, Download, Upload, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser, useFirestore } from "@/firebase";
import { collection, addDocumentNonBlocking, serverTimestamp } from "firebase/firestore";
import JSZip from "jszip";

const ROWS = 20;
const COLS = 8;

export default function SheetPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const [title, setTitle] = useState("Untitled sheet");
  const [cells, setCells] = useState<string[][]>(() =>
    Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => ""))
  );
  const [status, setStatus] = useState("ready");

  const setCell = (r: number, c: number, v: string) => {
    setCells((prev) => {
      const next = prev.map((row) => row.slice());
      next[r][c] = v;
      return next;
    });
  };

  const toContainer = async () => {
    const zip = new JSZip();
    const manifest = { type: "vsheet", formatVersion: 2, title, created: new Date().toISOString(), modified: new Date().toISOString(), author: user?.displayName || "anonymous" };
    zip.file("mimetype", "application/x-voltra-sheet");
    zip.file("document.xml", JSON.stringify(manifest, null, 2));
    zip.file("content.xml", JSON.stringify({ schema: "vsheet", rows: cells }, null, 2));
    return await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  };

  const save = async () => {
    setStatus("saving...");
    try {
      const blob = await toContainer();
      const reader = new FileReader();
      reader.onload = async () => {
        if (firestore && user) {
          await addDocumentNonBlocking(collection(firestore, "voltra_documents"), {
            owner: user.uid, kind: "vsheet", title, rows: cells,
            containerBase64: (reader.result as string).split(",")[1],
            timestamp: serverTimestamp(),
          });
        }
        setStatus("saved");
        toast({ title: "Saved", description: `${title}.vsheet` });
      };
      reader.readAsDataURL(blob);
    } catch (e: any) {
      setStatus("error"); toast({ variant: "destructive", title: "Save failed", description: e?.message });
    }
  };

  const download = async () => {
    const blob = await toContainer();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `${title}.vsheet`; a.click();
    URL.revokeObjectURL(url);
  };

  const openContainer = async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);
      const meta = JSON.parse(await zip.file("document.xml")?.async("string") || "{}");
      const content = JSON.parse(await zip.file("content.xml")?.async("string") || "{}");
      setTitle(meta.title || file.name.replace(/\.vsheet$/i, ""));
      if (Array.isArray(content.rows)) {
        const next = Array.from({ length: ROWS }, (_, r) =>
          Array.from({ length: COLS }, (_, c) => (content.rows[r] && content.rows[r][c]) || "")
        );
        setCells(next);
      }
      toast({ title: "Opened", description: file.name });
    } catch (e: any) {
      toast({ variant: "destructive", title: "Open failed", description: e?.message });
    }
  };

  const colLabel = (c: number) => String.fromCharCode(65 + c);

  return (
    <div className="max-w-6xl mx-auto py-8 space-y-4 text-white">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Sheet className="w-7 h-7 text-primary" />
          <Input value={title} onChange={(e) => setTitle(e.target.value)} className="text-2xl font-black bg-transparent border-none focus-visible:ring-0 px-0" />
        </div>
        <div className="flex gap-2">
          <label className="cursor-pointer">
            <input type="file" accept=".vsheet" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) openContainer(f); }} />
            <Button variant="outline" size="sm" className="font-black uppercase text-[10px]"><Upload className="w-3 h-3 mr-1" /> Open</Button>
          </label>
          <Button variant="outline" size="sm" onClick={download} className="font-black uppercase text-[10px]"><Download className="w-3 h-3 mr-1" /> Download</Button>
          <Button size="sm" onClick={save} className="font-black uppercase text-[10px]"><Save className="w-3 h-3 mr-1" /> Save</Button>
        </div>
      </header>
      <p className="text-[10px] text-muted-foreground uppercase tracking-widest">status: {status} · real .vsheet container (ZIP + JSON)</p>

      <Card className="p-2 bg-black/40 border-white/10 overflow-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className="w-10" />
              {Array.from({ length: COLS }).map((_, c) => (
                <th key={c} className="text-[10px] font-black text-muted-foreground px-2 py-1 border border-white/10">{colLabel(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cells.map((row, r) => (
              <tr key={r}>
                <td className="text-[10px] font-black text-muted-foreground px-2 py-1 border border-white/10">{r + 1}</td>
                {row.map((v, c) => (
                  <td key={c} className="border border-white/10 p-0">
                    <input
                      value={v}
                      onChange={(e) => setCell(r, c, e.target.value)}
                      className="w-full bg-transparent text-white text-xs px-2 py-1 outline-none focus:bg-white/5"
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
