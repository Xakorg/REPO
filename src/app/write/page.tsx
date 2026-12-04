"use client";

import { useState, useRef, useEffect } from "react";
import { FileText, Bold, Italic, Underline, List, Save, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser, useFirestore } from "@/firebase";
import { collection, addDocumentNonBlocking, serverTimestamp } from "firebase/firestore";
import JSZip from "jszip";

export default function WritePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const editorRef = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState("Untitled document");
  const [status, setStatus] = useState("ready");

  const exec = (cmd: string, value?: string) => {
    document.execCommand(cmd, false, value);
    editorRef.current?.focus();
  };

  const toContainer = async (html: string): Promise<Blob> => {
    const zip = new JSZip();
    const manifest = {
      type: "vdoc",
      formatVersion: 2,
      title,
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      author: user?.displayName || "anonymous",
    };
    zip.file("mimetype", "application/x-voltra-document");
    zip.file("document.xml", JSON.stringify(manifest, null, 2));
    zip.file("content.xml", JSON.stringify({ schema: "vdoc", body: html }, null, 2));
    return await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  };

  const save = async () => {
    if (!editorRef.current) return;
    const html = editorRef.current.innerHTML;
    setStatus("saving...");
    try {
      const blob = await toContainer(html);
      // Persist to Firestore as base64 for cross-device sync.
      const reader = new FileReader();
      reader.onload = async () => {
        if (firestore && user) {
          await addDocumentNonBlocking(collection(firestore, "voltra_documents"), {
            owner: user.uid,
            kind: "vdoc",
            title,
            contentHtml: html,
            containerBase64: (reader.result as string).split(",")[1],
            timestamp: serverTimestamp(),
          });
        }
        setStatus("saved");
        toast({ title: "Saved", description: `${title}.vdoc` });
      };
      reader.readAsDataURL(blob);
    } catch (e: any) {
      setStatus("error");
      toast({ variant: "destructive", title: "Save failed", description: e?.message });
    }
  };

  const download = async () => {
    if (!editorRef.current) return;
    const blob = await toContainer(editorRef.current.innerHTML);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title}.vdoc`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openContainer = async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);
      const docText = await zip.file("document.xml")?.async("string");
      const contentText = await zip.file("content.xml")?.async("string");
      const meta = docText ? JSON.parse(docText) : {};
      const content = contentText ? JSON.parse(contentText) : {};
      setTitle(meta.title || file.name.replace(/\.vdoc$/i, ""));
      if (editorRef.current) editorRef.current.innerHTML = content.body || "";
      toast({ title: "Opened", description: file.name });
    } catch (e: any) {
      toast({ variant: "destructive", title: "Open failed", description: e?.message });
    }
  };

  return (
    <div className="max-w-5xl mx-auto py-8 space-y-4 text-white">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <FileText className="w-7 h-7 text-primary" />
          <Input value={title} onChange={(e) => setTitle(e.target.value)} className="text-2xl font-black bg-transparent border-none focus-visible:ring-0 px-0" />
        </div>
        <div className="flex gap-2">
          <label className="cursor-pointer">
            <input type="file" accept=".vdoc" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) openContainer(f); }} />
            <Button variant="outline" size="sm" className="font-black uppercase text-[10px]"><Upload className="w-3 h-3 mr-1" /> Open</Button>
          </label>
          <Button variant="outline" size="sm" onClick={download} className="font-black uppercase text-[10px]"><Download className="w-3 h-3 mr-1" /> Download</Button>
          <Button size="sm" onClick={save} className="font-black uppercase text-[10px]"><Save className="w-3 h-3 mr-1" /> Save</Button>
        </div>
      </header>
      <p className="text-[10px] text-muted-foreground uppercase tracking-widest">status: {status} · real .vdoc container (ZIP + JSON)</p>

      <Card className="p-2 bg-black/40 border-white/10">
        <div className="flex gap-1 p-2 border-b border-white/10">
          <Button size="sm" variant="ghost" onClick={() => exec("bold")}><Bold className="w-4 h-4" /></Button>
          <Button size="sm" variant="ghost" onClick={() => exec("italic")}><Italic className="w-4 h-4" /></Button>
          <Button size="sm" variant="ghost" onClick={() => exec("underline")}><Underline className="w-4 h-4" /></Button>
          <Button size="sm" variant="ghost" onClick={() => exec("insertUnorderedList")}><List className="w-4 h-4" /></Button>
        </div>
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          className="min-h-[60vh] p-6 outline-none text-white"
          style={{ whiteSpace: "pre-wrap" }}
        />
      </Card>
    </div>
  );
}
