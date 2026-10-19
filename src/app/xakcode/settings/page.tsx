"use client";

import React, { useState } from "react";
import { useXakCode, type EditorTheme } from "../context";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  Settings,
  Palette,
  Volume2,
  Save,
  Check,
  Trash2,
} from "lucide-react";

const BUILT_IN_THEMES: { id: EditorTheme; label: string; bg: string }[] = [
  { id: "dracula", label: "Dracula", bg: "#07070e" },
  { id: "cyberpunk", label: "Cyberpunk", bg: "#0c051a" },
  { id: "vscode", label: "VS Code", bg: "#1e1e1e" },
  { id: "monokai", label: "Monokai", bg: "#272822" },
  { id: "nord", label: "Nord", bg: "#2e3440" },
  { id: "github-light", label: "GitHub", bg: "#f6f8fa" },
];

export default function SettingsPage() {
  const {
    theme,
    setTheme,
    fontSize,
    setFontSize,
    fontFamily,
    setFontFamily,
    wordWrap,
    setWordWrap,
    tabSize,
    setTabSize,
    autoSaveInterval,
    setAutoSaveInterval,
    customThemes,
    activeCustomTheme,
    applyCustomTheme,
    saveCustomTheme,
    deleteCustomTheme,
    ambientVolumes,
    setAmbientVolume,
  } = useXakCode();

  const [customThemeName, setCustomThemeName] = useState("");
  const [customBg, setCustomBg] = useState("#07070e");
  const [customText, setCustomText] = useState("#f8f8f2");
  const [customAccent, setCustomAccent] = useState("#38bdf8");

  const handleSaveTheme = async () => {
    if (!customThemeName.trim()) return;
    // saveCustomTheme persists to Firestore and surfaces its own toast.
    await saveCustomTheme({
      name: customThemeName.trim(),
      author: "You",
      bgColor: customBg,
      textColor: customText,
      accentColor: customAccent,
      syntaxColors: {},
      isCustom: true,
    });
    setCustomThemeName("");
  };

  return (
    <div className="flex-1 overflow-y-auto bg-zinc-950/20 p-6 text-left">
      <div className="max-w-4xl mx-auto space-y-6 pb-20">
        
        {/* Title */}
        <div className="space-y-1">
          <h2 className="text-xl font-black uppercase italic tracking-tighter text-white flex items-center gap-3">
            <Settings className="w-7 h-7 text-sky-400" /> IDE Settings
          </h2>
          <p className="text-[10px] text-muted-foreground italic leading-relaxed">
            Customize your XakCode IDE experience with themes, fonts, and preferences.
          </p>
        </div>

        {/* Editor Settings */}
        <Card className="bg-zinc-900/40 border-white/5 p-6 rounded-2xl space-y-6">
          <div className="flex items-center gap-2 text-sky-400 font-bold uppercase text-xs tracking-widest">
            <Palette className="w-4 h-4" /> Editor Appearance
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Theme */}
            <div className="space-y-2">
              <label className="text-[8px] font-black uppercase tracking-widest text-white/40">Built-in Theme</label>
              <div className="grid grid-cols-3 gap-2">
                {BUILT_IN_THEMES.map((t) => (
                  <button
                    key={t.id}
                    onClick={async () => {
                      if (activeCustomTheme) await applyCustomTheme(null);
                      setTheme(t.id);
                    }}
                    className={cn(
                      "h-9 rounded-lg text-[8px] font-black uppercase border transition-all flex items-center gap-1.5 px-2",
                      theme === t.id && !activeCustomTheme
                        ? "border-sky-500/50 text-white"
                        : "bg-white/5 border-white/10 text-white/40 hover:text-white"
                    )}
                    style={theme === t.id && !activeCustomTheme ? { backgroundColor: t.bg } : undefined}
                  >
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0 border border-white/20" style={{ backgroundColor: t.bg }} />
                    <span className="truncate">{t.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Font Size */}
            <div className="space-y-2">
              <label className="text-[8px] font-black uppercase tracking-widest text-white/40">Font Size</label>
              <div className="flex items-center gap-3">
                <Input
                  type="range"
                  min="8"
                  max="24"
                  value={fontSize}
                  onChange={(e) => setFontSize(Number(e.target.value))}
                  className="flex-1"
                />
                <span className="text-xs font-mono text-white">{fontSize}px</span>
              </div>
            </div>

            {/* Font Family */}
            <div className="space-y-2">
              <label className="text-[8px] font-black uppercase tracking-widest text-white/40">Font Family</label>
              <select
                value={fontFamily}
                onChange={(e) => setFontFamily(e.target.value)}
                className="bg-black border border-white/10 rounded-lg text-xs text-white p-2 font-bold outline-none"
              >
                <option>JetBrains Mono</option>
                <option>Fira Code</option>
                <option>Monaco</option>
                <option>Source Code Pro</option>
                <option>Inter</option>
              </select>
            </div>

            {/* Tab Size */}
            <div className="space-y-2">
              <label className="text-[8px] font-black uppercase tracking-widest text-white/40">Tab Size</label>
              <div className="flex items-center gap-3">
                <Input
                  type="range"
                  min="1"
                  max="8"
                  value={tabSize}
                  onChange={(e) => setTabSize(Number(e.target.value))}
                  className="flex-1"
                />
                <span className="text-xs font-mono text-white">{tabSize} spaces</span>
              </div>
            </div>

            {/* Word Wrap */}
            <div className="space-y-2">
              <label className="text-[8px] font-black uppercase tracking-widest text-white/40">Word Wrap</label>
              <button
                onClick={() => setWordWrap(!wordWrap)}
                className={cn(
                  "h-8 rounded-lg text-[8px] font-black uppercase border transition-all",
                  wordWrap ? "bg-sky-500/20 border-sky-500/30 text-sky-400" : "bg-white/5 border-white/10 text-white/40"
                )}
              >
                {wordWrap ? "ON" : "OFF"}
              </button>
            </div>

            {/* Auto Save */}
            <div className="space-y-2">
              <label className="text-[8px] font-black uppercase tracking-widest text-white/40">Auto Save Interval</label>
              <div className="flex items-center gap-3">
                <Input
                  type="range"
                  min="0"
                  max="60"
                  value={autoSaveInterval}
                  onChange={(e) => setAutoSaveInterval(Number(e.target.value))}
                  className="flex-1"
                />
                <span className="text-xs font-mono text-white">{autoSaveInterval}s</span>
              </div>
            </div>
          </div>
        </Card>

        {/* Custom Themes */}
        <Card className="bg-zinc-900/40 border-white/5 p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-2 text-sky-400 font-bold uppercase text-xs tracking-widest">
            <Palette className="w-4 h-4" /> Custom Themes
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Live preview of the theme being authored */}
            <div
              className="rounded-xl border border-white/10 p-4 space-y-2 font-mono overflow-hidden"
              style={{ backgroundColor: customBg, color: customText }}
            >
              <span className="text-[8px] font-black uppercase tracking-widest opacity-60">Live Preview</span>
              <p className="text-[11px] font-bold">
                <span style={{ color: customAccent }}>const</span> <span style={{ color: customText }}>xak</span>{" "}
                <span style={{ color: customText, opacity: 0.6 }}>=</span>{" "}
                <span style={{ color: customAccent }}>await</span>{" "}
                <span style={{ color: customText }}>build(){"{"}</span>
              </p>
              <p className="text-[11px] font-bold" style={{ paddingLeft: "1.5rem" }}>
                <span style={{ color: customAccent }}>return</span>{" "}
                <span style={{ color: customText, opacity: 0.75 }}>ready;</span>
              </p>
              <p className="text-[11px] font-bold" style={{ color: customText }}>
                {"}"}
              </p>
            </div>

            {/* Create New */}
            <div className="bg-black/30 border border-white/5 rounded-xl p-4 space-y-3">
              <span className="text-[8px] font-black uppercase text-white/40 block">Create Custom Theme</span>
              <Input
                value={customThemeName}
                onChange={(e) => setCustomThemeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && customThemeName.trim()) handleSaveTheme();
                }}
                placeholder="My Theme"
                className="bg-zinc-950 border-white/10 h-8 text-xs text-white"
              />
              <div className="space-y-1.5">
                {[
                  { label: "Background", value: customBg, set: setCustomBg },
                  { label: "Text", value: customText, set: setCustomText },
                  { label: "Accent", value: customAccent, set: setCustomAccent },
                ].map((swatch) => (
                  <div key={swatch.label} className="flex items-center gap-2">
                    <span className="text-[8px] font-black uppercase text-white/40 w-20 shrink-0">{swatch.label}</span>
                    <input
                      type="color"
                      value={swatch.value}
                      onChange={(e) => swatch.set(e.target.value)}
                      className="h-7 w-10 cursor-pointer rounded border border-white/10 bg-transparent"
                    />
                    <span className="text-[9px] font-mono text-white/40">{swatch.value}</span>
                  </div>
                ))}
              </div>
              <Button
                onClick={handleSaveTheme}
                disabled={!customThemeName.trim()}
                className="w-full bg-sky-600 hover:bg-sky-500 rounded-lg text-[9px] font-black uppercase h-8 text-white"
              >
                <Save className="w-3 h-3 mr-1.5" /> Save Theme
              </Button>
            </div>

            {/* Saved Themes */}
            {customThemes.length === 0 ? (
              <div className="md:col-span-2 bg-black/20 border border-dashed border-white/10 rounded-xl p-8 text-center">
                <Palette className="w-6 h-6 text-white/15 mx-auto mb-2" />
                <p className="text-[10px] text-white/30">No saved themes yet. Build one and it syncs to your account.</p>
              </div>
            ) : (
              customThemes.map((ct) => {
                const isActive = activeCustomTheme?.id === ct.id;
                return (
                  <button
                    key={ct.id}
                    onClick={() => applyCustomTheme(isActive ? null : ct.id)}
                    className={cn(
                      "rounded-xl p-3 text-left transition-all border",
                      isActive ? "border-sky-500/50 bg-sky-500/5" : "bg-black/30 border-white/5 hover:border-white/15"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-black text-white truncate">{ct.name}</p>
                        <p className="text-[8px] text-white/30">by {ct.author}</p>
                      </div>
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteCustomTheme(ct.id);
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.stopPropagation();
                            deleteCustomTheme(ct.id);
                          }
                        }}
                        className="p-1 text-rose-400 hover:text-rose-300 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-2">
                      {[ct.bgColor, ct.textColor, ct.accentColor].map((c, i) => (
                        <span
                          key={i}
                          className="w-4 h-4 rounded border border-white/15"
                          style={{ backgroundColor: c }}
                        />
                      ))}
                      {isActive && (
                        <span className="ml-auto text-[7px] font-black uppercase tracking-widest text-sky-400 flex items-center gap-1">
                          <Check className="w-2.5 h-2.5" /> Active
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        {/* Ambient Sounds */}
        <Card className="bg-zinc-900/40 border-white/5 p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-2 text-sky-400 font-bold uppercase text-xs tracking-widest">
            <Volume2 className="w-4 h-4" /> Ambient Sounds
          </div>
          <div className="space-y-3">
            {[
              { key: "lofi", label: "Lofi Beats" },
              { key: "rain", label: "Heavy Rain" },
              { key: "cafe", label: "Cozy Cafe" },
              { key: "keyboard", label: "Key Clicks" },
            ].map(({ key, label }) => (
              <div key={key} className="flex items-center gap-3">
                <span className="text-[9px] font-black uppercase text-white/40 w-24">{label}</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={ambientVolumes[key as keyof typeof ambientVolumes]}
                  onChange={(e) => setAmbientVolume(key, Number(e.target.value))}
                  className="flex-1"
                />
                <span className="text-[9px] font-mono text-white/50 w-8 text-right">
                  {ambientVolumes[key as keyof typeof ambientVolumes]}%
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
