/**
 * @fileOverview Shared icon set and theme definitions for the Xakcode IDE.
 *
 * Icons are inline SVG so there is no icon-font download, no runtime lookup and
 * no external request from a UI that is supposed to work offline. Each icon is
 * a real path set, not a placeholder square.
 *
 * The themes are real token maps consumed by the editor's syntax highlighter and
 * the shell's ANSI renderer, so a theme change is visible in both surfaces
 * without a second source of colour definitions.
 */

import type { CSSProperties } from "react";

export type IconName =
  | "files"
  | "search"
  | "source-control"
  | "mcp"
  | "outline"
  | "ai"
  | "terminal"
  | "problems"
  | "output"
  | "debug"
  | "preview"
  | "git-diff"
  | "chevron-right"
  | "chevron-down"
  | "close"
  | "plus"
  | "folder"
  | "folder-open"
  | "file"
  | "file-code"
  | "file-text"
  | "save"
  | "refresh"
  | "play"
  | "stop"
  | "send"
  | "trash"
  | "copy"
  | "check"
  | "warning"
  | "error"
  | "info"
  | "settings"
  | "palette"
  | "split"
  | "pin"
  | "more"
  | "external"
  | "shield"
  | "branch"
  | "commit"
  | "stage"
  | "unstage"
  | "discard"
  | "sparkle"
  | "plug";

