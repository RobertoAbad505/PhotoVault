"""Read-only preview of a filtered import and post-import cleanup."""

import os
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from photovault.core.models import AnalysisResult, ScannedFile


def _is_within(child: Path, parent: Path) -> bool:
    try:
        return os.path.commonpath(
            [os.path.normcase(str(child)), os.path.normcase(str(parent))]
        ) == os.path.normcase(str(parent))
    except ValueError:
        return False


def _extension(path: str) -> str:
    return Path(path).suffix.lower() or "(no extension)"


def _source_root_for(path: Path, roots: List[Path]) -> Path:
    matches = [root for root in roots if path == root or _is_within(path, root)]
    if not matches:
        raise ValueError("Could not map a scanned file to a selected source folder")
    return max(matches, key=lambda root: len(root.parts))


def _root_labels(roots: List[Path]) -> Dict[str, str]:
    labels: Dict[str, str] = {}
    used: Set[str] = set()
    for root in roots:
        label = root.name or root.parent.name or "source"
        if root.is_file():
            label = root.stem or root.parent.name or "source"
        name = label
        suffix = 2
        while os.path.normcase(name) in used:
            name = "{}_{}".format(label, suffix)
            suffix += 1
        used.add(os.path.normcase(name))
        labels[str(root)] = name
    return labels


def build_import_plan(
    result: AnalysisResult,
    destination: str,
    extensions: Optional[Iterable[str]] = None,
    preferred_files: Optional[Dict[int, int]] = None,
    delete_after_import: bool = False,
) -> Dict[str, Any]:
    """Build a preview only. This function never creates or moves files."""
    if not result.scan.files:
        raise ValueError("The scan contains no files to import")
    if result.scan.issues or result.hash_issues:
        raise ValueError("The scan is incomplete; rescan or review its issues first")
    if not destination or not destination.strip():
        raise ValueError("Choose an output folder")

    destination_path = Path(destination).expanduser().resolve(strict=False)
    if destination_path.exists() and not destination_path.is_dir():
        raise ValueError("The destination exists and is not a folder")

    roots: List[Path] = []
    seen_roots: Set[str] = set()
    for raw_root in result.scan.roots:
        root = Path(raw_root).resolve(strict=False)
        key = os.path.normcase(str(root))
        if key not in seen_roots:
            roots.append(root)
            seen_roots.add(key)

    for root in roots:
        if _is_within(destination_path, root) or _is_within(root, destination_path):
            raise ValueError("The destination and a source location cannot contain one another")

    allowed_extensions = None
    if extensions is not None:
        allowed_extensions = {value.lower() for value in extensions}

    root_labels = _root_labels(roots)

    def included(item: ScannedFile) -> bool:
        return allowed_extensions is None or _extension(item.path) in allowed_extensions

    def destination_for(item: ScannedFile) -> str:
        source_path = Path(item.path).resolve(strict=False)
        root = _source_root_for(source_path, roots)
        relative = Path(source_path.name) if source_path == root else source_path.relative_to(root)
        return str(destination_path / root_labels[str(root)] / relative)

    duplicate_membership: Dict[str, int] = {}
    for group_index, group in enumerate(result.duplicate_groups):
        for item in group.files:
            duplicate_membership[item.path] = group_index

    preferences = preferred_files or {}
    chosen_sources: Dict[str, Tuple[ScannedFile, Optional[int]]] = {}
    skipped_duplicates: List[Dict[str, Any]] = []

    for group_index, group in enumerate(result.duplicate_groups):
        eligible = [item for item in group.files if included(item)]
        if not eligible:
            continue
        selected_index = preferences.get(group_index)
        if selected_index is None:
            selected = eligible[0]
        else:
            if selected_index < 0 or selected_index >= len(group.files):
                raise ValueError("Invalid preferred copy selection in a duplicate group")
            selected = group.files[selected_index]
            if selected not in eligible:
                raise ValueError("The chosen copy is excluded by the file type filter")
        chosen_sources[selected.path] = (selected, group_index)
        for item in eligible:
            if item.path != selected.path:
                skipped_duplicates.append(
                    {
                        "source": item.path,
                        "same_as": selected.path,
                        "duplicate_group": group_index,
                        "size_bytes": item.size,
                    }
                )

    for item in result.scan.files:
        if included(item) and item.path not in duplicate_membership:
            chosen_sources[item.path] = (item, None)

    items: List[Dict[str, Any]] = []
    for source_path, (item, group_index) in chosen_sources.items():
        target = destination_for(item)
        items.append(
            {
                "source": source_path,
                "destination": target,
                "size_bytes": item.size,
                "duplicate_group": group_index,
                "destination_conflict": Path(target).exists(),
            }
        )
    items.sort(key=lambda entry: (entry["destination"].casefold(), entry["source"].casefold()))

    trash_candidates = (
        [item.path for item in result.scan.files if included(item)]
        if delete_after_import
        else []
    )
    return {
        "destination": str(destination_path),
        "organization": "Preserve each source folder and its relative subfolders",
        "delete_after_import": bool(delete_after_import),
        "scan_files": len(result.scan.files),
        "filtered_out_files": sum(1 for item in result.scan.files if not included(item)),
        "files_to_import": len(items),
        "bytes_to_import": sum(item["size_bytes"] for item in items),
        "duplicate_sources_avoided": len(skipped_duplicates),
        "destination_conflicts": sum(1 for item in items if item["destination_conflict"]),
        "source_trash_candidates": trash_candidates,
        "items": items,
        "skipped_duplicate_sources": skipped_duplicates,
        "plan_only": True,
    }
