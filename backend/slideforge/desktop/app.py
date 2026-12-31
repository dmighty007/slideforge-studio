"""`slidehelix` command: start the local server and open the editor in a window (or the browser)."""

import argparse
import errno
import json
import logging
import logging.handlers
import os
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from datetime import datetime
from pathlib import Path

from filelock import FileLock, Timeout

from slideforge import __version__
from slideforge.desktop import open_files, paths, qt_support, share_tunnel
from slideforge.desktop.logformat import UTCFormatter

log = logging.getLogger("slideforge")


def _parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="slidehelix",
        description="SlideHelix presentation editor.",
        epilog="Files given are opened in the editor, each as a new project (PowerPoint .pptx, Keynote .key, a PDF "
        "(its pages as slides) or a SlideHelix .json export). If SlideHelix is already running, they open in its window.",
    )
    parser.add_argument("files", nargs="*", metavar="FILE", help="a presentation to open (.pptx, .key, .pdf or .json)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--browser", action="store_true", help="open in the default web browser instead of a window")
    mode.add_argument("--no-open", action="store_true", help="only start the server and print its URL")
    parser.add_argument("--port", type=int, default=0, help="port to listen on (default: a free port)")
    parser.add_argument("--data-dir", help="where to keep the database, media and config (default: per-user data dir)")
    parser.add_argument("--install-shortcut", action="store_true", help="add SlideHelix to the application menu and put its icon on the desktop")
    parser.add_argument("--no-desktop-icon", action="store_true", help="with --install-shortcut: the application menu only")
    parser.add_argument("--remove-shortcut", action="store_true", help="remove the menu entry and desktop icon")
    parser.add_argument("--version", action="version", version=f"SlideHelix {__version__}")
    return parser.parse_args(argv)


def _prepare_django():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "slideforge.desktop.settings")
    import django
    from django.core.management import call_command

    django.setup()
    _backup_database_before_migrating()
    call_command("migrate", verbosity=0, interactive=False)


def _backup_database_before_migrating(keep: int = 5, db_path=None) -> None:
    """Copy the database into <data dir>/backups before an upgrade changes its schema."""
    import sqlite3

    from django.conf import settings
    from django.db import connection
    from django.db.migrations.executor import MigrationExecutor

    db_path = Path(db_path or settings.DATABASES["default"]["NAME"])
    if not db_path.exists() or db_path.stat().st_size == 0:
        return  # first run: nothing to protect
    executor = MigrationExecutor(connection)
    if not executor.migration_plan(executor.loader.graph.leaf_nodes()):
        return
    backups = db_path.parent / "backups"
    backups.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")  # sortable; unique even for back-to-back runs
    target = backups / f"slideforge-{stamp}.sqlite3"
    with sqlite3.connect(db_path) as source, sqlite3.connect(target) as copy:
        source.backup(copy)  # consistent copy even with WAL
    log.info("Backed up the database to %s before migrating", target)
    for old in sorted(backups.glob("slideforge-*.sqlite3"))[:-keep]:
        old.unlink(missing_ok=True)


def _start_server(port):
    from waitress.server import create_server

    from slideforge.desktop.wsgi import application

    server = create_server(
        application,
        host="127.0.0.1",
        port=port,
        threads=8,
        max_request_body_size=1024 * 1024 * 1024,
        ident="SlideHelix",
    )
    threading.Thread(target=server.run, name="slideforge-server", daemon=True).start()
    return server