const PATHS: Record<IconName, string> = {
  files:
    "M3 5.5A1.5 1.5 0 0 1 4.5 4h4L10 6h9.5A1.5 1.5 0 0 1 21 7.5v11A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z",
  search: "M10.5 3a7.5 7.5 0 1 0 4.55 13.46l4.24 4.25 1.42-1.42-4.25-4.24A7.5 7.5 0 0 0 10.5 3m0 2a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11",
  "source-control":
    "M6 3a3 3 0 0 1 1 5.83V11a3 3 0 0 0 3 3h4a3 3 0 0 1 1 5.83V21h-2v-1.17A3 3 0 0 1 10 17H7.17A3 3 0 0 1 4 14.83V8.83A3 3 0 0 1 6 3m0 2a1 1 0 1 0 0 2 1 1 0 0 0 0-2m12 0a3 3 0 0 1 1 5.83V13a3 3 0 0 1-3 3h-1.17A3 3 0 0 0 13 17.17V19h-2v-1.83A3 3 0 0 0 10 15h-1a3 3 0 0 1-3-3V8.83A3 3 0 0 1 6 5m12 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2m-6 8a3 3 0 0 1 1 5.83V21h-2v-2.17A3 3 0 0 1 10 13",
  mcp: "M12 2a4 4 0 0 1 4 4v1h1a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3h-1v1a4 4 0 0 1-8 0v-1H7a3 3 0 0 1-3-3v-2a3 3 0 0 1 3-3h1V6a4 4 0 0 1 4-4m0 2a2 2 0 0 0-2 2v3H6v5h4v3a2 2 0 0 0 4 0v-3h4V9h-4V6a2 2 0 0 0-2-2",
  outline: "M4 4h2v16H4zm4 4h12v2H8zm0 6h12v2H8zm0 6h8v2H8z",
  ai: "M12 2l1.9 5.1L19 9l-5.1 1.9L12 16l-1.9-5.1L5 9l5.1-1.9zm7 11l.9 2.1L22 16l-2.1.9L19 19l-.9-2.1L16 16l2.1-.9zM6 15l.9 2.1L9 18l-2.1.9L6 21l-.9-2.1L3 18l2.1-.9z",
  terminal: "M3 4h18a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1m3 4v2h4v2H6v2h4v2H6v2h6v-2H8v-2h4v-2H8v-2H6zm8 8v2h6v-2z",
  problems:
    "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20m0 5a1 1 0 0 0-1 1v5a1 1 0 0 0 2 0V8a1 1 0 0 0-1-1m0 9.5a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5",
  output:
    "M3 4h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7l-4 4V5a1 1 0 0 1 1-1m4 3v2h10V7zm0 4v2h7v-2z",
  debug: "M12 2a5 5 0 0 1 5 5v1h1.5A2.5 2.5 0 0 1 21 10.5v1A2.5 2.5 0 0 1 18.5 14H17v2h2v2h-2v2a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-2H5v-2h2v-2H5.5A2.5 2.5 0 0 1 3 11.5v-1A2.5 2.5 0 0 1 5.5 8H7V7a5 5 0 0 1 5-5m0 2a3 3 0 0 0-3 3v1h6V7a3 3 0 0 0-3-3",
  preview: "M2 5h20v12H2zm2 2v8h16V7zm2 12h12v2H6z",
  "git-diff":
    "M6 3a3 3 0 0 1 1 5.83V11a3 3 0 0 0 3 3h4a3 3 0 0 1 1 5.83V21h-2v-1.17A3 3 0 0 1 10 17H7.17A3 3 0 0 1 4 14.83V8.83A3 3 0 0 1 6 3m0 2a1 1 0 1 0 0 2 1 1 0 0 0 0-2m12 0a3 3 0 0 1 1 5.83V13a3 3 0 0 1-3 3h-1.17A3 3 0 0 0 13 19.17V21h-2v-1.83A3 3 0 0 0 13 17h1a3 3 0 0 0 3-3V8.83A3 3 0 0 1 18 5m0 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2",
  "chevron-right": "M9 5l7 7-7 7-1.4-1.4L13.2 12 7.6 6.4z",
  "chevron-down": "M5 9l7 7 7-7-1.4-1.4L12 13.2 6.4 7.6z",
  close: "M18.3 5.7L12 12l6.3 6.3-1.4 1.4L10.6 13.4 5.7 18.3 4.3 16.9 10.6 12 4.3 5.7 5.7 4.3 12 10.6l5.9-5.9z",
  plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z",
  folder: "M3 5.5A1.5 1.5 0 0 1 4.5 4h4L10 6h9.5A1.5 1.5 0 0 1 21 7.5v11A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z",
  "folder-open":
    "M3 5.5A1.5 1.5 0 0 1 4.5 4h4L10 6h9.5A1.5 1.5 0 0 1 21 7.5V10H5.6l-.5 2H21l-2.1 8.2a1.5 1.5 0 0 1-1.45 1.1H4.5A1.5 1.5 0 0 1 3 19.8z",
  file: "M6 2h8l5 5v15H6z",
  "file-code":
    "M6 2h8l5 5v15H6zm7 1.5V8h4.5zM9.5 12L7 14.5 9.5 17l1-1L9 14.5 10.5 13zm5 0l-1 1L15 14.5 13.5 16l1 1 2.5-2.5z",
  "file-text":
    "M6 2h8l5 5v15H6zm7 1.5V8h4.5zM8 11h8v1.6H8zm0 3h8v1.6H8z",
  save: "M4 3h13l3 3v15H4zm3 0v6h9V3zm-1 9v10h12V12zm3 2h6v2H9zm0 4h6v2H9z",
  refresh:
    "M12 4a8 8 0 0 1 7.5 5.3l-1.9.7A6 6 0 0 0 6.2 11H9v2H3V7h2v2.6A8 8 0 0 1 12 4m-7.5 8.7 1.9-.7A6 6 0 0 0 17.8 13H15v-2h6v6h-2v-2.6A8 8 0 0 1 4.5 12.7",
  play: "M7 4.5v15l13-7.5z",
  stop: "M6 6h12v12H6z",
  send: "M2 21l21-9L2 3v7l15 2-15 2z",
  trash:
    "M9 3h6l1 2h4v2H4V5h4zm-3 6h12l-1 12H7z",
  copy: "M8 3h9a2 2 0 0 1 2 2v11h-2V5H8zM5 7h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2",
  check: "M9.5 16.2L5.3 12l-1.4 1.4 5.6 5.6 12-12-1.4-1.4z",
  warning: "M12 2L1 21h22zm0 5.9L19.5 19h-15zM11 11h2v5h-2zm0 6h2v2h-2z",
  error: "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20m0 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12m-1 3h2v6h-2zm0 8h2v2h-2z",
  info: "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20m-1 5h2v2h-2zm0 4h2v7h-2z",
  settings:
    "M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8m0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4m9.4 4.4-1.9 1.1.2 2.2-1.8 1.8-2.2-.2-1.1 1.9-2.6 1v-2.2l-2.2-.8-1.6 1.5-2.6-1 .6-2.2-1.5-1.6-2.2-.2V14l2.2-.8.8-2.2L7 9.5 9.6 8.5l1-2.2 2.6 1v2.2l2.2.8 1.6-1.5 2.6 1-.6 2.2 1.5 1.6 2.2.2v2.2l-2.2.8-.8 2.2 1.6 1.5-2.6 1z",
  palette:
    "M12 3a9 9 0 0 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.6-1.4-.3-.3-.4-.7-.4-1 0-.8.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-3.9-4-7-9-7M6.5 12a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3m3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3m5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3",
  split: "M3 4h18v16H3zm2 2v12h6V6zm8 0v12h6V6z",
  pin: "M14 2l8 8-2.5 1.2 1.3 4.5-2.6 1-1.4 5.3-3.2-3.2L5 21l-1-1 2.2-8.6L3 8.2l5.3-1.4 1-2.6L13.7 5z",
  more: "M6 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4m6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4m6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4",
  external: "M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14zM5 5h5v2H7v10h10v-3h2v5H5z",
  shield: "M12 2l8 3v7c0 5-3.4 9.2-8 10-4.6-.8-8-5-8-10V5zm-1 13l6-6-1.4-1.4L11 12.2 8.4 9.6 7 11z",
  branch:
    "M7 3a3 3 0 0 1 1 5.83V11a3 3 0 0 0 3 3h1.17A3 3 0 0 1 11 12.5V8.83A3 3 0 0 1 12 3a3 3 0 0 1 1 5.83V11a3 3 0 0 0 3 3h.17a3 3 0 1 1 1.83-1.83V14a5 5 0 0 1-4 4.9V21h-2v-2.1A5 5 0 0 1 6 14v-5.17A3 3 0 0 1 7 3",
  commit:
    "M12 6a6 6 0 1 1 0 12 6 6 0 0 1 0-12m0 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4M3 11h5v2H3zm13 0h5v2h-5z",
  stage: "M4 4h10v2H4zm0 4h10v2H4zm0 4h7v2H4zm12-1l5 4-5 4z",
  unstage: "M4 4h10v2H4zm0 4h10v2H4zm0 4h7v2H4zm12 3l5 4-5 4zM16 4h4v2h-4z",
  discard: "M5 5h9v2H5zm0 4h9v2H5zm0 4h6v2H5zm12.5-8.5L21 8l-3.5 3.5L16 10z",
  sparkle:
    "M12 2l1.6 4.9L18.5 8.5 13.6 10.1 12 15l-1.6-4.9L5.5 8.5l4.9-1.6zM18 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z",
  plug: "M9 2v5M15 2v5M6 7h12v3a6 6 0 0 1-5 5.9V21h-2v-5.1A6 6 0 0 1 6 10zm2 2v2h6V9z",
};

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
  title?: string;
}

