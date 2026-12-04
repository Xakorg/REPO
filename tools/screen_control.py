#!/usr/bin/env python3
"""
screen_control.py - Screen control tool for AI agents (Windows).

Gives an agent the ability to SEE and ACT on the desktop:
  - capture screenshots (returns a file path the agent can read as an image)
  - query screen size / cursor position
  - move the mouse, click, double-click, drag, scroll
  - type text, press keys, send hotkeys
  - find an image on screen (template matching)
  - wait for an image to appear
  - list/activate windows
  - get/set clipboard

Usage:
    py C:\\Users\\ridwa\\.opencode\\tools\\screen_control.py <command> [args]

Examples:
    py ...\\screen_control.py screenshot --out C:\\tmp\\shot.png
    py ...\\screen_control.py click 500 300
    py ...\\screen_control.py type "hello world"
    py ...\\screen_control.py hotkey ctrl+shift+esc
    py ...\\screen_control.py find-image C:\\tmp\\button.png

Safety:
    PyAutoGUI FAILSAFE is ON: move the mouse to the top-left corner (0,0) to abort.
    Screenshots are saved to a file; pass the path to your image-reading tool to "see".
"""
import argparse
import json
import os
import sys
import time

try:
    import pyautogui
except Exception as e:
    print("ERROR: pyautogui not available:", e, file=sys.stderr)
    sys.exit(1)

pyautogui.FAILSAFE = True
pyautogui.PAUSE = 0.05

try:
    import mss
    import mss.tools
    HAS_MSS = True
except Exception:
    HAS_MSS = False

try:
    import cv2
    import numpy as np
    HAS_CV = True
except Exception:
    HAS_CV = False

try:
    import pygetwindow as gw
    HAS_GW = True
except Exception:
    HAS_GW = False

try:
    import win32clipboard
    HAS_CLIP = True
except Exception:
    HAS_CLIP = False

try:
    import win32gui
    import win32con
    import win32api
    HAS_WIN32GUI = True
except Exception:
    HAS_WIN32GUI = False


def out(obj, as_json=False):
    if as_json:
        print(json.dumps(obj, default=str))
    else:
        if isinstance(obj, dict):
            for k, v in obj.items():
                print(f"{k}: {v}")
        elif isinstance(obj, list):
            for item in obj:
                print(item)
        else:
            print(obj)


def cmd_size(args):
    w, h = pyautogui.size()
    out({"width": w, "height": h}, args.json)


def cmd_pos(args):
    x, y = pyautogui.position()
    out({"x": x, "y": y}, args.json)


def cmd_screenshot(args):
    out_path = args.out
    if not out_path:
        os.makedirs(os.path.join(os.environ.get("TEMP", "."), "screenshots"), exist_ok=True)
        out_path = os.path.join(os.environ.get("TEMP", "."), "screenshots",
                                f"shot_{int(time.time()*1000)}.png")
    out_path = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)

    region = None
    if args.region:
        parts = [int(p) for p in args.region.split(",")]
        if len(parts) != 4:
            print("ERROR: --region must be x,y,w,h", file=sys.stderr)
            sys.exit(2)
        region = tuple(parts)

    monitor = args.monitor
    if HAS_MSS and not region:
        with mss.MSS() as sct:
            mons = sct.monitors
            if monitor is not None:
                if monitor < 0 or monitor >= len(mons):
                    print(f"ERROR: monitor {monitor} out of range (0..{len(mons)-1})", file=sys.stderr)
                    sys.exit(2)
                mon = mons[monitor]
            else:
                mon = mons[1] if len(mons) > 1 else mons[0]
            img = sct.grab(mon)
            from PIL import Image
            im = Image.frombytes("RGB", img.size, img.bgra, "raw", "BGRX")
            if region:
                x, y, w, h = region
                im = im.crop((x, y, x + w, y + h))
            im.save(out_path)
    else:
        if region:
            x, y, w, h = region
            img = pyautogui.screenshot(region=(x, y, w, h))
        else:
            img = pyautogui.screenshot()
        img.save(out_path)

    out({"path": out_path, "region": region, "monitor": monitor}, args.json)


