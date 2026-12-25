"""Qt WebEngine settings pywebview's Qt backend does not make for us.

- The built-in PDF viewer (PDF elements are iframes pointing at the PDF file).
- Fullscreen (presentation mode calls requestFullscreen()).
- Popup windows: pywebview sends every window.open() to the system browser, which breaks the presenter view.
  Same-app popups open as real windows sharing the editor's session; external links still go to the browser.
- Permission requests (clipboard, microphone, ...): pywebview's handler passes a plain int where PyQt6 wants an enum,
  and the TypeError aborts the whole app. Ours answers them correctly and never raises.
- Downloads: Qt 6 replaced setPath() with separate directory and filename setters.
- Screen capture (recording a slide show): Qt has no picker of its own, so getDisplayMedia() records the app's own
  window (desktopMediaRequested).

pywebview runs its event handlers on worker threads, so view changes are queued to the Qt GUI thread.
"""

import ctypes
import logging
import os
import subprocess
import sys
import webbrowser
from pathlib import Path

log = logging.getLogger(__name__)
_bridge = None
_app_port = None  # popups on this port belong to the app; anything else goes to the system browser
_popups = []  # keep popup windows alive until closed


class QtPlatformError(RuntimeError):
    """Qt is installed but cannot open a window here; the message says what to do."""


def check_platform() -> None:
    """Probe Linux QPA in a child: missing displays/libraries abort Qt rather than raising.

    The user's own choice (QT_QPA_PLATFORM) or Qt's is kept when it works. When it does not, the other display system is
    tried: with Wayland forced on an X11 desktop, or an X11 library missing on a Wayland one, a window can still open.
    This must run before importing pywebview's Qt backend, which creates QApplication.
    """
    if not sys.platform.startswith("linux"):
        return
    if _probe_platform():
        return
    if not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        raise QtPlatformError(
            "There is no desktop here to open a window on (a remote or text-only session?). "
            "slideforge --browser or slideforge --no-open runs SlideForge without a window."
        )
    chosen = os.environ.get("QT_QPA_PLATFORM", "")
    for platform in ("wayland", "xcb"):
        if platform == chosen:
            continue
        if _probe_platform(platform):
            log.warning("Qt could not start with %s; using %s", chosen or "its default platform", platform)
            os.environ["QT_QPA_PLATFORM"] = platform
            return
    if _xcb_cursor_missing():
        raise QtPlatformError(
            "SlideForge's window needs the library libxcb-cursor, which is not installed. Install it and start "
            "SlideForge again:\n"
            "  sudo apt install libxcb-cursor0      (Ubuntu, Debian)\n"
            "  sudo dnf install xcb-util-cursor     (Fedora)\n"
            "  sudo pacman -S xcb-util-cursor       (Arch)\n"
            "Until then, slideforge --browser opens it in your browser."
        )
    raise QtPlatformError(_PLATFORM_HINT)


_PLATFORM_HINT = (
    "Qt could not connect to the desktop. Try slideforge --browser. "
    "If QT_QPA_PLATFORM is set, try unsetting it; on an X11 desktop try "
    "QT_QPA_PLATFORM=xcb slideforge. On Ubuntu, xcb may require "
    "sudo apt install libxcb-cursor0."
)


def _xcb_cursor_missing() -> bool:
    """Tried here, not read from Qt's output: that names this library whenever X11 fails, whatever the reason."""
    try:
        ctypes.CDLL("libxcb-cursor.so.0")
    except OSError:
        return True
    return False


def _probe_platform(platform=None) -> bool:
    """Whether Qt starts with this platform (default: as the environment says)."""
    probe = (
        "import resource; resource.setrlimit(resource.RLIMIT_CORE, (0, 0)); "
        "from qtpy.QtWidgets import QApplication; app = QApplication([])"
    )
    options = {"env": {**os.environ, "QT_QPA_PLATFORM": platform}} if platform else {}
    try:
        result = subprocess.run(
            [sys.executable, "-c", probe], capture_output=True, text=True, timeout=15, **options,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise QtPlatformError(_PLATFORM_HINT) from exc
    if result.returncode:
        log.warning("Qt platform check failed (%s): %s", result.returncode, result.stderr.strip())
    return not result.returncode


def available() -> bool:
    try:
        from qtpy import QtWebEngineWidgets  # noqa: F401
    except Exception:  # ImportError, or qtpy's error when no Qt binding is installed
        return False
    return True


def prepare(window) -> None:
    """Call before webview.start(gui="qt")."""
    global _bridge, _app_port
    from urllib.parse import urlparse

    from qtpy.QtCore import QObject, Qt, Signal

    _app_port = urlparse(window.original_url).port

    class _Bridge(QObject):
        configure = Signal(object)

    _patch_popups()
    _patch_permissions()
    _patch_downloads()
    _quit_on_terminate()
    _bridge = _Bridge()  # created on the GUI thread, so emits from worker threads are queued to it
    _bridge.configure.connect(_configure_window, Qt.ConnectionType.QueuedConnection)
    window.events.before_show += lambda: _bridge.configure.emit(window)


def use_storage_path(path) -> None:
    """Keep the window's cookies and localStorage in ``path``.

    pywebview's Qt backend reads ``storage_path`` when its module is first imported, and prepare() imports it
    before webview.start(storage_path=...) runs. So the argument came too late: every window, whatever its data
    directory, shared ~/.pywebview, and a test instance saw (and changed) the real app's open project.
    """
    from webview.platforms import qt as pywebview_qt

    pywebview_qt._profile_storage_path = str(path)


def _request_quit(*_args) -> None:
    """Close the Qt application so webview.start() returns and the launcher's clean-up runs."""
    try:
        from qtpy.QtWidgets import QApplication

        app = QApplication.instance()
        if app is not None:
            app.quit()
    except Exception:  # a signal handler runs inside a Qt callback: an exception there aborts the app
        log.exception("Could not quit the window on SIGTERM")


def _quit_on_terminate() -> None:
    """SIGTERM (kill, logout, shutdown) closes the window like Ctrl+C does.

    The launcher's handler raised SystemExit; with a Qt window that runs inside a Qt timer callback, where an
    exception aborts the process: instance.json stayed behind and a running share tunnel was never stopped.
    """
    import signal
    import threading

    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, _request_quit)


