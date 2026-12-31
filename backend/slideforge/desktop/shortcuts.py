"""Launcher icons for the desktop app: the application menu and the desktop, on Linux, macOS and Windows.

`slidehelix --install-shortcut` (run by the one-line installers in the repository) calls install(); `slidehelix
--remove-shortcut` calls remove(). Everything goes into the user's own folders; nothing needs administrator rights.
"""

import os
import plistlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

from slideforge.desktop import paths

APP_NAME = "SlideHelix"
OLD_NAME = "SlideForge"  # until 0.9.1. The files whose names nobody sees (slideforge.desktop, its icon) keep theirs.


def _launcher() -> Path:
    """The program that opens SlideHelix without a terminal window."""
    for candidate in paths.launcher_paths():
        if candidate.is_file():
            return candidate
    raise RuntimeError("Could not find the SlideHelix launcher in this Python environment.")


def _desktop_dir() -> Path | None:
    """The user's desktop folder (it has another name in some languages on Linux), or None if there is none."""
    if sys.platform.startswith("linux") and shutil.which("xdg-user-dir"):
        try:
            found = subprocess.run(["xdg-user-dir", "DESKTOP"], capture_output=True, text=True, timeout=5).stdout.strip()
            if found and Path(found) != Path.home() and Path(found).is_dir():
                return Path(found)
        except (OSError, subprocess.SubprocessError):
            pass
    if sys.platform == "win32":
        base = Path(os.environ.get("USERPROFILE", Path.home()))
        for candidate in (base / "Desktop", base / "OneDrive" / "Desktop"):
            if candidate.is_dir():
                return candidate
        return None
    candidate = Path.home() / "Desktop"
    return candidate if candidate.is_dir() else None


def _xdg_data_home() -> Path:
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")


def _linux_entry_text(launcher: Path, icon: str) -> str:
    return (
        "[Desktop Entry]\n"
        "Type=Application\n"
        f"Name={APP_NAME}\n"
        "GenericName=Presentation editor\n"
        "Comment=Slides with charts, equations, molecules and science plots\n"
        f'Exec="{launcher}"\n'
        f"Icon={icon}\n"
        "Terminal=false\n"
        "Categories=Office;Presentation;Education;Science;\n"
        "StartupWMClass=SlideForge\n"
    )


def _install_linux(desktop: bool) -> list[Path]:
    data = _xdg_data_home()
    icon_dir = data / "icons" / "hicolor" / "256x256" / "apps"
    icon_dir.mkdir(parents=True, exist_ok=True)
    icon = icon_dir / "slideforge.png"
    _write_png(icon, 256)
    applications = data / "applications"
    applications.mkdir(parents=True, exist_ok=True)
    entry = applications / "slideforge.desktop"
    # The icon by full path: a theme name ("slideforge") shows a blank icon until the icon cache is refreshed.
    text = _linux_entry_text(_launcher(), str(icon))
    entry.write_text(text, encoding="utf-8")
    entry.chmod(0o755)
    written = [entry]
    target = _desktop_dir() if desktop else None
    if target:
        on_desktop = target / "slideforge.desktop"
        on_desktop.write_text(text, encoding="utf-8")
        on_desktop.chmod(0o755)  # GNOME and others run only executable launchers
        if shutil.which("gio"):
            # GNOME asks before running a launcher it has not been told to trust ("Allow Launching").
            subprocess.run(["gio", "set", str(on_desktop), "metadata::trusted", "true"], capture_output=True, timeout=5, check=False)
        written.append(on_desktop)
    for tool in (["update-desktop-database", str(applications)], ["gtk-update-icon-cache", "-q", str(data / "icons" / "hicolor")]):
        if shutil.which(tool[0]):
            subprocess.run(tool, capture_output=True, timeout=20, check=False)
    return written


