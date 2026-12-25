"""Public, read-only viewing links ("Share").

The editor builds the same standalone viewer as the HTML export and uploads it; it is stored per link in the
share directory and served at /s/<token>/. Only that viewer is reachable through a link: its page, styles,
scripts and pictures, plus a short list of the app's own font and molecule-viewer files. Nothing of the editor,
its API or other presentations is. Stopping sharing deletes the link and its files.

A bundle's scripts are whatever the uploader sent, and /s/ is on the app's own address: run there as the app itself,
a crafted bundle could use the API as whoever opened the link. So shared files are sandboxed (SHARE_SANDBOX): the
browser gives the page an origin of its own, without the app's cookies.
"""

import io
import json
import logging
import mimetypes
import posixpath
import re
import secrets
import shutil
import zipfile
import zlib
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404, HttpResponse
from django.utils import timezone

from .models import ShareLink

logger = logging.getLogger(__name__)

MAX_BUNDLE_BYTES = 300 * 1024 * 1024  # uncompressed
MAX_BUNDLE_FILES = 2000
BUNDLE_DIRECTORIES = ("css/", "js/", "assets/")
# App files the viewer page loads from vendor/ (fonts, icons, the 3D molecule viewer), served from the app itself.
SHARED_VENDOR_PREFIXES = ("fonts/", "fontsource/", "fontawesome/", "ngl/")

SHARE_HEADERS = {
    # Each request gets the latest published version.
    "Cache-Control": "no-cache",
    # Links are private: not indexed, and the address is not passed on when a viewer follows a link.
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}
SHARE_CSP = "; ".join(
    [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob: https:",
        "font-src 'self' data:",
        "frame-src 'self' data: blob: https:",
        "connect-src 'self'",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
    ]
)


# No allow-same-origin: that is what keeps the page away from the app. Links to other sites open in a normal tab.
SHARE_SANDBOX = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads"


class BundleError(ValueError):
    """The uploaded viewer bundle is not acceptable."""


def share_root() -> Path:
    root = getattr(settings, "SLIDEFORGE_SHARE_DIR", None) or Path(settings.MEDIA_ROOT).parent / "shares"
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    return root


def share_directory(token: str) -> Path:
    return share_root() / token


_TOKEN = re.compile(r"[A-Za-z0-9_-]{24}")  # what new_token() makes


def new_token() -> str:
    return secrets.token_urlsafe(18)


def _bundle_member_path(name: str) -> str:
    """The safe relative path of a zip member, or raise BundleError."""
    if "\\" in name or name.startswith("/") or "\x00" in name:
        raise BundleError(f"Unexpected file in bundle: {name!r}")
    clean = posixpath.normpath(name)
    if clean.startswith("../") or clean == ".." or clean.startswith("/"):
        raise BundleError(f"Unexpected file in bundle: {name!r}")
    if clean != "index.html" and not clean.startswith(BUNDLE_DIRECTORIES):
        raise BundleError(f"Unexpected file in bundle: {name!r}")
    return clean