/** Render one icon. `title` makes it accessible; omit for decorative use. */
export function Icon({ name, size = 16, className, strokeWidth = 1.6, title }: IconProps) {
  const path = PATHS[name];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      role={title ? "img" : "presentation"}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <path d={path} stroke={strokeWidth > 1.2 ? "none" : "currentColor"} />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------

export interface SyntaxTheme {
  id: string;
  label: string;
  dark: boolean;
  /** CSS custom properties applied to the IDE root. */
  variables: Record<string, string>;
  /** Token colours, keyed by TokenType. */
  tokens: Record<string, string>;
  /** ANSI 16-colour palette used by the terminal renderer. */
  ansi: string[];
}

/**
 * Real palettes. `xakcode-dark` and `xakcode-light` are the defaults;
 * `xakcode-contrast` is a high-contrast variant for accessibility, and
 * `xakcode-ocean` is a second dark palette so theme switching is visible.
 */
export const THEMES: Record<string, SyntaxTheme> = {
  "xakcode-dark": {
    id: "xakcode-dark",
    label: "Xakcode Dark",
    dark: true,
    variables: {
      "--xak-bg": "#0b0d12",
      "--xak-bg-raised": "#111521",
      "--xak-bg-panel": "#0e1219",
      "--xak-bg-input": "#161c28",
      "--xak-border": "#1e2634",
      "--xak-border-strong": "#2b3648",
      "--xak-text": "#dce3f0",
      "--xak-text-dim": "#8b97ab",
      "--xak-text-faint": "#5a6478",
      "--xak-accent": "#5b8cff",
      "--xak-accent-dim": "#2f4a99",
      "--xak-error": "#ff6b6b",
      "--xak-warning": "#ffb454",
      "--xak-success": "#4ade80",
      "--xak-info": "#5bc8ff",
      "--xak-selected": "#182033",
      "--xak-gutter": "#5a6478",
      "--xak-active-gutter": "#c7d2e6",
    },
    tokens: {
      keyword: "#c792ea",
      control: "#ff79c6",
      string: "#a5e075",
      template: "#7ee0c0",
      number: "#ffb86c",
      comment: "#4f5b70",
      doc: "#5f7085",
      operator: "#89ddff",
      punct: "#8b97ab",
      identifier: "#dce3f0",
      type: "#8fd3ff",
      property: "#9ad1a5",
      function: "#82aaff",
      tag: "#ff79c6",
      attribute: "#ffcb6b",
      regex: "#f78c6c",
      decorator: "#c3e88d",
      whitespace: "#dce3f0",
      invalid: "#ff6b6b",
    },
    ansi: [
      "#3b4252", "#e06c75", "#98c379", "#e5c07b",
      "#61afef", "#c678dd", "#56b6c2", "#dce3f0",
      "#4b5364", "#ef8b93", "#b5d99f", "#f0d399",
      "#7fc0f5", "#d79bef", "#6fd0da", "#ffffff",
    ],
  },
  "xakcode-light": {
    id: "xakcode-light",
    label: "Xakcode Light",
    dark: false,
    variables: {
      "--xak-bg": "#ffffff",
      "--xak-bg-raised": "#f7f8fa",
      "--xak-bg-panel": "#fbfbfd",
      "--xak-bg-input": "#ffffff",
      "--xak-border": "#e2e5eb",
      "--xak-border-strong": "#c9cfda",
      "--xak-text": "#1c2330",
      "--xak-text-dim": "#5b6675",
      "--xak-text-faint": "#8a94a3",
      "--xak-accent": "#2563eb",
      "--xak-accent-dim": "#bfd4ff",
      "--xak-error": "#c62828",
      "--xak-warning": "#b26a00",
      "--xak-success": "#1a7f4b",
      "--xak-info": "#0369a1",
      "--xak-selected": "#eaf1ff",
      "--xak-gutter": "#a0a8b5",
      "--xak-active-gutter": "#1c2330",
    },
    tokens: {
      keyword: "#8a2be2",
      control: "#c2185b",
      string: "#1a7f37",
      template: "#0f766e",
      number: "#b45309",
      comment: "#7a828f",
      doc: "#697386",
      operator: "#0369a1",
      punct: "#5b6675",
      identifier: "#1c2330",
      type: "#0b6fa4",
      property: "#1f6f43",
      function: "#1d4ed8",
      tag: "#c2185b",
      attribute: "#a16207",
      regex: "#c2410c",
      decorator: "#4d7c0f",
      whitespace: "#1c2330",
      invalid: "#c62828",
    },
    ansi: [
      "#24292f", "#cf222e", "#116329", "#8f6800",
      "#0969da", "#8250df", "#1b7c83", "#6e7781",
      "#57606a", "#a40e26", "#1a7f37", "#bc4c00",
      "#218bff", "#a475f9", "#3192aa", "#24292f",
    ],
  },
  "xakcode-contrast": {
    id: "xakcode-contrast",
    label: "Xakcode High Contrast",
    dark: true,
    variables: {
      "--xak-bg": "#000000",
      "--xak-bg-raised": "#0a0a0a",
      "--xak-bg-panel": "#050505",
      "--xak-bg-input": "#111111",
      "--xak-border": "#4a4a4a",
      "--xak-border-strong": "#8a8a8a",
      "--xak-text": "#ffffff",
      "--xak-text-dim": "#d0d0d0",
      "--xak-text-faint": "#a0a0a0",
      "--xak-accent": "#ffd400",
      "--xak-accent-dim": "#6b5c00",
      "--xak-error": "#ff4040",
      "--xak-warning": "#ffb000",
      "--xak-success": "#00e676",
      "--xak-info": "#40c4ff",
      "--xak-selected": "#2a2a00",
      "--xak-gutter": "#b0b0b0",
      "--xak-active-gutter": "#ffffff",
    },
    tokens: {
      keyword: "#ffd400",
      control: "#ff80c0",
      string: "#00e676",
      template: "#69f0ae",
      number: "#ffab40",
      comment: "#9e9e9e",
      doc: "#bdbdbd",
      operator: "#40c4ff",
      punct: "#e0e0e0",
      identifier: "#ffffff",
      type: "#80d8ff",
      property: "#b9f6ca",
      function: "#82b1ff",
      tag: "#ff80c0",
      attribute: "#ffd180",
      regex: "#ff9e6d",
      decorator: "#d7ffd7",
      whitespace: "#ffffff",
      invalid: "#ff4040",
    },
    ansi: [
      "#808080", "#ff4040", "#00e676", "#ffd400",
      "#40c4ff", "#ff80c0", "#00d0d0", "#ffffff",
      "#a0a0a0", "#ff7070", "#70ff90", "#ffe070",
      "#80d8ff", "#ffa8dc", "#70e8e8", "#ffffff",
    ],
  },
  "xakcode-ocean": {
    id: "xakcode-ocean",
    label: "Xakcode Ocean",
    dark: true,
    variables: {
      "--xak-bg": "#07131f",
      "--xak-bg-raised": "#0c1d2e",
      "--xak-bg-panel": "#091824",
      "--xak-bg-input": "#102536",
      "--xak-border": "#16344b",
      "--xak-border-strong": "#1f4a69",
      "--xak-text": "#d6ecfb",
      "--xak-text-dim": "#7fa6c4",
      "--xak-text-faint": "#4d7595",
      "--xak-accent": "#3fb8d6",
      "--xak-accent-dim": "#17556b",
      "--xak-error": "#ff7a6b",
      "--xak-warning": "#ffc861",
      "--xak-success": "#5fe3a1",
      "--xak-info": "#67d5f5",
      "--xak-selected": "#0f2b3e",
      "--xak-gutter": "#4d7595",
      "--xak-active-gutter": "#d6ecfb",
    },
    tokens: {
      keyword: "#7fd6ff",
      control: "#ff9ecb",
      string: "#9ae6b4",
      template: "#5fe3a1",
      number: "#ffc861",
      comment: "#3f6884",
      doc: "#4d7595",
      operator: "#67d5f5",
      punct: "#7fa6c4",
      identifier: "#d6ecfb",
      type: "#8ae9ff",
      property: "#a5e8c9",
      function: "#6fc9ff",
      tag: "#ff9ecb",
      attribute: "#ffd48a",
      regex: "#ffa38a",
      decorator: "#b8f2d0",
      whitespace: "#d6ecfb",
      invalid: "#ff7a6b",
    },
    ansi: [
      "#16344b", "#ff7a6b", "#5fe3a1", "#ffc861",
      "#67d5f5", "#e0a3ff", "#7fe8e8", "#d6ecfb",
      "#2a5a75", "#ff9a8a", "#8ef0bb", "#ffd894",
      "#9fe6ff", "#e8b6ff", "#a0f0f0", "#ffffff",
    ],
  },
};

export const THEME_ORDER = ["xakcode-dark", "xakcode-light", "xakcode-contrast", "xakcode-ocean"];

export function themeById(id: string): SyntaxTheme {
  return THEMES[id] ?? THEMES["xakcode-dark"];
}

/** Flatten a theme into a style object for a container element. */
export function themeStyle(theme: SyntaxTheme): CSSProperties {
  return theme.variables as CSSProperties;
}

/** Colour for a token type, falling back to the plain text colour. */
export function tokenColor(theme: SyntaxTheme, tokenType: string): string {
  return theme.tokens[tokenType] ?? theme.variables["--xak-text"];
}

/**
 * ANSI SGR -> colour mapping for the terminal renderer. The shell emits real
 * SGR escape sequences, and this is the exact SGR grammar: 30-37/90-97 for
 * foreground, 40-47/100-107 for background, 0/1/2/3/4/7/9 for reset and
 * attributes. Anything else is ignored rather than guessed at.
 */
export function parseAnsi(text: string, palette: string[]): Array<{ text: string; color?: string; bg?: string; bold?: boolean; dim?: boolean; underline?: boolean; inverse?: boolean }> {
  const out: Array<{
    text: string;
    color?: string;
    bg?: string;
    bold?: boolean;
    dim?: boolean;
    underline?: boolean;
    inverse?: boolean;
  }> = [];

  let color: string | undefined;
  let bg: string | undefined;
  let bold = false;
  let dim = false;
  let underline = false;
  let inverse = false;
  let buffer = "";

  const flush = () => {
    if (!buffer) return;
    out.push({
      text: buffer,
      ...(color !== undefined ? { color } : {}),
      ...(bg !== undefined ? { bg } : {}),
      ...(bold ? { bold } : {}),
      ...(dim ? { dim } : {}),
      ...(underline ? { underline } : {}),
      ...(inverse ? { inverse } : {}),
    });
    buffer = "";
  };

  const applySgr = (params: number[]) => {
    if (!params.length) params = [0];
    for (let i = 0; i < params.length; i++) {
      const code = params[i];
      if (code === 0) {
        color = undefined;
        bg = undefined;
        bold = false;
        dim = false;
        underline = false;
        inverse = false;
      } else if (code === 1) bold = true;
      else if (code === 2) dim = true;
      else if (code === 4) underline = true;
      else if (code === 7) inverse = true;
      else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 24) underline = false;
      else if (code === 27) inverse = false;
      else if (code >= 30 && code <= 37) color = palette[code - 30];
      else if (code === 39) color = undefined;
      else if (code >= 40 && code <= 47) bg = palette[code - 40];
      else if (code === 49) bg = undefined;
      else if (code >= 90 && code <= 97) color = palette[code - 90 + 8];
      else if (code >= 100 && code <= 107) bg = palette[code - 100 + 8];
      else if (code === 38 || code === 48) {
        // 256-colour and truecolour forms: 5;n and 2;r;g;b
        const mode = params[i + 1];
        if (mode === 5) {
          const index = params[i + 2] ?? 0;
          const value = ansi256(index);
          if (code === 38) color = value;
          else bg = value;
          i += 2;
        } else if (mode === 2) {
          const r = params[i + 2] ?? 0;
          const g = params[i + 3] ?? 0;
          const b = params[i + 4] ?? 0;
          const value = `rgb(${r},${g},${b})`;
          if (code === 38) color = value;
          else bg = value;
          i += 4;
        }
      }
    }
  };

  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\u001b") {
      buffer += text[i];
      continue;
    }
    if (text[i + 1] !== "[") {
      // Not an SGR introducer: OSC or a bare escape. Skip to its terminator so
      // it does not leak into the rendered output.
      flush();
      if (text[i + 1] === "]") {
        const bel = text.indexOf("\u0007", i);
        const st = text.indexOf("\u001b\\", i);
        const end = bel !== -1 && (st === -1 || bel < st) ? bel + 1 : st === -1 ? i + 1 : st + 2;
        i = end - 1;
      } else {
        i += 1;
      }
      continue;
    }

    let j = i + 2;
    let body = "";
    while (j < text.length && /[0-9;?]/.test(text[j])) {
      body += text[j];
      j++;
    }
    const final = text[j];
    if (final !== "m") {
      // Cursor movement and erase sequences: consuming them (without applying)
      // keeps the text clean, which is what a log view wants.
      i = j;
      continue;
    }
    flush();
    applySgr(
      body
        .split(";")
        .filter((part) => part !== "")
        .map((part) => Number.parseInt(part, 10))
        .filter((value) => !Number.isNaN(value)),
    );
    i = j;
  }
  flush();
  return out;
}