def _enable_features(page) -> None:
    from qtpy.QtWebEngineCore import QWebEngineSettings

    settings = page.settings()
    # ScreenCaptureEnabled: without it Qt answers getDisplayMedia() (the show recorder) with "Invalid state".
    for attribute in ("PluginsEnabled", "PdfViewerEnabled", "FullScreenSupportEnabled", "ScreenCaptureEnabled"):
        settings.setAttribute(getattr(QWebEngineSettings.WebAttribute, attribute), True)


def _follow_fullscreen(page, top_level) -> None:
    state = {"maximized": False}

    def on_request(request):
        request.accept()
        # Back to what the window was before (maximized stays maximized): showNormal() alone shrank a maximized
        # window every time a presentation ended.
        if request.toggleOn():
            if not top_level.isFullScreen():
                state["maximized"] = top_level.isMaximized()
            top_level.showFullScreen()
        elif state.get("maximized"):
            top_level.showMaximized()
        else:
            top_level.showNormal()

    page.fullScreenRequested.connect(on_request)


def _configure_window(window) -> None:
    browser = window.native  # pywebview's QMainWindow for this window
    if not hasattr(browser, "webview"):
        log.warning("Unexpected pywebview Qt window layout; PDF viewer and fullscreen stay disabled")
        return
    page = browser.webview.page()
    # Do not change the profile's HTTP cache here: the page is already loading, and switching or clearing the
    # cache then aborts the load (blank window). Fresh files come from the server's "Cache-Control: no-cache".
    _enable_features(page)
    _follow_fullscreen(page, browser)
    _answer_desktop_media(page, browser)


def _choose_desktop_source(request, window_title) -> None:
    """Answer getDisplayMedia() (the show recorder): the app's own window (its exact title now), else the first
    screen, where the show is fullscreen. Qt lists every window on the desktop: a looser match picked a web browser
    with "SlideForge" in a tab's title. Never raises: an exception escaping a Qt slot aborts the app."""
    try:
        from qtpy.QtCore import Qt

        windows = request.windowsModel()
        display = Qt.ItemDataRole.DisplayRole
        titles = [str(windows.data(windows.index(row, 0), display) or "") for row in range(windows.rowCount())]
        if window_title in titles:
            request.selectWindow(windows.index(titles.index(window_title), 0))
            return
        screens = request.screensModel()
        if screens.rowCount():
            request.selectScreen(screens.index(0, 0))
            return
        request.cancel()
    except Exception:
        log.exception("Could not choose what to record")
        try:
            request.cancel()
        except Exception:
            log.exception("Could not refuse the screen capture request")


def _answer_desktop_media(page, top_level) -> None:
    signal = getattr(page, "desktopMediaRequested", None)  # Qt 6.7+
    if signal is None:
        return
    signal.connect(lambda request: _choose_desktop_source(request, top_level.windowTitle()))


def _is_app_url(url) -> bool:
    if url.scheme() in ("about", "blob", "data"):
        return True
    return url.host() in ("127.0.0.1", "localhost") and url.port() == _app_port


# Granted to the app's own pages: Share's "Copy link" and pasting use the clipboard, recording a slide show uses
# the microphone and the screen (the app's own window, see _choose_desktop_source); pywebview granted the camera too.
# Everything else (location, notifications...) is refused.
_GRANTED_FEATURES = ("ClipboardReadWrite", "ClipboardSanitizedWrite", "MediaAudioCapture", "MediaVideoCapture",
                     "MediaAudioVideoCapture", "DesktopVideoCapture", "DesktopAudioVideoCapture")


