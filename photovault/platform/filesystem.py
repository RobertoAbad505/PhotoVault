"""Local filesystem adapter shared by the Windows and macOS front ends."""

import os
import stat
from pathlib import Path
from typing import Callable, Iterator, Optional, Protocol


class FilesystemAdapter(Protocol):
    """Contract for adapters that expose selected locations as file paths."""

    def iter_files(
        self,
        location: Path,
        on_error: Optional[Callable[[str, OSError], None]] = None,
    ) -> Iterator[Path]:
        ...


class LocalFilesystemAdapter:
    """Enumerate regular files from local paths selected by the user.

    This adapter intentionally treats file extensions as labels only. RAW files
    and other formats are scanned as opaque bytes, without image decoding.
    Symlinks are skipped to avoid unexpectedly traversing outside a selected
    folder or following directory cycles.
    """

    def iter_files(
        self,
        location: Path,
        on_error: Optional[Callable[[str, OSError], None]] = None,
    ) -> Iterator[Path]:
        location = Path(location).expanduser()

        if location.is_symlink():
            raise OSError("Symbolic links are not scanned; select the target path directly")
        if not location.exists():
            raise FileNotFoundError("Location does not exist")
        if location.is_file():
            yield location
            return
        if not location.is_dir():
            raise OSError("Location is not a regular file or directory")

        def report_error(error: OSError) -> None:
            if on_error is not None:
                on_error(getattr(error, "filename", None) or str(location), error)

        for root, directories, filenames in os.walk(
            str(location), topdown=True, followlinks=False, onerror=report_error
        ):
            current = Path(root)
            directories[:] = [
                name for name in directories
                if not (current / name).is_symlink()
            ]
            for filename in filenames:
                candidate = current / filename
                try:
                    metadata = candidate.lstat()
                    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode):
                        continue
                except OSError as error:
                    report_error(error)
                    continue
                yield candidate