def _start_server_on_stable_port(requested_port, data_dir):
    """Reuse the port from the last launch when possible.

    The browser keys localStorage by origin (including the port), and the editor keeps the open project and
    unsaved-change backups there, so a new port on every launch would start with an empty project each time.
    """
    port_file = data_dir / "port"
    if requested_port:
        return _start_server(requested_port)
    try:
        previous = int(port_file.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        previous = 0
    server = None
    if previous:
        # A just-closed instance may release the port a moment later, so retry briefly before giving it up.
        for attempt in range(10):
            try:
                server = _start_server(previous)
                break
            except OSError:
                if attempt < 9:
                    time.sleep(0.2)
        else:
            log.warning("Port %s is taken; using a new one (the open project will not be restored this time)", previous)
    if server is None:
        server = _start_server(0)
    try:
        port_file.write_text(str(server.effective_port), encoding="utf-8")
    except OSError:
        pass
    return server


class StartupError(Exception):
    """A problem the user can fix; the message is shown as-is."""


def _setup_logging(data_dir) -> None:
    """Log to <data dir>/slideforge.log from the very start (Django's settings reuse the same file)."""
    handler = logging.handlers.RotatingFileHandler(
        data_dir / "slideforge.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8"
    )
    handler.setFormatter(UTCFormatter())
    root = logging.getLogger()
    root.addHandler(handler)
    root.setLevel(logging.INFO)


def _notify(message: str, *, gui: bool, error: bool = True) -> None:
    """Tell the user something: on the console if there is one, and in a dialog for GUI launches."""
    if sys.stderr is not None:
        print(message, file=sys.stderr if error else sys.stdout, flush=True)
    if not gui:
        return
    try:
        import tkinter
        from tkinter import messagebox

        root = tkinter.Tk()
        root.withdraw()
        (messagebox.showerror if error else messagebox.showinfo)("SlideHelix", message)
        root.destroy()
    except Exception:  # no Tk available: the message is still in the log
        pass


def _webview_storage(data_dir: Path) -> Path:
    """The window's profile folder (<data dir>/webview).

    Earlier versions kept it in ~/.pywebview by mistake (see qt_support.use_storage_path). The default data
    directory takes over that localStorage once, so the open project and any unsaved-change backups carry over;
    other data directories start with their own, empty storage.
    """
    # Absolute: given a relative --data-dir (./data), Qt kept the cookies there but dropped localStorage, so the
    # open project and the unsaved-change backups were lost at every restart.
    storage = Path(data_dir).expanduser().resolve() / "webview"
    legacy = Path.home() / ".pywebview" / "Local Storage"
    try:
        is_default = data_dir.resolve() == Path(paths.default_data_dir()).resolve()
        if is_default and legacy.is_dir() and not (storage / "Local Storage").exists():
            storage.mkdir(parents=True, exist_ok=True)
            shutil.copytree(legacy, storage / "Local Storage")
            log.info("Moved the window's local storage from %s to %s", legacy, storage)
    except OSError as exc:  # a failed copy only loses the open-project pointer
        log.warning("Could not carry over the window's local storage: %s", exc)
    return storage


# How long closing the window waits for the page to put away what was just typed and save it.
CLOSE_FLUSH_TIMEOUT = 6.0
CLOSE_FLUSH_POLL = 0.1

# Started with run_js, not evaluate_js: evaluate_js wraps the script in eval(), which the page's Content Security
# Policy forbids (script-src has no 'unsafe-eval'), so the save before closing never ran. The page sets a flag when
# the save ends; Python reads it.
_CLOSE_FLUSH_START = (
    "window.__sfCloseFlush = 'saving';"
    "Promise.resolve(window.sfFlushBeforeClose ? window.sfFlushBeforeClose() : true)"
    ".catch(function () {}).then(function () { window.__sfCloseFlush = 'done'; });"
    "'started'"
)
_CLOSE_FLUSH_STATE = "window.__sfCloseFlush || ''"


def _save_before_close(window) -> None:
    """Closing the window first lets the page finish the edit in progress and save it, then closes it.

    A word typed just before closing could be lost: the window went at once, before the text box had handed its
    words to the deck and before the next autosave. The first close is held back; the page's
    sfFlushBeforeClose() commits the edit and saves (showing "Saving before closing…"), then the window is
    closed for good. If the page does not finish in time (not loaded, busy), the window closes anyway.
    """
    state = {"closing": False}

    def flush_then_close():
        try:
            window.run_js(_CLOSE_FLUSH_START)
            deadline = time.monotonic() + CLOSE_FLUSH_TIMEOUT
            while True:
                if str(window.run_js(_CLOSE_FLUSH_STATE) or "").strip('"') == "done":
                    break
                if time.monotonic() >= deadline:
                    log.warning("The page did not finish saving within %.0f s of closing", CLOSE_FLUSH_TIMEOUT)
                    break
                time.sleep(CLOSE_FLUSH_POLL)
        except Exception:  # the window must close whatever happens here
            log.exception("Saving before close failed")
        window.destroy()

    def on_closing():
        if state["closing"]:
            return True  # the second close, ours: let it through
        state["closing"] = True
        threading.Thread(target=flush_then_close, name="save-before-close", daemon=True).start()
        return False  # held back until the page has saved

    window.events.closing += on_closing


def _open_window(url, data_dir, *, gui: bool) -> bool:
    """Show the editor in a native window. Returns False if no GUI backend is available."""
    hint = 'On Linux and macOS, install a GUI backend with: pip install "slideforge-studio[qt]"'
    try:
        import webview
    except ImportError as exc:
        log.warning("Native window unavailable: %s", exc)
        _notify(f"Native window unavailable ({exc}).\n{hint}", gui=gui)
        return False
    try:
        use_qt = qt_support.available()
        if use_qt:
            qt_support.check_platform()
        webview.settings["ALLOW_DOWNLOADS"] = True
        window = webview.create_window("SlideHelix", url, width=1440, height=900, min_size=(1024, 680))
        _save_before_close(window)
        # Prefer Qt when installed: it has a built-in PDF viewer (WebKitGTK does not), and we configure it ourselves.
        backend = None
        # Persistent profile: the editor keeps the open project and unsaved-change backups in localStorage.
        storage = _webview_storage(data_dir)
        if use_qt:
            qt_support.prepare(window)
            qt_support.use_storage_path(storage)
            backend = "qt"
        webview.start(
            gui=backend,
            private_mode=False,
            storage_path=str(storage),
            icon=str(paths.ICON_PATH),
        )
    except qt_support.QtPlatformError as exc:  # Qt is there: the hint to install it would mislead
        log.warning("Native window unavailable: %s", exc)
        _notify(str(exc), gui=gui)
        return False
    except Exception as exc:  # pywebview raises various errors when no GUI toolkit is installed
        log.warning("Native window unavailable: %s", exc)
        _notify(f"Native window unavailable ({exc}).\n{hint}", gui=gui)
        return False
    return True


def _wait_forever(server):
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()


def _show_running_instance(data_dir, no_open, *, gui: bool, files=()) -> int:
    """Another SlideHelix already owns this data directory: point the user at it instead of starting a second one.
    Files to open go to its queue; its window picks them up (open_files.py), so no browser tab is opened for them."""
    for path in files:
        open_files.add(data_dir, path)
    try:
        url = json.loads((data_dir / "instance.json").read_text(encoding="utf-8"))["url"]
    except (OSError, ValueError, KeyError):
        if files:
            print("SlideHelix is starting; the files will open once it has.", flush=True)
            return 0
        _notify("SlideHelix is already running (it may still be starting up).", gui=gui)
        return 1
    if files:
        print("Opening " + ", ".join(path.name for path in files) + f" in the running SlideHelix ({url})", flush=True)
        return 0
    print(f"SlideHelix is already running at {url}", flush=True)
    if not no_open:
        webbrowser.open(url)
    return 0


def _clean_up_unused_assets() -> None:
    from django.db import connection

    from slideforge.studio.asset_cleanup import collect_unused_assets

    try:
        collect_unused_assets()
    except Exception:
        log.exception("Cleaning up unused uploads failed")
    finally:
        connection.close()


def _rename_shortcuts() -> None:
    from slideforge.desktop import shortcuts

    try:
        if shortcuts.rename_after_update():
            log.info("Renamed the shortcuts to %s", shortcuts.APP_NAME)
    except Exception:
        log.exception("Renaming the shortcuts failed")


def _data_dir_or_fail():
    try:
        data_dir = paths.data_dir()
        (data_dir / "media").mkdir(exist_ok=True)
        probe = data_dir / ".write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return data_dir
    except OSError as exc:
        location = os.environ.get("SLIDEFORGE_DATA_DIR") or "the default data directory"
        raise StartupError(f"Cannot use {location} for SlideHelix data: {exc.strerror or exc}") from exc


def _run(args, *, gui: bool) -> int:
    data_dir = _data_dir_or_fail()
    _setup_logging(data_dir)
    log.info("Starting SlideHelix %s (data directory %s)", __version__, data_dir)

    # One running instance per data directory: two would race on migrations and write the same SQLite file.
    lock = FileLock(str(data_dir / "instance.lock"))
    try:
        lock.acquire(timeout=0)
    except Timeout:
        return _show_running_instance(data_dir, args.no_open, gui=gui, files=getattr(args, "open_paths", ()))

    # Files given on the command line: queued before the page loads, which opens them (open_files.py).
    for path in getattr(args, "open_paths", ()):
        open_files.add(data_dir, path)

    instance_file = data_dir / "instance.json"
    # A plain "kill" (or logging out) should still clean up below, including a running share tunnel.
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        token = secrets.token_urlsafe(32)
        os.environ["SLIDEFORGE_LAUNCH_TOKEN"] = token

        _prepare_django()
        threading.Thread(target=_clean_up_unused_assets, name="slideforge-asset-cleanup", daemon=True).start()
        threading.Thread(target=_rename_shortcuts, name="slideforge-shortcuts", daemon=True).start()
        try:
            server = _start_server_on_stable_port(args.port, data_dir)
        except OSError as exc:
            if exc.errno == errno.EADDRINUSE and args.port:
                raise StartupError(f"Port {args.port} is already in use. Pick another with --port, or omit it.") from exc
            raise
        url = f"http://127.0.0.1:{server.effective_port}/?token={token}"
        # Owner-only from the start: the URL carries the launch token.
        fd = os.open(instance_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump({"url": url, "pid": os.getpid()}, handle)

        print(f"SlideHelix {__version__} running at {url}\nData directory: {data_dir}", flush=True)

        if args.no_open:
            _wait_forever(server)
            return 0
        if not args.browser and _open_window(url, data_dir, gui=gui):
            server.close()  # window closed: quit
            return 0
        if gui:
            # No console to stop a browser-mode server from, so don't leave one running invisibly.
            server.close()
            return 1
        webbrowser.open(url)
        print("Press Ctrl+C to stop.", flush=True)
        _wait_forever(server)
        return 0
    finally:
        share_tunnel.shutdown()
        instance_file.unlink(missing_ok=True)
        lock.release()


def install_shortcut(*, desktop: bool = False) -> Path:
    """Add SlideHelix to the application menu (and, with desktop=True, the desktop). Returns the menu entry."""
    from slideforge.desktop import shortcuts

    try:
        return shortcuts.install(desktop=desktop)[0]
    except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
        raise StartupError(f"Could not add the shortcut: {exc}") from exc


def main(argv=None, *, gui: bool = False) -> int:
    args = _parse_args(sys.argv[1:] if argv is None else argv)
    if args.install_shortcut:
        from slideforge.desktop import shortcuts

        try:
            written = shortcuts.install(desktop=not args.no_desktop_icon)
        except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
            _notify(f"Could not add the shortcut: {exc}", gui=gui)
            return 1
        print("Added SlideHelix:\n" + "\n".join(f"  {path}" for path in written))
        print("Remove with: slidehelix --remove-shortcut")
        return 0
    if args.remove_shortcut:
        from slideforge.desktop import shortcuts

        removed = shortcuts.remove()
        print("Removed:\n" + "\n".join(f"  {path}" for path in removed) if removed else "No SlideHelix shortcuts found.")
        return 0
    if args.data_dir:
        os.environ["SLIDEFORGE_DATA_DIR"] = args.data_dir
    # Files to open are checked before anything starts: a typo is reported, not a window without the deck.
    try:
        args.open_paths = [open_files.check(path) for path in args.files]
    except (open_files.OpenFileError, OSError) as exc:
        _notify(str(exc), gui=gui)
        return 2
    try:
        return _run(args, gui=gui)
    except StartupError as exc:
        log.error("%s", exc)
        _notify(str(exc), gui=gui)
        return 1
    except Exception:
        log.exception("SlideHelix failed to start")
        _notify(f"SlideHelix failed to start:\n\n{traceback.format_exc(limit=5)}", gui=gui)
        return 1


def gui_main() -> int:
    """Entry point for `slidehelix-gui` (no console window on Windows): report problems in dialogs."""
    return main(gui=True)
