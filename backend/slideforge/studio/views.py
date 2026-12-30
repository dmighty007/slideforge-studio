import io
import json
from html import unescape
import logging
import math
import os
import re
import shutil
import subprocess
import threading
import tempfile
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout
import uuid
from pathlib import Path
from typing import Optional, Dict, Any, Tuple

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.files.base import File
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import models, transaction
from django.db.models import Sum
from django.db.models.functions import Cast
from django.db.models.fields.json import KeyTextTransform
from django.http import FileResponse, HttpResponse, HttpResponseBadRequest, JsonResponse
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_http_methods
from django_ratelimit.decorators import ratelimit
from PIL import Image, UnidentifiedImageError

from slideforge.bridge.llm_utils import _generate_structured_json, build_task_provider
from .asset_cleanup import collect_unused_assets
from . import sharing
from .models import Asset, Presentation, PresentationRevision, ShareLink
from .state_validation import StateValidationError, validate_presentation_state
from slideforge.bridge.keynote import KeynoteError, read_keynote
from slideforge.bridge.pptx_exporter import PPTXExporter


logger = logging.getLogger(__name__)

ALLOWED_IMAGE_EXTENSIONS = {".gif", ".jpeg", ".jpg", ".png", ".webp"}
ALLOWED_VIDEO_EXTENSIONS = {".mov", ".mp4", ".m4v", ".webm"}
# Sounds browsers play (Ogg/Opus, WebM audio, WAV, FLAC, MP3 and AAC; the desktop app gets an Opus copy of AAC).
ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".weba"}
# Audio the desktop app's engine cannot decode (it has no AAC decoder): an Opus copy is made beside it.
AUDIO_NEEDING_COPY = {".m4a", ".aac"}
ALLOWED_PDF_EXTENSIONS = {".pdf"}
ALLOWED_MOLECULE_EXTENSIONS = {".pdb", ".ent", ".gro", ".mol2", ".xyz", ".sdf", ".cif", ".mmcif"}
# Binary MD trajectories, played over a structure already on the slide (GROMACS, CHARMM/NAMD, AMBER).
ALLOWED_TRAJECTORY_EXTENSIONS = {".xtc", ".trr", ".dcd", ".nc", ".ncdf"}


def _auth_required(request) -> Optional[JsonResponse]:
    if request.user.is_authenticated:
        return None
    return JsonResponse({"error": "Authentication required"}, status=401)


def _owned_presentation(request, presentation_id: str) -> Optional[Presentation]:
    try:
        presentation = Presentation.objects.select_related("owner").get(id=presentation_id, owner=request.user)
    except (Presentation.DoesNotExist, ValidationError):  # ValidationError: not a presentation's id at all
        return None
    return presentation


def _deck_summary(state) -> Dict[str, Any]:
    """Slide count and first-slide title for project lists (the start screen's covers)."""
    slides = state.get("slides") if isinstance(state, dict) else None
    slides = slides if isinstance(slides, list) else []
    cover_title = ""
    cover_font = ""
    first = slides[0] if slides and isinstance(slides[0], dict) else {}
    for element in first.get("elements") or []:
        if not isinstance(element, dict) or element.get("type") != "text" or element.get("isMasterElement"):
            continue
        text = re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", str(element.get("content") or "")))).strip()
        if text:
            cover_title = text[:120]
            # The title's own font, so the start screen's cover looks like the deck (it used the theme's font).
            styles = element.get("styles") if isinstance(element.get("styles"), dict) else {}
            font = str(styles.get("fontFamily") or "")
            if re.fullmatch(r"[\w\s\"',.-]{1,120}", font):
                cover_font = font
            break
    return {"slideCount": len(slides), "coverTitle": cover_title, "coverFont": cover_font}


def _request_json(request) -> Dict[str, Any]:
    try:
        payload = json.loads(request.body.decode("utf-8") or "{}")
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(str(exc)) from exc
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object")
    for key in ("title", "presentationTheme"):
        if key in payload and payload[key] is not None and not isinstance(payload[key], str):
            raise ValueError(f"{key} must be a string")
    return payload


def _normalize_video_file(uploaded_file) -> Tuple[Optional[str], Dict[str, Any], str, str]:
    """Transcode an uploaded video to web-friendly MP4 with ffmpeg.

    Returns (path or None, metadata, extension, content type). Without a usable ffmpeg, the path is None and the
    original extension and content type are returned so the file is stored as what it really is.
    """
    original_ext = (Path(uploaded_file.name or "").suffix or ".mp4").lower()
    original_type = uploaded_file.content_type or "application/octet-stream"
    metadata = {"originalName": uploaded_file.name, "originalContentType": uploaded_file.content_type or ""}

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None, {**metadata, "transcoded": False, "transcodeError": "ffmpeg is not installed"}, original_ext, original_type

    src_fd, src_path = tempfile.mkstemp(suffix=original_ext)
    os.close(src_fd)
    out_fd, out_path = tempfile.mkstemp(suffix=".mp4")
    os.close(out_fd)
    keep_output = False
    try:
        with open(src_path, "wb") as fh:
            for chunk in uploaded_file.chunks():
                fh.write(chunk)
        cmd = [
            ffmpeg, "-y", "-i", src_path,
            "-movflags", "+faststart", "-pix_fmt", "yuv420p",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
            "-c:a", "aac", "-b:a", "128k",
            out_path,
        ]
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=getattr(settings, "PPTMAKER_FFMPEG_TIMEOUT_SECONDS", 900),
            # Don't flash a console window when running as a GUI app on Windows.
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode != 0 or Path(out_path).stat().st_size == 0:
            raise RuntimeError(result.stderr.strip()[-500:] or "ffmpeg failed")
        keep_output = True
        return out_path, {**metadata, "transcoded": True}, ".mp4", "video/mp4"
    except (OSError, subprocess.SubprocessError, RuntimeError) as exc:
        logger.warning("Video transcoding failed; storing the original file: %s", exc)
        return None, {**metadata, "transcoded": False, "transcodeError": str(exc)[:500]}, original_ext, original_type
    finally:
        for path in (src_path,) if keep_output else (src_path, out_path):
            try:
                os.remove(path)
            except OSError:
                pass


def _json_error(message, *, status=400):
    return JsonResponse({"error": message}, status=status)


def _validate_state_or_error(state):
    try:
        validate_presentation_state(state)
    except StateValidationError as exc:
        return _json_error(str(exc), status=400)
    return None


def _expected_autosave_version(payload):
    for key in ("autosaveVersion", "expectedAutosaveVersion"):
        if key not in payload:
            continue
        try:
            return int(payload.get(key))
        except (TypeError, ValueError):
            raise ValueError("Invalid autosave version") from None
    return None


