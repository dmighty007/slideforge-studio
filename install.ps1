# SlideHelix installer for Windows.
#
#   irm https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.ps1 | iex
#
# Installs SlideHelix for the current user only (no administrator rights): uv (a small Python installer, if it is
# missing), then SlideHelix in its own environment, then a Start menu entry and a desktop icon. Running it again
# updates SlideHelix to the latest version on GitHub (the main branch, downloaded as a zip: no git needed). Set
# $env:SLIDEFORGE_SOURCE = "pypi" for the latest release on PyPI instead, or to another URL or folder.
# To remove it: set $env:SLIDEFORGE_UNINSTALL = "1" before running the same line.
$ErrorActionPreference = "Stop"
$Package = "slideforge-studio"
$Latest = "https://github.com/dmighty007/slideforge-studio/archive/refs/heads/main.zip"

function Say($text) { Write-Host "==> $text" -ForegroundColor Magenta }

$env:Path = "$env:USERPROFILE\.local\bin;$env:Path"

if ($env:SLIDEFORGE_UNINSTALL -eq "1") {
    Say "Removing SlideHelix"
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        throw "uv was not found. For a pip installation, use python -m pip uninstall $Package."
    }
    $Launcher = if (Get-Command slidehelix -ErrorAction SilentlyContinue) { "slidehelix" } else { "slideforge" }
    # A copy that no longer starts cannot remove its icons, and must still be removable.
    $Removed = $false
    try { & $Launcher --remove-shortcut; $Removed = $LASTEXITCODE -eq 0 } catch { Write-Host $_ }
    if (-not $Removed) { Write-Host "Note: the Start menu entry and desktop icon could not be removed. Delete them by hand." -ForegroundColor Yellow }
    uv tool uninstall $Package
    if ($LASTEXITCODE -ne 0) { throw "SlideHelix could not be removed." }
    Say "Done. Your presentations remain in their original data folder."
    return
}

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Say "Installing uv (it fetches Python and SlideHelix's libraries)"
    powershell -ExecutionPolicy ByPass -NoProfile -Command "irm https://astral.sh/uv/install.ps1 | iex"
    $env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
}

Say "Installing SlideHelix (a few minutes the first time)"
$Source = if ($env:SLIDEFORGE_SOURCE) { $env:SLIDEFORGE_SOURCE } else { $Latest }
$Spec = if ($Source -eq "pypi") { $Package } else { "$Package @ $Source" }
# --refresh-package: download it again (the zip's address stays the same from one version to the next).
uv tool install --upgrade --reinstall-package $Package --refresh-package $Package --python 3.12 $Spec
if ($LASTEXITCODE -ne 0) { throw "SlideHelix could not be installed." }

Say "Adding SlideHelix to the Start menu and the desktop"
$Launcher = if (Get-Command slidehelix -ErrorAction SilentlyContinue) { "slidehelix" } else { "slideforge" }
if ($env:SLIDEFORGE_NO_DESKTOP_ICON -eq "1") { & $Launcher --install-shortcut --no-desktop-icon } else { & $Launcher --install-shortcut }
$Open = "Open it from the Start menu or run $Launcher."
if ($LASTEXITCODE -ne 0) {
    Write-Host "Note: SlideHelix works, but its shortcut could not be added (see above)." -ForegroundColor Yellow
    $Open = "Open it with: $Launcher"
}

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Host "Note: videos need ffmpeg to be converted for the app: winget install ffmpeg" -ForegroundColor Yellow
}
Say "SlideHelix is installed. $Open"