def _patch_permissions() -> None:
    from qtpy.QtWebEngineCore import QWebEnginePage
    from webview.platforms import qt as pywebview_qt

    page_class = getattr(getattr(pywebview_qt, "BrowserView", None), "WebPage", None)
    if page_class is None or not hasattr(page_class, "onFeaturePermissionRequested"):
        return
    feature_enum = QWebEnginePage.Feature
    granted = {getattr(feature_enum, name) for name in _GRANTED_FEATURES if hasattr(feature_enum, name)}
    policy = QWebEnginePage.PermissionPolicy

    def on_feature_permission_requested(page, url, feature):
        try:
            allow = feature in granted and _is_app_url(url)
            page.setFeaturePermission(
                url, feature, policy.PermissionGrantedByUser if allow else policy.PermissionDeniedByUser
            )
        except Exception:  # an exception escaping a Qt slot aborts the app
            log.exception("Could not answer a permission request for %s", feature)

    # WebPage.__init__ connects self.onFeaturePermissionRequested, so replacing it on the class covers every page.
    page_class.onFeaturePermissionRequested = on_feature_permission_requested


def _handle_download(browser, download, choose_path) -> None:
    """Save an export using the Qt 5 or Qt 6 download API, without raising out of a Qt slot."""
    try:
        filename = ""
        for getter in ("downloadFileName", "suggestedFileName"):
            if hasattr(download, getter):
                filename = getattr(download, getter)()
                if filename:
                    break
        filename = Path(filename or download.url().fileName() or "download").name
        if hasattr(download, "downloadDirectory"):
            directory = download.downloadDirectory()
        elif hasattr(download, "path") and download.path():
            directory = str(Path(download.path()).parent)
        else:
            directory = str(Path.home())
        proposed = str(Path(directory) / filename)
        suffix = Path(filename).suffix
        file_filter = f"*{suffix}" if suffix else "All files (*)"
        path, _ = choose_path(browser, browser.localization["global.saveFile"], proposed, file_filter)
        if not path:
            download.cancel()
            return
        if hasattr(download, "setDownloadDirectory"):
            destination = Path(path)
            download.setDownloadDirectory(str(destination.parent))
            download.setDownloadFileName(destination.name)
        else:
            download.setPath(path)
        download.accept()
    except Exception:  # an exception escaping a Qt callback aborts the entire desktop app
        log.exception("Could not save the exported file")
        try:
            download.cancel()
        except Exception:
            log.exception("Could not cancel the failed download")


def _patch_downloads() -> None:
    from webview.platforms import qt as pywebview_qt

    browser_class = getattr(pywebview_qt, "BrowserView", None)
    if browser_class is None or not hasattr(browser_class, "on_download_requested"):
        log.warning("Unexpected pywebview Qt internals; download compatibility handler was not installed")
        return

    def on_download_requested(browser, download):
        _handle_download(browser, download, pywebview_qt.QFileDialog.getSaveFileName)

    # BrowserView.__init__ connects this bound method to profile.downloadRequested.
    browser_class.on_download_requested = on_download_requested


def _route_popup_navigation(view, url, is_main_frame, later) -> bool:
    """Whether a popup may load `url`. An outside link goes to the system browser and the popup closes.

    The close is handed to `later` (run once Qt is back in its event loop): closing the view inside
    acceptNavigationRequest discards the page while Chromium is still starting that navigation, and Qt WebEngine
    aborts the whole app (SIGTRAP). Opening a share link from the Share dialog did exactly that.
    """
    if not is_main_frame or _is_app_url(url):
        return True
    try:
        webbrowser.open(url.toString(), 2, True)
    except Exception:  # an exception escaping a Qt virtual aborts the app
        log.exception("Could not open %s in the system browser", url.toString())
    later(view.close)
    return False


def _patch_popups() -> None:
    from qtpy.QtCore import Qt, QTimer
    from qtpy.QtWebEngineCore import QWebEnginePage
    from qtpy.QtWebEngineWidgets import QWebEngineView
    from webview.platforms import qt as pywebview_qt

    if not hasattr(getattr(pywebview_qt, "BrowserView", None), "WebPage"):
        log.warning("Unexpected pywebview Qt internals; popups (presenter view) will open in the system browser")
        return

    class PopupPage(QWebEnginePage):
        def __init__(self, profile, view):
            super().__init__(profile, view)
            self._view = view

        def acceptNavigationRequest(self, url, nav_type, is_main_frame):
            return _route_popup_navigation(self._view, url, is_main_frame, lambda call: QTimer.singleShot(0, call))

    def create_window(page, _window_type):
        view = QWebEngineView()
        view.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        popup = PopupPage(page.profile(), view)  # same profile: same cookies, storage and BroadcastChannel
        view.setPage(popup)
        _enable_features(popup)
        _follow_fullscreen(popup, view)
        _answer_desktop_media(popup, view)
        popup.windowCloseRequested.connect(view.close)
        # The page's own title ("Presenter View"): the editor's window stays the only "SlideForge" to record.
        popup.titleChanged.connect(lambda title: view.setWindowTitle(title or "SlideForge"))
        view.destroyed.connect(lambda *_: _popups.remove(view) if view in _popups else None)
        view.setWindowTitle("SlideForge")
        view.resize(1400, 900)
        view.show()
        _popups.append(view)
        return popup

    pywebview_qt.BrowserView.WebPage.createWindow = create_window
