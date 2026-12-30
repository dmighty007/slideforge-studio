"""Where the desktop app finds its bundled files and keeps its data."""

import os
from pathlib import Path

from platformdirs import user_data_dir

PACKAGE_DIR = Path(__file__).resolve().parent.parent  # the slideforge package


def _frontend_dir() -> Path:
    bundled = PACKAGE_DIR / "frontend"  # installed wheel: the frontend is packaged inside slideforge/
    if bundled.is_dir():
        return bundled
    return PACKAGE_DIR.parent.parent / "frontend"  # source checkout: <repo>/frontend, shared with the web app


FRONTEND_DIR = _frontend_dir()
ICON_PATH = FRONTEND_DIR / "assets" / "favicon_icon.png"


def default_data_dir() -> Path:
    """Where the data lives when neither --data-dir nor SLIDEFORGE_DATA_DIR says otherwise."""
    # The app was called SlideForge until 0.9.1: a computer that has that folder keeps using it.
    old = Path(user_data_dir("SlideForge", appauthor=False))
    return old if old.is_dir() else Path(user_data_dir("SlideHelix", appauthor=False))


def data_dir() -> Path:
    """Per-user data directory (database, uploaded media, config). Override with SLIDEFORGE_DATA_DIR."""
    override = os.environ.get("SLIDEFORGE_DATA_DIR")
    path = Path(override).expanduser() if override else default_data_dir()
    path.mkdir(parents=True, exist_ok=True)
    return path
