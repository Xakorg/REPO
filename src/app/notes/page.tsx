"use client";

import { useState, useEffect } from "react";
import { StickyNote, Plus, Trash2, Save, Download, Upload, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser, useFirestore } from "@/firebase";
import { collection, addDocumentNonBlocking, serverTimestamp } from "firebase/firestore";
import JSZip from "jszip";

type Note = { id: string; title: string; body: string; updated: number };

export default function NotesPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const [notes, setNotes] = useState<Note[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ready");

  useEffect(() => {
    try {
      const raw = localStorage.getItem("voltra_notes");
      if (raw) setNotes(JSON.parse(raw));
    } catch {}
  }, []);

  useEffect(() => {
    localStorage.setItem("voltra_notes", JSON.stringify(notes));
  }, [notes]);

  const create = () => {
    const n: Note = { id: crypto.randomUUID(), title: "New note", body: "", updated: Date.now() };
    setNotes((prev) => [n, ...prev]);
    setActive(n.id);
  };

  const update = (patch: Partial<Note>) => {
    if (!active) return;
    setNotes((prev) => prev.map((n) => (n.id === active ? { ...n, ...patch, updated: Date.now() } : n)));
  };

  const remove = (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
    if (active === id) setActive(null);
  };

  const cur = notes.find((n) => n.id === active) || null;

  const toContainer = async (note: Note) => {
    const zip = new JSZip();
    const manifest = { type: "vnote", formatVersion: 2, title: note.title, created: new Date(note.updated).toISOString(), modified: new Date().toISOString(), author: user?.displayName || "anonymous" };
    zip.file("mimetype", "application/x-voltra-note");
    zip.file("document.xml", JSON.stringify(manifest, null, 2));
    zip.file("content.xml", JSON.stringify({ schema: "vnote", paragraphs: note.body.split(/\n\n+/) }, null, 2));
    return await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  };

  const save = async () => {
    if (!cur) return;
    setStatus("saving...");
    try {
      const blob = await toContainer(cur);
      const reader = new FileReader();
      reader.onload = async () => {
        if (firestore && user) {
          await addDocumentNonBlocking(collection(firestore, "voltra_documents"), {
            owner: user.uid, kind: "vnote", title: cur.title, body: cur.body,
            containerBase64: (reader.result as string).split(",")[1],
            timestamp: serverTimestamp(),
          });
        }
        setStatus("saved"); toast({ title: "Saved", description: `${cur.title}.vnote` });
      };
      reader.readAsDataURL(blob);
    } catch (e: any) { setStatus("error"); toast({ variant: "destructive", title: "Save failed", description: e?.message }); }
  };

  const download = async () => {
    if (!cur) return;
    const blob = await toContainer(cur);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `${cur.title}.vnote`; a.click();
    URL.revokeObjectURL(url);
  };

  const openContainer = async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);
      const meta = JSON.parse(await zip.file("document.xml")?.async("string") || "{}");
      const content = JSON.parse(await zip.file("content.xml")?.async("string") || "{}");
      const n: Note = { id: crypto.randomUUID(), title: meta.title || file.name.replace(/\.vnote$/i, ""), body: Array.isArray(content.paragraphs) ? content.paragraphs.join("\n\n") : "", updated: Date.now() };
      setNotes((prev) => [n, ...prev]);
      setActive(n.id);
      toast({ title: "Opened", description: file.name });
    } catch (e: any) { toast({ variant: "destructive", title: "Open failed", description: e?.message }); }
  };

  const filtered = notes.filter((n) => !query || n.title.toLowerCase().includes(query.toLowerCase()) || n.body.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="max-w-6xl mx-auto py-8 space-y-4 text-white">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <StickyNote className="w-7 h-7 text-primary" />
          <h1 className="text-2xl font-black">Xakteir Notes</h1>
        </div>
        <div className="flex gap-2">
          <label className="cursor-pointer">
            <input type="file" accept=".vnote" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) openContainer(f); }} />
            <Button variant="outline" size="sm" className="font-black uppercase text-[10px]"><Upload className="w-3 h-3 mr-1" /> Open</Button>
          </label>
          <Button variant="outline" size="sm" onClick={download} disabled={!cur} className="font-black uppercase text-[10px]"><Download className="w-3 h-3 mr-1" /> Download</Button>
          <Button size="sm" onClick={save} disabled={!cur} className="font-black uppercase text-[10px]"><Save className="w-3 h-3 mr-1" /> Save</Button>
          <Button size="sm" onClick={create} className="font-black uppercase text-[10px]"><Plus className="w-3 h-3 mr-1" /> New</Button>
        </div>
      </header>
      <p className="text-[10px] text-muted-foreground uppercase tracking-widest">status: {status} · real .vnote container · stored locally + cloud</p>

      <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-4">
        <Card className="p-3 bg-black/40 border-white/10 space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="search notes" className="pl-9 bg-white/5 border-white/10" />
          </div>
          <div className="space-y-1 max-h-[60vh] overflow-auto">
            {filtered.map((n) => (
              <div key={n.id} className={`p-3 rounded-xl border ${n.id === active ? "border-primary bg-primary/10" : "border-white/10"} cursor-pointer flex items-center justify-between`} onClick={() => setActive(n.id)}>
                <div className="min-w-0">
                  <div className="text-sm font-bold truncate">{n.title}</div>
                  <div className="text-[10px] text-muted-foreground truncate">{n.body.slice(0, 40)}</div>
                </div>
                <button onClick={(e) => { e.stopPropagation(); remove(n.id); }} className="text-rose-400 shrink-0"><Trash2 className="w-3 h-3" /></button>
              </div>
            ))}
            {filtered.length === 0 && <p className="text-xs text-muted-foreground text-center py-6">no notes</p>}
          </div>
        </Card>

        <Card className="p-4 bg-black/40 border-white/10 space-y-3">
          {cur ? (
            <>
              <Input value={cur.title} onChange={(e) => update({ title: e.target.value })} placeholder="Title" className="text-xl font-black bg-transparent border-white/10" />
              <Textarea value={cur.body} onChange={(e) => update({ body: e.target.value })} placeholder="Write your note..." className="min-h-[60vh] bg-white/5 border-white/10" />
            </>
          ) : (
            <div className="flex items-center justify-center h-[60vh] text-muted-foreground text-sm">select or create a note</div>
          )}
        </Card>
      </div>
    </div>
  );
}
