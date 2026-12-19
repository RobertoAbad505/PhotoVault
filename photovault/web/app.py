"""Local-only API and static web front end for PhotoVault."""

import threading
import subprocess
import uuid
import mimetypes
from pathlib import Path
from typing import Any, Dict, List

from fastapi import BackgroundTasks, FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from photovault.core import analyze_locations, build_import_plan, build_organization_plan, build_report, execute_import, execute_organization_plan
from photovault.core.models import AnalysisResult
from photovault.platform.folder_dialog import select_folder
from photovault.web.preview import PreviewUnavailable, render_preview

STATIC_DIR = Path(__file__).parent / "static"
STATE_LOCK = threading.RLock()
CURRENT_SCAN: Dict[str, Any] = {
    "id": None,
    "status": "idle",
    "stage": None,
    "files_scanned": 0,
    "hash_candidates": 0,
    "hash_total": 0,
    "current_path": None,
    "result": None,
    "report": None,
    "error": None,
}
IMPORT_PLANS: Dict[str, Dict[str, Any]] = {}
CURRENT_IMPORT: Dict[str, Any] = {"id": None, "scan_id": None, "status": "idle", "stage": None, "completed": 0, "total": 0, "current_path": None, "result": None, "error": None}

app = FastAPI(
    title="PhotoVault Local",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["127.0.0.1", "localhost", "::1"],
)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class ScanRequest(BaseModel):
    locations: List[str] = Field(min_items=1, max_items=32)


class ImportPlanRequest(BaseModel):
    destination: str
    extensions: List[str] = Field(default_factory=list)
    preferred_files: Dict[int, int] = Field(default_factory=dict)
    delete_after_import: bool = False
    import_name: str = ""


class ImportExecuteRequest(BaseModel):
    plan_id: str
    confirm_trash: bool = False


class OrganizationPlanRequest(BaseModel):
    source: str
    destination: str = ""
    extensions: List[str] = Field(default_factory=list)
    preferred_files: Dict[int, int] = Field(default_factory=dict)
    delete_duplicates: bool = False
    import_name: str = ""


def _scan_in_background(scan_id: str, locations: List[str]) -> None:
    def stage_progress(count: int, total: int, path: str) -> None:
        with STATE_LOCK:
            if CURRENT_SCAN["id"] == scan_id:
                CURRENT_SCAN["stage"] = "hashing"
                CURRENT_SCAN["hash_candidates"] = count
                CURRENT_SCAN["hash_total"] = total
                CURRENT_SCAN["current_path"] = path

    def progress(count: int, path: str) -> None:
        with STATE_LOCK:
            if CURRENT_SCAN["id"] == scan_id:
                CURRENT_SCAN["stage"] = "scanning"
                CURRENT_SCAN["files_scanned"] = count
                CURRENT_SCAN["current_path"] = path

    try:
        result = analyze_locations(
            locations,
            on_progress=progress,
            on_hash_progress=stage_progress,
        )
        report = build_report(result)
        with STATE_LOCK:
            if CURRENT_SCAN["id"] == scan_id:
                CURRENT_SCAN["result"] = result
                CURRENT_SCAN["report"] = report
                CURRENT_SCAN["status"] = "complete"
                CURRENT_SCAN["stage"] = "complete"
                CURRENT_SCAN["current_path"] = None
    except Exception as error:
        with STATE_LOCK:
            if CURRENT_SCAN["id"] == scan_id:
                CURRENT_SCAN["status"] = "failed"
                CURRENT_SCAN["stage"] = "failed"
                CURRENT_SCAN["error"] = str(error)
                CURRENT_SCAN["current_path"] = None


def _require_scan(scan_id: str) -> AnalysisResult:
    with STATE_LOCK:
        if CURRENT_SCAN["id"] != scan_id or CURRENT_SCAN["result"] is None:
            raise HTTPException(status_code=404, detail="Scan report is not available")
        return CURRENT_SCAN["result"]


