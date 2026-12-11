@echo off
rem BandForge Desktop - PyInstaller onefile build
rem Ensure customtkinter/pystray/Pillow etc. are installed first
pip install -q -r requirements.txt

rem Build the single-file EXE with no console window
pyinstaller --onefile --noconsole --name BandForgeDesktop bandforge_desktop.py

echo Build complete. EXE is in dist\BandForgeDesktop.exe
pause