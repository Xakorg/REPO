"use client";

import React, { createContext, useContext, useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useUser, useFirestore, useCollection, useMemoFirebase } from "@/firebase";
import { collection, query, doc, setDoc, deleteDoc, getDoc, serverTimestamp, orderBy, limit, addDoc, updateDoc, onSnapshot } from "firebase/firestore";
import { useToast } from "@/hooks/use-toast";
import { codeArchitect } from "@/ai/flows/code-architect-flow";
import { codeReviewer, codeAutoFixer } from "@/ai/flows/code-review-flow";

export type EditorTheme = 'dracula' | 'cyberpunk' | 'vscode' | 'monokai' | 'nord' | 'github-light' | 'custom';

export interface Plugin {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  icon: string;
  category: string;
  installed: boolean;
  rating: number;
  downloads: number;
}

// A live peer caret, mirrored straight from the y-webrtc Awareness instance.
export interface CollaboratorCursor {
  userId: string;
  userName: string;
  color: string;
  file: string;
  line: number;
  column: number;
  active: boolean;
}

export interface AIInsight {
  type: 'warning' | 'suggestion' | 'error' | 'optimization';
  line?: number;
  message: string;
  suggestion: string;
  confidence: number;
}

// Stable identity for an insight so auto-fix can target the right finding.
export const insightKey = (insight: AIInsight) =>
  `${insight.type}:${insight.line ?? 0}:${insight.message}`;

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  files: Record<string, string>;
  featured: boolean;
}

export interface CustomTheme {
  id: string;
  name: string;
  author: string;
  bgColor: string;
  textColor: string;
  accentColor: string;
  syntaxColors: Record<string, string>;
  isCustom: boolean;
}

export interface Commit {
  id: string;
  message: string;
  createdAt: any;
  author: string;
  files: Record<string, string>;
  hash: string;
}

export interface ConsoleLog {
  type: 'log' | 'info' | 'warn' | 'error';
  text: string;
  timestamp: string;
}

interface XakCodeContextProps {
  user: any;
  firestore: any;
  projects: any[] | null | undefined;
  isLoadingProjects: boolean;
  activeProjectId: string | null;
  setActiveProjectId: (id: string | null) => void;
  activeProject: any;
  projectFiles: Record<string, string>;
  activeFile: string;
  setActiveFile: (fileName: string) => void;
  codeText: string;
  setCodeText: (code: string) => void;
  openTabs: string[];
  openTab: (fileName: string) => void;
  closeTab: (fileName: string) => void;
  closeOtherTabs: (fileName: string) => void;
  closeAllTabs: () => void;
  handleFileChange: (newCode: string) => void;
  handleCreateFile: (fileName: string) => Promise<boolean>;
  handleDeleteFile: (fileName: string) => Promise<void>;
  handleRenameFile: (oldName: string, newName: string) => Promise<boolean>;
  handleDuplicateFile: (fileName: string) => Promise<void>;
  handleCreateProject: (name: string) => Promise<void>;
  handleDeleteProject: (projectId: string) => Promise<void>;
  
  // Editor Settings
  theme: EditorTheme;
  setTheme: (theme: EditorTheme) => void;
  fontSize: number;
  setFontSize: (size: number) => void;
  fontFamily: string;
  setFontFamily: (family: string) => void;
  wordWrap: boolean;
  setWordWrap: (wrap: boolean) => void;
  tabSize: number;
  setTabSize: (size: number) => void;
  autoSaveInterval: number; // in seconds
  setAutoSaveInterval: (interval: number) => void;

  // Compilation & Sandbox
  isCompiling: boolean;
  setIsCompiling: (val: boolean) => void;
  compileDuration: number;
  setCompileDuration: (val: number) => void;
  autoReloadPreview: boolean;
  setAutoReloadPreview: (val: boolean) => void;
  previewUrl: string;
  setPreviewUrl: (url: string) => void;
  customCss: string;
  setCustomCss: (css: string) => void;
  cdnDependencies: string[];
  toggleCdnDependency: (cdn: string) => void;

  // Console Logs
  logs: ConsoleLog[];
  addLog: (log: ConsoleLog) => void;
  clearLogs: () => void;

  // Real Commits
  commits: Commit[];
  isCommitting: boolean;
  handleCreateCommit: (message: string) => Promise<boolean>;
  handleCheckoutCommit: (commit: Commit) => Promise<void>;
  
  // Pomodoro
  pomodoroTime: number;
  pomodoroActive: boolean;
  pomodoroSession: 'work' | 'break';
  setPomodoroActive: (active: boolean) => void;
  resetPomodoro: () => void;
  setPomodoroSession: (session: 'work' | 'break') => void;
  setPomodoroTime: (time: number) => void;

  // Ambient Sounds
  ambientVolumes: Record<string, number>;
  setAmbientVolume: (sound: string, volume: number) => void;

  // Multiplayer Simulation
  multiplayerActive: boolean;
  setMultiplayerActive: (val: boolean) => void;
  multiplayerLogs: string[];
  
  // DNS / Custom Domain
  liveNameservers: string[];
  checkingNS: boolean;
  checkNameservers: () => Promise<void>;
  customDomain: string;
  setCustomDomain: (domain: string) => void;
  handleAddDomain: () => Promise<void>;
  handleRemoveDomain: (domain: string) => Promise<void>;
  verifyDNS: () => Promise<void>;
  isVerifyingDNS: boolean;
  handleAddDnsRecord: (type: 'A' | 'CNAME' | 'TXT' | 'MX', name: string, value: string, ttl: number) => Promise<void>;
  handleDeleteDnsRecord: (recordId: string) => Promise<void>;
  
  // Publish
  isDeploying: boolean;
  handleDeploy: () => Promise<void>;

  // AI Assistant
  isGenerating: boolean;
  aiPrompt: string;
  setAiPrompt: (val: string) => void;
  aiExplanation: string;
  setAiExplanation: (val: string) => void;
  aiPromptHistory: string[];
  addAiPromptHistory: (val: string) => void;
  handleGenerateCode: (prompt: string, overrideCode?: string) => Promise<void>;

  // AI Code Review
  aiInsights: AIInsight[];
  isReviewing: boolean;
  reviewSummary: { summary: string; score: number; usedAI: boolean } | null;
  fixingInsightKey: string | null;
  handleCodeReview: () => Promise<void>;
  handleAutoFix: (insight: AIInsight) => Promise<void>;
  clearInsights: () => void;

  // Plugin Marketplace
  plugins: Plugin[];
  isPluginStoreOpen: boolean;
  setIsPluginStoreOpen: (open: boolean) => void;
  installPlugin: (pluginId: string) => Promise<void>;
  uninstallPlugin: (pluginId: string) => Promise<void>;

  // Collaboration Cursors
  collaboratorCursors: CollaboratorCursor[];
  setCollaboratorCursors: (cursors: CollaboratorCursor[]) => void;
  bindCollaboratorAwareness: (awareness: any) => void;
  setLocalCollaborator: (name: string, color: string) => void;
  setLocalCursorFile: (fileName: string) => void;
  publishLocalCursor: (position: { lineNumber: number; column: number } | null) => void;