def cmd_move(args):
    pyautogui.moveTo(args.x, args.y, duration=args.duration)
    out({"moved_to": [args.x, args.y]}, args.json)


def cmd_click(args):
    x, y = (args.x, args.y) if (args.x is not None and args.y is not None) else (None, None)
    if x is not None:
        pyautogui.click(x=x, y=y, button=args.button, clicks=args.clicks, interval=args.interval)
    else:
        pyautogui.click(button=args.button, clicks=args.clicks, interval=args.interval)
    out({"clicked": [x, y], "button": args.button, "clicks": args.clicks}, args.json)


def cmd_doubleclick(args):
    if args.x is not None:
        pyautogui.doubleClick(x=args.x, y=args.y, button=args.button)
    else:
        pyautogui.doubleClick(button=args.button)
    out({"double_clicked": [args.x, args.y]}, args.json)


def cmd_drag(args):
    pyautogui.dragTo(args.x2, args.y2, duration=args.duration, button=args.button,
                     mouseDownUp=True)
    # ensure start
    pyautogui.moveTo(args.x1, args.y1)
    pyautogui.dragTo(args.x2, args.y2, duration=args.duration, button=args.button)
    out({"dragged": [[args.x1, args.y1], [args.x2, args.y2]]}, args.json)


def cmd_scroll(args):
    if args.x is not None and args.y is not None:
        pyautogui.scroll(args.amount, x=args.x, y=args.y)
    else:
        pyautogui.scroll(args.amount)
    out({"scrolled": args.amount}, args.json)


def cmd_type(args):
    text = args.text
    # Use clipboard for non-ascii / reliability
    if all(ord(c) < 128 for c in text) and "\n" not in text:
        pyautogui.write(text, interval=args.interval)
    else:
        # clipboard paste
        if not HAS_CLIP:
            pyautogui.write(text, interval=args.interval)
        else:
            import win32clipboard
            win32clipboard.OpenClipboard()
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardText(text)
            win32clipboard.CloseClipboard()
            time.sleep(0.05)
            pyautogui.hotkey("ctrl", "v")
            time.sleep(0.1)
    out({"typed": len(text)}, args.json)


def cmd_key(args):
    pyautogui.press(args.key)
    out({"pressed": args.key}, args.json)


def cmd_hotkey(args):
    parts = [p.strip() for p in args.combo.replace(" ", "").split("+")]
    pyautogui.hotkey(*parts)
    out({"hotkey": parts}, args.json)


def _capture_for_matching(region=None):
    """Capture a haystack image consistent with screenshot() (mss)."""
    from PIL import Image
    if HAS_MSS:
        with mss.MSS() as sct:
            mons = sct.monitors
            mon = mons[1] if len(mons) > 1 else mons[0]
            img = sct.grab(mon)
            im = Image.frombytes("RGB", img.size, img.bgra, "raw", "BGRX")
            if region:
                x, y, w, h = region
                im = im.crop((x, y, x + w, y + h))
            return im
    if region:
        x, y, w, h = region
        return pyautogui.screenshot(region=(x, y, w, h))
    return pyautogui.screenshot()


def cmd_find_image(args):
    if not HAS_CV:
        print("ERROR: opencv not available for template matching", file=sys.stderr)
        sys.exit(1)
    conf = args.confidence
    region = None
    if args.region:
        region = tuple(int(p) for p in args.region.split(","))
    try:
        haystack = _capture_for_matching(region)
        loc = pyautogui.locate(args.image, haystack, confidence=conf)
    except Exception as e:
        loc = None
    if loc is None:
        out({"found": False}, args.json)
        sys.exit(3)
    center = pyautogui.center(loc)
    # offset by region if applicable
    off_x = region[0] if region else 0
    off_y = region[1] if region else 0
    out({"found": True, "left": loc.left + off_x, "top": loc.top + off_y,
         "width": loc.width, "height": loc.height,
         "center_x": center.x + off_x, "center_y": center.y + off_y}, args.json)


