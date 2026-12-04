# screen_control — Desktop control for AI agents (Windows)

A CLI tool that lets an agent SEE and ACT on the Windows desktop.
Located at `C:\Users\ridwa\.opencode\tools\screen_control.py` (wrapper: `screenctl.cmd`).

## Quick start

```powershell
# Screen info
py C:\Users\ridwa\.opencode\tools\screen_control.py size
py C:\Users\ridwa\.opencode\tools\screen_control.py pos
py C:\Users\ridwa\.opencode\tools\screen_control.py monitors

# Capture the screen (returns a file path you can read as an image)
py C:\Users\ridwa\.opencode\tools\screen_control.py screenshot --out C:\tmp\shot.png
py C:\Users\ridwa\.opencode\tools\screen_control.py screenshot --region 100,100,400,300

# Mouse
py ... screen_control.py move 500 300 --duration 0.2
py ... screen_control.py click 500 300
py ... screen_control.py click 500 300 --button right --clicks 2
py ... screen_control.py doubleclick 500 300
py ... screen_control.py drag 100 100 400 400
py ... screen_control.py scroll -3

# Keyboard
py ... screen_control.py type "hello world"
py ... screen_control.py key enter
py ... screen_control.py hotkey ctrl+shift+esc

# Vision helpers (template matching; requires opencv, installed)
py ... screen_control.py find-image C:\tmp\button.png --confidence 0.9
py ... screen_control.py wait-image C:\tmp\button.png --timeout 10

# Windows
py ... screen_control.py windows --title notepad
py ... screen_control.py activate notepad

# Clipboard
py ... screen_control.py clipboard get
py ... screen_control.py clipboard set "text"

# JSON output (machine-friendly): put --json BEFORE the subcommand
py ... screen_control.py --json size
```

## Visual feedback loop
1. `screenshot` -> save to a temp path.
2. Read that image file with your image-reading tool to "see" the screen.
3. Decide and act with click/type/etc.
4. Repeat.

## Safety
- PyAutoGUI FAILSAFE is ON: move the mouse to the top-left corner (0,0) to abort any action.
- Screenshots never auto-execute; actions only happen when explicitly invoked.
- Keep `--json` for parseable output.

## Notes
- Requires: pyautogui, mss, opencv-python, numpy, pillow, pywin32, pygetwindow (all installed).
- On a multi-monitor setup, `monitors` lists indices; pass `--monitor N` to `screenshot`.
- `type` uses the clipboard for non-ASCII text.
- `find-image`/`wait-image` need the template image file (PNG). Use a screenshot crop as the template.
## Background / "second cursor" control (no disturbance)
These commands target a window by hwnd or title substring and use PostMessage/SendMessage,
so the real mouse cursor and keyboard focus are NOT moved or stolen. Best for classic
Win32 apps (Notepad, Word, etc.); modern/UWP apps may ignore some messages.

- List windows with hwnds: ... windows [--title X] (now includes hwnd)
- bg-click <target> [x y] [--button left] [--clicks N] [--double]
- bg-type <target> "text" (appends to tracked text via WM_SETTEXT)
- bg-settext <target> "text" (replaces all text)
- bg-key <target> <key>, bg-hotkey <target> "ctrl+s"
- bg-scroll <target> <amount> [--x X --y Y]
- Virtual cursor (remembers last position per window):
  - vc-move <target> <x> <y>
  - vc-click <target> [--button left] [--clicks N] [--double]
  - vc-type <target> "text"
## "Seeing" apps (UI Automation text view)
Instead of (or in addition to) screenshots, dump the accessibility tree of any window as text:
- uia-dump <target> [--depth N]   -> names, types, values, rects of all controls
- uia-find <target> <name>        -> center coords of a control by name
- uia-click <target> <name>       -> click a control (InvokePattern or mouse at center)
- uia-setvalue <target> <name> <text> -> set text in a field

This is how the agent "sees" and drives apps like Mi-Create: read the UI as text, find buttons by name, click them.
Works for any Windows app exposing UI Automation (most modern apps).
