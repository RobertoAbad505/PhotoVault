"""High-level read-only analysis entry point."""

from typing import Callable, Iterable, Optional

from photovault.core.duplicates import find_exact_duplicates
from photovault.core.models import AnalysisResult
from photovault.core.scanner import ProgressCallback, scan_locations
from photovault.platform.filesystem import FilesystemAdapter, LocalFilesystemAdapter

HashProgressCallback = Callable[[int, int, str], None]


def analyze_locations(
    locations: Iterable[str],
    adapter: Optional[FilesystemAdapter] = None,
    on_progress: Optional[ProgressCallback] = None,
    on_hash_progress: Optional[HashProgressCallback] = None,
) -> AnalysisResult:
    """Scan locations and find byte-for-byte duplicates without changing files."""
    scan = scan_locations(locations, adapter=adapter, on_progress=on_progress)
    groups, hash_issues = find_exact_duplicates(scan.files, on_progress=on_hash_progress)
    return AnalysisResult(scan, groups, hash_issues)
