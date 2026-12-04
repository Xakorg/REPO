import time
import threading
from pynput.mouse import Button, Controller
from pynput.keyboard import Listener, KeyCode

# --- Configuration ---
# Time delay between clicks in seconds (0.01 = 100 clicks per second)
DELAY = 0.01
BUTTON = Button.left

# Hotkeys (Use lower-case characters)
START_STOP_KEY = KeyCode(char='s') # Press 's' to start/stop clicking
EXIT_KEY = KeyCode(char='e')       # Press 'e' to close the program entirely

class AutoClicker(threading.Thread):
    def __init__(self, delay, button):
        super(AutoClicker, self).__init__()
        self.delay = delay
        self.button = button
        self.running = False
        self.program_running = True

    def start_clicking(self):
        self.running = True

    def stop_clicking(self):
        self.running = False

    def exit(self):
        self.stop_clicking()
        self.program_running = False

    def run(self):
        mouse = Controller()
        while self.program_running:
            while self.running:
                mouse.click(self.button)
                time.sleep(self.delay)
            time.sleep(0.1) # Small sleep when idle to prevent high CPU usage

# Initialize and start the clicker thread
click_thread = AutoClicker(DELAY, BUTTON)
click_thread.start()

def on_press(key):
    if key == START_STOP_KEY:
        if click_thread.running:
            click_thread.stop_clicking()
            print("[+] Paused")
        else:
            click_thread.start_clicking()
            print("[+] Clicking...")

    elif key == EXIT_KEY:
        click_thread.exit()
        listener.stop()
        print("[+] Program Exited")

# Listen for keyboard hotkeys
with Listener(on_press=on_press) as listener:
    listener.join()