def _run_import(import_id: str, plan_id: str, confirm_trash: bool) -> None:
    def progress(stage: str, completed: int, total: int, path: str) -> None:
        with STATE_LOCK:
            if CURRENT_IMPORT["id"] == import_id:
                CURRENT_IMPORT.update(stage=stage, completed=completed, total=total, current_path=path)
    try:
        plan = IMPORT_PLANS[plan_id]
        if plan.get("mode") == "organize-in-place":
            result = execute_organization_plan(plan, confirm_trash=confirm_trash, on_progress=progress)
        elif plan.get("mode") == "organize-copy":
            raise ValueError("Organized-copy execution is not available yet")
        else:
            result = execute_import(plan, confirm_trash=confirm_trash, on_progress=progress)
        with STATE_LOCK:
            if CURRENT_IMPORT["id"] == import_id:
                CURRENT_IMPORT.update(status="complete", stage="complete", result=result, error=None)
    except Exception as error:
        with STATE_LOCK:
            if CURRENT_IMPORT["id"] == import_id:
                CURRENT_IMPORT.update(status="failed", stage="failed", error=str(error))


@app.get("/")
def home() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/dialog/folder")
def folder_dialog(kind: str) -> Dict[str, Any]:
    if kind not in {"source", "destination"}:
        raise HTTPException(status_code=422, detail="kind must be source or destination")
    try:
        selected_path = select_folder(kind)
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        raise HTTPException(status_code=501, detail=str(error)) from error
    return {"path": selected_path, "cancelled": selected_path is None}


@app.post("/api/scans", status_code=202)
def start_scan(request: ScanRequest, background_tasks: BackgroundTasks) -> Dict[str, str]:
    locations = [location.strip() for location in request.locations if location.strip()]
    if not locations:
        raise HTTPException(status_code=422, detail="Enter at least one folder or file path")

    with STATE_LOCK:
        if CURRENT_IMPORT["status"] == "running":
            raise HTTPException(status_code=409, detail="Wait for the import to finish before starting another scan")
        if CURRENT_SCAN["status"] == "running":
            raise HTTPException(status_code=409, detail="A scan is already running")
        IMPORT_PLANS.clear()
        scan_id = uuid.uuid4().hex
        CURRENT_SCAN.update(
            {
                "id": scan_id,
                "status": "running",
                "stage": "scanning",
                "files_scanned": 0,
                "hash_candidates": 0,
                "hash_total": 0,
                "current_path": None,
                "result": None,
                "report": None,
                "error": None,
            }
        )
    background_tasks.add_task(_scan_in_background, scan_id, locations)
    return {"scan_id": scan_id, "status": "running"}


@app.get("/api/scans/{scan_id}")
def scan_status(scan_id: str) -> Dict[str, Any]:
    with STATE_LOCK:
        if CURRENT_SCAN["id"] != scan_id:
            raise HTTPException(status_code=404, detail="Scan not found")
        report = CURRENT_SCAN["report"]
        summary = None
        if report is not None:
            summary = {
                "files_scanned": report["scan"]["files_scanned"],
                "complete": report["scan"]["complete"],
                "duplicate_groups": report["duplicates"]["group_count"],
                "extra_copies": report["duplicates"]["extra_copies"],
                "potentially_reclaimable_bytes": report["duplicates"][
                    "potentially_reclaimable_bytes"
                ],
            }
        return {
            "scan_id": scan_id,
            "status": CURRENT_SCAN["status"],
            "stage": CURRENT_SCAN["stage"],
            "files_scanned": CURRENT_SCAN["files_scanned"],
            "hash_candidates": CURRENT_SCAN["hash_candidates"],
            "hash_total": CURRENT_SCAN["hash_total"],
            "current_path": CURRENT_SCAN["current_path"],
            "error": CURRENT_SCAN["error"],
            "summary": summary,
        }


@app.get("/api/scans/{scan_id}/report")
def scan_report(scan_id: str) -> Dict[str, Any]:
    with STATE_LOCK:
        if CURRENT_SCAN["id"] != scan_id or CURRENT_SCAN["report"] is None:
            raise HTTPException(status_code=404, detail="Scan report is not ready")
        return CURRENT_SCAN["report"]


