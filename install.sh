#!/bin/sh
# SlideHelix installer for Linux and macOS.
#
#   curl -fsSL https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.sh | sh
#
# Installs SlideHelix for the current user only (no sudo): uv (a small Python installer, if it is missing), then
# SlideHelix in its own environment, then a menu entry and a desktop icon. Running it again updates SlideHelix to
# the latest version on GitHub (the main branch, downloaded as a zip: no git needed).
#
#   ... | sh -s -- --no-desktop-icon     menu entry only
#   ... | sh -s -- --uninstall           remove SlideHelix and its icons (your presentations are kept)
#   SLIDEFORGE_SOURCE=pypi ... | sh       the latest release on PyPI instead
#   SLIDEFORGE_SOURCE=<URL or folder> ... | sh
#                                         another source (a branch's zip, a git URL, a local checkout)
set -eu

PACKAGE="slideforge-studio"
LATEST="https://github.com/dmighty007/slideforge-studio/archive/refs/heads/main.zip"
PYTHON_VERSION="3.12"
DESKTOP_ICON=1
UNINSTALL=0
for arg in "$@"; do
    case "$arg" in
        --no-desktop-icon) DESKTOP_ICON=0 ;;
        --uninstall) UNINSTALL=1 ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done

say() { printf '\033[1;35m==>\033[0m %s\n' "$1"; }
warn() { printf '\033[1;33mNote:\033[0m %s\n' "$1"; }

OS="$(uname -s)"
case "$OS" in
    # The native window comes from Qt. macOS has its own web view, but pywebview's macOS backend opens no popups
    # (presenter view, links) and no element full screen, so Qt is installed there too.
    Linux|Darwin) EXTRA="[qt]" ;;
    *) echo "This installer is for Linux and macOS. On Windows, run in PowerShell:" >&2
       echo "  irm https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.ps1 | iex" >&2
       exit 1 ;;
esac

# uv installs into ~/.local/bin; make it findable in this script even before a new shell picks it up.
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

if [ "$UNINSTALL" = 1 ]; then
    say "Removing SlideHelix"
    if ! command -v uv >/dev/null 2>&1; then
        warn "uv was not found. For a pip installation, use python -m pip uninstall $PACKAGE."
        exit 1
    fi
    # A copy that no longer starts cannot remove its icons, and must still be removable.
    ICONS_LEFT="the menu entry and desktop icon could not be removed. Delete them by hand."
    if command -v slidehelix >/dev/null 2>&1; then
        slidehelix --remove-shortcut || warn "$ICONS_LEFT"
    elif command -v slideforge >/dev/null 2>&1; then
        slideforge --remove-shortcut || warn "$ICONS_LEFT"
    fi
    uv tool uninstall "$PACKAGE"
    say "Done. Your presentations remain in their original data folder."
    exit 0
fi

if ! command -v uv >/dev/null 2>&1; then
    say "Installing uv (it fetches Python and SlideHelix's libraries)"
    if command -v curl >/dev/null 2>&1; then
        curl -LsSf https://astral.sh/uv/install.sh | sh
    else
        wget -qO- https://astral.sh/uv/install.sh | sh
    fi
fi

say "Installing SlideHelix (a few minutes the first time)"
SOURCE="${SLIDEFORGE_SOURCE:-$LATEST}"
SPEC="${PACKAGE}${EXTRA}"
if [ "$SOURCE" != "pypi" ]; then SPEC="$SPEC @ $SOURCE"; fi
# --refresh-package: download it again (the zip's address stays the same from one version to the next).
uv tool install --upgrade --reinstall-package "$PACKAGE" --refresh-package "$PACKAGE" --python "$PYTHON_VERSION" "$SPEC"

# A custom source can be a pre-rename release.
COMMAND=slidehelix
if ! command -v slidehelix >/dev/null 2>&1; then COMMAND=slideforge; fi
say "Adding SlideHelix to your applications"
if [ "$DESKTOP_ICON" = 1 ]; then set -- --install-shortcut; else set -- --install-shortcut --no-desktop-icon; fi
if "$COMMAND" "$@"; then
    OPEN="Open it from your applications menu or run: $COMMAND"
else
    warn "SlideHelix works, but its shortcut could not be added (see above)."
    OPEN="Open it with: $COMMAND"
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
    case "$OS" in
        Linux) warn "videos need ffmpeg to be converted for the app: install it with your package manager (e.g. sudo apt install ffmpeg)." ;;
        Darwin) warn "videos need ffmpeg to be converted for the app: brew install ffmpeg" ;;
    esac
fi
if [ "$OS" = Linux ] && command -v ldconfig >/dev/null 2>&1 && ! ldconfig -p 2>/dev/null | grep -q libxcb-cursor; then
    warn "if the window does not open, install the Qt helper library: sudo apt install libxcb-cursor0 (Debian/Ubuntu)."
fi

VERSION=$("$COMMAND" --version)
say "$VERSION is installed."
echo "    $OPEN"
