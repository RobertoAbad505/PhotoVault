"""Read-only filesystem scanning."""

import os
from pathlib import Path
from typing import Callable, Iterable, List, Optional, Set, Tuple

from photovault.core.models import ScanIssue, ScanResult, ScannedFile
from photovault.platform.filesystem import FilesystemAdapter, LocalFilesystemAdapter

ProgressCallback = Callable[[int, str], None]
SYSTEM_FILE_NAMES = {".ds_store", "thumbs.db", "desktop.ini", "ehthumbs.db"}
SYSTEM_DIRECTORY_NAMES = {
    ".spotlight-v100", ".trashes", ".fseventsd", ".temporaryitems",
    "$recycle.bin", "system volume information",
}


def _is_system_artifact(path: Path) -> bool:
    if path.name.casefold() in SYSTEM_FILE_NAMES or path.name.startswith("._"):
        return True
    return any(part.casefold() in SYSTEM_DIRECTORY_NAMES for part in path.parts)


def scan_locations(
    locations: Iterable[str],
    adapter: Optional[FilesystemAdapter] = None,
    on_progress: Optional[ProgressCallback] = None,
) -> ScanResult:
    """Scan selected files and folders without modifying them.

    Regular files are included regardless of extension except common OS
    metadata files and system directories. Repeated overlapping paths are
    recorded only once.
    """
    filesystem = adapter or LocalFilesystemAdapter()
    roots: List[str] = []
    files: List[ScannedFile] = []
    issues: List[ScanIssue] = []
    seen: Set[str] = set()

    for raw_location in locations:
        location = Path(raw_location).expanduser()
        try:
            resolved_root = location.resolve(strict=True)
        except OSError as error:
            roots.append(str(location.absolute()))
            issues.append(ScanIssue(str(location), str(error)))
            continue

        roots.append(str(resolved_root))

        def record_walk_error(path: str, error: OSError) -> None:
            issues.append(ScanIssue(path, str(error)))

        try:
            for candidate in filesystem.iter_files(location, record_walk_error):
                if _is_system_artifact(candidate):
                    continue
                try:
                    resolved_path = candidate.resolve(strict=True)
                    key = os.path.normcase(str(resolved_path))
                    if key in seen:
                        continue
                    stat = candidate.stat()
                    if not candidate.is_file() or candidate.is_symlink():
                        continue
                except OSError as error:
                    issues.append(ScanIssue(str(candidate), str(error)))
                    continue

                seen.add(key)
                files.append(
                    ScannedFile(
                        path=str(resolved_path),
                        size=stat.st_size,
                        modified_ns=getattr(
                            stat, "st_mtime_ns", int(stat.st_mtime * 1_000_000_000)
                        ),
                    )
                )
                if on_progress is not None:
                    on_progress(len(files), str(resolved_path))
        except OSError as error:
            issues.append(ScanIssue(str(location), str(error)))

    return ScanResult(tuple(roots), tuple(files), tuple(issues))
