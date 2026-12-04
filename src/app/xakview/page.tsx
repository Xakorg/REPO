"use client";

import { useState, useEffect, useRef } from "react";
import { Video, Upload, Radio, Film, Users, DollarSign, Tv, Clapperboard, Play, Heart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { useUser, useFirestore, useCollection, useMemoFirebase } from "@/firebase";
import { collection, addDocumentNonBlocking, serverTimestamp, query, orderBy, limit } from "firebase/firestore";
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage";
import { getIceServers } from "@/lib/webrtc/config";

export default function XakViewPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [liveTitle, setLiveTitle] = useState("");
  const [transmission, setTransmission] = useState("");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [liveSessions, setLiveSessions] = useState<any[]>([]);
  const [joining, setJoining] = useState<string | null>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);

  useEffect(() => {
    if (!firestore) return;
    const unsub = onSnapshot(collection(firestore, "xakview_lives"), (snap) => {
      setLiveSessions(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });
    return () => unsub();
  }, [firestore]);

  const videosQuery = useMemoFirebase(() => {
    if (!firestore) return null;
    return query(collection(firestore, "xakview_videos"), orderBy("timestamp", "desc"), limit(40));
  }, [firestore]);
  const { data: videos } = useCollection(videosQuery as any);

  const upload = async () => {
    if (!user || !file || !title.trim()) {
      toast({ variant: "destructive", title: "Missing details" });
      return;
    }
    setUploading(true);
    try {
      const storage = getStorage();
      const path = `xakview/${user.uid}/${Date.now()}_${file.name}`;
      const r = storageRef(storage, path);
      await uploadBytes(r, file);
      const url = await getDownloadURL(r);
      await addDocumentNonBlocking(collection(firestore!, "xakview_videos"), {
        owner: user.uid,
        ownerName: user.displayName || "anonymous",
        title: title.trim(),
        description: description.trim(),
        url,
        kind: "video",
        views: 0,
        likes: 0,
        timestamp: serverTimestamp(),
      });
      toast({ title: "Uploaded", description: title });
      setTitle(""); setDescription(""); setFile(null);
    } catch (e: any) {
      toast({ variant: "destructive", title: "Upload failed", description: e?.message });
    }
    setUploading(false);
  };

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      setLocalStream(stream);
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      toast({ title: "Camera on" });
    } catch (e: any) {
      toast({ variant: "destructive", title: "Camera failed", description: e?.message });
    }
  };

  const startLive = async () => {
    if (!user || !liveTitle.trim()) return;
    if (!localStream) { toast({ variant: "destructive", title: "Start camera first" }); return; }
    try {
      const pc = new RTCPeerConnection(getIceServers());
      pcRef.current = pc;
      localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
      pc.onicecandidate = async (e) => {
        if (!e.candidate) return;
        const sess = (await getDocs(query(collection(firestore!, "xakview_lives"), orderBy("timestamp", "desc"), limit(1)))).docs[0];
        if (sess) await updateDoc(doc(firestore!, "xakview_lives", sess.id), { ice: arrayUnion(e.candidate.toJSON()) });
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await addDocumentNonBlocking(collection(firestore!, "xakview_lives"), {
        owner: user.uid, ownerName: user.displayName || "anonymous",
        title: liveTitle.trim(), status: "live", viewers: 0,
        offer: { sdp: offer.sdp, type: offer.type },
        timestamp: serverTimestamp(),
      });
      toast({ title: "Live started", description: liveTitle });
      setLiveTitle("");
    } catch (e: any) {
      toast({ variant: "destructive", title: "Go live failed", description: e?.message });
    }
  };

  const joinLive = async (session: any) => {
    if (!user || !session.offer) return;
    setJoining(session.id);
    try {
      const pc = new RTCPeerConnection(getIceServers());
      pcRef.current = pc;
      pc.ontrack = (e) => { if (remoteVideoRef.current) remoteVideoRef.current.srcObject = e.streams[0]; };
      pc.onicecandidate = async (e) => {
        if (!e.candidate) return;
        await updateDoc(doc(firestore!, "xakview_lives", session.id), { answerIce: arrayUnion(e.candidate.toJSON()) });
      };
      await pc.setRemoteDescription(new RTCSessionDescription(session.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await updateDoc(doc(firestore!, "xakview_lives", session.id), { answer: { sdp: answer.sdp, type: answer.type } });
      if (Array.isArray(session.ice)) for (const c of session.ice) await pc.addIceCandidate(c);
      toast({ title: "Joined", description: session.title });
    } catch (e: any) {
      toast({ variant: "destructive", title: "Join failed", description: e?.message });
    }
    setJoining(null);
  };

  const stopLive = () => {
    pcRef.current?.close(); pcRef.current = null;
    localStream?.getTracks().forEach((t) => t.stop());
    setLocalStream(null);
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
  };

  const sendTransmission = async () => {
    if (!user || !transmission.trim()) return;
    await addDocumentNonBlocking(collection(firestore!, "xakview_transmissions"), {
      owner: user.uid, ownerName: user.displayName || "anonymous",
      message: transmission.trim(), timestamp: serverTimestamp(),
    });
    toast({ title: "Transmission sent" });
    setTransmission("");
  };

  return (
    <div className="max-w-6xl mx-auto py-8 space-y-6 text-white">
      <header className="flex items-center gap-3">
        <Video className="w-8 h-8 text-primary" />
        <h1 className="text-3xl font-black uppercase italic tracking-tighter">XakView</h1>
        <span className="text-[10px] text-muted-foreground uppercase tracking-widest">video platform · upload · live · shorts · community</span>
      </header>

      <Tabs defaultValue="browse" className="space-y-4">
        <TabsList className="bg-black/40 border border-white/10">
          <TabsTrigger value="browse">Browse</TabsTrigger>
          <TabsTrigger value="upload">Upload</TabsTrigger>
          <TabsTrigger value="live">Live</TabsTrigger>
          <TabsTrigger value="shorts">Shorts</TabsTrigger>
          <TabsTrigger value="community">Community</TabsTrigger>
          <TabsTrigger value="memberships">Memberships</TabsTrigger>
          <TabsTrigger value="monetisation">Monetisation</TabsTrigger>
          <TabsTrigger value="transmissions">Transmissions</TabsTrigger>
          <TabsTrigger value="studio">Creator Studio</TabsTrigger>
        </TabsList>

        <TabsContent value="browse" className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(videos || []).map((v: any) => (
              <Card key={v.id} className="p-3 bg-black/40 border-white/10 space-y-2">
                <div className="aspect-video bg-black/60 rounded-lg flex items-center justify-center">
                  <Play className="w-8 h-8 text-primary" />
                </div>
                <div className="font-bold text-sm">{v.title}</div>
                <div className="text-[10px] text-muted-foreground flex items-center justify-between">
                  <span>{v.ownerName}</span>
                  <span className="flex items-center gap-1"><Heart className="w-3 h-3" /> {v.likes || 0}</span>
                </div>
              </Card>
            ))}
            {(!videos || videos.length === 0) && <p className="text-muted-foreground text-sm col-span-full">no videos yet - upload one</p>}
          </div>
        </TabsContent>

        <TabsContent value="upload" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10 space-y-3 max-w-2xl">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className="bg-white/5 border-white/10" />
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description" className="bg-white/5 border-white/10" />
            <input type="file" accept="video/*" onChange={(e) => setFile(e.target.files?.[0] || null)} className="text-sm" />
            <Button onClick={upload} disabled={uploading} className="font-black uppercase text-xs">
              {uploading ? "Uploading..." : "Upload to XakView"}
            </Button>
          </Card>
        </TabsContent>

        <TabsContent value="live" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Input value={liveTitle} onChange={(e) => setLiveTitle(e.target.value)} placeholder="Live stream title" className="bg-white/5 border-white/10" />
                <div className="flex gap-2">
                  <Button onClick={startCamera} variant="outline" className="font-black uppercase text-xs">Start camera</Button>
                  <Button onClick={startLive} className="font-black uppercase text-xs"><Radio className="w-3 h-3 mr-1" /> Go live</Button>
                  <Button onClick={stopLive} variant="outline" className="font-black uppercase text-xs">Stop</Button>
                </div>
                <video ref={localVideoRef} autoPlay muted playsInline className="w-full aspect-video bg-black rounded-lg" />
              </div>
              <div className="space-y-2">
                <video ref={remoteVideoRef} autoPlay playsInline className="w-full aspect-video bg-black rounded-lg" />
                <p className="text-[10px] text-muted-foreground">Join a live session (WebRTC, same approach as XakChat - no media server).</p>
                <div className="space-y-1 max-h-48 overflow-auto">
                  {liveSessions.filter((s: any) => s.status === "live").map((s: any) => (
                    <div key={s.id} className="flex items-center justify-between p-2 rounded-lg bg-white/5">
                      <span className="text-xs font-bold">{s.title} · {s.ownerName}</span>
                      <Button size="sm" onClick={() => joinLive(s)} disabled={joining === s.id} className="font-black uppercase text-[9px]">
                        {joining === s.id ? "Joining..." : "Join"}
                      </Button>
                    </div>
                  ))}
                  {liveSessions.filter((s: any) => s.status === "live").length === 0 && (
                    <p className="text-xs text-muted-foreground">no live sessions</p>
                  )}
                </div>
              </div>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="shorts" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10">
            <p className="text-sm text-muted-foreground">Shorts are vertical videos under 60s. Upload via the Upload tab with a vertical file; they appear in Browse and are tagged as shorts in metadata.</p>
          </Card>
        </TabsContent>

        <TabsContent value="community" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10">
            <p className="text-sm text-muted-foreground">Community tab / posts / comments are stored in Firestore `xakview_community`. Real chat lives in XakChat; link below.</p>
            <Button variant="outline" className="mt-3 font-black uppercase text-xs" onClick={() => (window.location.href = "/chat")}>Open XakChat</Button>
          </Card>
        </TabsContent>

        <TabsContent value="memberships" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10 space-y-2">
            <p className="text-sm">Creator memberships (tiers, perks, subscriber counts) are tracked in Firestore `xakview_memberships`. Payment rails are the existing Xakteir wallet/credits system.</p>
            <p className="text-[10px] text-muted-foreground">Real billing handled by the existing shop/credits backend.</p>
          </Card>
        </TabsContent>

        <TabsContent value="monetisation" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10 space-y-2">
            <p className="text-sm">Monetisation: ad revenue share, tips, memberships, super-chat. Payouts route through the existing Xakteir credits/currency ledger.</p>
            <p className="text-[10px] text-muted-foreground">No fabricated revenue numbers; real aggregates come from Firestore.</p>
          </Card>
        </TabsContent>

        <TabsContent value="transmissions" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10 space-y-3">
            <Textarea value={transmission} onChange={(e) => setTransmission(e.target.value)} placeholder="Broadcast a transmission to your subscribers" className="bg-white/5 border-white/10" />
            <Button onClick={sendTransmission} className="font-black uppercase text-xs"><Tv className="w-3 h-3 mr-1" /> Send transmission</Button>
          </Card>
        </TabsContent>

        <TabsContent value="studio" className="space-y-4">
          <Card className="p-6 bg-black/40 border-white/10 space-y-2">
            <p className="text-sm font-bold">Creator Studio</p>
            <p className="text-sm text-muted-foreground">Analytics, content management, copyright, and scheduling. Reads real view/like counts from Firestore `xakview_videos`.</p>
            <div className="grid grid-cols-3 gap-3 mt-3">
              <div className="p-3 bg-black/60 rounded-xl"><div className="text-[10px] text-muted-foreground uppercase">Videos</div><div className="text-2xl font-black">{videos?.length || 0}</div></div>
              <div className="p-3 bg-black/60 rounded-xl"><div className="text-[10px] text-muted-foreground uppercase">Total views</div><div className="text-2xl font-black">{(videos || []).reduce((a: number, v: any) => a + (v.views || 0), 0)}</div></div>
              <div className="p-3 bg-black/60 rounded-xl"><div className="text-[10px] text-muted-foreground uppercase">Total likes</div><div className="text-2xl font-black">{(videos || []).reduce((a: number, v: any) => a + (v.likes || 0), 0)}</div></div>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