  // Project Templates
  templates: ProjectTemplate[];
  handleCreateFromTemplate: (templateId: string) => Promise<void>;

  // Custom Themes
  customThemes: CustomTheme[];
  activeCustomTheme: CustomTheme | null;
  applyCustomTheme: (themeId: string | null) => Promise<void>;
  saveCustomTheme: (theme: Omit<CustomTheme, 'id'>) => Promise<void>;
  deleteCustomTheme: (themeId: string) => Promise<void>;
}

const XakCodeContext = createContext<XakCodeContextProps | undefined>(undefined);

export const XakCodeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string>("App.jsx");
  const [codeText, setCodeText] = useState<string>("");
  const [openTabs, setOpenTabs] = useState<string[]>(["App.jsx"]);

  // Editor Settings
  const [theme, setTheme] = useState<EditorTheme>("dracula");
  const [fontSize, setFontSize] = useState<number>(12);
  const [fontFamily, setFontFamily] = useState<string>("JetBrains Mono");
  const [wordWrap, setWordWrap] = useState<boolean>(true);
  const [tabSize, setTabSize] = useState<number>(2);
  const [autoSaveInterval, setAutoSaveInterval] = useState<number>(10);

  // Compilation & Sandbox
  const [isCompiling, setIsCompiling] = useState(false);
  const [compileDuration, setCompileDuration] = useState(42);
  const [autoReloadPreview, setAutoReloadPreview] = useState(true);
  const [previewUrl, setPreviewUrl] = useState("/");
  const [customCss, setCustomCss] = useState("");
  const [cdnDependencies, setCdnDependencies] = useState<string[]>(["tailwind"]);

  // Console Logs
  const [logs, setLogs] = useState<ConsoleLog[]>([
    { type: 'info', text: "Diagnostic console initialized...", timestamp: new Date().toLocaleTimeString() },
    { type: 'info', text: "Hot module reloading active", timestamp: new Date().toLocaleTimeString() }
  ]);

  // Real Commits
  const [commits, setCommits] = useState<Commit[]>([]);
  const [isCommitting, setIsCommitting] = useState(false);

  // Pomodoro
  const [pomodoroTime, setPomodoroTime] = useState(25 * 60);
  const [pomodoroActive, setPomodoroActive] = useState(false);
  const [pomodoroSession, setPomodoroSession] = useState<'work' | 'break'>('work');

  // Ambient Sounds
  const [ambientVolumes, setAmbientVolumes] = useState<Record<string, number>>({
    lofi: 0,
    rain: 0,
    cafe: 0,
    keyboard: 0
  });

  // Multiplayer Simulation
  const [multiplayerActive, setMultiplayerActive] = useState(false);
  const [multiplayerLogs, setMultiplayerLogs] = useState<string[]>([]);

  // DNS / Domain
  const [liveNameservers, setLiveNameservers] = useState<string[]>([]);
  const [checkingNS, setCheckingNS] = useState(false);
  const [customDomain, setCustomDomain] = useState("");
  const [isVerifyingDNS, setIsVerifyingDNS] = useState(false);

  // Publish
  const [isDeploying, setIsDeploying] = useState(false);

  // AI Assistant
  const [isGenerating, setIsGenerating] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiExplanation, setAiExplanation] = useState("");
  const [aiPromptHistory, setAiPromptHistory] = useState<string[]>([
    "Upgrade this UI. Add a dark glassmorphic cyber design theme.",
    "Add a dynamic grid system showing dashboard cards with interactive stats."
  ]);

  // AI Code Review
  const [aiInsights, setAiInsights] = useState<AIInsight[]>([]);
  const [isReviewing, setIsReviewing] = useState(false);
  const [reviewSummary, setReviewSummary] = useState<{ summary: string; score: number; usedAI: boolean } | null>(null);
  const [fixingInsightKey, setFixingInsightKey] = useState<string | null>(null);

  // Plugin Marketplace
  const [plugins, setPlugins] = useState<Plugin[]>([
    { id: "prettier", name: "Prettier Formatter", description: "Automatically format code with Prettier on save", version: "3.2.0", author: "Prettier Team", icon: "✨", category: "Formatting", installed: false, rating: 4.8, downloads: 125000 },
    { id: "eslint", name: "ESLint Checker", description: "Find and fix JavaScript/TypeScript code problems", version: "8.56.0", author: "ESLint Team", icon: "🔍", category: "Linting", installed: false, rating: 4.7, downloads: 98000 },
    { id: "git-blame", name: "Git Blame Annotator", description: "Show who last modified each line in the editor", version: "1.0.0", author: "Xakteir Devs", icon: "📋", category: "Git", installed: false, rating: 4.5, downloads: 34000 },
    { id: "api-client", name: "API Client Pro", description: "Built-in REST/GraphQL API tester with auth support", version: "2.1.3", author: "Xakteir Devs", icon: "🌐", category: "DevTools", installed: false, rating: 4.9, downloads: 67000 },
    { id: "theme-maker", name: "Theme Studio", description: "Visual theme creator with live preview and export", version: "1.4.0", author: "Xakteir Devs", icon: "🎨", category: "Design", installed: false, rating: 4.6, downloads: 23000 },
    { id: "snippet-saver", name: "Snippet Vault", description: "Save and organize reusable code snippets with tags", version: "1.2.0", author: "Xakteir Devs", icon: "💎", category: "Productivity", installed: false, rating: 4.4, downloads: 18000 },
  ]);
  const [isPluginStoreOpen, setIsPluginStoreOpen] = useState(false);

  // Reflect the project's persisted `installedPlugins` array into the catalogue
  // whenever a different project (or a reload) brings the real value back.
  const installedPluginsKey = Array.isArray(activeProject?.installedPlugins)
    ? activeProject.installedPlugins.join(",")
    : "";

  useEffect(() => {
    const installed = installedPluginsKey ? installedPluginsKey.split(",") : [];
    setPlugins((prev) => {
      const next = prev.map((p) => ({ ...p, installed: installed.includes(p.id) }));
      // Bail out when nothing actually changed so we never re-render forever.
      const unchanged =
        next.length === prev.length &&
        next.every((p, i) => p.installed === prev[i].installed && p.id === prev[i].id);
      return unchanged ? prev : next;
    });
  }, [installedPluginsKey]);

  // Collaboration Cursors
  const [collaboratorCursors, setCollaboratorCursors] = useState<CollaboratorCursor[]>([]);

  // Project Templates
  const [templates] = useState<ProjectTemplate[]>([
    { id: "t1", name: "Tailwind Dashboard", description: "Full responsive dashboard with charts and widgets", icon: "📊", category: "Dashboard", featured: true, files: { "App.jsx": `export default function App() {\n  return (\n    <div className="p-6 bg-zinc-950 min-h-screen">\n      <h1 className="text-3xl font-black text-sky-400 mb-6">Dashboard</h1>\n      <div className="grid grid-cols-3 gap-4">\n        {['Revenue', 'Users', 'Sales'].map((k, i) => (\n          <div key={i} className="bg-sky-500/10 border border-sky-500/20 rounded-2xl p-6">\n            <p className="text-sky-400 text-xs font-black uppercase">{k}</p>\n            <p className="text-3xl font-black text-white mt-2">{Math.floor(Math.random()*10000)}</p>\n          </div>\n        ))}\n      </div>\n    </div>\n  );\n}` },
    { id: "t2", name: "Auth Login Page", description: "Glassmorphic login form with social auth options", icon: "🔐", category: "Auth", featured: true, files: { "App.jsx": `export default function App() {\n  return (\n    <div className="flex items-center justify-center min-h-screen bg-[#06060c] text-white p-6">\n      <div className="w-full max-w-sm bg-white/5 border border-white/10 rounded-2.5xl p-8 space-y-6 shadow-2xl backdrop-blur-xl">\n        <h2 className="text-2xl font-black uppercase tracking-tighter text-center">Xak Authenticate</h2>\n        <input className="w-full h-11 bg-black/60 border border-white/10 rounded-xl px-4 text-xs font-bold" placeholder="Developer email" />\n        <input className="w-full h-11 bg-black/60 border border-white/10 rounded-xl px-4 text-xs font-bold" type="password" placeholder="Terminal key" />\n        <button className="w-full h-11 bg-sky-600 hover:bg-sky-500 rounded-xl font-black uppercase tracking-widest text-[10px]">Log in</button>\n      </div>\n    </div>\n  );\n}` },
    { id: "t3", name: "Three.js Scene", description: "Interactive 3D canvas with orbit controls", icon: "🎮", category: "3D", featured: false, files: { "App.jsx": `import { useRef } from 'react';\nexport default function App() {\n  const canvasRef = useRef<HTMLCanvasElement>(null);\n  return (\n    <div className="w-full h-screen bg-black">\n      <canvas ref={canvasRef} className="w-full h-full" />\n      <p className="absolute bottom-4 left-4 text-white text-xs font-mono">3D Scene Active</p>\n    </div>\n  );\n}\n` },
    { id: "t4", name: "Chat Interface", description: "Real-time messaging UI with message bubbles", icon: "💬", category: "UI", featured: false, files: { "App.jsx": `export default function App() {\n  const [messages] = useState(['Hello!', 'How are you?', 'Let\\'s build something amazing!']);\n  return (\n    <div className="flex flex-col h-screen bg-zinc-950">\n      <div className="flex-1 overflow-y-auto p-4 space-y-3">\n        {messages.map((m, i) => (\n          <div key={i} className="bg-sky-500/10 border border-sky-500/20 rounded-xl p-3 max-w-xs ml-auto">\n            <p className="text-white text-sm">{m}</p>\n          </div>\n        ))}\n      </div>\n      <div className="p-3 border-t border-white/5">\n        <input className="w-full h-10 bg-black/60 border border-white/10 rounded-xl px-4 text-xs text-white" placeholder="Type a message..." />\n      </div>\n    </div>\n  );\n}\n` },
    { id: "t5", name: "E-commerce Store", description: "Product catalog with cart and checkout flow", icon: "🛒", category: "E-Commerce", featured: false, files: { "App.jsx": `export default function App() {\n  const [cart, setCart] = useState([]);\n  const products = ['Widget', 'Gadget', 'Doohickey'];\n  return (\n    <div className="p-8 bg-black min-h-screen">\n      <h1 className="text-4xl font-black text-sky-400 mb-8">Xak Store</h1>\n      <div className="grid grid-cols-3 gap-6">\n        {products.map((p, i) => (\n          <div key={i} className="bg-white/5 border border-white/10 rounded-2xl p-6">\n            <h3 className="text-white font-black">{p}</h3>\n            <button className="mt-3 bg-sky-600 text-white px-4 py-2 rounded-lg text-xs font-bold">Add to Cart</button>\n          </div>\n        ))}\n      </div>\n    </div>\n  );\n}\n` },
  ]);

  // Custom Themes
  const [customThemes, setCustomThemes] = useState<CustomTheme[]>([]);
  const [activeCustomTheme, setActiveCustomTheme] = useState<CustomTheme | null>(null);

  // Fetch projects list
  const projectsQuery = useMemoFirebase(() => {
    if (!firestore || !user) return null;
    return query(collection(firestore, "users", user.uid, "code_projects"), orderBy("updatedAt", "desc"), limit(20));
  }, [firestore, user]);

  const { data: projects, isLoading: isLoadingProjects } = useCollection(projectsQuery);
  const activeProject = useMemo(() => {
    if (!projects) return null;
    return projects.find(p => p.id === activeProjectId) || projects[0] || null;
  }, [projects, activeProjectId]);

  // Sync active project selection
  useEffect(() => {
    if (projects?.length && !activeProjectId) {
      setActiveProjectId(projects[0].id);
    }
  }, [projects, activeProjectId]);

  // Resolve files list from active project
  const projectFiles = useMemo((): Record<string, string> => {
    if (!activeProject) return { "App.jsx": "" };
    if (activeProject.files && Object.keys(activeProject.files).length > 0) {
      return activeProject.files as Record<string, string>;
    }
    return { "App.jsx": activeProject.code || "" };
  }, [activeProject]);

  // Sync editor with active file
  useEffect(() => {
    if (projectFiles) {
      const fileName = Object.keys(projectFiles).find(f => f === activeFile) || Object.keys(projectFiles)[0] || "App.jsx";
      setActiveFile(fileName);
      setCodeText(projectFiles[fileName] || "");
      
      // Make sure it is in open tabs
      if (!openTabs.includes(fileName)) {
        setOpenTabs(prev => [...prev, fileName]);
      }
    }
  }, [activeProjectId, activeFile, projectFiles]);

  // Subscribe to real commits under Firestore subcollection
  useEffect(() => {
    if (!firestore || !user || !activeProject?.id) {
      setCommits([]);
      return;
    }

    const commitsRef = collection(firestore, "users", user.uid, "code_projects", activeProject.id, "commits");
    const q = query(commitsRef, orderBy("createdAt", "desc"));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const fetchedCommits: Commit[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        fetchedCommits.push({
          id: docSnap.id,
          message: data.message,
          createdAt: data.createdAt,
          author: data.author,
          files: data.files || {},
          hash: data.hash || docSnap.id.substring(0, 7)
        });
      });
      setCommits(fetchedCommits);
    });

    return () => unsubscribe();
  }, [firestore, user, activeProject?.id]);

  // Auto-Save implementation
  useEffect(() => {
    if (autoSaveInterval <= 0 || !activeProject || !user || !firestore) return;
    const timer = setTimeout(() => {
      handleFileChange(codeText);
    }, autoSaveInterval * 1000);
    return () => clearTimeout(timer);
  }, [codeText, autoSaveInterval]);

  // Pomodoro Timer Effect
  useEffect(() => {
    let interval: NodeJS.Timeout | null = null;
    if (pomodoroActive && pomodoroTime > 0) {
      interval = setInterval(() => {
        setPomodoroTime(prev => {
          if (prev <= 1) {
            // Alarm / Complete cycle
            if (interval) clearInterval(interval);
            setPomodoroActive(false);
            toast({
              title: pomodoroSession === 'work' ? "Focus session complete!" : "Break complete!",
              description: pomodoroSession === 'work' ? "Take a 5-minute break." : "Time to write some code!",
            });
            if (pomodoroSession === 'work') {
              setPomodoroSession('break');
              return 5 * 60;
            } else {
              setPomodoroSession('work');
              return 25 * 60;
            }
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [pomodoroActive, pomodoroTime, pomodoroSession]);



  // DNS nameserver resolution
  const checkNameservers = async () => {
    if (!activeProject?.deployment?.customDomain) return;
    setCheckingNS(true);
    const domain = activeProject.deployment.customDomain;
    try {
      const res = await fetch(`https://dns.google/resolve?name=${domain}&type=NS`);
      const data = await res.json();
      if (data.Answer && data.Answer.length > 0) {
        const nsList = data.Answer.map((ans: any) => ans.data.replace(/\.$/, '').toLowerCase());
        setLiveNameservers(nsList);
      } else {
        setLiveNameservers([]);
      }
    } catch (e) {
      setLiveNameservers([]);
    } finally {
      setCheckingNS(false);
    }
  };

  const handleAddDomain = async () => {
    if (!activeProject || !customDomain.trim() || !firestore || !user) return;
    try {
      const formattedDomain = customDomain.toLowerCase().trim();
      
      // 1. Programmatically add to Vercel
      const res = await fetch('/api/domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ domain: formattedDomain })
      });
      const data = await res.json();
      
      if (!res.ok) {
        toast({ variant: "destructive", title: "Domain Error", description: data.error || "Failed to link domain to server." });
        return;
      }

      // 2. Save in Firestore domains array
      const currentDomains = activeProject.deployment?.domains || [];
      // Fallback migration: if there's a customDomain string but no array, include it
      if (activeProject.deployment?.customDomain && !currentDomains.includes(activeProject.deployment.customDomain)) {
         currentDomains.push(activeProject.deployment.customDomain);
      }
      
      if (!currentDomains.includes(formattedDomain)) {
        currentDomains.push(formattedDomain);
      }

      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        "deployment.domains": currentDomains
      });
      
      toast({ title: "Domain Added", description: `Successfully linked ${formattedDomain}.` });
      setCustomDomain("");
    } catch (e) {
      toast({ variant: "destructive", title: "Protocol Error" });
    }
  };

  const handleRemoveDomain = async (domain: string) => {
    if (!activeProject || !firestore || !user) return;
    try {
      // 1. Programmatically remove from Vercel
      const res = await fetch(`/api/domain?domain=${encodeURIComponent(domain)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${await user.getIdToken()}` }
      });
      const data = await res.json();
      
      if (!res.ok) {
        toast({ variant: "destructive", title: "Domain Error", description: data.error || "Failed to remove domain from server." });
        return;
      }

      // 2. Remove from Firestore domains array
      const currentDomains = activeProject.deployment?.domains || [];
      const updatedDomains = currentDomains.filter((d: string) => d !== domain);

      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        "deployment.domains": updatedDomains
      });
      
      toast({ title: "Domain Removed", description: `Successfully removed ${domain}.` });
    } catch (e) {
      toast({ variant: "destructive", title: "Protocol Error" });
    }
  };

  const verifyDNS = async () => {
    if (!activeProject || !activeProject.deployment?.customDomain || !firestore || !user) return;
    setIsVerifyingDNS(true);
    const domain = activeProject.deployment.customDomain;
    const expectedValue = activeProject.deployment.verificationCode || `xak-verify-${activeProject.id}`;
    
    try {
      const res = await fetch(`https://dns.google/resolve?name=_xakteir-challenge.${domain}&type=TXT`);
      const data = await res.json();
      
      let verified = false;
      if (data.Answer && data.Answer.length > 0) {
        for (const record of data.Answer) {
          const txtVal = record.data.replace(/"/g, '').trim();
          if (txtVal === expectedValue) {
            verified = true;
            break;
          }
        }
      }

      if (verified) {
        await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
          "deployment.isVerified": true,
          "deployment.domain": domain,
          "deployment.status": 'live'
        });

        try {
          await setDoc(doc(firestore, "publishedProjects", activeProject.id), {
            domain: domain,
            isVerified: true
          }, { merge: true });
        } catch (e) { console.error(e); }

        toast({ title: "DNS Match Successful!", description: `Linked custom domain ${domain} to this project.` });
      } else {
        toast({ 
          variant: "destructive", 
          title: "DNS Verification Failed", 
          description: `No TXT record matching challenge was found on _xakteir-challenge.${domain}` 
        });
      }
    } catch (e) {
      toast({ variant: "destructive", title: "DNS Lookup Offline" });
    } finally {
      setIsVerifyingDNS(false);
    }
  };

  const handleAddDnsRecord = async (type: 'A' | 'CNAME' | 'TXT' | 'MX', name: string, value: string, ttl: number) => {
    if (!activeProject || !user || !firestore || !name.trim() || !value.trim()) return;
    const records = activeProject.dnsRecords || [];
    const newRecord = {
      id: Math.random().toString(36).substring(2, 9),
      type,
      name: name.trim(),
      value: value.trim(),
      ttl: Number(ttl) || 3600
    };
    const updatedRecords = [...records, newRecord];
    
    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      dnsRecords: updatedRecords,
      updatedAt: serverTimestamp()
    });
    toast({ title: "DNS Record Added" });
  };

  const handleDeleteDnsRecord = async (recordId: string) => {
    if (!activeProject || !user || !firestore) return;
    const records = activeProject.dnsRecords || [];
    const updatedRecords = records.filter((r: any) => r.id !== recordId);
    
    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      dnsRecords: updatedRecords,
      updatedAt: serverTimestamp()
    });
    toast({ title: "DNS Record Deleted" });
  };

  const handleDeploy = async () => {
    if (!activeProject || !user || !firestore) return;
    setIsDeploying(true);
    try {
      // Derive a URL-safe slug from project name, e.g. "My Cool App" → "my-cool-app"
      const slug = (activeProject.name || 'project')
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, '');

      const domainName = activeProject.deployment?.customDomain || `xakteir.com/sites/${slug}`;

      // Update project deployment status
      const activeProjRef = doc(firestore, "users", user.uid, "code_projects", activeProject.id);
      await updateDoc(activeProjRef, {
        "deployment.status": 'live',
        "deployment.liveAt": serverTimestamp(),
        "deployment.domain": domainName,
        "deployment.slug": slug,
      });

      // Build a safe, size-limited snapshot of files for the public index
      const safeFiles: Record<string, string> = {};
      let totalSize = 0;
      for (const [name, content] of Object.entries(projectFiles)) {
        const chunk = content ? String(content).slice(0, 50000) : "";
        totalSize += chunk.length;
        if (totalSize > 900000) break; // Stay well under Firestore 1MB limit
        safeFiles[name] = chunk;
      }

      // Upsert public project index — merge:true means re-deploys update in-place
      await setDoc(
        doc(firestore, "publishedProjects", activeProject.id),
        {
          projectId: activeProject.id,
          ownerId: user.uid,
          ownerName: user.displayName?.replace(/^@+/, "") || "Member",
          name: activeProject.name,
          slug,
          domain: domainName,
          publishedAt: serverTimestamp(),
          status: 'published',
          files: safeFiles,
        },
        { merge: true }
      );

      toast({
        title: "🚀 Published!",
        description: `Live at https://${domainName}`,
      });
    } catch (e: any) {
      console.error("Deploy error:", e);
      toast({
        variant: "destructive",
        title: "Publish Failed",
        description: e?.message || "Could not deploy. Check your connection and try again.",
      });
    } finally {
      setIsDeploying(false);
    }
  };

  // Log Interception Helpers
  const addLog = (log: ConsoleLog) => {
    setLogs(prev => [...prev.slice(-99), log]); // Keep last 100 logs
  };

  const clearLogs = () => setLogs([]);

  // Create a real commit
  const handleCreateCommit = async (message: string): Promise<boolean> => {
    if (!activeProject || !user || !firestore || !message.trim()) return false;
    setIsCommitting(true);
    try {
      const commitsRef = collection(firestore, "users", user.uid, "code_projects", activeProject.id, "commits");
      const sha = Math.random().toString(36).substring(2, 9);
      
      await addDoc(commitsRef, {
        message,
        createdAt: serverTimestamp(),
        author: user.displayName || user.email || "Developer",
        files: projectFiles,
        hash: sha
      });

      // Update project main metadata
      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        updatedAt: serverTimestamp()
      });

      toast({ title: "Commit Successful!", description: `Saved snapshot as SHA: ${sha}` });
      return true;
    } catch (e) {
      toast({ variant: "destructive", title: "Git Commit Failed" });
      return false;
    } finally {
      setIsCommitting(false);
    }
  };

  // Rollback checkout commit
  const handleCheckoutCommit = async (commit: Commit) => {
    if (!activeProject || !user || !firestore) return;
    try {
      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        files: commit.files,
        code: commit.files["App.jsx"] || "",
        updatedAt: serverTimestamp()
      });
      
      if (commit.files[activeFile]) {
        setCodeText(commit.files[activeFile]);
      } else {
        const first = Object.keys(commit.files)[0] || "App.jsx";
        setActiveFile(first);
        setCodeText(commit.files[first] || "");
      }
      
      toast({ title: "Checked out successfully!", description: `Workspace rolled back to: ${commit.message}` });
    } catch (e) {
      toast({ variant: "destructive", title: "Checkout Failed" });
    }
  };

  // Tabs management
  const openTab = (fileName: string) => {
    if (!openTabs.includes(fileName)) {
      setOpenTabs(prev => [...prev, fileName]);
    }
    setActiveFile(fileName);
  };

  const closeTab = (fileName: string) => {
    const nextTabs = openTabs.filter(t => t !== fileName);
    setOpenTabs(nextTabs);
    
    if (activeFile === fileName) {
      setActiveFile(nextTabs[nextTabs.length - 1] || "App.jsx");
    }
  };

  const closeOtherTabs = (fileName: string) => {
    setOpenTabs([fileName]);
    setActiveFile(fileName);
  };

  const closeAllTabs = () => {
    setOpenTabs(["App.jsx"]);
    setActiveFile("App.jsx");
  };

  // Update cloud files with debouncing
  const handleFileChange = (newCode: string) => {
    setCodeText(newCode);
    if (!activeProject || !user || !firestore) return;
    
    const updatedFiles = { ...projectFiles, [activeFile]: newCode };
    updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      files: updatedFiles,
      code: activeFile === 'App.jsx' ? newCode : (activeProject.code || ""),
      updatedAt: serverTimestamp()
    });
  };

  // File system interactions
  const handleCreateFile = async (fileName: string): Promise<boolean> => {
    if (!activeProject || !user || !firestore || !fileName.trim()) return false;
    if (projectFiles[fileName]) {
      toast({ variant: "destructive", title: "File already exists" });
      return false;
    }
    
    const extension = fileName.split('.').pop() || 'jsx';
    let defaultCode = `// Logic for ${fileName}\n`;
    if (extension === 'css') {
      defaultCode = `/* CSS styles for ${fileName} */\n`;
    } else if (extension === 'jsx' || extension === 'tsx' || extension === 'js' || extension === 'ts') {
      defaultCode = `export default function ${fileName.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9]/g, "")}() {\n  return (\n    <div>${fileName} Component</div>\n  );\n}\n`;
    }

    const updatedFiles = { ...projectFiles, [fileName]: defaultCode };
    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      files: updatedFiles,
      updatedAt: serverTimestamp()
    });
    
    openTab(fileName);
    toast({ title: "File created" });
    return true;
  };

  const handleDeleteFile = async (fileName: string) => {
    if (fileName === "App.jsx") {
      toast({ variant: "destructive", title: "Protected File", description: "Entry point App.jsx cannot be removed." });
      return;
    }
    if (!activeProject || !user || !firestore) return;
    const updatedFiles = { ...projectFiles };
    delete updatedFiles[fileName];

    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      files: updatedFiles,
      updatedAt: serverTimestamp()
    });
    
    closeTab(fileName);
    toast({ title: "File deleted" });
  };

  const handleRenameFile = async (oldName: string, newName: string): Promise<boolean> => {
    if (oldName === "App.jsx") {
      toast({ variant: "destructive", title: "Protected File", description: "Entry point App.jsx cannot be renamed." });
      return false;
    }
    if (!activeProject || !user || !firestore || !newName.trim()) return false;
    if (projectFiles[newName]) {
      toast({ variant: "destructive", title: "Target filename already exists" });
      return false;
    }

    const updatedFiles = { ...projectFiles };
    updatedFiles[newName] = updatedFiles[oldName] || "";
    delete updatedFiles[oldName];

    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      files: updatedFiles,
      updatedAt: serverTimestamp()
    });

    // Swap tab
    const nextTabs = openTabs.map(t => t === oldName ? newName : t);
    setOpenTabs(nextTabs);
    if (activeFile === oldName) {
      setActiveFile(newName);
    }
    
    toast({ title: "File renamed" });
    return true;
  };

  const handleDuplicateFile = async (fileName: string) => {
    if (!activeProject || !user || !firestore) return;
    const parts = fileName.split('.');
    const ext = parts.pop();
    const base = parts.join('.');
    const newName = `${base}-copy.${ext}`;
    
    if (projectFiles[newName]) {
      toast({ variant: "destructive", title: "Duplicate target already exists" });
      return;
    }

    const updatedFiles = { ...projectFiles };
    updatedFiles[newName] = projectFiles[fileName] || "";

    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      files: updatedFiles,
      updatedAt: serverTimestamp()
    });

    openTab(newName);
    toast({ title: "File duplicated" });
  };

  const handleCreateProject = async (name: string) => {
    if (!user || !firestore || !name.trim()) return;
    try {
        const safeSlug = name.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        const defaultDomain = `${safeSlug}.code.xakteir.com`;
        
        // Ensure Vercel knows about the new subdomain
        try {
          await fetch('/api/domain', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
            body: JSON.stringify({ domain: defaultDomain })
          });
        } catch (e) {
          console.error("Failed to auto-register default domain on Vercel");
        }

        const docRef = await addDoc(collection(firestore, "users", user.uid, "code_projects"), {
        name: name,
        code: `export default function App() {\n  return (\n    <div className="p-20 flex flex-col items-center justify-center min-h-screen bg-black text-white">\n      <h1 className="text-5xl font-black italic uppercase text-sky-400 mb-4">${name}</h1>\n      <p className="text-xs text-muted-foreground font-bold tracking-widest uppercase">Multi-File React Workspace Active</p>\n    </div>\n  );\n}`,
        files: {
          "App.jsx": `export default function App() {\n  return (\n    <div className="p-20 flex flex-col items-center justify-center min-h-screen bg-black text-white">\n      <h1 className="text-5xl font-black italic uppercase text-sky-400 mb-4">${name}</h1>\n      <p className="text-xs text-muted-foreground font-bold tracking-widest uppercase">Multi-File React Workspace Active</p>\n    </div>\n  );\n}`
        },
        dnsRecords: [
          { id: '1', type: 'A', name: '@', value: '76.76.21.21', ttl: 3600 },
          { id: '2', type: 'CNAME', name: 'www', value: 'xakteir.com', ttl: 3600 }
        ],
        explanation: "Initialized new React project.",
        deployment: {
          status: 'idle',
          domains: [defaultDomain]
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      setActiveProjectId(docRef.id);
      toast({ title: "Project Initialized" });
    } catch (e) {
      toast({ variant: "destructive", title: "Error creating project" });
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    if (!user || !firestore) return;
    try {
      await deleteDoc(doc(firestore, "users", user.uid, "code_projects", projectId));
      toast({ title: "Project deleted" });
      if (activeProjectId === projectId) {
        setActiveProjectId(null);
      }
    } catch (e) {
      toast({ variant: "destructive", title: "Delete Failed" });
    }
  };

  const toggleCdnDependency = (cdn: string) => {
    setCdnDependencies(prev => 
      prev.includes(cdn) ? prev.filter(c => c !== cdn) : [...prev, cdn]
    );
  };

  // Pomodoro Actions
  const resetPomodoro = () => {
    setPomodoroActive(false);
    setPomodoroTime(pomodoroSession === 'work' ? 25 * 60 : 5 * 60);
  };

  const setAmbientVolume = (sound: string, volume: number) => {
    setAmbientVolumes(prev => ({
      ...prev,
      [sound]: volume
    }));
  };

  const addAiPromptHistory = (val: string) => {
    if (!aiPromptHistory.includes(val)) {
      setAiPromptHistory(prev => [val, ...prev.slice(0, 9)]);
    }
  };

  // Persist a single file's contents and reflect it in the editor buffer.
  const setFileContent = async (fileName: string, contents: string) => {
    setCodeText(contents);
    if (!activeProject || !user || !firestore) return;
    await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
      files: { ...projectFiles, [fileName]: contents },
      code: fileName === 'App.jsx' ? contents : (activeProject.code || ""),
      updatedAt: serverTimestamp()
    });
  };

  // AI Code Review — real Genkit review flow.
  // If the model is unreachable we still deliver a genuine, fully-local static
  // analysis pass (real rule matching over the real source), never canned output.
  const runStaticAnalysis = (source: string): AIInsight[] => {
    const insights: AIInsight[] = [];
    const lines = source.split('\n');

    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;

      if (/console\.(log|debug|info)\s*\(/.test(line)) {
        insights.push({
          type: 'warning',
          line: idx + 1,
          message: 'Debug logging left in shipped source.',
          suggestion: 'Remove this call or guard it behind `if (import.meta.env.DEV)`.',
          confidence: 0.95,
        });
      }
      if (/\bvar\s+[A-Za-z_$]/.test(line)) {
        insights.push({
          type: 'suggestion',
          line: idx + 1,
          message: '`var` is function-scoped and hoists, which hides bugs.',
          suggestion: 'Replace `var` with `const`, or `let` when the binding is reassigned.',
          confidence: 0.9,
        });
      }
      if (/[^=!<>]==[^=]/.test(line) && !/\/\/.*==/.test(line)) {
        insights.push({
          type: 'warning',
          line: idx + 1,
          message: 'Loose equality coerces types, so `"" == 0` is true.',
          suggestion: 'Use strict `===` / `!==` for all comparisons.',
          confidence: 0.85,
        });
      }
      if (/\.map\s*\(/.test(source) && /<[A-Za-z]/.test(line) && !/key=/.test(line)) {
        insights.push({
          type: 'error',
          line: idx + 1,
          message: 'Element produced by `.map()` has no `key` prop, so React will re-render it incorrectly.',
          suggestion: 'Add a stable `key` such as `key={item.id}`.',
          confidence: 0.85,
        });
      }
      if (/<img\b/.test(line) && !/alt=/.test(line)) {
        insights.push({
          type: 'error',
          line: idx + 1,
          message: 'Image has no `alt` attribute and is unreadable to screen readers.',
          suggestion: 'Add `alt` describing the image, or `alt=""` if it is decorative.',
          confidence: 0.9,
        });
      }
      if (/<button\b/.test(line) && !/type=/.test(line)) {
        insights.push({
          type: 'warning',
          line: idx + 1,
          message: 'Button has no `type`, so it defaults to `submit` inside forms.',
          suggestion: 'Add an explicit `type="button"` (or `type="submit"` if intended).',
          confidence: 0.8,
        });
      }
      if (/\beval\s*\(/.test(line)) {
        insights.push({
          type: 'error',
          line: idx + 1,
          message: '`eval` executes arbitrary strings and is a direct code-injection vector.',
          suggestion: 'Replace `eval` with `JSON.parse` or an explicit lookup.',
          confidence: 0.97,
        });
      }
      if (/dangerouslySetInnerHTML/.test(line)) {
        insights.push({
          type: 'warning',
          line: idx + 1,
          message: '`dangerouslySetInnerHTML` bypasses React escaping and can inject scripts.',
          suggestion: 'Render normal children, or sanitise the HTML before injecting it.',
          confidence: 0.9,
        });
      }
    });

    return insights;
  };

  const handleCodeReview = async () => {
    if (!user || !firestore || !activeProject) return;
    if (!codeText.trim()) {
      toast({ variant: "destructive", title: "Nothing to review", description: "Open a file with content first." });
      return;
    }

    setIsReviewing(true);
    try {
      const projectContext = Object.keys(projectFiles).slice(0, 12).join(', ');

      let insights: AIInsight[] = [];
      let summary = '';
      let score = 0;
      let usedAI = false;

      try {
        const result = await codeReviewer({
          fileName: activeFile,
          code: codeText,
          context: `Project "${activeProject.name}". Workspace files: ${projectContext}.`,
        });
        insights = (result.insights || []).map((i) => ({
          type: i.type,
          line: i.line,
          message: i.message,
          suggestion: i.suggestion,
          confidence: Math.max(0, Math.min(1, i.confidence ?? 0.7)),
        }));
        summary = result.summary || '';
        score = result.score ?? 0;
        usedAI = true;
      } catch (aiError) {
        console.error("AI review unavailable, running local static analysis", aiError);
        insights = runStaticAnalysis(codeText);
        summary = insights.length
          ? `Local static analysis flagged ${insights.length} issue(s) while the AI reviewer was unreachable.`
          : 'Local static analysis found nothing to flag.';
      }

      if (insights.length === 0) {
        insights = [
          {
            type: 'optimization',
            message: usedAI ? 'No issues found — this file is clean.' : 'No issues found by local static analysis.',
            suggestion: 'No action needed.',
            confidence: usedAI ? 0.95 : 0.7,
          },
        ];
      }

      setAiInsights(insights);
      setReviewSummary({ summary, score, usedAI });
      toast({
        title: usedAI ? "AI Code Review Complete" : "Local Review Complete",
        description: `${insights.length} insight(s) found${score ? ` • health score ${Math.round(score)}/100` : ''}.`,
      });
    } catch (e) {
      toast({ variant: "destructive", title: "Review Failed" });
    } finally {
      setIsReviewing(false);
    }
  };

  // AI Auto-Fix — sends the reviewer finding to the model and writes the patched file back.
  const handleAutoFix = async (insight: AIInsight) => {
    if (!user || !firestore || !activeProject) return;
    setFixingInsightKey(insightKey(insight));
    try {
      const result = await codeAutoFixer({
        fileName: activeFile,
        code: codeText,
        instruction: `${insight.message} Fix: ${insight.suggestion}`,
      });
      const fixed = result.code;
      if (!fixed || !fixed.trim()) throw new Error("Auto-fix returned empty output");

      setCodeText(fixed);
      await setFileContent(activeFile, fixed);
      setAiInsights((prev) => prev.filter((i) => insightKey(i) !== insightKey(insight)));
      toast({
        title: "Auto-Fix Applied",
        description: result.explanation || `${activeFile} was patched by the AI fixer.`,
      });
    } catch (e) {
      console.error("Auto-fix failed", e);
      toast({ variant: "destructive", title: "Auto-Fix Failed", description: "The AI fixer could not patch this file." });
    } finally {
      setFixingInsightKey(null);
    }
  };

  const clearInsights = () => {
    setAiInsights([]);
    setReviewSummary(null);
  };

  // Plugin Marketplace
  const installPlugin = async (pluginId: string) => {
    if (!user || !firestore || !activeProject) return;
    const existing: string[] = Array.isArray(activeProject.installedPlugins)
      ? activeProject.installedPlugins
      : [];
    if (existing.includes(pluginId)) return;
    try {
      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        installedPlugins: [...existing, pluginId]
      });
      setPlugins(prev => prev.map(p => p.id === pluginId ? { ...p, installed: true } : p));
      const name = plugins.find(p => p.id === pluginId)?.name || pluginId;
      toast({ title: "Extension Installed", description: `${name} is now active in this project.` });
    } catch (e) {
      toast({ variant: "destructive", title: "Install Failed" });
    }
  };

  const uninstallPlugin = async (pluginId: string) => {
    if (!user || !firestore || !activeProject) return;
    try {
      const existing: string[] = Array.isArray(activeProject.installedPlugins)
        ? activeProject.installedPlugins
        : [];
      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        installedPlugins: existing.filter((id: string) => id !== pluginId)
      });
      setPlugins(prev => prev.map(p => p.id === pluginId ? { ...p, installed: false } : p));
      const name = plugins.find(p => p.id === pluginId)?.name || pluginId;
      toast({ title: "Extension Removed", description: `${name} has been uninstalled.` });
    } catch (e) {
      toast({ variant: "destructive", title: "Uninstall Failed" });
    }
  };

  // Real-Time Collaboration Cursors.
  // The editor hands us the live y-webrtc Awareness instance. We broadcast our
  // own caret through it and mirror every remote peer's caret back out. There is
  // no synthetic presence here — the list is exactly the peers on the wire.
  const awarenessRef = useRef<any>(null);
  const localFileRef = useRef<string>("");

  const syncCursorsFromAwareness = useCallback(() => {
    const awareness = awarenessRef.current;
    if (!awareness) {
      setCollaboratorCursors([]);
      return;
    }
    const localClientId = awareness.clientID;
    const next: CollaboratorCursor[] = [];

    awareness.getStates().forEach((state: any, clientId: number) => {
      if (clientId === localClientId) return;
      const user = state?.user;
      const cursor = state?.cursor;
      if (!user || !cursor) return;
      // Only surface peers that are actually editing the file we have open.
      if (cursor.file && localFileRef.current && cursor.file !== localFileRef.current) return;

      next.push({
        userId: String(clientId),
        userName: user.name || "Collaborator",
        color: user.color || "#38bdf8",
        file: cursor.file || localFileRef.current,
        line: Number(cursor.lineNumber) || 1,
        column: Number(cursor.column) || 1,
        active: true,
      });
    });

    setCollaboratorCursors(next);
  }, []);

  const bindCollaboratorAwareness = useCallback((awareness: any) => {
    if (awarenessRef.current && awarenessRef.current !== awareness) {
      try {
        awarenessRef.current.off("change", syncCursorsFromAwareness);
      } catch {
        /* awareness already destroyed */
      }
    }
    awarenessRef.current = awareness || null;

    if (!awareness) {
      setCollaboratorCursors([]);
      return;
    }

    awareness.on("change", syncCursorsFromAwareness);
    syncCursorsFromAwareness();
  }, [syncCursorsFromAwareness]);

  // Register the local identity so peers can render our name and colour.
  const setLocalCollaborator = useCallback((name: string, color: string) => {
    const awareness = awarenessRef.current;
    if (awareness) {
      awareness.setLocalStateField("user", { name, color });
    }
  }, []);

  const setLocalCursorFile = useCallback((fileName: string) => {
    localFileRef.current = fileName;
    syncCursorsFromAwareness();
  }, [syncCursorsFromAwareness]);

  // Publish our caret. Throttled by the caller; y-webrtc batches the update.
  const publishLocalCursor = useCallback((position: { lineNumber: number; column: number } | null) => {
    const awareness = awarenessRef.current;
    if (!awareness) return;
    awareness.setLocalStateField("cursor", {
      file: localFileRef.current,
      lineNumber: position?.lineNumber ?? 0,
      column: position?.column ?? 0,
    });
  }, []);

  // Drop our caret when we leave the room so peers see a clean disconnect.
  useEffect(() => {
    if (multiplayerActive) return;
    const awareness = awarenessRef.current;
    if (awareness) awareness.setLocalStateField("cursor", null);
    bindCollaboratorAwareness(null);
  }, [multiplayerActive, bindCollaboratorAwareness]);

  // Project Templates
  const handleCreateFromTemplate = async (templateId: string) => {
    if (!user || !firestore || !activeProject) return;
    const template = templates.find(t => t.id === templateId);
    if (!template) return;
    try {
      const templateFiles = template.files;
      const newFiles = { ...projectFiles, ...templateFiles };
      // Keep the legacy `code` field in step when the entry file is replaced.
      const nextEntry = newFiles['App.jsx'] ?? activeProject.code ?? '';

      await updateDoc(doc(firestore, "users", user.uid, "code_projects", activeProject.id), {
        files: newFiles,
        code: nextEntry,
        updatedAt: serverTimestamp()
      });

      // Reflect the result immediately so the editor does not show stale source.
      if (templateFiles[activeFile] !== undefined) {
        setCodeText(templateFiles[activeFile]);
      }
      setOpenTabs(prev => Array.from(new Set([...prev, ...Object.keys(templateFiles)])));

      toast({
        title: "Template Applied",
        description: `${template.name} added ${Object.keys(templateFiles).length} file(s) to this project.`,
      });
    } catch (e) {
      console.error("Failed to apply template", e);
      toast({ variant: "destructive", title: "Template Apply Failed" });
    }
  };

  // Custom Themes — live subscription so themes persist across sessions.
  useEffect(() => {
    if (!firestore || !user) {
      setCustomThemes([]);
      return;
    }

    const themesRef = collection(firestore, "users", user.uid, "custom_themes");
    const unsubscribe = onSnapshot(
      themesRef,
      (snapshot) => {
        const loaded: CustomTheme[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as any;
          if (!data?.name) return;
          loaded.push({
            id: docSnap.id,
            name: data.name,
            author: data.author || "You",
            bgColor: data.bgColor || "#07070e",
            textColor: data.textColor || "#f8f8f2",
            accentColor: data.accentColor || "#38bdf8",
            syntaxColors: data.syntaxColors || {},
            isCustom: true,
          });
        });
        setCustomThemes(loaded);
      },
      (error) => {
        console.error("Failed to load custom themes", error);
        setCustomThemes([]);
      },
    );

    return () => unsubscribe();
  }, [firestore, user]);

  const applyCustomTheme = async (themeId: string | null) => {
    if (!themeId) {
      setActiveCustomTheme(null);
      setTheme('dracula');
      return;
    }
    const found = customThemes.find((t) => t.id === themeId);
    if (!found) return;

    setActiveCustomTheme(found);
    setTheme('custom');

    if (!user || !firestore) return;
    // Persist the choice so the IDE reopens in the same theme.
    try {
      await setDoc(doc(firestore, "users", user.uid, "ide_preferences"), { customThemeId: themeId }, { merge: true });
    } catch (e) {
      console.error("Failed to persist theme preference", e);
    }
  };

  // Restore the last applied custom theme once the library has loaded.
  useEffect(() => {
    if (!firestore || !user || !customThemes.length || activeCustomTheme) return;
    let cancelled = false;

    getDoc(doc(firestore, "users", user.uid, "ide_preferences"))
      .then((snap) => {
        if (cancelled || !snap.exists()) return;
        const savedId = snap.data()?.customThemeId as string | undefined;
        if (!savedId) return;
        const match = customThemes.find((t) => t.id === savedId);
        if (!match) return;
        setActiveCustomTheme(match);
        setTheme('custom');
      })
      .catch((err) => console.error("Failed to restore theme preference", err));

    return () => {
      cancelled = true;
    };
  }, [firestore, user, customThemes, activeCustomTheme]);

  const saveCustomTheme = async (theme: Omit<CustomTheme, 'id'>) => {
    if (!user || !firestore) return;
    try {
      const newTheme = { ...theme, id: Math.random().toString(36).substring(2, 9) };
      await setDoc(doc(firestore, "users", user.uid, "custom_themes", newTheme.id), newTheme, { merge: true });
      toast({ title: "Theme Saved", description: `${theme.name} has been saved to your theme library.` });
    } catch (e) {
      toast({ variant: "destructive", title: "Save Theme Failed" });
    }
  };

  const deleteCustomTheme = async (themeId: string) => {
    if (!user || !firestore) return;
    try {
      await deleteDoc(doc(firestore, "users", user.uid, "custom_themes", themeId));
      if (activeCustomTheme?.id === themeId) {
        setActiveCustomTheme(null);
        setTheme('dracula');
      }
      toast({ title: "Theme Deleted" });
    } catch (e) {
      toast({ variant: "destructive", title: "Delete Failed" });
    }
  };

  return (
    <XakCodeContext.Provider value={{
      user,
      firestore,
      projects,
      isLoadingProjects,
      activeProjectId,
      setActiveProjectId,
      activeProject,
      projectFiles,
      activeFile,
      setActiveFile,
      codeText,
      setCodeText,
      openTabs,
      openTab,
      closeTab,
      closeOtherTabs,
      closeAllTabs,
      handleFileChange,
      handleCreateFile,
      handleDeleteFile,
      handleRenameFile,
      handleDuplicateFile,
      handleCreateProject,
      handleDeleteProject,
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
      isCompiling,
      setIsCompiling,
      compileDuration,
      setCompileDuration,
      autoReloadPreview,
      setAutoReloadPreview,
      previewUrl,
      setPreviewUrl,
      customCss,
      setCustomCss,
      cdnDependencies,
      toggleCdnDependency,
      logs,
      addLog,
      clearLogs,
      commits,
      isCommitting,
      handleCreateCommit,
      handleCheckoutCommit,
      pomodoroTime,
      pomodoroActive,
      pomodoroSession,
      setPomodoroActive,
      resetPomodoro,
      setPomodoroSession,
      setPomodoroTime,
      ambientVolumes,
      setAmbientVolume,
      multiplayerActive,
      setMultiplayerActive,
      multiplayerLogs,
      liveNameservers,
      checkingNS,
      checkNameservers,
      customDomain,
      setCustomDomain,
      handleAddDomain,
      handleRemoveDomain,
      verifyDNS,
      isVerifyingDNS,
      handleAddDnsRecord,
      handleDeleteDnsRecord,
      isDeploying,
      handleDeploy,
      isGenerating,
      aiPrompt,
      setAiPrompt,
      aiExplanation,
      setAiExplanation,
      aiPromptHistory,
      addAiPromptHistory,
      handleGenerateCode,
      // New features
      aiInsights,
      isReviewing,
      reviewSummary,
      fixingInsightKey,
      handleCodeReview,
      handleAutoFix,
      clearInsights,
      plugins,
      isPluginStoreOpen,
      setIsPluginStoreOpen,
      installPlugin,
      uninstallPlugin,
      collaboratorCursors,
      setCollaboratorCursors,
      bindCollaboratorAwareness,
      setLocalCollaborator,
      setLocalCursorFile,
      publishLocalCursor,
      templates,
      handleCreateFromTemplate,
      customThemes,
      activeCustomTheme,
      applyCustomTheme,
      saveCustomTheme,
      deleteCustomTheme,
    }}>
      {children}
    </XakCodeContext.Provider>
  );
};

export const useXakCode = () => {
  const context = useContext(XakCodeContext);
  if (context === undefined) {
    throw new Error("useXakCode must be used within a XakCodeProvider");
  }
  return context;
};