def _json_response(data: Optional[Any] = None, *, status: int = 200, error: Optional[str] = None, message: Optional[str] = None) -> JsonResponse:
    """
    Consistent JSON response helper for all API endpoints.

    Constructs a response dict with optional data, error, or message fields.
    Ensures uniform response schema across the application.

    Args:
        data: Response data payload
        status: HTTP status code
        error: Error message (mutually exclusive with data)
        message: Additional message field (for success messages)

    Returns:
        JsonResponse with consistent schema
    """
    if error:
        response = {"error": error}
    else:
        response = data if isinstance(data, dict) else {"data": data}
        if message:
            response["message"] = message

    return JsonResponse(response, status=status)


def _as_float(value: Any, default: float = 0.0, min_val: Optional[float] = None, max_val: Optional[float] = None) -> float:
    try:
        f = float(str(value).replace("px", ""))
        if math.isnan(f) or math.isinf(f):
            return default
        if min_val is not None and f < min_val:
            return default
        if max_val is not None and f > max_val:
            return default
        return f
    except (TypeError, ValueError):
        return default


def _limited_text(value: Any, limit: int = 1600) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return text[:limit]


def _cleanup_element_summary(element: Dict[str, Any]) -> Dict[str, Any]:
    styles = element.get("styles") if isinstance(element.get("styles"), dict) else {}
    element_type = str(element.get("type") or "")
    content_limit = 260 if element_type == "text" else 80
    summary = {
        "id": str(element.get("id") or ""),
        "type": element_type,
        "x": _as_float(element.get("x")),
        "y": _as_float(element.get("y")),
        "width": _as_float(element.get("width"), 1.0),
        "height": _as_float(element.get("height"), 1.0),
        "content": _limited_text(element.get("content"), content_limit),
        "styles": {
            key: styles.get(key)
            for key in (
                "color",
                "backgroundColor",
                "borderColor",
                "fontSize",
                "fontFamily",
                "fontWeight",
                "textAlign",
                "padding",
                "borderRadius",
                "zIndex",
            )
            if key in styles
        },
    }
    if element.get("shapeType"):
        summary["shapeType"] = element.get("shapeType")
    if element.get("tableData"):
        table_data = element.get("tableData") if isinstance(element.get("tableData"), dict) else {}
        summary["tableData"] = {
            "rows": table_data.get("rows"),
            "cols": table_data.get("cols"),
            "headerRow": table_data.get("headerRow"),
        }
    return summary


def _deterministic_cleanup_updates(elements, slide_width, slide_height):
    if not elements:
        return []

    grid = 10.0
    snap_threshold = 28.0
    gap = 16.0
    edge_margin = round(max(36.0, min(slide_width, slide_height) * 0.05) / grid) * grid
    center_x = slide_width / 2.0
    center_y = slide_height / 2.0

    def snap(value):
        return round((float(value) if value is not None else 0.0) / grid) * grid

    def clamp(value, lower, upper):
        return max(lower, min(value, upper))

    def bounds(element):
        width = max(8.0, _as_float(element.get("width"), 1.0))
        height = max(8.0, _as_float(element.get("height"), 1.0))
        return {
            "x": _as_float(element.get("x")),
            "y": _as_float(element.get("y")),
            "width": min(width, slide_width),
            "height": min(height, slide_height),
        }

    working = []
    for element in elements[:80]:
        item = {"id": str(element.get("id") or ""), "type": str(element.get("type") or ""), **bounds(element)}
        if item["id"]:
            working.append(item)

    original = {
        item["id"]: (round(item["x"], 2), round(item["y"], 2), round(item["width"], 2), round(item["height"], 2))
        for item in working
    }

    for item in working:
        width = item["width"]
        height = item["height"]
        nx = snap(item["x"])
        ny = snap(item["y"])
        if abs((nx + width / 2.0) - center_x) < snap_threshold:
            nx = snap(center_x - width / 2.0)
        if abs((ny + height / 2.0) - center_y) < snap_threshold:
            ny = snap(center_y - height / 2.0)
        if abs(nx - edge_margin) < snap_threshold:
            nx = edge_margin
        if abs(ny - edge_margin) < snap_threshold:
            ny = edge_margin
        if abs(nx + width - (slide_width - edge_margin)) < snap_threshold:
            nx = snap(slide_width - edge_margin - width)
        if abs(ny + height - (slide_height - edge_margin)) < snap_threshold:
            ny = snap(slide_height - edge_margin - height)
        item["x"] = clamp(nx, 0.0, max(0.0, slide_width - width))
        item["y"] = clamp(ny, 0.0, max(0.0, slide_height - height))

    working.sort(key=lambda item: (item["y"], item["x"]))
    for idx in range(1, len(working)):
        prev = working[idx - 1]
        current = working[idx]
        overlaps_x = current["x"] < prev["x"] + prev["width"] - gap and current["x"] + current["width"] > prev["x"] + gap
        overlaps_y = current["y"] < prev["y"] + prev["height"] + gap
        if overlaps_x and overlaps_y and current["y"] >= prev["y"]:
            current["y"] = clamp(snap(prev["y"] + prev["height"] + gap), 0.0, max(0.0, slide_height - current["height"]))

    updates = []
    for item in working:
        changed = original.get(item["id"]) != (
            round(item["x"], 2),
            round(item["y"], 2),
            round(item["width"], 2),
            round(item["height"], 2),
        )
        if not changed:
            continue
        updates.append({
            "id": item["id"],
            "x": round(item["x"], 2),
            "y": round(item["y"], 2),
            "width": f"{round(item['width'], 2)}px",
            "height": f"{round(item['height'], 2)}px",
        })
    return updates


def _sanitize_cleanup_updates(result, original_by_id, slide_width, slide_height):
    raw_updates = result.get("elements") if isinstance(result, dict) else []
    if not isinstance(raw_updates, list):
        return []

    allowed_styles = {
        "color",
        "backgroundColor",
        "borderColor",
        "borderWidth",
        "fontSize",
        "fontFamily",
        "fontWeight",
        "textAlign",
        "padding",
        "borderRadius",
        "boxShadow",
    }
    updates = []
    for item in raw_updates[:80]:
        if not isinstance(item, dict):
            continue
        element_id = str(item.get("id") or "")
        original = original_by_id.get(element_id)
        if not original:
            continue
        original_width = max(1.0, _as_float(original.get("width"), 1.0))
        original_height = max(1.0, _as_float(original.get("height"), 1.0))
        width = max(8.0, min(_as_float(item.get("width"), original_width), slide_width))
        height = max(8.0, min(_as_float(item.get("height"), original_height), slide_height))
        x = max(0.0, min(_as_float(item.get("x"), _as_float(original.get("x"))), max(0.0, slide_width - width)))
        y = max(0.0, min(_as_float(item.get("y"), _as_float(original.get("y"))), max(0.0, slide_height - height)))
        update = {
            "id": element_id,
            "x": round(x, 2),
            "y": round(y, 2),
            "width": f"{round(width, 2)}px",
            "height": f"{round(height, 2)}px",
        }
        styles = item.get("styles")
        if isinstance(styles, dict):
            safe_styles = {key: value for key, value in styles.items() if key in allowed_styles and isinstance(value, (str, int, float))}
            if safe_styles:
                update["styles"] = safe_styles
        content = item.get("content")
        if isinstance(content, str) and original.get("type") == "text":
            update["content"] = content[:5000]
        updates.append(update)
    return updates


