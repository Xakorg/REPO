"use client";

import { useState, useEffect } from "react";
import { Cloud, Radio, Users, Shield, Trash2, RefreshCw, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { useUser } from "@/firebase";

type Node = {
  id: string;
  nodeId: string;
  ownerId: string;
  ownerName: string;
  ssid: string;
  latitude: number | null;
  longitude: number | null;
  bandwidthMbps: number;
  lastSeen?: { seconds: number };
  kicked?: boolean;
};

export default function CloudWifiPage() {
  const { user } = useUser();
  const { toast } = useToast();
  const [nodes, setNodes] = useState<Node[]>([]);
  const [loading, setLoading] = useState(false);
  const [nodeId, setNodeId] = useState("");
  const [ssid, setSsid] = useState("Xakteir WiFi");
  const [bandwidth, setBandwidth] = useState("50");

  const fetchNodes = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/cloud-wifi', { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (data.ok) setNodes(data.nodes);
      else toast({ variant: "destructive", title: "Failed", description: data.error });
    } catch (e: any) {
      toast({ variant: "destructive", title: "Failed", description: e?.message });
    }
    setLoading(false);
  };

  useEffect(() => { fetchNodes(); }, [user]);

  const register = async () => {
    if (!user || !nodeId.trim()) return;
    try {
      let latitude: number | null = null;
      let longitude: number | null = null;
      if (navigator.geolocation) {
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => { latitude = pos.coords.latitude; longitude = pos.coords.longitude; resolve(); },
            () => resolve(),
            { timeout: 5000 }
          );
        });
      }
      const token = await user.getIdToken();
      const res = await fetch('/api/cloud-wifi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          nodeId: nodeId.trim(),
          ownerName: user.displayName || 'anonymous',
          ssid,
          bandwidthMbps: Number(bandwidth),
          latitude,
          longitude,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        toast({ title: "Node registered", description: nodeId.trim() });
        fetchNodes();
      } else {
        toast({ variant: "destructive", title: "Failed", description: data.error });
      }
    } catch (e: any) {
      toast({ variant: "destructive", title: "Failed", description: e?.message });
    }
  };

  const kick = async (id: string) => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/cloud-wifi?nodeId=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.ok) {
        toast({ title: "Node kicked" });
        fetchNodes();
      } else {
        toast({ variant: "destructive", title: "Failed", description: data.error });
      }
    } catch (e: any) {
      toast({ variant: "destructive", title: "Failed", description: e?.message });
    }
  };

  return (
    <div className="max-w-6xl mx-auto py-10 space-y-8 text-white">
      <header className="space-y-2">
        <h1 className="text-4xl font-black uppercase italic tracking-tighter flex items-center gap-3">
          <Cloud className="w-8 h-8 text-primary" /> Xakteir Cloud WiFi Mesh
        </h1>
        <p className="text-xs text-muted-foreground uppercase tracking-widest">
          Public "Xakteir WiFi" hotspot, Hub Shield relay, contributor list and kick.
        </p>
      </header>

      <Card className="p-6 bg-black/40 border-white/10 space-y-4">
        <h3 className="font-black uppercase text-sm">Register this machine as a node</h3>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <Input value={nodeId} onChange={(e) => setNodeId(e.target.value)} placeholder="node id" className="bg-white/5 border-white/10" />
          <Input value={ssid} onChange={(e) => setSsid(e.target.value)} placeholder="SSID" className="bg-white/5 border-white/10" />
          <Input value={bandwidth} onChange={(e) => setBandwidth(e.target.value)} placeholder="bandwidth Mbps" className="bg-white/5 border-white/10" />
          <Button onClick={register} className="font-black uppercase text-xs">Register / Heartbeat</Button>
        </div>
        <p className="text-[10px] text-muted-foreground">
          Location is requested from the browser (best-effort) and stored only if you allow it. Hub Shield relay status is reported honestly per node.
        </p>
      </Card>

      <div className="flex items-center justify-between">
        <h3 className="font-black uppercase text-sm flex items-center gap-2"><Radio className="w-4 h-4" /> Contributors ({nodes.length})</h3>
        <Button onClick={fetchNodes} variant="outline" size="sm" className="font-black uppercase text-[10px]">
          <RefreshCw className={`w-3 h-3 mr-1 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      <div className="space-y-2">
        {nodes.length === 0 ? (
          <Card className="p-8 bg-black/40 border-white/10 text-center text-muted-foreground text-xs uppercase tracking-widest">
            No nodes registered yet.
          </Card>
        ) : (
          nodes.map((n) => (
            <Card key={n.id} className="p-4 bg-black/40 border-white/10 flex items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-black text-white">{n.ssid}</span>
                  <span className="text-[9px] font-black uppercase tracking-widest text-primary">{n.nodeId}</span>
                  {n.kicked && <span className="text-[9px] font-black uppercase text-rose-500">kicked</span>}
                </div>
                <div className="text-[10px] text-muted-foreground flex items-center gap-3">
                  <span>{n.ownerName}</span>
                  <span>{n.bandwidthMbps} Mbps</span>
                  {n.latitude !== null && n.longitude !== null && (
                    <span className="flex items-center gap-1"><MapPin className="w-3 h-3" /> {n.latitude.toFixed(2)}, {n.longitude.toFixed(2)}</span>
                  )}
                  {n.lastSeen?.seconds && <span>seen {new Date(n.lastSeen.seconds * 1000).toLocaleString()}</span>}
                </div>
              </div>
              <Button onClick={() => kick(n.nodeId)} size="sm" variant="outline" className="font-black uppercase text-[10px] border-rose-500/30 text-rose-400">
                <Trash2 className="w-3 h-3 mr-1" /> Kick
              </Button>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
