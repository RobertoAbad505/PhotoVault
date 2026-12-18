"""JSON serialization for a portable, reviewable scan report."""

import json
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict

from photovault.core.models import AnalysisResult


def build_report(result: AnalysisResult) -> Dict[str, Any]:
    duplicate_file_count = sum(len(group.files) for group in result.duplicate_groups)
    extra_copy_count = sum(max(0, len(group.files) - 1) for group in result.duplicate_groups)
    reclaimable_bytes = sum(
        group.size * max(0, len(group.files) - 1)
        for group in result.duplicate_groups
    )
    file_types = defaultdict(lambda: {"count": 0, "total_bytes": 0})
    for item in result.scan.files:
        extension = Path(item.path).suffix.lower() or "(no extension)"
        file_types[extension]["count"] += 1
        file_types[extension]["total_bytes"] += item.size
    return {
        "report_version": 1,
        "scan": {
            "roots": list(result.scan.roots),
            "files_scanned": len(result.scan.files),
            "total_bytes": sum(item.size for item in result.scan.files),
            "complete": not result.scan.issues and not result.hash_issues,
            "issues": [
                {"path": issue.path, "message": issue.message}
                for issue in result.scan.issues
            ],
            "hash_issues": [
                {"path": issue.path, "message": issue.message}
                for issue in result.hash_issues
            ],
            "file_types": [
                {"extension": extension, **stats}
                for extension, stats in sorted(file_types.items())
            ],
        },
        "duplicates": {
            "group_count": len(result.duplicate_groups),
            "files_in_groups": duplicate_file_count,
            "extra_copies": extra_copy_count,
            "potentially_reclaimable_bytes": reclaimable_bytes,
            "groups": [
                {
                    "sha256": group.sha256,
                    "size_bytes": group.size,
                    "files": [item.path for item in group.files],
                }
                for group in result.duplicate_groups
            ],
        },
    }


def report_json(result: AnalysisResult, indent: int = 2) -> str:
    return json.dumps(build_report(result), indent=indent, ensure_ascii=False)
