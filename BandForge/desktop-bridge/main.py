r"""BandForge PC Bridge entry point.

This is the runnable file when you cannot (or do not want to) launch the
PyInstaller EXE. It delegates to bandforge_pc_agent.main() in this folder,
so all flags are identical:

    python main.py                # start the bridge
    python main.py --version      # print version and exit
    python main.py --selftest     # exercise volume/stats/HTTP/WebSocket

On this PC use the full interpreter path if `python` opens the Store stub:
    & "$env:LOCALAPPDATA\Programs\Python\Python314\python.exe" main.py --selftest
"""

import sys

from bandforge_pc_agent import main

if __name__ == "__main__":
    sys.exit(main())