def _install_macos(desktop: bool) -> list[Path]:
    bundle = Path.home() / "Applications" / f"{APP_NAME}.app"
    macos = bundle / "Contents" / "MacOS"
    resources = bundle / "Contents" / "Resources"
    macos.mkdir(parents=True, exist_ok=True)
    resources.mkdir(parents=True, exist_ok=True)
    script = macos / APP_NAME
    script.write_text(f'#!/bin/sh\nexec "{_launcher()}" "$@"\n', encoding="utf-8")
    script.chmod(0o755)
    has_icon = _write_icns(resources / f"{APP_NAME}.icns")
    from slideforge import __version__

    (bundle / "Contents" / "Info.plist").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0"><dict>\n'
        f"<key>CFBundleName</key><string>{APP_NAME}</string>\n"
        f"<key>CFBundleDisplayName</key><string>{APP_NAME}</string>\n"
        "<key>CFBundleIdentifier</key><string>io.github.dmighty007.slideforge</string>\n"
        f"<key>CFBundleExecutable</key><string>{APP_NAME}</string>\n"
        "<key>CFBundlePackageType</key><string>APPL</string>\n"
        f"<key>CFBundleShortVersionString</key><string>{__version__}</string>\n"
        + (f"<key>CFBundleIconFile</key><string>{APP_NAME}</string>\n" if has_icon else "")
        + "<key>NSHighResolutionCapable</key><true/>\n"
        "</dict></plist>\n",
        encoding="utf-8",
    )
    written = [bundle]
    target = _desktop_dir() if desktop else None
    if target:
        alias = target / f"{APP_NAME}.app"
        if alias.is_symlink() or alias.exists():
            alias.unlink()
        alias.symlink_to(bundle)
        written.append(alias)
    return written


def _install_windows(desktop: bool) -> list[Path]:
    launcher = _launcher()
    icon = paths_data_icon("slideforge.ico")
    _write_ico(icon)
    start_menu = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / "Microsoft" / "Windows" / "Start Menu" / "Programs"
    targets = [start_menu / f"{APP_NAME}.lnk"]
    place = _desktop_dir() if desktop else None
    if place:
        targets.append(place / f"{APP_NAME}.lnk")
    for link in targets:
        link.parent.mkdir(parents=True, exist_ok=True)
        # A .lnk is a binary format: Windows' own shell object writes it.
        script = (
            "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SF_LINK); "
            "$s.TargetPath = $env:SF_TARGET; $s.IconLocation = $env:SF_ICON; "
            "$s.Description = 'SlideHelix presentation editor'; $s.Save()"
        )
        env = {**os.environ, "SF_LINK": str(link), "SF_TARGET": str(launcher), "SF_ICON": str(icon)}
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], env=env, check=True, capture_output=True, timeout=30)
    return targets


def paths_data_icon(name: str) -> Path:
    folder = paths.default_data_dir()
    folder.mkdir(parents=True, exist_ok=True)
    return folder / name


def _source_icon():
    from PIL import Image

    return Image.open(paths.ICON_PATH).convert("RGBA")


def _write_png(target: Path, size: int) -> None:
    from PIL import Image

    _source_icon().resize((size, size), Image.LANCZOS).save(target, format="PNG")


def _write_ico(target: Path) -> None:
    _source_icon().save(target, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


def _write_icns(target: Path) -> bool:
    try:
        _source_icon().save(target, format="ICNS")
        return True
    except (OSError, ValueError, KeyError):
        return False  # the app still opens, with the generic icon


def install(*, desktop: bool = True) -> list[Path]:
    """Add SlideHelix to the application menu and, with desktop=True, put its icon on the desktop."""
    targets = _launchers(APP_NAME)
    # On Linux the visible name changes while the pinned .desktop filename stays the same.
    names = (APP_NAME, OLD_NAME) if sys.platform.startswith("linux") else (APP_NAME,)
    for target in targets if desktop else targets[:1]:
        if (target.exists() or target.is_symlink()) and not any(_replaceable(target, name) for name in names):
            raise RuntimeError(f"Another application or installation already uses {target}. Its shortcut was left in place.")
    if sys.platform.startswith("linux"):
        return _install_linux(desktop)
    if sys.platform == "darwin":
        written = _install_macos(desktop)
    elif sys.platform == "win32":
        written = _install_windows(desktop)
    else:
        raise RuntimeError(f"shortcuts are not supported on {sys.platform}")
    _remove_owned(OLD_NAME)
    return written


def rename_after_update() -> bool:
    """A copy that updated itself from SlideForge still has the icons the old version made: make them again under
    the new name, where they were. Only icons that start this copy, so a development checkout leaves them alone."""
    menu, *on_desktop = _launchers(OLD_NAME)
    if not _owned(menu, OLD_NAME):
        return False
    install(desktop=any(_owned(path, OLD_NAME) for path in on_desktop))
    return True


def _windows_target(link: Path) -> Path:
    # Read the actual target, not the icon or working directory embedded in the same binary file.
    script = (
        "$ErrorActionPreference = 'Stop'; "
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SF_LINK); "
        "[Console]::Write($s.TargetPath)"
    )
    result = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
        env={**os.environ, "SF_LINK": str(link)}, capture_output=True, check=True, timeout=10,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return Path(result.stdout.decode("utf-8-sig"))


