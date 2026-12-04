"use client";

import { useState, useEffect } from "react";
import { Smartphone, Wifi, AlertTriangle, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export default function TetherPage() {
  const [info, setInfo] = useState<any>(null);
  const [supported, setSupported] = useState(true);

  useEffect(() => {
    const nav: any = navigator;
    const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
    if (!conn) {
      setSupported(false);
      return;
    }
    const update = () => setInfo({
      type: conn.type || 'unknown',
      effectiveType: conn.effectiveType || 'unknown',
      downlink: conn.downlink,
      rtt: conn.rtt,
      saveData: conn.saveData,
    });
    update();
    conn.addEventListener('change', update);
    return () => conn.removeEventListener('change', update);
  }, []);

  return (
    <div className="max-w-4xl mx-auto py-10 space-y-8 text-white">
      <header className="space-y-2">
        <h1 className="text-4xl font-black uppercase italic tracking-tighter flex items-center gap-3">
          <Smartphone className="w-8 h-8 text-primary" /> Instant Tethering
        </h1>
        <p className="text-xs text-muted-foreground uppercase tracking-widest">
          Auto phone-hotspot. The browser can detect your link type honestly; controlling a phone hotspot requires the OS-level tethering API.
        </p>
      </header>

      <Card className="p-6 bg-black/40 border-white/10 space-y-4">
        <h3 className="font-black uppercase text-sm flex items-center gap-2"><Wifi className="w-4 h-4" /> Current connection</h3>
        {!supported ? (
          <div className="flex items-center gap-2 text-amber-400 text-sm">
            <AlertTriangle className="w-4 h-4" />
            Network Information API is not available in this browser - connection type cannot be read here.
          </div>
        ) : (
          <div className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">type</span><span className="font-mono">{info?.type}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">effectiveType</span><span className="font-mono">{info?.effectiveType}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">downlink</span><span className="font-mono">{info?.downlink} Mbps</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">rtt</span><span className="font-mono">{info?.rtt} ms</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">saveData</span><span className="font-mono">{String(info?.saveData)}</span></div>
          </div>
        )}
      </Card>

      <Card className="p-6 bg-black/40 border-white/10 space-y-3">
        <h3 className="font-black uppercase text-sm">Honest status</h3>
        <p className="text-xs text-muted-foreground leading-relaxed">
          Instant Tethering (automatically turning on a phone hotspot when the laptop loses Wi-Fi) is an OS-level feature that needs the
          platform tethering API (Android/iOS hotspot control, or Windows Mobile Hotspot). This web build cannot toggle a phone hotspot,
          so the button below only re-checks the link type above. On VoltraOS Desktop the real implementation lives in the shell's
          network service and is surfaced through Control Centre.
        </p>
        <Button onClick={() => window.location.reload()} className="font-black uppercase text-xs">Re-check connection</Button>
      </Card>
    </div>
  );
}
