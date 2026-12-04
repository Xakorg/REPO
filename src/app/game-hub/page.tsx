"use client";

import { useState } from "react";
import { Gamepad2, ExternalLink, Users, Trophy, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";

type Game = {
  id: string;
  title: string;
  platform: "Steam" | "Epic" | "Roblox" | "Arcade";
  launchUri: string;
  appId?: string;
  coachPath?: string;
};

const GAMES: Game[] = [
  { id: "steam-cs2", title: "Counter-Strike 2", platform: "Steam", launchUri: "steam://rungameid/730", appId: "730", coachPath: "/chat" },
  { id: "steam-dota2", title: "Dota 2", platform: "Steam", launchUri: "steam://rungameid/570", appId: "570" },
  { id: "steam-gta5", title: "Grand Theft Auto V", platform: "Steam", launchUri: "steam://rungameid/271590", appId: "271590" },
  { id: "epic-fortnite", title: "Fortnite", platform: "Epic", launchUri: "com.epicgames.launcher://apps/Fortnite?action=launch&silent=true", coachPath: "/chat" },
  { id: "epic-rocketleague", title: "Rocket League", platform: "Epic", launchUri: "com.epicgames.launcher://apps/Sugar?action=launch&silent=true" },
  { id: "roblox-adoptme", title: "Adopt Me!", platform: "Roblox", launchUri: "roblox://placeId=920587237" },
  { id: "roblox-bloxfruits", title: "Blox Fruits", platform: "Roblox", launchUri: "roblox://placeId=2753915549" },
  { id: "arcade-snake", title: "Voltra Snake", platform: "Arcade", launchUri: "/games/snake" },
  { id: "arcade-pong", title: "Voltra Pong", platform: "Arcade", launchUri: "/games/pong" },
];

export default function GameHubPage() {
  const { toast } = useToast();
  const [friends] = useState([
    { id: "1", name: "Ridwaan", status: "online", game: "Fortnite" },
    { id: "2", name: "XakAI", status: "online", game: "Counter-Strike 2" },
  ]);

  const launch = (g: Game) => {
    if (g.launchUri.startsWith("http") || g.launchUri.startsWith("/")) {
      window.location.href = g.launchUri;
      return;
    }
    // Real OS protocol launch - the browser hands the URI to the registered
    // client (Steam/Epic/Roblox). If the client is not installed, the OS
    // reports that honestly.
    window.location.href = g.launchUri;
    toast({ title: "Launching", description: `${g.title} via ${g.platform} client.` });
  };

  return (
    <div className="max-w-6xl mx-auto py-10 space-y-8 text-white">
      <header className="space-y-2">
        <h1 className="text-4xl font-black uppercase italic tracking-tighter flex items-center gap-3">
          <Gamepad2 className="w-8 h-8 text-primary" /> Unified Game Hub
        </h1>
        <p className="text-xs text-muted-foreground uppercase tracking-widest">
          Epic + Steam + Roblox + Arcade. Silent clients launch via their real OS protocols.
        </p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Card className="p-6 bg-black/40 border-white/10">
          <h3 className="font-black uppercase text-sm mb-2 flex items-center gap-2"><Users className="w-4 h-4" /> Friends</h3>
          <ul className="space-y-2">
            {friends.map((f) => (
              <li key={f.id} className="flex items-center justify-between text-xs">
                <span className="font-bold">{f.name}</span>
                <span className="text-green-400 uppercase">{f.status} · {f.game}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-6 bg-black/40 border-white/10">
          <h3 className="font-black uppercase text-sm mb-2 flex items-center gap-2"><Trophy className="w-4 h-4" /> Game Mode</h3>
          <p className="text-xs text-muted-foreground">Toggle Game Mode in Control Centre to suppress notifications and boost CPU.</p>
        </Card>
        <Card className="p-6 bg-black/40 border-white/10">
          <h3 className="font-black uppercase text-sm mb-2 flex items-center gap-2"><Zap className="w-4 h-4" /> VoltraClip Coach</h3>
          <p className="text-xs text-muted-foreground">Open the chat to ask Xak AI for coaching on any game above.</p>
        </Card>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {GAMES.map((g) => (
          <Card key={g.id} className="p-5 bg-black/40 border-white/10 hover:border-primary/40 transition-all">
            <div className="flex items-center justify-between mb-3">
              <span className="font-black text-white">{g.title}</span>
              <span className="text-[9px] font-black uppercase tracking-widest text-primary">{g.platform}</span>
            </div>
            <div className="flex gap-2">
              <Button onClick={() => launch(g)} size="sm" className="flex-1 font-black uppercase text-[10px]">
                <ExternalLink className="w-3 h-3 mr-1" /> Launch
              </Button>
              {g.coachPath && (
                <Button onClick={() => (window.location.href = g.coachPath!)} size="sm" variant="outline" className="font-black uppercase text-[10px]">
                  Coach
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
