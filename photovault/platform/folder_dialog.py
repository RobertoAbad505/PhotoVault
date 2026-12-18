"""Native directory picker adapters for the local web application."""

import os
import platform
import subprocess
from typing import Optional


def select_folder(purpose: str) -> Optional[str]:
    """Open a native folder picker and return a path, or None if cancelled."""
    if purpose not in {"source", "destination"}:
        raise ValueError("Folder picker purpose must be source or destination")

    prompt = (
        "Choose a source folder for PhotoVault"
        if purpose == "source"
        else "Choose the import destination for PhotoVault"
    )
    system = platform.system()

    if system == "Darwin":
        script = 'POSIX path of (choose folder with prompt "{}")'.format(prompt)
        completed = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=300,
        )
        if completed.returncode:
            if "-128" in completed.stderr or "User canceled" in completed.stderr:
                return None
            raise RuntimeError(completed.stderr.strip() or "The macOS folder picker failed")
        return completed.stdout.strip() or None

    if system == "Windows":
        script = r"""
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = $env:PHOTOVAULT_PICKER_PROMPT
$dialog.ShowNewFolderButton = $true
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dialog.SelectedPath
}
"""
        environment = dict(os.environ)
        environment["PHOTOVAULT_PICKER_PROMPT"] = prompt
        completed = subprocess.run(
            ["powershell.exe", "-NoProfile", "-STA", "-Command", script],
            capture_output=True,
            text=True,
            timeout=300,
            env=environment,
        )
        if completed.returncode:
            raise RuntimeError(completed.stderr.strip() or "The Windows folder picker failed")
        return completed.stdout.strip() or None

    try:
        import tkinter as tk
        from tkinter import filedialog
    except ImportError as error:
        raise RuntimeError("No native folder picker is available on this system") from error

    root = tk.Tk()
    root.withdraw()
    try:
        root.attributes("-topmost", True)
        return filedialog.askdirectory(title=prompt) or None
    finally:
        root.destroy()