def cmd_wait_image(args):
    if not HAS_CV:
        print("ERROR: opencv not available", file=sys.stderr)
        sys.exit(1)
    deadline = time.time() + args.timeout
    region = tuple(int(p) for p in args.region.split(",")) if args.region else None
    while time.time() < deadline:
        try:
            haystack = _capture_for_matching(region)
            loc = pyautogui.locate(args.image, haystack, confidence=args.confidence)
        except Exception:
            loc = None
        if loc is not None:
            center = pyautogui.center(loc)
            off_x = region[0] if region else 0
            off_y = region[1] if region else 0
            out({"found": True, "center_x": center.x + off_x, "center_y": center.y + off_y}, args.json)
            return
        time.sleep(args.interval)
    out({"found": False, "timeout": args.timeout}, args.json)
    sys.exit(3)


def cmd_windows(args):
    if HAS_WIN32GUI:
        results = []

        def cb(hwnd, _):
            try:
                if not win32gui.IsWindowVisible(hwnd):
                    return
                title = win32gui.GetWindowText(hwnd)
                if not title.strip():
                    return
                if args.title and args.title.lower() not in title.lower():
                    return
                l, t, r, b = win32gui.GetWindowRect(hwnd)
                results.append({"hwnd": hwnd, "title": title,
                                "left": l, "top": t, "width": r - l, "height": b - t})
            except Exception:
                pass

        win32gui.EnumWindows(cb, None)
        if args.json:
            out(results, True)
        else:
            for w in results:
                print(f"[hwnd={w['hwnd']}] [{w['left']},{w['top']} {w['width']}x{w['height']}] {w['title']}")
        return
    if not HAS_GW:
        print("ERROR: no window backend available", file=sys.stderr)
        sys.exit(1)
    wins = gw.getAllWindows()
    if args.title:
        needle = args.title.lower()
        wins = [w for w in wins if needle in (w.title or "").lower()]
    wins = [w for w in wins if (w.title or "").strip()]
    if args.json:
        out([{"title": w.title, "left": w.left, "top": w.top,
              "width": w.width, "height": w.height} for w in wins], True)
    else:
        for w in wins:
            print(f"[{w.left},{w.top} {w.width}x{w.height}] {w.title}")


def cmd_activate(args):
    if not HAS_GW:
        print("ERROR: pygetwindow not available", file=sys.stderr)
        sys.exit(1)
    needle = args.title.lower()
    matches = [w for w in gw.getAllWindows() if needle in (w.title or "").lower()]
    if not matches:
        print("ERROR: no window matched", file=sys.stderr)
        sys.exit(3)
    w = matches[0]
    try:
        if w.isMinimized:
            w.restore()
        w.activate()
    except Exception as e:
        print("WARN activate:", e, file=sys.stderr)
    out({"activated": w.title}, args.json)


def cmd_clipboard(args):
    if args.action == "get":
        if not HAS_CLIP:
            print("ERROR: clipboard module unavailable", file=sys.stderr)
            sys.exit(1)
        import win32clipboard
        win32clipboard.OpenClipboard()
        try:
            data = win32clipboard.GetClipboardData()
        except Exception:
            data = ""
        win32clipboard.CloseClipboard()
        out({"clipboard": data}, args.json)
    else:
        text = args.text or ""
        if not HAS_CLIP:
            print("ERROR: clipboard module unavailable", file=sys.stderr)
            sys.exit(1)
        import win32clipboard
        win32clipboard.OpenClipboard()
        win32clipboard.EmptyClipboard()
        win32clipboard.SetClipboardText(text)
        win32clipboard.CloseClipboard()
        out({"set": len(text)}, args.json)