def store_bundle(token: str, data: bytes) -> None:
    """Unpack a viewer bundle (zip) for a link, replacing the previous one in a single step."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise BundleError("The upload is not a zip file") from exc
    members = [info for info in archive.infolist() if not info.is_dir()]
    if not any(info.filename == "index.html" for info in members):
        raise BundleError("The bundle has no index.html")
    if len(members) > MAX_BUNDLE_FILES:
        raise BundleError("The bundle has too many files")
    if sum(info.file_size for info in members) > MAX_BUNDLE_BYTES:
        raise BundleError("The bundle is too large")
    paths = [(info, _bundle_member_path(info.filename)) for info in members]
    for info, _ in paths:
        if (info.external_attr >> 16) & 0o170000 == 0o120000:  # a symlink
            raise BundleError(f"Unexpected link in bundle: {info.filename!r}")

    target = share_directory(token)
    staging = target.with_name(f".{token}.new")
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    try:
        for info, relative in paths:
            destination = staging / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, open(destination, "wb") as out:
                shutil.copyfileobj(source, out)
    except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, OSError) as exc:
        # Damaged, encrypted or a file where a folder should be: the link keeps the version it had.
        shutil.rmtree(staging, ignore_errors=True)
        raise BundleError("The bundle could not be unpacked") from exc
    try:
        old = target.with_name(f".{token}.old")
        shutil.rmtree(old, ignore_errors=True)
        if target.exists():
            target.rename(old)
        staging.rename(target)
        shutil.rmtree(old, ignore_errors=True)
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def delete_bundle(token: str) -> None:
    shutil.rmtree(share_directory(token), ignore_errors=True)


def publish(share: ShareLink, data: bytes) -> ShareLink:
    store_bundle(share.token, data)
    share.published_at = timezone.now()
    share.save(update_fields=["published_at"])
    return share


def stop_sharing(share: ShareLink) -> None:
    delete_bundle(share.token)
    share.delete()


# The deck inside a published page (generateViewerHtml in export.js). Its text has no "<", so it ends at the first one.
_DECK_IN_PAGE = re.compile(r'(<script id="presentation-data" type="application/json">)([^<]*)(</script>)')


def remove_published_notes() -> int:
    """Take the speaker notes out of pages published before the editor left them out. Returns the pages changed."""
    changed = 0
    for page in share_root().glob("*/index.html"):
        try:
            html = page.read_text(encoding="utf-8")
            found = _DECK_IN_PAGE.search(html)
            deck = json.loads(found[2]) if found else None
            slides = deck.get("slides") if isinstance(deck, dict) else None
            with_notes = [slide for slide in slides or [] if isinstance(slide, dict) and slide.pop("notes", None)]
            if not with_notes:
                continue
            text = json.dumps(deck, separators=(",", ":"))
            for char in "<>&":
                text = text.replace(char, f"\\u{ord(char):04x}")
            rewritten = page.with_name(".index.html.new")
            rewritten.write_text(html[: found.start(2)] + text + html[found.end(2) :], encoding="utf-8")
            rewritten.replace(page)
            changed += 1
        except (OSError, ValueError, TypeError):
            logger.exception("Could not remove the speaker notes from the shared page %s", page)
    return changed


def unused_bundles(older_than: float) -> list[Path]:
    """Published copies without a link, last changed before ``older_than`` (a timestamp): nobody can open them. Up to
    0.8.5 one stayed behind whenever a shared presentation was deleted."""
    folders = [path for path in share_root().iterdir() if _TOKEN.fullmatch(path.name) and (path / "index.html").is_file()]
    linked = set(ShareLink.objects.values_list("token", flat=True))  # read after the folders: a new link has its row first
    return [path for path in folders if path.name not in linked and path.stat().st_mtime < older_than]


def _resolve(token: str, path: str) -> Path:
    """The file for /s/<token>/<path>, or raise Http404."""
    if not token or not ShareLink.objects.filter(token=token).exists():
        raise Http404("This link does not exist or sharing was stopped.")
    relative = posixpath.normpath(path or "index.html")
    if relative in (".", "") or path.endswith("/"):
        relative = posixpath.join(relative if relative != "." else "", "index.html").lstrip("/")
    if relative.startswith(("../", "/")) or relative == "..":
        raise Http404()
    if relative.startswith("vendor/"):
        vendor_path = relative[len("vendor/") :]
        if not vendor_path.startswith(SHARED_VENDOR_PREFIXES):
            raise Http404()
        base = Path(settings.FRONTEND_DIR) / "vendor"
        candidate = (base / vendor_path).resolve()
    else:
        base = share_directory(token)
        candidate = (base / relative).resolve()
    if not candidate.is_file() or not candidate.is_relative_to(base.resolve()):
        raise Http404()
    return candidate


def _with_share_headers(response, sandbox: bool = True):
    for name, value in SHARE_HEADERS.items():
        response[name] = value
    # On every file, not only HTML: an SVG or XML file opened by its own address runs its scripts too.
    response["Content-Security-Policy"] = f"{SHARE_CSP}; {SHARE_SANDBOX}" if sandbox else SHARE_CSP
    if sandbox:
        # The sandboxed page counts as another site, and fonts and stylesheets are only given to one that is allowed.
        # Anyone with the link can read these files anyway.
        response["Access-Control-Allow-Origin"] = "*"
    return response


def share_response(token: str, path: str = "", *, sandbox: bool = True):
    """The HTTP response for a shared file. ``sandbox=False`` only on an address that serves nothing but shares (the
    desktop app's tunnel): there is no app there to protect, and YouTube's player does not run in a sandbox."""
    try:
        file_path = _resolve(token, path)
    except Http404:
        page = (
            "<!doctype html><meta charset='utf-8'><title>Link not available</title>"
            "<body style='font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;"
            "color:#334155;background:#f8fafc'><div style='text-align:center'><h1 style='font-size:20px'>"
            "This presentation is not available</h1><p>The link may be wrong, or the owner stopped sharing it."
            "</p></div></body>"
        )
        return _with_share_headers(HttpResponse(page, status=404, content_type="text/html; charset=utf-8"), sandbox)
    content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
    if content_type.startswith("text/") or content_type in ("application/javascript", "application/json"):
        content_type += "; charset=utf-8"
    return _with_share_headers(FileResponse(open(file_path, "rb"), content_type=content_type), sandbox)