def _local_cleanup_response(elements, slide_width, slide_height, *, reason="", mode="local"):
    updates = _deterministic_cleanup_updates(elements, slide_width, slide_height)
    response = {
        "summary": "Local cleanup applied",
        "elements": updates,
        "fallback": mode,
    }
    if reason and settings.DEBUG:
        response["debug"] = {
            "reason": _limited_text(reason, 500),
            "elementCount": len(elements),
        }
    return response


def _uploaded_file_head(uploaded_file, length):
    try:
        head = uploaded_file.read(length)
        uploaded_file.seek(0)
        return head
    except Exception:
        return b""


def _validate_image_upload(uploaded_file):
    try:
        Image.open(uploaded_file).verify()
        uploaded_file.seek(0)
    except Image.DecompressionBombError:
        return f"The picture is too large: at most {2 * Image.MAX_IMAGE_PIXELS // 1_000_000} megapixels"
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError):
        return "Uploaded image is not a valid image file"
    return None


def _validate_pdf_upload(uploaded_file):
    if _uploaded_file_head(uploaded_file, 5) != b"%PDF-":
        return "Uploaded PDF is not a valid PDF file"
    return None


def _validate_molecule_upload(uploaded_file):
    head = _uploaded_file_head(uploaded_file, 4096)
    if b"\x00" in head:
        return "Uploaded molecule file must be plain text"
    try:
        head.decode("utf-8")
    except UnicodeDecodeError:
        try:
            head.decode("latin-1")
        except UnicodeDecodeError:
            return "Uploaded molecule file must be readable text"
    return None


def _validate_trajectory_upload(uploaded_file, ext):
    """A light check that the file is the trajectory its name says, by the first bytes each format starts with."""
    head = _uploaded_file_head(uploaded_file, 44)
    if len(head) < 8:
        return "Uploaded trajectory file is empty"
    if ext in {".xtc", ".trr"}:
        magic = 1995 if ext == ".xtc" else 1993
        if int.from_bytes(head[:4], "big") != magic:
            return f"Uploaded file is not a {ext[1:].upper()} trajectory"
    elif ext == ".dcd":
        if head[4:8] != b"CORD" or head[:4] not in ((84).to_bytes(4, "little"), (84).to_bytes(4, "big")):
            return "Choose a DCD trajectory with 32-bit record markers"
        if len(head) < 44 or any(head[40:44]):
            return "Choose a complete DCD trajectory with all atoms in every frame"
    elif head[:4] not in (b"CDF\x01", b"CDF\x02"):
        return "Choose classic AMBER NetCDF coordinates (CDF-1 or CDF-2)"
    return None


def _validate_audio_upload(uploaded_file) -> Optional[str]:
    """None when the file starts like a sound file (ID3/MPEG, MP4/M4A, RIFF/WAVE, Ogg, FLAC, WebM, ADTS AAC)."""
    head = uploaded_file.read(16)
    uploaded_file.seek(0)
    if not head:
        return "Uploaded sound file is empty"
    known = (
        head.startswith((b"ID3", b"OggS", b"fLaC", b"\x1a\x45\xdf\xa3"))
        or (head[:4] == b"RIFF" and head[8:12] == b"WAVE")
        or head[4:8] == b"ftyp"
        or (len(head) > 1 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)  # MPEG audio or ADTS AAC frame
    )
    return None if known else "Uploaded file is not a sound file this app can play"


def _webm_copy_path(video_path: Path) -> Path:
    return video_path.with_suffix(".webm")


def _make_webm_copy(video_path: Path, *, audio_only: bool = False) -> Optional[Path]:
    """A VP9/Opus WebM beside an uploaded MP4, for the desktop app.

    Uploads are stored as H.264 MP4 (web browsers and PowerPoint play it), but the desktop app's Qt WebEngine is built
    without the patent-encumbered codecs and cannot decode H.264: every video showed "Unsupported Format". Returns the
    copy's path, or None without ffmpeg or when it fails (the MP4 stays as it is).
    """
    target = _webm_copy_path(video_path)
    if target.exists() and target.stat().st_size > 0:
        return target
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not video_path.exists():
        return None
    out_fd, out_path = tempfile.mkstemp(suffix=".webm", dir=str(video_path.parent))
    os.close(out_fd)
    try:
        # A sound gets an Opus-only WebM (its cover picture, if any, is left out).
        video_args = ["-vn"] if audio_only else ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1"]
        cmd = [ffmpeg, "-y", "-i", str(video_path), *video_args, "-c:a", "libopus", "-b:a", "128k" if audio_only else "96k", out_path]
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=getattr(settings, "PPTMAKER_FFMPEG_TIMEOUT_SECONDS", 900),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode != 0 or Path(out_path).stat().st_size == 0:
            raise RuntimeError(result.stderr.strip()[-500:] or "ffmpeg failed")
        os.replace(out_path, target)
        return target
    except (OSError, subprocess.SubprocessError, RuntimeError) as exc:
        logger.warning("Could not make a WebM copy of %s: %s", video_path.name, exc)
        try:
            os.remove(out_path)
        except OSError:
            pass
        return None


def _classify_asset_upload(uploaded_file):
    content_type = uploaded_file.content_type or ""
    ext = (Path(uploaded_file.name or "").suffix or "").lower()

    if content_type.startswith("image/") and ext in ALLOWED_IMAGE_EXTENSIONS:
        return "image", _validate_image_upload(uploaded_file)
    if content_type.startswith("video/") and ext in ALLOWED_VIDEO_EXTENSIONS:
        return "video", None
    # Browsers name some sounds oddly (an .m4a as video/mp4 or application/octet-stream): the extension decides,
    # and the first bytes must look like a sound file.
    if ext in ALLOWED_AUDIO_EXTENSIONS and (content_type.startswith(("audio/", "video/")) or content_type in ("", "application/octet-stream")):
        return "audio", _validate_audio_upload(uploaded_file)
    if content_type == "application/pdf" and ext in ALLOWED_PDF_EXTENSIONS:
        return "pdf", _validate_pdf_upload(uploaded_file)
    if ext in ALLOWED_MOLECULE_EXTENSIONS:
        return "molecule", _validate_molecule_upload(uploaded_file)
    if ext in ALLOWED_TRAJECTORY_EXTENSIONS:
        return "molecule", _validate_trajectory_upload(uploaded_file, ext)
    return "other", "Unsupported asset type"