/** Real xterm-256 palette: 16 base + 6x6x6 cube + 24 greyscale. */
export function ansi256(index: number): string {
  if (index < 0 || index > 255) return "#ffffff";
  if (index < 16) return PALETTE_16[index];
  if (index < 232) {
    const offset = index - 16;
    const r = Math.floor(offset / 36);
    const g = Math.floor((offset % 36) / 6);
    const b = offset % 6;
    const level = (value: number) => (value === 0 ? 0 : 55 + value * 40);
    return `rgb(${level(r)},${level(g)},${level(b)})`;
  }
  const grey = 8 + (index - 232) * 10;
  return `rgb(${grey},${grey},${grey})`;
}

const PALETTE_16 = [
  "#000000", "#cd3131", "#0dbc79", "#e5e510",
  "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
  "#666666", "#f14c4c", "#23d18b", "#f5f543",
  "#3b8eea", "#d670d6", "#29b8db", "#ffffff",
];

/** Language label shown on a tab, derived from the real tokenizer mapping. */
export function languageLabel(path: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(path);
  if (!match) return "text";
  const ext = match[1].toLowerCase();
  const map: Record<string, string> = {
    ts: "TypeScript",
    tsx: "TypeScript React",
    js: "JavaScript",
    jsx: "JavaScript React",
    mjs: "JavaScript",
    cjs: "JavaScript",
    py: "Python",
    css: "CSS",
    scss: "SCSS",
    html: "HTML",
    json: "JSON",
    md: "Markdown",
    sh: "Shell",
    bash: "Shell",
    zsh: "Shell",
    yml: "YAML",
    yaml: "YAML",
    go: "Go",
    rs: "Rust",
    java: "Java",
    c: "C",
    h: "C",
    cpp: "C++",
    hpp: "C++",
    sql: "SQL",
    txt: "Text",
  };
  return map[ext] ?? ext.toUpperCase();
}

/** Icon name for a path, so the tree shows file kinds accurately. */
export function fileIcon(path: string, kind: "file" | "dir", expanded = false): IconName {
  if (kind === "dir") return expanded ? "folder-open" : "folder";
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "c", "h", "cpp", "hpp"].includes(ext)) {
    return "file-code";
  }
  if (["json", "yml", "yaml", "toml", "ini"].includes(ext)) return "file-code";
  if (["md", "txt", "log", "csv"].includes(ext)) return "file-text";
  return "file";
}
