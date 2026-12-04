# Agent tools

## Screen control (Windows)
Agents can control the desktop via C:\Users\ridwa\.opencode\tools\screen_control.py (wrapper screenctl).
See tools/README.md for full usage.

Foreground control (moves real cursor/focus): screenshot, click, type, hotkey, find-image, etc.

Background / "second cursor" (no focus steal): bg-click, bg-type, bg-settext, bg-key, bg-hotkey, bg-scroll, vc-move/click/type.

"Seeing" apps (text, no vision needed): uia-dump <app> [--depth N] reads the UI tree (names/types/values/rects). uia-find/uia-click/uia-setvalue drive controls by name. Use this to operate apps like Mi-Create.

Safety: move mouse to (0,0) top-left to abort. Put --json before subcommand for machine output.