def _user_asset_storage_bytes(user):
    result = Asset.objects.filter(owner=user).aggregate(
        total=Sum(
            Cast(KeyTextTransform("size", "metadata_json"), models.IntegerField()),
            default=0
        )
    )
    return result.get("total") or 0


def _save_asset_file(uploaded_file, *, asset_type="other", owner=None, presentation=None):
    metadata = {
        "originalName": uploaded_file.name,
        "contentType": uploaded_file.content_type or "",
        "size": uploaded_file.size,
    }

    saved_path = None
    ext = (Path(uploaded_file.name or "").suffix or "").lower()
    content_type = uploaded_file.content_type or ""

    if asset_type == "video":
        saved_path, extra_metadata, ext, content_type = _normalize_video_file(uploaded_file)
        metadata.update(extra_metadata)

    basename = f"{uuid.uuid4().hex}{ext or ''}"
    asset = Asset(owner=owner, presentation=presentation, asset_type=asset_type, metadata_json=metadata)
    try:
        if saved_path:
            try:
                with open(saved_path, "rb") as fh:
                    asset.file.save(basename, File(fh), save=False)
            except (OSError, IOError) as exc:
                logger.error(f"Failed to save normalized file from {saved_path}: {exc}")
                raise
        else:
            asset.file.save(basename, uploaded_file, save=False)
        asset.save()
        return asset, content_type
    finally:
        if saved_path:
            try:
                os.remove(saved_path)
            except (OSError, FileNotFoundError):
                pass


@require_GET
@ensure_csrf_cookie
def spa_index(request):
    index = settings.FRONTEND_DIR / "index.html"
    # Without accounts (the desktop app, or a web server run that way), mark the page before it renders so no sign-in
    # UI ever flashes up. "desktop-app": only the desktop app has updates to look for (js/ui/updates.js).
    marks = []
    if not getattr(settings, "SLIDEFORGE_ACCOUNTS_ENABLED", True):
        marks.append("accounts-disabled")
    if getattr(settings, "SLIDEFORGE_DESKTOP_APP", False):
        marks.append("desktop-app")
    if marks:
        html = index.read_text(encoding="utf-8").replace('<body class="', f'<body class="{" ".join(marks)} ', 1)
        response = HttpResponse(html, content_type="text/html; charset=utf-8")
    else:
        response = FileResponse(open(index, "rb"))
    response["Cache-Control"] = "no-cache"  # always the current page after an update (see frontend_files.py)
    return response


@require_http_methods(["POST"])
@ratelimit(key='user', rate='100/h', method='POST')
def asset_upload(request):
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error

    uploaded_file = request.FILES.get("file")

    if uploaded_file is None:
        return _json_error("Missing file upload")

    asset_type, validation_error = _classify_asset_upload(uploaded_file)
    if validation_error:
        return _json_error(validation_error)

    max_upload_bytes = (
        settings.PPTMAKER_MAX_MOLECULE_UPLOAD_BYTES
        if asset_type == "molecule"
        else settings.PPTMAKER_MAX_ASSET_UPLOAD_BYTES
    )
    if uploaded_file.size > max_upload_bytes:
        return _json_error("File is too large", status=413)

    max_user_bytes = settings.PPTMAKER_MAX_USER_ASSET_STORAGE_BYTES
    if _user_asset_storage_bytes(request.user) + uploaded_file.size > max_user_bytes:
        # Space may be held by uploads no deck uses any more; reclaim it before refusing.
        collect_unused_assets()
        if _user_asset_storage_bytes(request.user) + uploaded_file.size > max_user_bytes:
            return _json_error("Asset storage quota exceeded", status=413)

    owner = request.user
    presentation = None
    presentation_id = request.POST.get("presentationId")
    if presentation_id:
        presentation = _owned_presentation(request, presentation_id)
        if presentation is None:
            return _json_error("Presentation not found", status=404)

    asset, normalized_content_type = _save_asset_file(
        uploaded_file,
        asset_type=asset_type,
        owner=owner,
        presentation=presentation,
    )
    return JsonResponse(
        {
            "id": str(asset.id),
            "assetType": asset.asset_type,
            "url": asset.file.url,
            "contentType": normalized_content_type,
            "metadata": asset.metadata_json,
            **_playable_copy(asset),
        },
        status=201,
    )


def _playable_copy(asset) -> Dict[str, str]:
    """The desktop app cannot play the H.264 MP4: a WebM copy goes beside it (see _make_webm_copy)."""
    if asset.asset_type == "video" and getattr(settings, "SLIDEFORGE_VIDEO_WEBM_COPY", False) and asset.file.name.lower().endswith(".mp4"):
        copy = _make_webm_copy(Path(asset.file.path))
        if copy:
            return {"webmUrl": asset.file.url.rsplit("/", 1)[0] + "/" + copy.name}
    if asset.asset_type == "audio" and getattr(settings, "SLIDEFORGE_VIDEO_WEBM_COPY", False) and Path(asset.file.name).suffix.lower() in AUDIO_NEEDING_COPY:
        copy = _make_webm_copy(Path(asset.file.path), audio_only=True)
        if copy:
            return {"webmUrl": asset.file.url.rsplit("/", 1)[0] + "/" + copy.name}
    return {}


@require_http_methods(["POST"])
@ratelimit(key="user", rate="30/h", method="POST")
def import_keynote_view(request):
    """Read an uploaded Keynote file into a plain deck (docs/plans/KEYNOTE.md); the browser makes slides of it.

    Its pictures and movies are stored like uploads (with presentationId, they belong to that presentation), and
    each element that shows one gets "src" (and "contentType", "webmUrl"); the media keys are dropped.
    """
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    uploaded_file = request.FILES.get("file")
    if uploaded_file is None:
        return _json_error("Missing file upload")
    if uploaded_file.size > settings.PPTMAKER_MAX_ASSET_UPLOAD_BYTES:
        return _json_error("File is too large", status=413)
    presentation = None
    presentation_id = request.POST.get("presentationId")
    if presentation_id:
        presentation = _owned_presentation(request, presentation_id)
        if presentation is None:
            return _json_error("Presentation not found", status=404)

    try:
        deck = read_keynote(uploaded_file.read())
    except KeynoteError as exc:
        return _json_error(str(exc), status=422)
    except Exception:
        logger.exception("Keynote import failed")
        return _json_error("This Keynote file could not be read", status=422)

    media_bytes = sum(len(media.data) for media in deck.media.values())
    max_user_bytes = settings.PPTMAKER_MAX_USER_ASSET_STORAGE_BYTES
    if _user_asset_storage_bytes(request.user) + media_bytes > max_user_bytes:
        collect_unused_assets()
        if _user_asset_storage_bytes(request.user) + media_bytes > max_user_bytes:
            return _json_error("Asset storage quota exceeded", status=413)

    stored: Dict[str, Dict[str, str]] = {}
    for key, media in deck.media.items():
        upload = SimpleUploadedFile(media.name, media.data, content_type=media.mime)
        asset_type, validation_error = _classify_asset_upload(upload)
        if validation_error:
            continue
        try:
            asset, content_type = _save_asset_file(upload, asset_type=asset_type, owner=request.user, presentation=presentation)
            stored[key] = {"src": asset.file.url, "contentType": content_type, **_playable_copy(asset)}
        except Exception:
            # One picture or movie that cannot be stored (disk, ffmpeg) is counted, not the end of the import: the
            # files already stored would otherwise be left with no slide using them.
            logger.exception("Could not store a picture or movie from a Keynote file")

    result = deck.as_json()
    unstored = "pictures and movies that could not be stored"
    for slide in result["slides"]:
        missing_media = 0
        background = slide.get("background") or {}
        if "media" in background:
            key = background.pop("media")
            if key in stored:
                background["src"] = stored[key]["src"]
            else:
                slide.pop("background")
                missing_media += 1
        kept = []
        for element in slide["elements"]:
            key = element.pop("media", None)
            if key is None:
                kept.append(element)
            elif key in stored:
                kept.append({**element, **stored[key]})
            else:
                missing_media += 1
        slide["elements"] = kept
        if missing_media:
            result["skipped"][unstored] = result["skipped"].get(unstored, 0) + missing_media
            slide.setdefault("skipped", {})[unstored] = missing_media
    return JsonResponse(result)


