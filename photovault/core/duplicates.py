"""Exact duplicate detection using SHA-256 content hashes."""

import hashlib
import os
from collections import defaultdict
from typing import Callable, DefaultDict, List, Optional, Tuple

from photovault.core.models import DuplicateGroup, ScanIssue, ScannedFile

CHUNK_SIZE = 1024 * 1024
HashProgressCallback = Callable[[int, int, str], None]


def _file_signature(path: str) -> Tuple[int, int]:
    stat = os.stat(path, follow_symlinks=False)
    modified_ns = getattr(stat, "st_mtime_ns", int(stat.st_mtime * 1_000_000_000))
    return stat.st_size, modified_ns


def _hash_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file_handle:
        for chunk in iter(lambda: file_handle.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def find_exact_duplicates(
    files: Tuple[ScannedFile, ...],
    on_progress: Optional[HashProgressCallback] = None,
) -> Tuple[Tuple[DuplicateGroup, ...], Tuple[ScanIssue, ...]]:
    """Return verified duplicate groups and files that could not be checked.

    File size narrows the candidates first. A file is excluded from matching
    if its size or modification time changed since the scan, or if hashing
    fails, so the report does not claim a result based on stale scan data.
    """
    by_size: DefaultDict[int, List[ScannedFile]] = defaultdict(list)
    for scanned_file in files:
        by_size[scanned_file.size].append(scanned_file)

    by_hash: DefaultDict[Tuple[int, str], List[ScannedFile]] = defaultdict(list)
    issues: List[ScanIssue] = []
    total_candidates = sum(
        len(candidates) for candidates in by_size.values() if len(candidates) > 1
    )
    processed_candidates = 0

    for size, candidates in by_size.items():
        if len(candidates) < 2:
            continue
        for scanned_file in candidates:
            try:
                if _file_signature(scanned_file.path) != (
                    scanned_file.size,
                    scanned_file.modified_ns,
                ):
                    raise OSError("File changed after scanning; rescan before comparing")
                file_hash = _hash_file(scanned_file.path)
                if _file_signature(scanned_file.path) != (
                    scanned_file.size,
                    scanned_file.modified_ns,
                ):
                    raise OSError("File changed while it was being hashed; rescan before comparing")
                by_hash[(size, file_hash)].append(scanned_file)
            except OSError as error:
                issues.append(ScanIssue(scanned_file.path, str(error)))
            finally:
                processed_candidates += 1
                if on_progress is not None:
                    on_progress(
                        processed_candidates,
                        total_candidates,
                        scanned_file.path,
                    )

    groups = [
        DuplicateGroup(sha256=digest, size=size, files=tuple(members))
        for (size, digest), members in by_hash.items()
        if len(members) > 1
    ]
    groups.sort(key=lambda group: (group.size, group.sha256))
    return tuple(groups), tuple(issues)
