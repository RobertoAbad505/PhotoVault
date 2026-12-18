# PhotoVault

PhotoVault is a cross-platform, read-only tool for cataloging selected photo storage locations and finding exact duplicate files. It treats files as bytes, so camera RAW formats can be scanned and compared without decoding them.

The reusable Python backend is separate from its command-line and local web front ends. Native macOS and Windows applications can be added later and reuse the same core.

## Requirements

- Python 3.9 or newer
- macOS or Windows (Linux can also run the current core)

The local web interface uses FastAPI, Uvicorn, and Pillow. Duplicate detection itself works on file bytes and does not need image-decoding support.

Install the web interface dependencies in a virtual environment:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

On Windows PowerShell, activate with `.venv\Scripts\Activate.ps1` instead of the `source` command.

## Run a scan

Pass one or more files or folders. A mounted external drive can be scanned by passing its mount path.

```bash
python3 run.py "/path/to/photos" "/Volumes/Backup/Photos"
```

On Windows:

```powershell
py run.py "D:\Photos" "E:\Backup\Photos"
```

PhotoVault scans all regular files, regardless of extension. It hashes same-size candidates with SHA-256 and reports exact byte-for-byte matches. It does not move, rename, or delete files.

To start the local web interface:

```bash
python3 run.py --web
```

The page opens at `http://127.0.0.1:8765`. Choose source folders with the native folder picker or enter one path per line; mounted disks work by their mount paths. The optional path memory stores source and destination paths in this browser profile. Scans and plans stay in memory until you start another scan or close the app. The browser interface shows previews when Pillow can decode a format, and you can download the current report as JSON.

Choose **Prepare an import plan** to select an output folder, filter by file type, and choose which copy to import from each exact-duplicate group. The preview preserves each source folder and its relative subfolders. **Delete source files after import** marks selected files as candidates for the OS Trash after a later import is successfully verified. The current version only previews this plan; it does not copy or move files.

For camera RAW previews, install the optional decoder set:

```bash
pip install -r requirements-raw-preview.txt
```

RAW duplicate detection works without this optional preview package. Some camera formats may not render a preview even with it installed.

To save a detailed JSON report from the command line:

```bash
python3 run.py "/path/to/photos" --json-out reports/photovault-report.json
```

The report indicates whether the scan completed and includes traversal and hashing issues. Review those issues before relying on duplicate totals; inaccessible or disconnected paths can make a scan incomplete.

## Backend API

The backend is separate from the CLI and can be used by future interfaces:

```python
from photovault.core import analyze_locations, build_report

result = analyze_locations(["/path/to/photos", "/Volumes/Backup/Photos"])
report = build_report(result)
```

`LocalFilesystemAdapter` provides cross-platform access to user-selected local paths. It skips symbolic links. Generated reports belong in `reports/`, which is ignored by Git. Future adapters can provide other file sources while preserving the same analysis and report interfaces.