# A PDF opened as slides: each page becomes a picture this many pixels along its longer side (twice a 1280-pixel
# slide, sharp on a high-density screen or a 4K projector), up to this many pages.
PDF_SLIDE_LONG_SIDE_PX = 2560
PDF_SLIDES_MAX_PAGES = 400


def _pdf_page_picture(page) -> Tuple[bytes, str, str]:
    """One page as (bytes, extension, content type): PNG, or JPEG when that is smaller (a page of photographs)."""
    import pymupdf

    zoom = PDF_SLIDE_LONG_SIDE_PX / max(1.0, page.rect.width, page.rect.height)
    pixmap = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    png = pixmap.tobytes("png")
    jpeg = pixmap.tobytes("jpg", jpg_quality=90)
    return (jpeg, ".jpg", "image/jpeg") if len(jpeg) < len(png) * 0.7 else (png, ".png", "image/png")


def _pdf_page_links(page, page_count: int):
    """The page's links, in points from its top left: {"x", "y", "width", "height"} and "href" (a web or mail
    address) or "page" (1-based, a page of the same PDF). Other kinds (files, named destinations) are left out."""
    import pymupdf

    links = []
    origin = page.rect
    for link in page.get_links():
        rect = pymupdf.Rect(link.get("from")) & origin
        if rect.is_empty or rect.width < 1 or rect.height < 1:
            continue
        box = {"x": rect.x0 - origin.x0, "y": rect.y0 - origin.y0, "width": rect.width, "height": rect.height}
        uri = str(link.get("uri") or "").strip()
        if link.get("kind") == pymupdf.LINK_URI and re.match(r"^(https?:|mailto:)", uri, re.I) and len(uri) <= 2048:
            links.append({**box, "href": uri})
        elif link.get("kind") in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED) and isinstance(link.get("page"), int) and 0 <= link["page"] < page_count:
            links.append({**box, "page": link["page"] + 1})
    return links


@require_http_methods(["POST"])
@ratelimit(key="user", rate="30/h", method="POST")
def import_pdf_view(request):
    """A PDF (a talk made in Beamer, PowerPoint or Keynote, or any document) as slides: one picture per page.

    The pictures are stored like uploads (with presentationId, they belong to that presentation). Returns
    {"title", "pages": [{"src", "contentType", "width", "height" (points), "links"}]}; the browser makes the slides.
    """
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    uploaded_file = request.FILES.get("file")
    if uploaded_file is None:
        return _json_error("Missing file upload")
    if uploaded_file.size > settings.PPTMAKER_MAX_ASSET_UPLOAD_BYTES:
        return _json_error("File is too large", status=413)
    if _validate_pdf_upload(uploaded_file):
        return _json_error("This is not a PDF file", status=422)
    presentation = None
    presentation_id = request.POST.get("presentationId")
    if presentation_id:
        presentation = _owned_presentation(request, presentation_id)
        if presentation is None:
            return _json_error("Presentation not found", status=404)

    import pymupdf

    stored = []
    try:
        with pymupdf.open(stream=uploaded_file.read(), filetype="pdf") as document:
            if document.needs_pass:
                return _json_error("This PDF is protected by a password", status=422)
            if document.page_count < 1:
                return _json_error("The PDF has no pages", status=422)
            if document.page_count > PDF_SLIDES_MAX_PAGES:
                return _json_error(f"The PDF has {document.page_count} pages; at most {PDF_SLIDES_MAX_PAGES} can be opened as slides", status=422)
            title = str((document.metadata or {}).get("title") or "").strip()[:200]
            used_bytes = _user_asset_storage_bytes(request.user)
            max_user_bytes = settings.PPTMAKER_MAX_USER_ASSET_STORAGE_BYTES
            pages = []
            for page in document:
                data, ext, content_type = _pdf_page_picture(page)
                if used_bytes + len(data) > max_user_bytes:
                    collect_unused_assets()
                    used_bytes = _user_asset_storage_bytes(request.user)
                    if used_bytes + len(data) > max_user_bytes:
                        raise _QuotaExceeded()
                upload = SimpleUploadedFile(f"page-{page.number + 1}{ext}", data, content_type=content_type)
                asset, _ = _save_asset_file(upload, asset_type="image", owner=request.user, presentation=presentation)
                stored.append(asset)
                used_bytes += len(data)
                pages.append(
                    {
                        "src": asset.file.url,
                        "contentType": content_type,
                        "width": page.rect.width,
                        "height": page.rect.height,
                        "links": _pdf_page_links(page, document.page_count),
                    }
                )
    except _QuotaExceeded:
        _delete_assets(stored)
        return _json_error("Asset storage quota exceeded", status=413)
    except Exception:
        logger.exception("PDF import failed")
        _delete_assets(stored)
        return _json_error("This PDF could not be read", status=422)
    return JsonResponse({"title": title, "pages": pages})


class _QuotaExceeded(Exception):
    pass


def _delete_assets(assets):
    """Pictures stored for an import that then failed: no slide will use them."""
    for asset in assets:
        try:
            asset.file.delete(save=False)
            asset.delete()
        except Exception:
            logger.warning("Could not remove asset %s after a failed import", asset.id)


