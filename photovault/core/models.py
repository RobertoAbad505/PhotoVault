"""Data structures used by PhotoVault's read-only analysis core."""

from dataclasses import dataclass
from typing import Tuple


@dataclass(frozen=True)
class ScannedFile:
    """A regular file discovered at a selected location."""

    path: str
    size: int
    modified_ns: int


@dataclass(frozen=True)
class ScanIssue:
    """An issue that prevented a location or file from being fully scanned."""

    path: str
    message: str


@dataclass(frozen=True)
class ScanResult:
    roots: Tuple[str, ...]
    files: Tuple[ScannedFile, ...]
    issues: Tuple[ScanIssue, ...]


@dataclass(frozen=True)
class DuplicateGroup:
    """Files with identical content, grouped by a strong content hash."""

    sha256: str
    size: int
    files: Tuple[ScannedFile, ...]


@dataclass(frozen=True)
class AnalysisResult:
    scan: ScanResult
    duplicate_groups: Tuple[DuplicateGroup, ...]
    hash_issues: Tuple[ScanIssue, ...]
