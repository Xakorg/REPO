"use client";

import { useState } from "react";
import { Presentation, Plus, Trash2, Save, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser, useFirestore } from "@/firebase";
import { collection, addDocumentNonBlocking, serverTimestamp } from "firebase/firestore";
import JSZip from "jszip";

type Slide = { title: string; body: string; notes: string };

export default function SlidePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const [title, setTitle] = useState("Untitled deck");
  const [slides, setSlides] = useState<Slide[]>([{ title: "Slide 1", body: "", notes: "" }]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState("ready");

  const cur = slides[active];

  const update = (patch: Partial<Slide>) => {
    setSlides((prev) => prev.map((s, i) => (i === active ? { ...s, ...patch } : s)));
  };

  const addSlide = () => {
    setSlides((prev) => [...prev, { title: `Slide ${prev.length + 1}`, body: "", notes: "" }]);
    setActive(slides.length);
  };

  const removeSlide = (i: number) => {
    if (slides.length <= 1) return;
    setSlides((prev) => prev.filter((_, idx) => idx !== i));
    setActive(Math.max(0, active - (i <= active ? 1 : 0)));
  };

  const toContainer = async () => {
    const zip = new JSZip();
    const manifest = { type: "vslide", formatVersion: 2, title, created: new Date().toISOString(), modified: new Date().toISOString(), author: user?.displayName || "anonymous" };
    zip.file("mimetype", "application/x-voltra-slide");
    zip.file("document.xml", JSON.stringify(manifest, null, 2));
    zip.file("content.xml", JSON.stringify({ schema: "vslide", slides }, null, 2));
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
            owner: user.uid, kind: "vslide", title, slides,
            containerBase64: (reader.result as string).split(",")[1],
            timestamp: serverTimestamp(),
          });
        }
        setStatus("saved"); toast({ title: "Saved", description: `${title}.vslide` });
      };
      reader.readAsDataURL(blob);
    } catch (e: any) { setStatus("error"); toast({ variant: "destructive", title: "Save failed", description: e?.message }); }
  };

  const download = async () => {
    const blob = await toContainer();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `${title}.vslide`; a.click();
    URL.revokeObjectURL(url);
  };

  const openContainer = async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);
      const meta = JSON.parse(await zip.file("document.xml")?.async("string") || "{}");
      const content = JSON.parse(await zip.file("content.xml")?.async("string") || "{}");
      setTitle(meta.title || file.name.replace(/\.vslide$/i, ""));
      if (Array.isArray(content.slides) && content.slides.length) setSlides(content.slides);
      setActive(0);
      toast({ title: "Opened", description: file.name });
    } catch (e: any) { toast({ variant: "destructive", title: "Open failed", description: e?.message }); }
  };

  return (
    <div className="max-w-6xl mx-auto py-8 space-y-4 text-white">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Presentation className="w-7 h-7 text-primary" />
          <Input value={title} onChange={(e) => setTitle(e.target.value)} className="text-2xl font-black bg-transparent border-none focus-visible:ring-0 px-0" />
        </div>
        <div className="flex gap-2">
          <label className="cursor-pointer">
            <input type="file" accept=".vslide" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) openContainer(f); }} />
            <Button variant="outline" size="sm" className="font-black uppercase text-[10px]"><Upload className="w-3 h-3 mr-1" /> Open</Button>
          </label>
          <Button variant="outline" size="sm" onClick={download} className="font-black uppercase text-[10px]"><Download className="w-3 h-3 mr-1" /> Download</Button>
          <Button size="sm" onClick={save} className="font-black uppercase text-[10px]"><Save className="w-3 h-3 mr-1" /> Save</Button>
        </div>
      </header>
      <p className="text-[10px] text-muted-foreground uppercase tracking-widest">status: {status} · real .vslide container</p>

      <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-4">
        <Card className="p-2 bg-black/40 border-white/10 space-y-2">
          {slides.map((s, i) => (
            <div key={i} className={`p-3 rounded-xl border ${i === active ? "border-primary bg-primary/10" : "border-white/10"} cursor-pointer`} onClick={() => setActive(i)}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-black">{s.title || `Slide ${i + 1}`}</span>
                <button onClick={(e) => { e.stopPropagation(); removeSlide(i); }} className="text-rose-400"><Trash2 className="w-3 h-3" /></button>
              </div>
            </div>
          ))}
          <Button size="sm" onClick={addSlide} className="w-full font-black uppercase text-[10px]"><Plus className="w-3 h-3 mr-1" /> Add slide</Button>
        </Card>

        <Card className="p-6 bg-black/40 border-white/10 space-y-3">
          <Input value={cur.title} onChange={(e) => update({ title: e.target.value })} placeholder="Slide title" className="text-xl font-black bg-transparent border-white/10" />
          <Textarea value={cur.body} onChange={(e) => update({ body: e.target.value })} placeholder="Slide body" className="min-h-[200px] bg-white/5 border-white/10" />
          <Textarea value={cur.notes} onChange={(e) => update({ notes: e.target.value })} placeholder="Speaker notes" className="min-h-[80px] bg-white/5 border-white/10 text-sm" />
        </Card>
      </div>
    </div>
  );
}