def cmd_monitors(args):
    if not HAS_MSS:
        print("ERROR: mss not available", file=sys.stderr)
        sys.exit(1)
    with mss.MSS() as sct:
        mons = sct.monitors
    if args.json:
        out([{"index": i, "left": m["left"], "top": m["top"],
              "width": m["width"], "height": m["height"]} for i, m in enumerate(mons)], True)
    else:
        for i, m in enumerate(mons):
            print(f"{i}: {m['left']},{m['top']} {m['width']}x{m['height']}")


VC_STATE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vc_state.json")
UIA_PS1 = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uia.ps1")


def _load_vc_state():
    try:
        with open(VC_STATE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _save_vc_state(st):
    try:
        with open(VC_STATE_PATH, "w", encoding="utf-8") as f:
            json.dump(st, f)
    except Exception:
        pass


def _resolve_hwnd(target):
    """Resolve a target (hwnd number or title substring) to an hwnd int."""
    if target is None:
        return None
    s = str(target).strip()
    if s.isdigit():
        h = int(s)
        if HAS_WIN32GUI and win32gui.IsWindow(h):
            return h
        return h
    if not HAS_WIN32GUI:
        return None
    needle = s.lower()
    matches = []

    def cb(hwnd, _):
        try:
            if win32gui.IsWindowVisible(hwnd):
                title = win32gui.GetWindowText(hwnd)
                if needle in title.lower():
                    matches.append(hwnd)
        except Exception:
            pass

    win32gui.EnumWindows(cb, None)
    return matches[0] if matches else None


def _to_client(hwnd, x, y):
    if not HAS_WIN32GUI:
        return x, y
    cx, cy = win32gui.ScreenToClient(hwnd, (x, y))
    return cx, cy


def _lparam(x, y):
    return (y << 16) | (x & 0xFFFF)


def _bg_click(hwnd, x, y, button="left", clicks=1, double=False):
    if not HAS_WIN32GUI:
        raise RuntimeError("win32gui unavailable")
    cx, cy = _to_client(hwnd, x, y)
    lp = _lparam(cx, cy)
    if button == "left":
        down, up = win32con.WM_LBUTTONDOWN, win32con.WM_LBUTTONUP
        mk = win32con.MK_LBUTTON
    elif button == "right":
        down, up = win32con.WM_RBUTTONDOWN, win32con.WM_RBUTTONUP
        mk = win32con.MK_RBUTTON
    elif button == "middle":
        down, up = win32con.WM_MBUTTONDOWN, win32con.WM_MBUTTONUP
        mk = win32con.MK_MBUTTON
    else:
        raise ValueError("unknown button")
    n = 2 if double else clicks
    for _ in range(n):
        win32gui.PostMessage(hwnd, down, mk, lp)
        time.sleep(0.03)
        win32gui.PostMessage(hwnd, up, 0, lp)
        time.sleep(0.05)


def _find_text_control(hwnd):
    """Find a text/edit control child of hwnd (prefer RichEdit/Edit)."""
    if not HAS_WIN32GUI:
        return hwnd
    candidates = []

    def cb(h, _):
        try:
            cls = win32gui.GetClassName(h).lower()
            if ("edit" in cls or "richedit" in cls or "textbox" in cls
                    or "document" in cls):
                candidates.append(h)
        except Exception:
            pass

    try:
        win32gui.EnumChildWindows(hwnd, cb, None)
    except Exception:
        pass
    # prefer richedit/edit
    for c in candidates:
        if "richedit" in win32gui.GetClassName(c).lower() or "edit" in win32gui.GetClassName(c).lower():
            return c
    return candidates[0] if candidates else hwnd


def _bg_type(hwnd, text, replace=False):
    if not HAS_WIN32GUI:
        raise RuntimeError("win32gui unavailable")
    edit = _find_text_control(hwnd)
    st = _load_vc_state()
    text_key = str(hwnd) + ":text"
    if replace:
        new_text = text
    else:
        cur = ""
        # try tracked state first
        if text_key in st:
            cur = st[text_key]
        else:
            try:
                r = win32gui.SendMessage(edit, win32con.WM_GETTEXT, 65536, None)
                if isinstance(r, str):
                    cur = r
                else:
                    cur = win32gui.GetWindowText(edit)
            except Exception:
                cur = win32gui.GetWindowText(edit) or ""
        new_text = cur + text
    # apply via WM_SETTEXT (works for background windows)
    try:
        win32gui.SendMessage(edit, win32con.WM_SETTEXT, 0, new_text)
    except Exception:
        # fallback: PostMessage WM_CHAR (best effort)
        for ch in text:
            if ch == "\\n":
                win32gui.PostMessage(hwnd, win32con.WM_KEYDOWN, win32con.VK_RETURN, 0)
                time.sleep(0.02)
                win32gui.PostMessage(hwnd, win32con.WM_KEYUP, win32con.VK_RETURN, 0)
                continue
            win32gui.PostMessage(hwnd, win32con.WM_CHAR, ord(ch), 0)
            time.sleep(0.01)
    st[text_key] = new_text
    _save_vc_state(st)


def _bg_key(hwnd, key):
    if not HAS_WIN32GUI:
        raise RuntimeError("win32gui unavailable")
    vk_map = {
        "enter": win32con.VK_RETURN, "return": win32con.VK_RETURN,
        "tab": win32con.VK_TAB, "esc": win32con.VK_ESCAPE, "escape": win32con.VK_ESCAPE,
        "backspace": win32con.VK_BACK, "delete": win32con.VK_DELETE,
        "space": win32con.VK_SPACE, "up": win32con.VK_UP, "down": win32con.VK_DOWN,
        "left": win32con.VK_LEFT, "right": win32con.VK_RIGHT,
        "home": win32con.VK_HOME, "end": win32con.VK_END,
        "ctrl": win32con.VK_CONTROL, "shift": win32con.VK_SHIFT, "alt": win32con.VK_MENU,
    }
    vk = vk_map.get(key.lower(), None)
    if vk is None:
        # try single char
        if len(key) == 1:
            vk = ord(key.upper())
        else:
            raise ValueError(f"unknown key {key}")
    win32gui.PostMessage(hwnd, win32con.WM_KEYDOWN, vk, 0)
    time.sleep(0.02)
    win32gui.PostMessage(hwnd, win32con.WM_KEYUP, vk, 0)


def _bg_hotkey(hwnd, combo):
    parts = [p.strip() for p in combo.replace(" ", "").split("+")]
    vks = []
    for p in parts:
        vk_map = {
            "ctrl": win32con.VK_CONTROL, "control": win32con.VK_CONTROL,
            "shift": win32con.VK_SHIFT, "alt": win32con.VK_MENU, "menu": win32con.VK_MENU,
            "enter": win32con.VK_RETURN, "return": win32con.VK_RETURN,
            "tab": win32con.VK_TAB, "esc": win32con.VK_ESCAPE, "escape": win32con.VK_ESCAPE,
            "backspace": win32con.VK_BACK, "delete": win32con.VK_DELETE,
            "space": win32con.VK_SPACE,
        }
        if p.lower() in vk_map:
            vks.append(vk_map[p.lower()])
        elif len(p) == 1:
            vks.append(ord(p.upper()))
        else:
            raise ValueError(f"unknown key {p}")
    # press down all
    for vk in vks:
        win32gui.PostMessage(hwnd, win32con.WM_KEYDOWN, vk, 0)
        time.sleep(0.02)
    # release in reverse
    for vk in reversed(vks):
        win32gui.PostMessage(hwnd, win32con.WM_KEYUP, vk, 0)
        time.sleep(0.02)


def _bg_scroll(hwnd, amount, x=None, y=None):
    if x is None or y is None:
        # use window center
        l, t, r, b = win32gui.GetWindowRect(hwnd)
        x, y = (l + r) // 2, (t + b) // 2
    cx, cy = _to_client(hwnd, x, y)
    lp = _lparam(cx, cy)
    # amount in clicks (120 per notch)
    delta = amount * 120
    win32gui.PostMessage(hwnd, win32con.WM_MOUSEWHEEL, (delta << 16), lp)


def cmd_bg_click(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    x, y = args.x, args.y
    if x is None or y is None:
        st = _load_vc_state()
        key = str(hwnd)
        if key in st:
            x, y = st[key]["x"], st[key]["y"]
        else:
            l, t, r, b = win32gui.GetWindowRect(hwnd)
            x, y = (l + r) // 2, (t + b) // 2
    _bg_click(hwnd, x, y, button=args.button, clicks=args.clicks, double=args.double)
    # update virtual cursor
    st = _load_vc_state()
    st[str(hwnd)] = {"x": x, "y": y}
    _save_vc_state(st)
    out({"bg_clicked": [x, y], "hwnd": hwnd, "button": args.button}, args.json)


def cmd_bg_type(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    _bg_type(hwnd, args.text, replace=False)
    out({"bg_typed": len(args.text), "hwnd": hwnd}, args.json)


def cmd_bg_settext(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    _bg_type(hwnd, args.text, replace=True)
    out({"bg_settext": len(args.text), "hwnd": hwnd}, args.json)


def cmd_bg_key(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    _bg_key(hwnd, args.key)
    out({"bg_key": args.key, "hwnd": hwnd}, args.json)


def cmd_bg_hotkey(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    _bg_hotkey(hwnd, args.combo)
    out({"bg_hotkey": args.combo, "hwnd": hwnd}, args.json)


def cmd_bg_scroll(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    x = args.x if args.x is not None else None
    y = args.y if args.y is not None else None
    _bg_scroll(hwnd, args.amount, x, y)
    out({"bg_scrolled": args.amount, "hwnd": hwnd}, args.json)


def cmd_vc_move(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    st = _load_vc_state()
    st[str(hwnd)] = {"x": args.x, "y": args.y}
    _save_vc_state(st)
    out({"vc_moved": [args.x, args.y], "hwnd": hwnd}, args.json)


def cmd_vc_click(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    st = _load_vc_state()
    key = str(hwnd)
    if key not in st:
        l, t, r, b = win32gui.GetWindowRect(hwnd)
        x, y = (l + r) // 2, (t + b) // 2
    else:
        x, y = st[key]["x"], st[key]["y"]
    _bg_click(hwnd, x, y, button=args.button, clicks=args.clicks, double=args.double)
    st[key] = {"x": x, "y": y}
    _save_vc_state(st)
    out({"vc_clicked": [x, y], "hwnd": hwnd}, args.json)


def cmd_vc_type(args):
    hwnd = _resolve_hwnd(args.target)
    if hwnd is None:
        print("ERROR: target window not found", file=sys.stderr)
        sys.exit(3)
    _bg_type(hwnd, args.text, replace=False)
    out({"vc_typed": len(args.text), "hwnd": hwnd}, args.json)


def _run_uia(action, target="", name="", text="", depth=6):
    import subprocess
    cmd = ["powershell", "-ExecutionPolicy", "Bypass", "-File", UIA_PS1,
           "-Action", action]
    if target:
        cmd += ["-Target", target]
    if name:
        cmd += ["-Name", name]
    if text:
        cmd += ["-Text", text]
    cmd += ["-Depth", str(depth)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        return 124, "", "timeout"
    out_txt = r.stdout
    err_txt = r.stderr
    return r.returncode, out_txt, err_txt


def cmd_uia_dump(args):
    rc, out_txt, err_txt = _run_uia("dump", target=args.target, depth=args.depth)
    print(out_txt, end="")
    if err_txt.strip():
        print(err_txt, file=sys.stderr)
    if rc != 0:
        sys.exit(rc)


def cmd_uia_find(args):
    rc, out_txt, err_txt = _run_uia("find", target=args.target, name=args.name)
    print(out_txt, end="")
    if err_txt.strip():
        print(err_txt, file=sys.stderr)
    if rc != 0:
        sys.exit(rc)


def cmd_uia_click(args):
    rc, out_txt, err_txt = _run_uia("click", target=args.target, name=args.name)
    print(out_txt, end="")
    if err_txt.strip():
        print(err_txt, file=sys.stderr)
    # if UIA didn't invoke (printed CLICK:), fall back to mouse click at those coords
    for line in out_txt.splitlines():
        if line.startswith("CLICK:"):
            parts = line.split()
            x, y = int(parts[1]), int(parts[2])
            pyautogui.click(x, y)
            print(f"mouse-clicked {x},{y}")
    if rc != 0:
        sys.exit(rc)


def cmd_uia_setvalue(args):
    rc, out_txt, err_txt = _run_uia("setvalue", target=args.target, name=args.name, text=args.text)
    print(out_txt, end="")
    if err_txt.strip():
        print(err_txt, file=sys.stderr)
    if rc != 0:
        sys.exit(rc)


def build_parser():
    p = argparse.ArgumentParser(prog="screen_control", description="Screen control for agents")
    p.add_argument("--json", action="store_true", help="JSON output")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("size").set_defaults(func=cmd_size)
    sub.add_parser("pos").set_defaults(func=cmd_pos)

    s = sub.add_parser("screenshot")
    s.add_argument("--out", default=None)
    s.add_argument("--region", default=None, help="x,y,w,h")
    s.add_argument("--monitor", type=int, default=None)
    s.set_defaults(func=cmd_screenshot)

    m = sub.add_parser("move")
    m.add_argument("x", type=int)
    m.add_argument("y", type=int)
    m.add_argument("--duration", type=float, default=0.1)
    m.set_defaults(func=cmd_move)

    c = sub.add_parser("click")
    c.add_argument("x", type=int, nargs="?")
    c.add_argument("y", type=int, nargs="?")
    c.add_argument("--button", default="left")
    c.add_argument("--clicks", type=int, default=1)
    c.add_argument("--interval", type=float, default=0.1)
    c.set_defaults(func=cmd_click)

    d = sub.add_parser("doubleclick")
    d.add_argument("x", type=int, nargs="?")
    d.add_argument("y", type=int, nargs="?")
    d.add_argument("--button", default="left")
    d.set_defaults(func=cmd_doubleclick)

    dr = sub.add_parser("drag")
    dr.add_argument("x1", type=int)
    dr.add_argument("y1", type=int)
    dr.add_argument("x2", type=int)
    dr.add_argument("y2", type=int)
    dr.add_argument("--duration", type=float, default=0.2)
    dr.add_argument("--button", default="left")
    dr.set_defaults(func=cmd_drag)

    sc = sub.add_parser("scroll")
    sc.add_argument("amount", type=int)
    sc.add_argument("--x", type=int, default=None)
    sc.add_argument("--y", type=int, default=None)
    sc.set_defaults(func=cmd_scroll)

    t = sub.add_parser("type")
    t.add_argument("text")
    t.add_argument("--interval", type=float, default=0.02)
    t.set_defaults(func=cmd_type)

    k = sub.add_parser("key")
    k.add_argument("key")
    k.set_defaults(func=cmd_key)

    h = sub.add_parser("hotkey")
    h.add_argument("combo")
    h.set_defaults(func=cmd_hotkey)

    f = sub.add_parser("find-image")
    f.add_argument("image")
    f.add_argument("--confidence", type=float, default=0.9)
    f.add_argument("--region", default=None)
    f.set_defaults(func=cmd_find_image)

    w = sub.add_parser("wait-image")
    w.add_argument("image")
    w.add_argument("--timeout", type=float, default=10.0)
    w.add_argument("--interval", type=float, default=0.5)
    w.add_argument("--confidence", type=float, default=0.9)
    w.add_argument("--region", default=None)
    w.set_defaults(func=cmd_wait_image)

    wn = sub.add_parser("windows")
    wn.add_argument("--title", default=None)
    wn.set_defaults(func=cmd_windows)

    a = sub.add_parser("activate")
    a.add_argument("title")
    a.set_defaults(func=cmd_activate)

    cl = sub.add_parser("clipboard")
    cl.add_argument("action", choices=["get", "set"])
    cl.add_argument("text", nargs="?")
    cl.set_defaults(func=cmd_clipboard)

    sub.add_parser("monitors").set_defaults(func=cmd_monitors)

    ud = sub.add_parser("uia-dump")
    ud.add_argument("target")
    ud.add_argument("--depth", type=int, default=4)
    ud.set_defaults(func=cmd_uia_dump)

    uf = sub.add_parser("uia-find")
    uf.add_argument("target")
    uf.add_argument("name")
    uf.set_defaults(func=cmd_uia_find)

    uc = sub.add_parser("uia-click")
    uc.add_argument("target")
    uc.add_argument("name")
    uc.set_defaults(func=cmd_uia_click)

    us = sub.add_parser("uia-setvalue")
    us.add_argument("target")
    us.add_argument("name")
    us.add_argument("text")
    us.set_defaults(func=cmd_uia_setvalue)

    # --- background / second-cursor control ---
    bc = sub.add_parser("bg-click")
    bc.add_argument("target")
    bc.add_argument("x", type=int, nargs="?")
    bc.add_argument("y", type=int, nargs="?")
    bc.add_argument("--button", default="left")
    bc.add_argument("--clicks", type=int, default=1)
    bc.add_argument("--double", action="store_true")
    bc.set_defaults(func=cmd_bg_click)

    bt = sub.add_parser("bg-type")
    bt.add_argument("target")
    bt.add_argument("text")
    bt.set_defaults(func=cmd_bg_type)

    bst = sub.add_parser("bg-settext")
    bst.add_argument("target")
    bst.add_argument("text")
    bst.set_defaults(func=cmd_bg_settext)

    bk = sub.add_parser("bg-key")
    bk.add_argument("target")
    bk.add_argument("key")
    bk.set_defaults(func=cmd_bg_key)

    bh = sub.add_parser("bg-hotkey")
    bh.add_argument("target")
    bh.add_argument("combo")
    bh.set_defaults(func=cmd_bg_hotkey)

    bs = sub.add_parser("bg-scroll")
    bs.add_argument("target")
    bs.add_argument("amount", type=int)
    bs.add_argument("--x", type=int, default=None)
    bs.add_argument("--y", type=int, default=None)
    bs.set_defaults(func=cmd_bg_scroll)

    vm = sub.add_parser("vc-move")
    vm.add_argument("target")
    vm.add_argument("x", type=int)
    vm.add_argument("y", type=int)
    vm.set_defaults(func=cmd_vc_move)

    vcc = sub.add_parser("vc-click")
    vcc.add_argument("target")
    vcc.add_argument("--button", default="left")
    vcc.add_argument("--clicks", type=int, default=1)
    vcc.add_argument("--double", action="store_true")
    vcc.set_defaults(func=cmd_vc_click)

    vt = sub.add_parser("vc-type")
    vt.add_argument("target")
    vt.add_argument("text")
    vt.set_defaults(func=cmd_vc_type)

    return p


def main():
    parser = build_parser()
    args = parser.parse_args()
    try:
        args.func(args)
    except pyautogui.FailSafeException:
        print("ABORTED: fail-safe triggered (mouse moved to corner).", file=sys.stderr)
        sys.exit(130)
    except Exception as e:
        print(f"ERROR: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