def _program(path: Path, name: str) -> Path | None:
    """The program a launcher written by install() starts, or None for anything else. Never guess from a filename alone."""
    try:
        if sys.platform == "darwin":
            bundle = Path.home() / "Applications" / f"{name}.app"
            if path != bundle and (not path.is_symlink() or path.readlink() != bundle):
                return None
            contents = bundle / "Contents"
            script = contents / "MacOS" / name
            if any(p.is_symlink() for p in (bundle, contents, script.parent, script, contents / "Resources")):
                return None
            info = plistlib.loads((contents / "Info.plist").read_bytes())
            if not isinstance(info, dict) or info.get("CFBundleIdentifier") != "io.github.dmighty007.slideforge":
                return None
            found = re.fullmatch(r'#!/bin/sh\nexec "(.+)" "\$@"\n', script.read_text(encoding="utf-8"))
            return Path(found[1]) if found else None
        if path.is_symlink() or not path.is_file():
            return None
        if sys.platform == "win32":
            return _windows_target(path)
        if sys.platform.startswith("linux"):
            text = path.read_text(encoding="utf-8")
            found = re.search(r'^Exec="(.+)"$', text, re.MULTILINE)
            return Path(found[1]) if found and f"Name={name}" in text.splitlines() else None
    except (OSError, ValueError, plistlib.InvalidFileException, subprocess.SubprocessError):
        return None
    return None


def _owned(path: Path, name: str) -> bool:
    """Whether this launcher starts this copy."""
    return _program(path, name) in paths.launcher_paths()


def _replaceable(path: Path, name: str) -> bool:
    """Whether this launcher starts this copy, or a copy of the app that is no longer there."""
    program = _program(path, name)
    if program is None:
        return False
    try:
        return program in paths.launcher_paths() or (paths.is_launcher(program) and not program.exists())
    except OSError:  # a folder this user cannot look into: the program may well be there
        return False


def _launchers(name: str) -> list[Path]:
    """Where install() puts the launchers of an app of this name: the menu entry, then the one on the desktop."""
    if sys.platform.startswith("linux"):
        folder, file = _xdg_data_home() / "applications", "slideforge.desktop"
    elif sys.platform == "darwin":
        folder, file = Path.home() / "Applications", f"{name}.app"
    else:
        folder = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / "Microsoft" / "Windows" / "Start Menu" / "Programs"
        file = f"{name}.lnk"
    desktop = _desktop_dir()
    return [folder / file] + ([desktop / file] if desktop else [])


def remove() -> list[Path]:
    """Remove every launcher install() can make, and those made under the old name. Returns what was removed."""
    removed = _remove_owned(APP_NAME) + _remove_owned(OLD_NAME)
    if sys.platform.startswith("linux") and removed and not any(path.exists() for path in _launchers(APP_NAME)):
        icon = _xdg_data_home() / "icons" / "hicolor" / "256x256" / "apps" / "slideforge.png"
        if icon.is_file() and not icon.is_symlink():
            icon.unlink()
            removed.append(icon)
    return removed


def _remove_owned(name: str) -> list[Path]:
    removed = []
    # Check the desktop alias while its macOS bundle still exists.
    for path in reversed(_launchers(name)):
        if not _replaceable(path, name):
            continue
        if sys.platform == "darwin" and not path.is_symlink():
            shutil.rmtree(path)
        else:
            path.unlink()
        removed.append(path)
    return removed
