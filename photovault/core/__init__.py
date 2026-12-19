"""PhotoVault's reusable, platform-independent analysis core."""

from photovault.core.analysis import analyze_locations
from photovault.core.import_plan import build_import_plan, build_organization_plan, execute_import, execute_organization_plan
from photovault.core.models import AnalysisResult, DuplicateGroup, ScanIssue, ScanResult, ScannedFile
from photovault.core.report import build_report, report_json

__all__ = [
    "AnalysisResult",
    "DuplicateGroup",
    "ScanIssue",
    "ScanResult",
    "ScannedFile",
    "analyze_locations",
    "build_import_plan",
    "build_organization_plan",
    "execute_import",
    "execute_organization_plan",
    "build_report",
    "report_json",
]