@require_http_methods(["POST"])
@ratelimit(key="ip", rate="30/m", method="POST")
def molecule_movie(request):
    """Render a bounded series of length-prefixed PNGs, including for local guest decks."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return _json_error("Movie export requires FFmpeg on the server.", status=503)
    upload = request.FILES.get("frames")
    fmt = request.POST.get("format")
    try:
        fps = int(request.POST.get("fps", ""))
    except ValueError:
        fps = 0
    if not upload or upload.size > 128 * 1024**2 or fmt not in ("mp4", "gif") or not 1 <= fps <= 60:
        return _json_error("Choose MP4 or GIF at 1–60 FPS and a range under 128 MiB.")

    count = 0
    size = None
    # Decode into raw pixels so the encoder never auto-detects a user-supplied container.
    with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryFile() as pixels:
        try:
            while prefix := upload.read(4):
                length = int.from_bytes(prefix, "big")
                if len(prefix) != 4 or not 0 < length <= 8 * 1024**2 or count >= 600:
                    return _json_error("Invalid frame or more than 600 frames.")
                frame = upload.read(length)
                if len(frame) != length:
                    return _json_error("Incomplete frame.")
                with Image.open(io.BytesIO(frame), formats=["PNG"]) as image:
                    size = size or image.size
                    w, h = size
                    if image.size != size or max(size) > 2048 or w*h > 2_000_000 or (count+1)*w*h > 200_000_000:
                        return _json_error("Movie too large or inconsistent frame sizes. Shorten the range.")
                    pixels.write(image.convert("RGB").tobytes())
                    count += 1
        except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
            return _json_error("Could not read a movie frame.")
        if not count:
            return _json_error("No movie frames.")
        pixels.seek(0)
        target = Path(directory) / ("movie." + fmt)
        args = ["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-crf", "18", "-movflags", "+faststart"] if fmt == "mp4" else [
            "-vf", "split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1", "-loop", "0",
        ]
        try:
            subprocess.run([
                ffmpeg, "-nostdin", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                "-s", f"{w}x{h}", "-framerate", str(fps), "-i", "pipe:0", "-filter_threads", "2",
                *args, "-threads", "2", str(target),
            ], stdin=pixels, capture_output=True, check=True, timeout=120)
            return HttpResponse(target.read_bytes(), content_type="video/mp4" if fmt == "mp4" else "image/gif")
        except (OSError, subprocess.SubprocessError):
            logger.exception("Molecule movie encoding failed")
            return _json_error("FFmpeg could not encode this movie. Try a shorter range.", status=500)


@require_http_methods(["POST"])
def asset_video_webm(request):
    """A WebM copy of one of the user's MP4 videos (JSON: {"url": "<the asset's URL>"}), made once and kept.

    For the desktop app, which cannot decode H.264: a video uploaded before the copies were made, or in the web
    app, is converted the first time it fails to play.
    """
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    try:
        payload = _request_json(request)
    except ValueError:
        return _json_error("Invalid JSON")
    name = os.path.basename(str(payload.get("url") or "").split("?")[0].split("#")[0])
    # Sounds too (an AAC .m4a the desktop app cannot play gets an Opus copy).
    audio_only = Path(name).suffix.lower() in ALLOWED_AUDIO_EXTENSIONS
    if not name.lower().endswith((".mp4", ".m4v", ".mov")) and not audio_only:
        return _json_error("Not an MP4 video asset", status=400)
    asset = Asset.objects.filter(owner=request.user, file=f"assets/{name}").first()
    video_path = Path(asset.file.path) if asset else None
    # The desktop app has one local user: a file in its media folder with no Asset row (a deck imported with its
    # files copied in) is theirs too.
    if video_path is None and not getattr(settings, "SLIDEFORGE_ACCOUNTS_ENABLED", True) and re.fullmatch(r"[0-9a-f]{32}\.\w{2,4}", name):
        candidate = Path(settings.MEDIA_ROOT) / "assets" / name
        video_path = candidate if candidate.is_file() else None
    if video_path is None:
        return _json_error("Video not found", status=404)
    copy = _make_webm_copy(video_path, audio_only=audio_only)
    if copy is None:
        return _json_error("This file could not be converted (ffmpeg is needed)", status=422)
    return JsonResponse({"webmUrl": f"{settings.MEDIA_URL.rstrip('/')}/assets/{copy.name}"})


@require_http_methods(["GET", "POST"])
def fonts_view(request):
    """Fonts downloaded from Google Fonts for imported decks (google_fonts.py).

    GET: {"fonts": {family: {"css", "faces"}}}, the stylesheets the page loads. POST {"families": [...]} (at most 12):
    downloads each one Google Fonts has; {"results": [{"family", "status"}], "fonts": ...}."""
    from . import google_fonts

    from . import font_files

    if request.method == "GET":
        # The page asks at every start; signed out there is nothing to load (and no 401 in the console).
        if not request.user.is_authenticated:
            return JsonResponse({"fonts": {}})
        return JsonResponse({"fonts": {**google_fonts.installed(), **font_files.families(request.user)}})
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    try:
        payload = _request_json(request)
    except ValueError:
        return _json_error("Invalid JSON")
    families = payload.get("families")
    if not isinstance(families, list) or not families or len(families) > 12:
        return _json_error("Send 1 to 12 font names")
    names = [str(name).strip() for name in families if isinstance(name, str)]
    if not names or not all(google_fonts.valid_family(name) for name in names):
        return _json_error("Not a font name")
    results = [google_fonts.install(name) for name in dict.fromkeys(names)]
    return JsonResponse({"results": results, "fonts": {**google_fonts.installed(), **font_files.families(request.user)}})


@require_http_methods(["POST"])
@ratelimit(key="user", rate="300/h", method="POST")
def font_files_view(request):
    """Adds the fonts in one file for this user (font_files.py): a TrueType/OpenType/WOFF file the user chose, or a
    font a PowerPoint file carries (EOT). Form fields: file; optional family and style (regular, bold, italic,
    boldItalic) naming the face as the presentation does. {"faces": [{"family", "weight", "style"}], "fonts": ...}."""
    from . import font_files, google_fonts

    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    uploaded = request.FILES.get("file")
    if uploaded is None:
        return _json_error("Missing file upload")
    if uploaded.size > font_files.MAX_FILE_BYTES:
        return _json_error("The font file is too large", status=413)
    try:
        faces = font_files.add(request.user, uploaded.read(), family=request.POST.get("family"), style=request.POST.get("style"))
    except font_files.FontFileError as exc:
        return _json_error(str(exc), status=422)
    return JsonResponse({"faces": faces, "fonts": {**google_fonts.installed(), **font_files.families(request.user)}})


@require_GET
def own_font_file(request, path):
    """One of the signed-in user's added fonts or their stylesheet; nobody else's."""
    from . import font_files

    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    found = font_files.own_file(request.user, path)
    if not found:
        return _json_error("Not found", status=404)
    target, content_type = found
    response = FileResponse(target.open("rb"), content_type=content_type)
    response["Cache-Control"] = "private, max-age=86400"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@require_GET
def asset_pdf_page(request):
    """One page of an uploaded PDF as a PNG (query: url=<the asset's URL>, page=1.., width in pixels).

    Embedded PDFs are shown by the browser's own viewer, which exports (slide capture, PowerPoint) and thumbnails
    cannot look into; they use this picture of the page instead.
    """
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    name = os.path.basename(str(request.GET.get("url") or "").split("?")[0].split("#")[0])
    if not name.lower().endswith(".pdf"):
        return _json_error("Not a PDF asset", status=400)
    asset = Asset.objects.filter(owner=request.user, file=f"assets/{name}").first()
    if asset is None:
        return _json_error("PDF not found", status=404)
    try:
        page_number = max(1, int(request.GET.get("page") or 1))
        width = max(200, min(2400, int(request.GET.get("width") or 1400)))
    except ValueError:
        return _json_error("Invalid page or width", status=400)
    try:
        import pymupdf

        with pymupdf.open(asset.file.path) as document:
            page_count = document.page_count
            if page_count < 1:
                return _json_error("The PDF has no pages", status=422)
            page = document[min(page_number, page_count) - 1]
            zoom = width / max(1.0, page.rect.width)
            png = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False).tobytes("png")
    except Exception:
        logger.exception("Could not render a page of PDF asset %s", asset.id)
        return _json_error("This PDF could not be read", status=422)
    response = HttpResponse(png, content_type="image/png")
    response["Cache-Control"] = "private, max-age=3600"
    response["X-PDF-Page-Count"] = str(page_count)
    return response


@require_http_methods(["GET", "POST"])
def presentation_create(request):
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error

    if request.method == "GET":
        presentations = (
            Presentation.objects.filter(owner=request.user)
            .order_by("-updated_at")
            .values("id", "title", "presentation_theme", "autosave_version", "updated_at", "created_at", "state_json")
        )
        return JsonResponse(
            {
                "presentations": [
                    {
                        "id": str(item["id"]),
                        "title": item["title"],
                        "presentationTheme": item["presentation_theme"],
                        "autosaveVersion": item["autosave_version"],
                        "updatedAt": item["updated_at"].isoformat(),
                        "createdAt": item["created_at"].isoformat(),
                        **_deck_summary(item["state_json"]),
                    }
                    for item in presentations
                ]
            }
        )

    try:
        payload = _request_json(request)
    except ValueError as exc:
        return HttpResponseBadRequest(str(exc))
    state_json = payload.get("state") or {
        "presentationTheme": payload.get("presentationTheme") or "blank",
        "pageSetup": "standard-4-3",
        "slides": payload.get("slides") or [],
        "selectedIds": [],
        "clipboard": None,
    }
    state_error = _validate_state_or_error(state_json)
    if state_error:
        return state_error

    presentation = Presentation.objects.create(
        owner=request.user,
        title=payload.get("title") or "Untitled Presentation",
        presentation_theme=payload.get("presentationTheme") or "blank",
        state_json=state_json,
    )
    return JsonResponse(
        {
            "id": str(presentation.id),
            "title": presentation.title,
            "presentationTheme": presentation.presentation_theme,
            "state": presentation.state_json,
            "autosaveVersion": presentation.autosave_version,
        },
        status=201,
    )


@require_http_methods(["GET", "PATCH", "PUT", "DELETE"])
def presentation_detail(request, presentation_id):
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error

    presentation = _owned_presentation(request, presentation_id)
    if presentation is None:
        return JsonResponse({"error": "Presentation not found"}, status=404)

    if request.method == "GET":
        return JsonResponse(
            {
                "id": str(presentation.id),
                "title": presentation.title,
                "presentationTheme": presentation.presentation_theme,
                "state": presentation.state_json,
                "bridgeResult": presentation.bridge_result_json,
                "autosaveVersion": presentation.autosave_version,
                "updatedAt": presentation.updated_at.isoformat(),
            }
        )

    if request.method == "DELETE":
        presentation.delete()
        return JsonResponse({"deleted": True})

    try:
        payload = _request_json(request)
    except ValueError as exc:
        return HttpResponseBadRequest(str(exc))

    with transaction.atomic():
        try:
            presentation = Presentation.objects.select_for_update().get(id=presentation.id, owner=request.user)
        except Presentation.DoesNotExist:
            return JsonResponse({"error": "Presentation was deleted or access denied"}, status=404)

        try:
            expected_autosave_version = _expected_autosave_version(payload)
        except ValueError as exc:
            return _json_error(str(exc), status=400)
        if (
            expected_autosave_version is not None
            and expected_autosave_version != presentation.autosave_version
        ):
            return JsonResponse(
                {
                    "error": "Presentation version conflict",
                    "autosaveVersion": presentation.autosave_version,
                },
                status=409,
            )
        
        next_state = payload.get("state")
        if next_state is not None:
            state_error = _validate_state_or_error(next_state)
            if state_error:
                return state_error
            # A save that knowingly replaces another window's work (Ctrl+S after a conflict): keep what it replaces.
            if payload.get("keepReplaced"):
                PresentationRevision.objects.update_or_create(
                    presentation=presentation,
                    version=presentation.autosave_version,
                    defaults={"state_json": presentation.state_json},
                )
            presentation.state_json = next_state
        if "title" in payload:
            presentation.title = payload.get("title") or presentation.title
        if "presentationTheme" in payload:
            presentation.presentation_theme = payload.get("presentationTheme") or presentation.presentation_theme
        if "bridgeResult" in payload:
            presentation.bridge_result_json = payload.get("bridgeResult") or {}
        presentation.autosave_version += 1
        presentation.save()

        if payload.get("saveRevision"):
            PresentationRevision.objects.create(
                presentation=presentation,
                version=presentation.autosave_version,
                state_json=presentation.state_json,
            )

    return JsonResponse(
        {
            "id": str(presentation.id),
            "autosaveVersion": presentation.autosave_version,
            "updatedAt": presentation.updated_at.isoformat(),
        }
    )


class AICleanupBusy(RuntimeError):
    """An earlier AI cleanup is still running."""


# One AI cleanup at a time, bounded by a deadline: slow or wedged models (each provider can retry for minutes)
# must not tie up the server's request threads.
_AI_CLEANUP_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ai-cleanup")
_ai_cleanup_slot = threading.Semaphore(1)


def _run_ai_cleanup_with_deadline(prompt):
    if not _ai_cleanup_slot.acquire(blocking=False):
        raise AICleanupBusy("AI cleanup already running")

    def work():
        try:
            llm = build_task_provider(task="creative", allow_remote=True)
            return _generate_structured_json(llm, prompt, "Presentation design director. Return JSON only.", "slide cleanup")
        finally:
            _ai_cleanup_slot.release()

    future = _AI_CLEANUP_EXECUTOR.submit(work)
    return future.result(timeout=getattr(settings, "PPTMAKER_AI_CLEANUP_TIMEOUT_SECONDS", 90))


@require_http_methods(["POST"])
def slide_cleanup_view(request):
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error

    try:
        payload = _request_json(request)
    except ValueError as exc:
        return HttpResponseBadRequest(str(exc))

    slide = payload.get("slide")
    if not isinstance(slide, dict):
        return _json_error("Missing slide")

    elements = slide.get("elements")
    elements = [el for el in elements if isinstance(el, dict) and el.get("id")] if isinstance(elements, list) else []
    if not elements:
        return JsonResponse({"elements": [], "summary": "No elements to clean up"})

    page_setup = payload.get("pageSetup") if isinstance(payload.get("pageSetup"), dict) else {}
    slide_width = _as_float(page_setup.get("width"), 1024.0, min_val=320.0, max_val=16000.0)
    slide_height = _as_float(page_setup.get("height"), 768.0, min_val=240.0, max_val=12000.0)
    theme = _limited_text(payload.get("theme") or "blank", 80)
    selected_only = bool(payload.get("selectedOnly"))
    target_elements = [_cleanup_element_summary(el) for el in elements[:80]]

    if not getattr(settings, "PPTMAKER_ENABLE_AI_CLEANUP", False):
        return JsonResponse(_local_cleanup_response(elements, slide_width, slide_height))

    prompt = (
        "You improve one presentation slide. Return valid JSON only.\n"
        "Goal: make the slide visually cleaner while preserving meaning and all element ids.\n"
        "Improve layout hierarchy, spacing, alignment, size balance, readable typography, and restrained color use.\n"
        "Do not invent new elements. Do not remove elements. Keep images/videos/pdf/html content unchanged.\n"
        "For text, you may lightly improve wording only if it is clearly too verbose or inconsistent.\n"
        "Keep every element inside the slide bounds and avoid overlap unless intentional.\n"
        "Return only elements that need changes; unchanged elements must be omitted.\n"
        "Limit the response to at most 40 changed elements.\n"
        "Return this shape exactly: {\"summary\":\"short note\",\"elements\":[{\"id\":\"existing id\",\"x\":0,\"y\":0,\"width\":100,\"height\":40,\"content\":\"optional text only\",\"styles\":{}}]}.\n"
        f"Slide size: {slide_width} x {slide_height}px.\n"
        f"Theme: {theme}.\n"
        f"Selected-only cleanup: {selected_only}.\n"
        f"Slide notes: {_limited_text(slide.get('notes'), 1000)}\n"
        f"Elements JSON:\n{json.dumps(target_elements, ensure_ascii=False)}"
    )

    try:
        result = _run_ai_cleanup_with_deadline(prompt)
    except Exception as exc:
        logger.warning(
            "AI slide cleanup failed; using deterministic fallback: %s",
            _limited_text(str(exc), 300),
            extra={
                "slide_id": slide.get("id"),
                "element_count": len(elements),
                "prompt_element_count": len(target_elements),
            },
        )
        response = _local_cleanup_response(elements, slide_width, slide_height, reason=str(exc), mode="ai_failed_local")
        if isinstance(exc, AICleanupBusy):
            response["summary"] = "Local cleanup applied because the AI is still busy with an earlier cleanup"
        elif isinstance(exc, FuturesTimeout):
            response["summary"] = "Local cleanup applied because the AI cleanup took too long"
        else:
            response["summary"] = "Local cleanup applied because the AI cleanup failed"
        if settings.DEBUG and isinstance(response.get("debug"), dict):
            response["debug"]["promptElementCount"] = len(target_elements)
        return JsonResponse(response)

    updates = _sanitize_cleanup_updates(result, {str(el.get("id")): el for el in elements}, slide_width, slide_height)
    return JsonResponse(
        {
            "summary": _limited_text(result.get("summary") if isinstance(result, dict) else "", 300) or "AI cleanup applied",
            "elements": updates,
        }
    )


@require_http_methods(["POST"])
# Open to guests ("Continue locally"), but exporting is CPU-heavy: bound it per address.
@ratelimit(key="ip", rate="30/m", method="POST")
def export_pptx_view(request):
    try:
        payload = _request_json(request)
    except ValueError as exc:
        return HttpResponseBadRequest(str(exc))
    try:
        state = payload.get("state")
        if not state:
            return HttpResponseBadRequest("Missing state in payload")
        state_error = _validate_state_or_error(state)
        if state_error:
            return state_error

        exporter = PPTXExporter(state)
        pptx_stream = exporter.export()

        filename = payload.get("filename")
        filename = filename if isinstance(filename, str) else ""
        # Sanitize filename: letters, digits, "_", ".", "-" and spaces (not tabs/newlines), spaces as "_".
        filename = re.sub(r"[^\w .-]", "", filename).strip().replace(" ", "_").lstrip(".") or "presentation"
        if not filename.lower().endswith(".pptx"):
            filename += ".pptx"

        return FileResponse(
            pptx_stream,
            as_attachment=True,
            filename=filename,
            content_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )
    except Exception:
        logger.exception("PPTX export failed")
        return JsonResponse({"error": "PPTX export failed"}, status=500)


def _share_payload(share: Optional[ShareLink]) -> Dict[str, Any]:
    if share is None:
        return {"active": False}
    return {
        "active": True,
        "token": share.token,
        "path": f"/s/{share.token}/",
        "createdAt": share.created_at.isoformat(),
        "publishedAt": share.published_at.isoformat() if share.published_at else None,
    }


@require_http_methods(["GET", "POST", "DELETE"])
def presentation_share(request, presentation_id):
    """The presentation's viewing link. POST uploads the viewer bundle (field "bundle", a zip built by the
    editor), creating the link the first time; DELETE stops sharing."""
    auth_error = _auth_required(request)
    if auth_error:
        return auth_error
    presentation = _owned_presentation(request, presentation_id)
    if presentation is None:
        return JsonResponse({"error": "Presentation not found"}, status=404)
    share = ShareLink.objects.filter(presentation=presentation).first()

    if request.method == "GET":
        return JsonResponse(_share_payload(share))

    if request.method == "DELETE":
        if share is not None:
            sharing.stop_sharing(share)
        return JsonResponse({"active": False})

    upload = request.FILES.get("bundle")
    if upload is None:
        return HttpResponseBadRequest("Missing viewer bundle")
    if upload.size > sharing.MAX_BUNDLE_BYTES:
        return JsonResponse({"error": "The presentation is too large to share"}, status=413)
    created = share is None
    if created:
        share = ShareLink.objects.create(presentation=presentation, token=sharing.new_token())
    try:
        sharing.publish(share, upload.read())
    except sharing.BundleError as exc:
        if created:
            sharing.stop_sharing(share)
        return JsonResponse({"error": str(exc)}, status=400)
    return JsonResponse(_share_payload(share), status=201 if created else 200)


@require_GET
def shared_presentation(request, token, path=""):
    """A shared presentation: the read-only viewer and its files. No sign-in; the token is the key."""
    # Set by the desktop app's share-only server (share_tunnel.py); a request cannot set it.
    return sharing.share_response(token, path, sandbox=not request.META.get("slideforge.share_only"))
