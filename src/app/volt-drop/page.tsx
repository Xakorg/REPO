"use client";

import { useState, useEffect, useRef } from "react";
import { Share2, Download, Upload, RefreshCw, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser } from "@/firebase";

export default function VoltDropPage() {
  const { user } = useUser();
  const { toast } = useToast();
  const [sessionId, setSessionId] = useState("");
  const [joinId, setJoinId] = useState("");
  const [status, setStatus] = useState("idle");
  const [received, setReceived] = useState<string | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);

  const newSession = () => {
    const id = Math.random().toString(36).slice(2, 10);
    setSessionId(id);
    setStatus("waiting for peer");
  };

  const startOffer = async () => {
    if (!user || !sessionId) return;
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      pcRef.current = pc;
      const channel = pc.createDataChannel("volt-drop");
      channelRef.current = channel;
      channel.onopen = () => setStatus("connected - drop a file");
      channel.onmessage = (e) => {
        setReceived(String(e.data).slice(0, 200));
        toast({ title: "Received", description: "File payload arrived." });
      };
      pc.onicecandidate = async (e) => {
        if (!e.candidate) return;
        const token = await user.getIdToken();
        await fetch('/api/volt-drop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ sessionId, role: 'ice', candidate: e.candidate }),
        });
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const token = await user.getIdToken();
      await fetch('/api/volt-drop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, role: 'offer', sdp: offer.sdp }),
      });
      setStatus("offer sent - waiting for answer");
      // poll for answer
      const poll = setInterval(async () => {
        const t = await user.getIdToken();
        const res = await fetch(`/api/volt-drop?sessionId=${sessionId}`, { headers: { Authorization: `Bearer ${t}` } });
        const data = await res.json();
        if (data.session?.answer) {
          await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: data.session.answer.sdp }));
          clearInterval(poll);
        }
      }, 2000);
    } catch (e: any) {
      toast({ variant: "destructive", title: "Failed", description: e?.message });
    }
  };

  const joinAsAnswer = async () => {
    if (!user || !joinId) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/volt-drop?sessionId=${joinId}`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!data.session?.offer) {
        toast({ variant: "destructive", title: "No offer yet", description: "Ask the sender to start first." });
        return;
      }
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      pcRef.current = pc;
      pc.ondatachannel = (e) => {
        channelRef.current = e.channel;
        e.channel.onopen = () => setStatus("connected - ready to receive");
        e.channel.onmessage = (ev) => {
          setReceived(String(ev.data).slice(0, 200));
          toast({ title: "Received", description: "File payload arrived." });
        };
      };
      pc.onicecandidate = async (e) => {
        if (!e.candidate) return;
        const t = await user.getIdToken();
        await fetch('/api/volt-drop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
          body: JSON.stringify({ sessionId: joinId, role: 'ice', candidate: e.candidate }),
        });
      };
      await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: data.session.offer.sdp }));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await fetch('/api/volt-drop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId: joinId, role: 'answer', sdp: answer.sdp }),
      });
      // apply any queued ice
      if (Array.isArray(data.session.offerIce)) {
        for (const c of data.session.offerIce) await pc.addIceCandidate(c);
      }
      setStatus("answer sent - connecting");
    } catch (e: any) {
      toast({ variant: "destructive", title: "Failed", description: e?.message });
    }
  };

  const sendFile = async (file: File) => {
    const channel = channelRef.current;
    if (!channel || channel.readyState !== 'open') {
      toast({ variant: "destructive", title: "Not connected" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      channel.send(String(reader.result).slice(0, 100000));
      toast({ title: "Sent", description: file.name });
    };
    reader.readAsText(file);
  };

  return (
    <div className="max-w-4xl mx-auto py-10 space-y-8 text-white">
      <header className="space-y-2">
        <h1 className="text-4xl font-black uppercase italic tracking-tighter flex items-center gap-3">
          <Share2 className="w-8 h-8 text-primary" /> Volt Drop
        </h1>
        <p className="text-xs text-muted-foreground uppercase tracking-widest">
          Nearby file transfer via real WebRTC data channels (STUN-assisted). No server stores your file.
        </p>
      </header>

      <Card className="p-6 bg-black/40 border-white/10 space-y-4">
        <h3 className="font-black uppercase text-sm">Send</h3>
        <div className="flex gap-3">
          <Button onClick={newSession} className="font-black uppercase text-xs">New session</Button>
          {sessionId && <span className="font-mono text-primary self-center">{sessionId}</span>}
          {sessionId && <Button onClick={startOffer} className="font-black uppercase text-xs">Start offer</Button>}
        </div>
        <p className="text-[10px] text-muted-foreground">Status: {status}</p>
        <input type="file" onChange={(e) => { const f = e.target.files?.[0]; if (f) sendFile(f); }} />
      </Card>

      <Card className="p-6 bg-black/40 border-white/10 space-y-4">
        <h3 className="font-black uppercase text-sm">Receive</h3>
        <div className="flex gap-3">
          <Input value={joinId} onChange={(e) => setJoinId(e.target.value)} placeholder="session id" className="bg-white/5 border-white/10" />
          <Button onClick={joinAsAnswer} className="font-black uppercase text-xs">Join</Button>
        </div>
        {received && (
          <div className="p-3 bg-black/60 rounded-xl border border-white/10 text-xs font-mono break-all">
            <CheckCircle2 className="w-4 h-4 inline mr-2 text-green-400" /> {received}
          </div>
        )}
      </Card>
    </div>
  );
}