@app.post("/api/scans/{scan_id}/import-plan")
def create_import_plan(scan_id: str, request: ImportPlanRequest) -> Dict[str, Any]:
    result = _require_scan(scan_id)
    try:
        plan = build_import_plan(
            result,
            destination=request.destination,
            extensions=request.extensions,
            preferred_files=request.preferred_files,
            delete_after_import=request.delete_after_import,
            import_name=request.import_name,
        )
        plan_id = uuid.uuid4().hex
        plan["_scan_id"] = scan_id
        with STATE_LOCK:
            IMPORT_PLANS[plan_id] = plan
        response = {key: value for key, value in plan.items() if key != "_scan_id"}
        response["plan_id"] = plan_id
        return response
    except (ValueError, OSError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post("/api/scans/{scan_id}/organization-plan")
def create_organization_plan(scan_id: str, request: OrganizationPlanRequest) -> Dict[str, Any]:
    result = _require_scan(scan_id)
    try:
        plan = build_organization_plan(
            result,
            source=request.source,
            destination=request.destination or request.source,
            extensions=request.extensions,
            preferred_files=request.preferred_files,
            delete_duplicates=request.delete_duplicates,
            import_name=request.import_name,
        )
        plan_id = uuid.uuid4().hex
        plan["_scan_id"] = scan_id
        with STATE_LOCK:
            IMPORT_PLANS[plan_id] = plan
        response = {key: value for key, value in plan.items() if key != "_scan_id"}
        response["plan_id"] = plan_id
        return response
    except (ValueError, OSError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post("/api/scans/{scan_id}/imports", status_code=202)
def start_import(scan_id: str, request: ImportExecuteRequest, background_tasks: BackgroundTasks) -> Dict[str, str]:
    _require_scan(scan_id)
    with STATE_LOCK:
        if CURRENT_IMPORT["status"] == "running":
            raise HTTPException(status_code=409, detail="An import is already running")
        plan = IMPORT_PLANS.get(request.plan_id)
        if plan is None:
            raise HTTPException(status_code=404, detail="Import plan not found; build a new plan")
        if plan.get("_scan_id") != scan_id:
            raise HTTPException(status_code=422, detail="Import plan does not belong to this scan")
        if plan.get("mode") in {"organize-in-place", "organize-copy"}:
            raise HTTPException(status_code=409, detail="Use the organization execution endpoint for this plan")
        if plan.get("delete_after_import") and not request.confirm_trash:
            raise HTTPException(status_code=422, detail="Confirm moving source files to the system Trash")
        import_id = uuid.uuid4().hex
        CURRENT_IMPORT.update(id=import_id, scan_id=scan_id, status="running", stage="starting", completed=0, total=0, current_path=None, result=None, error=None)
    background_tasks.add_task(_run_import, import_id, request.plan_id, request.confirm_trash)
    return {"import_id": import_id, "status": "running"}


@app.post("/api/scans/{scan_id}/organization-execution", status_code=202)
def start_organization(scan_id: str, request: ImportExecuteRequest, background_tasks: BackgroundTasks) -> Dict[str, str]:
    _require_scan(scan_id)
    with STATE_LOCK:
        if CURRENT_IMPORT["status"] == "running":
            raise HTTPException(status_code=409, detail="Another file operation is already running")
        plan = IMPORT_PLANS.get(request.plan_id)
        if plan is None:
            raise HTTPException(status_code=404, detail="Organization plan not found; build a new plan")
        if plan.get("_scan_id") != scan_id:
            raise HTTPException(status_code=422, detail="Organization plan does not belong to this scan")
        if plan.get("mode") != "organize-in-place":
            raise HTTPException(status_code=409, detail="Only in-place organization can be applied in this version")
        if plan.get("destination_conflicts"):
            raise HTTPException(status_code=409, detail="Resolve destination conflicts and rebuild the plan")
        if plan.get("delete_duplicates") and not request.confirm_trash:
            raise HTTPException(status_code=422, detail="Confirm sending duplicate extras to the system Trash")
        import_id = uuid.uuid4().hex
        CURRENT_IMPORT.update(id=import_id, scan_id=scan_id, status="running", stage="starting", completed=0, total=0, current_path=None, result=None, error=None)
    background_tasks.add_task(_run_import, import_id, request.plan_id, request.confirm_trash)
    return {"import_id": import_id, "status": "running"}


@app.get("/api/imports/{import_id}")
def import_status(import_id: str) -> Dict[str, Any]:
    with STATE_LOCK:
        if CURRENT_IMPORT["id"] != import_id:
            raise HTTPException(status_code=404, detail="Import not found")
        return {"import_id": import_id, "status": CURRENT_IMPORT["status"],
                "stage": CURRENT_IMPORT["stage"], "completed": CURRENT_IMPORT["completed"],
                "total": CURRENT_IMPORT["total"], "current_path": CURRENT_IMPORT["current_path"],
                "result": CURRENT_IMPORT["result"], "error": CURRENT_IMPORT["error"]}


@app.delete("/api/scans/{scan_id}")
def clear_scan(scan_id: str) -> Dict[str, str]:
    with STATE_LOCK:
        if CURRENT_SCAN["id"] != scan_id:
            raise HTTPException(status_code=404, detail="Scan not found")
        if CURRENT_SCAN["status"] == "running":
            raise HTTPException(
                status_code=409,
                detail="Wait for the scan to finish before clearing it",
            )
        if CURRENT_IMPORT["status"] == "running" and CURRENT_IMPORT["scan_id"] == scan_id:
            raise HTTPException(status_code=409, detail="Wait for the import to finish before clearing the report")
        for plan_id, plan in list(IMPORT_PLANS.items()):
            if plan.get("_scan_id") == scan_id:
                IMPORT_PLANS.pop(plan_id, None)
        CURRENT_SCAN.update(
            {
                "id": None,
                "status": "idle",
                "stage": None,
                "files_scanned": 0,
                "hash_candidates": 0,
                "hash_total": 0,
                "current_path": None,
                "result": None,
                "report": None,
                "error": None,
            }
        )
    return {"status": "cleared"}


@app.get("/api/scans/{scan_id}/groups/{group_index}/files/{file_index}/preview")
def duplicate_preview(scan_id: str, group_index: int, file_index: int) -> Response:
    result = _require_scan(scan_id)
    if group_index < 0 or group_index >= len(result.duplicate_groups):
        raise HTTPException(status_code=404, detail="Duplicate group not found")
    group = result.duplicate_groups[group_index]
    if file_index < 0 or file_index >= len(group.files):
        raise HTTPException(status_code=404, detail="File in duplicate group not found")

    file_path = group.files[file_index].path
    try:
        image_bytes = render_preview(file_path)
    except PreviewUnavailable as error:
        raise HTTPException(status_code=415, detail=str(error)) from error
    except OSError as error:
        raise HTTPException(status_code=404, detail="File is no longer available") from error

    return Response(
        content=image_bytes,
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/scans/{scan_id}/groups/{group_index}/files/{file_index}/media")
def duplicate_media(scan_id: str, group_index: int, file_index: int) -> FileResponse:
    """Stream a scanned media file to the local browser preview player."""
    result = _require_scan(scan_id)
    if group_index < 0 or group_index >= len(result.duplicate_groups):
        raise HTTPException(status_code=404, detail="Duplicate group not found")
    group = result.duplicate_groups[group_index]
    if file_index < 0 or file_index >= len(group.files):
        raise HTTPException(status_code=404, detail="File in duplicate group not found")
    source = Path(group.files[file_index].path)
    if source.is_symlink() or not source.is_file():
        raise HTTPException(status_code=404, detail="File is no longer available")
    media_type = mimetypes.guess_type(source.name)[0] or "application/octet-stream"
    return FileResponse(
        source,
        media_type=media_type,
        filename=source.name,
        content_disposition_type="inline",
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )
