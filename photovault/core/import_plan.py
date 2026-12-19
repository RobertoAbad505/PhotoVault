"""Build and execute a verified, reviewable photo import plan."""

import hashlib
import os
import re
import shutil
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple

import exifread
from send2trash import send2trash

from photovault.core.models import AnalysisResult, ScannedFile

CHUNK_SIZE = 1024 * 1024
PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".tif", ".tiff", ".bmp", ".heic", ".heif", ".webp", ".avif", ".jxl", ".3fr", ".arw", ".cr2", ".cr3", ".crw", ".dcr", ".dng", ".erf", ".fff", ".iiq", ".k25", ".kdc", ".mef", ".mos", ".mrw", ".nef", ".nrw", ".orf", ".pef", ".raf", ".raw", ".rw2", ".rwl", ".sr2", ".srf", ".x3f"}
VIDEO_EXTENSIONS = {".3gp", ".asf", ".avi", ".m2ts", ".m4v", ".mkv", ".mod", ".mov", ".mp4", ".mpeg", ".mpg", ".mts", ".ogv", ".ts", ".vob", ".webm", ".wmv"}
AUDIO_EXTENSIONS = {".aac", ".aiff", ".alac", ".flac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".wma"}
SIDECAR_EXTENSIONS = {".aae", ".dop", ".pp3", ".thm", ".xmp"}
MULTIMEDIA_EXTENSIONS = PHOTO_EXTENSIONS | VIDEO_EXTENSIONS | AUDIO_EXTENSIONS


def _is_within(child: Path, parent: Path) -> bool:
    try:
        return os.path.commonpath([os.path.normcase(str(child)), os.path.normcase(str(parent))]) == os.path.normcase(str(parent))
    except ValueError:
        return False


def _extension(path: str) -> str:
    return Path(path).suffix.lower() or "(no extension)"


def _category(path: str) -> str:
    extension = Path(path).suffix.lower()
    if extension in SIDECAR_EXTENSIONS:
        return "sidecar"
    if extension in PHOTO_EXTENSIONS:
        return "photo"
    if extension in VIDEO_EXTENSIONS:
        return "video"
    if extension in AUDIO_EXTENSIONS:
        return "audio"
    return "other"


def _duplicate_bucket(path: str) -> str:
    extension = Path(path).suffix.lower()
    category = _category(path)
    if category in {"photo", "video", "audio"}:
        return category
    if extension in SIDECAR_EXTENSIONS:
        return "sidecar:{}".format(extension)
    return "other:{}".format(extension or "(no extension)")


def _source_root_for(path: Path, roots: List[Path]) -> Path:
    matches = [root for root in roots if path == root or _is_within(path, root)]
    if not matches:
        raise ValueError("Could not map a scanned file to a selected source folder")
    return max(matches, key=lambda root: len(root.parts))


def _relative_source_path(path: Path, roots: List[Path]) -> Path:
    root = _source_root_for(path, roots)
    return Path(path.name) if path == root else path.relative_to(root)


def _non_multimedia_folder(extension: str) -> str:
    value = extension.lstrip(".") if extension != "(no extension)" else "no-extension"
    return _safe_component(value.casefold())


def _safe_component(value: str) -> str:
    value = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", value).strip(" .")
    value = value[:100] or "UnknownCamera"
    if re.fullmatch(r"(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", value):
        value = "_" + value
    return value


def _metadata(path: str, fallback_name: str, read_exif: bool = True) -> Tuple[str, str, str, str, str]:
    """Return YYYY, MM, camera and metadata provenance for a media file."""
    file_path = Path(path)
    date_value = None
    camera = None
    if read_exif:
        try:
            with file_path.open("rb") as handle:
                tags = exifread.process_file(handle, details=False, strict=True)
            for key in ("EXIF DateTimeOriginal", "EXIF DateTimeDigitized", "Image DateTime"):
                if tags.get(key):
                    date_value = datetime.strptime(str(tags[key]), "%Y:%m:%d %H:%M:%S")
                    break
            make = str(tags.get("Image Make", "")).strip()
            model = str(tags.get("Image Model", "")).strip()
            camera = " ".join(value for value in (make, model) if value)
        except Exception:
            pass
    if date_value is None:
        try:
            date_value = datetime.fromtimestamp(file_path.stat().st_mtime)
        except OSError as error:
            raise ValueError("Could not read media date for {}: {}".format(path, error)) from error
        date_source = "file_modified_time"
    else:
        date_source = "exif_capture_time"
    if not camera:
        camera = fallback_name.strip()
        camera_source = "import_name" if camera else "unknown_camera"
    else:
        camera_source = "exif_camera"
    return date_value.strftime("%Y"), date_value.strftime("%m"), _safe_component(camera), date_source, camera_source


def _sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _signature(path: str) -> Tuple[int, int]:
    info = os.stat(path, follow_symlinks=False)
    return info.st_size, getattr(info, "st_mtime_ns", int(info.st_mtime * 1_000_000_000))


def build_import_plan(
    result: AnalysisResult,
    destination: str,
    extensions: Optional[Iterable[str]] = None,
    preferred_files: Optional[Dict[int, int]] = None,
    delete_after_import: bool = False,
    import_name: str = "",
) -> Dict[str, Any]:
    """Create a dry run. It reads metadata and hashes sources, but writes nothing."""
    if not result.scan.files:
        raise ValueError("The scan contains no files to import")
    if result.scan.issues or result.hash_issues:
        raise ValueError("The scan is incomplete; rescan or review its issues first")
    if not destination or not destination.strip():
        raise ValueError("Choose an output folder")
    destination_path = Path(destination).expanduser().resolve(strict=False)
    if destination_path.exists() and not destination_path.is_dir():
        raise ValueError("The destination exists and is not a folder")
    roots = list(dict.fromkeys(Path(raw).resolve(strict=False) for raw in result.scan.roots))
    for root in roots:
        if _is_within(destination_path, root) or _is_within(root, destination_path):
            raise ValueError("The destination and a source location cannot contain one another")

    allowed = {value.lower() for value in extensions} if extensions is not None else None
    included = lambda item: allowed is None or _extension(item.path) in allowed
    scan_items = {item.path: item for item in result.scan.files}
    duplicate_membership: Dict[str, int] = {}
    hash_by_path: Dict[str, str] = {}
    preferences = preferred_files or {}
    chosen: Dict[str, Tuple[ScannedFile, Optional[int]]] = {}
    skipped: List[Dict[str, Any]] = []
    selected_by_source: Dict[str, str] = {}
    for group_index, group in enumerate(result.duplicate_groups):
        buckets: Dict[str, List[ScannedFile]] = {}
        for member in group.files:
            duplicate_membership[member.path] = group_index
            hash_by_path[member.path] = group.sha256
            buckets.setdefault(_duplicate_bucket(member.path), []).append(member)
        for bucket_members in buckets.values():
            eligible = [member for member in bucket_members if included(member)]
            if not eligible:
                continue
            selected_index = preferences.get(group_index)
            selected = eligible[0]
            if selected_index is not None and 0 <= selected_index < len(group.files):
                requested = group.files[selected_index]
                if requested in eligible:
                    selected = requested
            chosen[selected.path] = (selected, group_index)
            for member in eligible:
                selected_by_source[member.path] = selected.path
                if member.path != selected.path:
                    skipped.append({"source": member.path, "same_as": selected.path,
                                    "duplicate_group": group_index, "size_bytes": member.size})
    for item in result.scan.files:
        if included(item) and item.path not in duplicate_membership:
            chosen[item.path] = (item, None)
            selected_by_source[item.path] = item.path

    items: List[Dict[str, Any]] = []
    occupied: Set[str] = set()
    multimedia_destinations: Dict[str, str] = {}
    multimedia_choice: Dict[str, str] = {}
    for item in result.scan.files:
        if included(item) and Path(item.path).suffix.lower() in MULTIMEDIA_EXTENSIONS:
            multimedia_choice[item.path] = selected_by_source.get(item.path, item.path)

    def reserve_target(target: Path) -> Path:
        base, suffix = target.stem, target.suffix
        counter = 2
        candidate = target
        while str(candidate).casefold() in occupied:
            candidate = target.with_name("{} ({}){}".format(base, counter, suffix))
            counter += 1
        occupied.add(str(candidate).casefold())
        return candidate

    def media_folder(source: str) -> Tuple[Path, str, str, str, str]:
        suffix = Path(source).suffix.lower()
        is_photo = suffix in PHOTO_EXTENSIONS
        year, month, camera, date_source, camera_source = _metadata(source, import_name, read_exif=is_photo)
        if camera_source == "unknown_camera":
            raise ValueError("Camera metadata is missing. Enter an import name (for example, HikeInOrizaba) to build the plan")
        return destination_path / year / month / camera, year, month, date_source, camera_source

    for source in multimedia_choice.values():
        if source not in multimedia_destinations:
            folder, _, _, _, _ = media_folder(source)
            multimedia_destinations[source] = str(folder)
    # Map every byte-identical media copy to the selected copy's organized folder.
    for source, keeper in multimedia_choice.items():
        multimedia_destinations[source] = multimedia_destinations[keeper]

    for source, (item, group_index) in chosen.items():
        extension = _extension(source)
        category = _category(source)
        matched_media = None
        if category == "sidecar":
            sidecar_path = Path(source)
            possible_media = [
                media for media in scan_items.values()
                if Path(media.path).parent == sidecar_path.parent
                and (
                    Path(media.path).stem.casefold() == sidecar_path.stem.casefold()
                    or Path(media.path).name.casefold() == sidecar_path.stem.casefold()
                )
                and Path(media.path).suffix.lower() in MULTIMEDIA_EXTENSIONS
                and media.path in multimedia_destinations
            ]
            if possible_media:
                possible_media.sort(key=lambda media: (media.path != multimedia_choice.get(media.path, media.path), media.path.casefold()))
                matched_media = possible_media[0].path
                folder = Path(multimedia_destinations[matched_media])
                metadata_source = "matched_media_sidecar"
            else:
                folder = destination_path / "no-multimedia" / _non_multimedia_folder(extension) / _relative_source_path(Path(source), roots).parent
                metadata_source = "source_folder_structure"
        elif Path(source).suffix.lower() in MULTIMEDIA_EXTENSIONS:
            folder_text = multimedia_destinations[source]
            folder = Path(folder_text)
            _, year, month, date_source, camera_source = media_folder(multimedia_choice[source])
            metadata_source = "{} + {}".format(date_source, camera_source)
        else:
            relative = _relative_source_path(Path(source), roots)
            folder = destination_path / "no-multimedia" / _non_multimedia_folder(extension) / relative.parent
            metadata_source = "source_folder_structure"
        target = reserve_target(folder / Path(source).name)
        try:
            if _signature(source) != (item.size, item.modified_ns):
                raise ValueError("File changed since scan; rescan before importing: {}".format(source))
            actual_hash = _sha256(source)
            expected_hash = hash_by_path.get(source) or actual_hash
            if actual_hash != expected_hash:
                raise ValueError("Duplicate content changed since scan; rescan before importing: {}".format(source))
        except OSError as error:
            raise ValueError("Could not verify source file {}: {}".format(source, error)) from error
        destination_already_verified = False
        if target.exists():
            try:
                destination_already_verified = target.is_file() and not target.is_symlink() and _sha256(str(target)) == expected_hash
            except OSError:
                destination_already_verified = False
        items.append({"source": source, "destination": str(target), "size_bytes": item.size,
                      "sha256": expected_hash,
                      "category": category, "format": extension, "associated_media": matched_media,
                      "metadata_source": metadata_source, "duplicate_group": group_index,
                      "destination_already_verified": destination_already_verified,
                      "destination_conflict": (target.exists() or target.is_symlink()) and not destination_already_verified})
    items.sort(key=lambda entry: (entry["destination"].casefold(), entry["source"].casefold()))
    trash_candidates = [item.path for item in result.scan.files if included(item)] if delete_after_import else []
    return {"destination": str(destination_path), "organization": "multimedia: year/month/camera; other files: no-multimedia/format/source-folders",
            "import_name": import_name.strip(), "delete_after_import": bool(delete_after_import),
            "scan_files": len(result.scan.files), "filtered_out_files": sum(not included(i) for i in result.scan.files),
            "files_to_import": len(items), "bytes_to_import": sum(i["size_bytes"] for i in items),
            "duplicate_sources_avoided": len(skipped),
            "destination_conflicts": sum(i["destination_conflict"] for i in items),
            "source_trash_candidates": trash_candidates, "items": items,
            "skipped_duplicate_sources": skipped, "plan_only": True}


def execute_import(
    plan: Dict[str, Any],
    confirm_trash: bool = False,
    on_progress: Optional[Callable[[str, int, int, str], None]] = None,
) -> Dict[str, Any]:
    """Copy and verify all planned files, then optionally send source files to OS Trash."""
    if plan.get("destination_conflicts"):
        raise ValueError("Destination conflicts must be resolved before importing; PhotoVault will not overwrite files")
    if plan.get("delete_after_import") and not confirm_trash:
        raise ValueError("Confirm moving source files to the system Trash")
    copied: List[str] = []
    already_present: List[str] = []
    created_destinations: List[str] = []
    temporary: List[str] = []
    try:
        # Preflight every source before creating destination directories.
        for index, item in enumerate(plan["items"], 1):
            if _sha256(item["source"]) != item["sha256"]:
                raise ValueError("Source content changed since plan was created: {}".format(item["source"]))
            destination = Path(item["destination"])
            if (destination.exists() or destination.is_symlink()) and (
                destination.is_symlink() or not destination.is_file()
                or _sha256(str(destination)) != item["sha256"]
            ):
                raise ValueError("Destination appeared or changed after plan was created: {}".format(item["destination"]))
            if on_progress:
                on_progress("verifying sources", index, len(plan["items"]), item["source"])
        for item in plan["items"]:
            source, destination = item["source"], Path(item["destination"])
            if destination.exists() or destination.is_symlink():
                if destination.is_symlink() or not destination.is_file() or _sha256(str(destination)) != item["sha256"]:
                    raise ValueError("Destination is no longer an identical verified copy: {}".format(destination))
                already_present.append(str(destination))
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            fd, temp_name = tempfile.mkstemp(prefix=".photovault-", suffix=".tmp", dir=str(destination.parent))
            os.close(fd)
            temporary.append(temp_name)
            shutil.copyfile(source, temp_name)
            if _sha256(temp_name) != item["sha256"]:
                raise ValueError("Copied file failed verification: {}".format(source))
            if _sha256(source) != item["sha256"]:
                raise ValueError("Source content changed while being copied: {}".format(source))
            # Exclusive creation ensures a late destination collision is never overwritten.
            with open(temp_name, "rb") as src, open(destination, "xb") as dst:
                created_destinations.append(str(destination))
                shutil.copyfileobj(src, dst, CHUNK_SIZE)
            copied.append(str(destination))
            if _sha256(str(destination)) != item["sha256"]:
                raise ValueError("Destination failed verification: {}".format(destination))
            os.unlink(temp_name)
            temporary.remove(temp_name)
            if on_progress:
                on_progress("copying and verifying", len(copied), len(plan["items"]), str(destination))
        trashed: List[str] = []
        trash_errors: List[Dict[str, str]] = []
        if plan.get("delete_after_import"):
            # Verify all source candidates, including duplicate copies, against the copied content.
            source_hashes = {entry["source"]: entry["sha256"] for entry in plan["items"]}
            for skipped in plan["skipped_duplicate_sources"]:
                source_hashes[skipped["source"]] = source_hashes[skipped["same_as"]]
            for path in plan["source_trash_candidates"]:
                if path not in source_hashes or _sha256(path) != source_hashes[path]:
                    raise ValueError("Source cleanup verification failed; no remaining sources were moved to Trash")
            if on_progress:
                on_progress("moving verified sources to system Trash", 0, len(plan["source_trash_candidates"]), "")
            for index, path in enumerate(plan["source_trash_candidates"], 1):
                try:
                    send2trash(path)
                    trashed.append(path)
                except OSError as error:
                    trash_errors.append({"path": path, "error": str(error)})
                except Exception as error:
                    trash_errors.append({"path": path, "error": str(error)})
                if on_progress:
                    on_progress("moving verified sources to system Trash", index, len(plan["source_trash_candidates"]), path)
        return {"status": "complete", "copied_files": copied, "trashed_sources": trashed,
                "already_present": already_present,
                "source_files_preserved": plan["scan_files"] - len(trashed),
                "trash_errors": trash_errors}
    except Exception:
        # Roll back destination files created by this attempt; source files remain untouched.
        for path in reversed(created_destinations):
            try:
                os.unlink(path)
            except OSError:
                pass
        raise
    finally:
        for temp_name in temporary:
            try:
                os.unlink(temp_name)
            except OSError:
                pass
