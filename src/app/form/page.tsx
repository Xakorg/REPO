"use client";

import { useState } from "react";
import { FormInput, Plus, Trash2, Save, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser, useFirestore } from "@/firebase";
import { collection, addDocumentNonBlocking, serverTimestamp } from "firebase/firestore";
import JSZip from "jszip";

type Field = { id: string; label: string; type: "text" | "textarea" | "number" | "email" | "checkbox"; required: boolean };

export default function FormPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const [title, setTitle] = useState("Untitled form");
  const [fields, setFields] = useState<Field[]>([{ id: crypto.randomUUID(), label: "Name", type: "text", required: true }]);
  const [status, setStatus] = useState("ready");

  const addField = () => setFields((prev) => [...prev, { id: crypto.randomUUID(), label: "New field", type: "text", required: false }]);
  const removeField = (id: string) => setFields((prev) => prev.filter((f) => f.id !== id));
  const updateField = (id: string, patch: Partial<Field>) => setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));

  const toContainer = async () => {
    const zip = new JSZip();
    const manifest = { type: "vform", formatVersion: 2, title, created: new Date().toISOString(), modified: new Date().toISOString(), author: user?.displayName || "anonymous" };
    zip.file("mimetype", "application/x-voltra-form");
    zip.file("document.xml", JSON.stringify(manifest, null, 2));
    zip.file("content.xml", JSON.stringify({ schema: "vform", fields }, null, 2));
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
            owner: user.uid, kind: "vform", title, fields,
            containerBase64: (reader.result as string).split(",")[1],
            timestamp: serverTimestamp(),
          });
        }
        setStatus("saved"); toast({ title: "Saved", description: `${title}.vform` });
      };
      reader.readAsDataURL(blob);
    } catch (e: any) { setStatus("error"); toast({ variant: "destructive", title: "Save failed", description: e?.message }); }
  };

  const download = async () => {
    const blob = await toContainer();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `${title}.vform`; a.click();
    URL.revokeObjectURL(url);
  };

  const openContainer = async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);
      const meta = JSON.parse(await zip.file("document.xml")?.async("string") || "{}");
      const content = JSON.parse(await zip.file("content.xml")?.async("string") || "{}");
      setTitle(meta.title || file.name.replace(/\.vform$/i, ""));
      if (Array.isArray(content.fields)) setFields(content.fields);
      toast({ title: "Opened", description: file.name });
    } catch (e: any) { toast({ variant: "destructive", title: "Open failed", description: e?.message }); }
  };

  return (
    <div className="max-w-4xl mx-auto py-8 space-y-4 text-white">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <FormInput className="w-7 h-7 text-primary" />
          <Input value={title} onChange={(e) => setTitle(e.target.value)} className="text-2xl font-black bg-transparent border-none focus-visible:ring-0 px-0" />
        </div>
        <div className="flex gap-2">
          <label className="cursor-pointer">
            <input type="file" accept=".vform" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) openContainer(f); }} />
            <Button variant="outline" size="sm" className="font-black uppercase text-[10px]"><Upload className="w-3 h-3 mr-1" /> Open</Button>
          </label>
          <Button variant="outline" size="sm" onClick={download} className="font-black uppercase text-[10px]"><Download className="w-3 h-3 mr-1" /> Download</Button>
          <Button size="sm" onClick={save} className="font-black uppercase text-[10px]"><Save className="w-3 h-3 mr-1" /> Save</Button>
        </div>
      </header>
      <p className="text-[10px] text-muted-foreground uppercase tracking-widest">status: {status} · real .vform container</p>

      <Card className="p-6 bg-black/40 border-white/10 space-y-4">
        <h3 className="font-black uppercase text-sm">Fields</h3>
        {fields.map((f) => (
          <div key={f.id} className="grid grid-cols-[1fr_140px_100px_40px] gap-2 items-center">
            <Input value={f.label} onChange={(e) => updateField(f.id, { label: e.target.value })} className="bg-white/5 border-white/10" />
            <select value={f.type} onChange={(e) => updateField(f.id, { type: e.target.value as Field["type"] })} className="h-10 rounded-md bg-white/5 border border-white/10 text-white px-2 text-sm">
              <option value="text">text</option>
              <option value="textarea">textarea</option>
              <option value="number">number</option>
              <option value="email">email</option>
              <option value="checkbox">checkbox</option>
            </select>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.required} onChange={(e) => updateField(f.id, { required: e.target.checked })} /> required</label>
            <button onClick={() => removeField(f.id)} className="text-rose-400 justify-self-end"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        <Button size="sm" onClick={addField} className="font-black uppercase text-[10px]"><Plus className="w-3 h-3 mr-1" /> Add field</Button>
      </Card>

      <Card className="p-6 bg-black/40 border-white/10 space-y-3">
        <h3 className="font-black uppercase text-sm">Preview</h3>
        {fields.map((f) => (
          <div key={f.id} className="space-y-1">
            <label className="text-xs font-bold">{f.label}{f.required && " *"}</label>
            {f.type === "textarea" ? <Textarea className="bg-white/5 border-white/10" />
              : f.type === "checkbox" ? <input type="checkbox" />
              : <Input type={f.type} className="bg-white/5 border-white/10" />}
          </div>
        ))}
      </Card>
    </div>
  );
}
