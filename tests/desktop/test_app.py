import json
import os
from pathlib import Path
import socket
import threading
import unittest
from unittest import mock

from django.test import SimpleTestCase
from filelock import FileLock

from slideforge.desktop import app


class StablePortTests(SimpleTestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path

        self.data_dir = Path(tempfile.mkdtemp())

    def test_reuses_the_previous_port(self):
        first = app._start_server_on_stable_port(0, self.data_dir)
        port = first.effective_port
        first.close()

        second = app._start_server_on_stable_port(0, self.data_dir)
        self.addCleanup(second.close)
        self.assertEqual(second.effective_port, port)

    def test_falls_back_to_a_free_port_when_the_previous_one_is_taken(self):
        blocker = socket.socket()
        blocker.bind(("127.0.0.1", 0))
        blocker.listen()
        self.addCleanup(blocker.close)
        taken = blocker.getsockname()[1]
        (self.data_dir / "port").write_text(str(taken))

        server = app._start_server_on_stable_port(0, self.data_dir)
        self.addCleanup(server.close)
        self.assertNotEqual(server.effective_port, taken)
        self.assertEqual((self.data_dir / "port").read_text(), str(server.effective_port))


class SingleInstanceTests(SimpleTestCase):
    def test_second_instance_points_to_the_running_one_instead_of_starting(self):
        import tempfile
        from pathlib import Path

        data_dir = Path(tempfile.mkdtemp())
        (data_dir / "instance.json").write_text(json.dumps({"url": "http://127.0.0.1:1234/?token=abc"}))
        running = FileLock(str(data_dir / "instance.lock"))
        running.acquire()
        self.addCleanup(running.release)

        with (
            mock.patch.dict(os.environ),
            mock.patch.object(app, "_prepare_django") as prepare,
            mock.patch.object(app.webbrowser, "open") as browser,
        ):
            code = app.main(["--data-dir", str(data_dir)])

        self.assertEqual(code, 0)
        prepare.assert_not_called()
        browser.assert_called_once_with("http://127.0.0.1:1234/?token=abc")


class PywebviewQtInternalsTests(SimpleTestCase):
    """qt_support.py patches these pywebview internals; fail loudly if an upgrade moves them."""

    def test_hooked_internals_exist(self):
        try:
            from webview.platforms import qt as pywebview_qt
        except Exception as exc:  # Qt backend not installed in this environment
            self.skipTest(f"pywebview Qt backend unavailable: {exc}")
        self.assertTrue(hasattr(pywebview_qt.BrowserView, "WebPage"))
        self.assertTrue(hasattr(pywebview_qt.BrowserView.WebPage, "createWindow"))
        self.assertTrue(hasattr(pywebview_qt.BrowserView, "on_download_requested"))
        self.assertTrue(hasattr(pywebview_qt, "QFileDialog"))


class QtDownloadTests(SimpleTestCase):
    def _download(self, qt6=True):
        methods = ["url", "accept", "cancel"]
        methods += (["downloadDirectory", "downloadFileName", "setDownloadDirectory", "setDownloadFileName"]
                    if qt6 else ["path", "suggestedFileName", "setPath"])
        download = mock.Mock(spec=methods)
        if qt6:
            download.downloadDirectory.return_value = "/tmp/exports"
            download.downloadFileName.return_value = "Scientific talk.zip"
        else:
            download.path.return_value = "/tmp/exports/temporary-name"
            download.suggestedFileName.return_value = "Scientific talk.zip"
        download.url.return_value.fileName.return_value = "blob-uuid"
        return download

    def _save(self, download, chooser):
        from slideforge.desktop import qt_support

        browser = mock.Mock(localization={"global.saveFile": "Save file"})
        qt_support._handle_download(browser, download, chooser)
        return browser

    def test_qt6_sets_directory_and_filename_before_accepting(self):
        download = self._download()
        chooser = mock.Mock(return_value=("/tmp/chosen/My talk.zip", "*.zip"))
        browser = self._save(download, chooser)
        chooser.assert_called_once_with(browser, "Save file", "/tmp/exports/Scientific talk.zip", "*.zip")
        self.assertEqual(download.method_calls[-3:], [
            mock.call.setDownloadDirectory("/tmp/chosen"),
            mock.call.setDownloadFileName("My talk.zip"), mock.call.accept(),
        ])
        download.cancel.assert_not_called()

    def test_qt5_keeps_the_legacy_path_api(self):
        download = self._download(qt6=False)
        self._save(download, mock.Mock(return_value=("/tmp/talk.zip", "*.zip")))
        download.setPath.assert_called_once_with("/tmp/talk.zip")
        download.accept.assert_called_once_with()

    def test_cancel_does_not_accept_or_set_a_destination(self):
        download = self._download()
        self._save(download, mock.Mock(return_value=("", "")))
        download.cancel.assert_called_once_with()
        download.accept.assert_not_called()
        download.setDownloadDirectory.assert_not_called()

    def test_dialog_and_download_errors_cannot_escape_the_qt_callback(self):
        for stage in ("dialog", "destination", "accept"):
            with self.subTest(stage=stage), self.assertLogs("slideforge.desktop.qt_support", level="ERROR"):
                download = self._download()
                chooser = mock.Mock(return_value=("/tmp/talk.zip", "*.zip"))
                if stage == "dialog":
                    chooser.side_effect = RuntimeError("dialog failed")
                elif stage == "destination":
                    download.setDownloadFileName.side_effect = RuntimeError("destination failed")
                else:
                    download.accept.side_effect = RuntimeError("download failed")
                self._save(download, chooser)
                download.cancel.assert_called_once_with()

    def test_failed_cancel_also_cannot_escape_the_qt_callback(self):
        download = self._download()
        download.cancel.side_effect = RuntimeError("request already deleted")
        with self.assertLogs("slideforge.desktop.qt_support", level="ERROR"):
            self._save(download, mock.Mock(side_effect=RuntimeError("dialog failed")))


class DesktopPolishTests(SimpleTestCase):
    def test_icon_ships_with_the_package(self):
        from slideforge.desktop.paths import ICON_PATH

        self.assertTrue(ICON_PATH.is_file())

    def test_install_shortcut_writes_a_desktop_entry(self):
        import sys
        import tempfile

        if not sys.platform.startswith("linux"):
            self.skipTest("Linux only")
        xdg = tempfile.mkdtemp()
        with mock.patch.dict(os.environ, {"XDG_DATA_HOME": xdg}):
            entry = app.install_shortcut()
        text = entry.read_text()
        self.assertIn("Name=SlideHelix", text)
        self.assertIn("Exec=", text)
        icon = Path(xdg) / "icons" / "hicolor" / "256x256" / "apps" / "slideforge.png"
        self.assertIn(f"Icon={icon}", text)
        self.assertTrue(icon.is_file())

    def test_shortcut_goes_on_the_desktop_and_can_be_removed(self):
        import sys
        import tempfile

        from slideforge.desktop import shortcuts

        if not sys.platform.startswith("linux"):
            self.skipTest("Linux only")
        xdg = Path(tempfile.mkdtemp())
        desktop = Path(tempfile.mkdtemp())
        with mock.patch.dict(os.environ, {"XDG_DATA_HOME": str(xdg)}), mock.patch.object(shortcuts, "_desktop_dir", return_value=desktop):
            written = shortcuts.install(desktop=True)
            on_desktop = desktop / "slideforge.desktop"
            self.assertIn(on_desktop, written)
            # Launchers on the desktop must be executable to start (GNOME, KDE).
            self.assertTrue(os.access(on_desktop, os.X_OK))
            self.assertIn(f'Exec="{shortcuts._launcher()}"', on_desktop.read_text())
            removed = shortcuts.remove()
        self.assertFalse(on_desktop.exists())
        self.assertFalse((xdg / "applications" / "slideforge.desktop").exists())
        self.assertEqual(len(removed), 3)

    def _old_icons(self, platform, starts, desktop_icon=True):
        """The icons SlideForge 0.9.1 left, starting the program in `starts`; then what an updated copy makes of them."""
        import subprocess
        import tempfile

        from slideforge.desktop import shortcuts

        home = Path(tempfile.mkdtemp())
        desktop = home / "Desktop"
        desktop.mkdir()

        def powershell(command, env=None, **_kwargs):  # writes the .lnk on Windows
            if env and "SF_LINK" in env:
                link = Path(env["SF_LINK"])
                if "SF_TARGET" not in env:
                    return subprocess.CompletedProcess(command, 0, link.read_text(encoding="utf-16-le").encode(), b"")
                link.write_text(env["SF_TARGET"], encoding="utf-16-le")
            return subprocess.CompletedProcess(command, 0, "", "")

        with (
            mock.patch.object(shortcuts.sys, "platform", platform),
            mock.patch.dict(os.environ, {"XDG_DATA_HOME": str(home / "share"), "APPDATA": str(home / "Roaming")}),
            mock.patch.object(shortcuts.Path, "home", return_value=home),
            mock.patch.object(shortcuts, "_desktop_dir", return_value=desktop),
            mock.patch.object(shortcuts.paths, "default_data_dir", return_value=home / "data"),
            mock.patch.object(shortcuts.subprocess, "run", side_effect=powershell),
        ):
            here = Path(shortcuts.sys.executable).parent
            with mock.patch.object(shortcuts, "APP_NAME", "SlideForge"), mock.patch.object(shortcuts, "OLD_NAME", "none"):
                with mock.patch.object(shortcuts, "_launcher", return_value=(starts or here) / "slideforge-gui"):
                    shortcuts.install(desktop=desktop_icon)
            with mock.patch.object(shortcuts, "_launcher", return_value=here / "slideforge-gui"):
                renamed = shortcuts.rename_after_update()
                again = shortcuts.rename_after_update()
            menu = shortcuts._launchers("SlideHelix")[0]
            self.assertFalse(again, "a second start renamed them again")
            return renamed, sorted(path.name for path in desktop.iterdir()), menu, shortcuts._launchers("SlideForge")[0]

    def test_an_update_from_slideforge_renames_its_icons(self):
        for platform, ending in (("linux", None), ("darwin", ".app"), ("win32", ".lnk")):
            with self.subTest(platform):
                renamed, on_desktop, menu, old = self._old_icons(platform, None)
                self.assertTrue(renamed)
                self.assertTrue(menu.exists())
                if ending:
                    self.assertEqual(on_desktop, [f"SlideHelix{ending}"])
                    self.assertFalse(old.exists())
                else:  # the file keeps its name, so a dock it was pinned to still finds it
                    self.assertEqual(on_desktop, ["slideforge.desktop"])
                    self.assertIn("\nName=SlideHelix\n", menu.read_text())

    def test_renaming_the_icons_adds_none_and_leaves_another_copys_alone(self):
        for platform in ("linux", "darwin", "win32"):
            with self.subTest(platform):
                self.assertEqual(self._old_icons(platform, None, desktop_icon=False)[:2], (True, []))
                renamed, on_desktop, _menu, old = self._old_icons(platform, Path("/opt/other/bin"))
                self.assertFalse(renamed)
                self.assertTrue(old.exists())
                self.assertIn("lideforge", on_desktop[0].lower())

    def test_similar_environment_name_does_not_claim_another_copy(self):
        import sys

        other = Path(str(Path(sys.executable).parent) + "-other")
        for platform in ("linux", "darwin", "win32"):
            with self.subTest(platform):
                self.assertFalse(self._old_icons(platform, other)[0])

    def test_install_and_remove_leave_unrelated_launchers_alone(self):
        import tempfile

        from slideforge.desktop import shortcuts

        for platform in ("linux", "darwin", "win32"):
            with (
                self.subTest(platform),
                tempfile.TemporaryDirectory() as folder,
                mock.patch.object(shortcuts.sys, "platform", platform),
                mock.patch.object(shortcuts.Path, "home", return_value=Path(folder)),
                mock.patch.object(shortcuts, "_desktop_dir", return_value=None),
                mock.patch.dict(os.environ, {"APPDATA": folder, "XDG_DATA_HOME": folder}),
                mock.patch.object(shortcuts, "_windows_target", return_value=Path(folder) / "another.exe"),
                mock.patch.object(shortcuts, "_install_windows", return_value=[]),
                mock.patch.object(shortcuts, "_install_macos", return_value=[]),
            ):
                old = shortcuts._launchers("SlideForge")[0]
                new = shortcuts._launchers("SlideHelix")[0]
                for entry in dict.fromkeys((old, new)):
                    if entry != old:
                        shortcuts.install()
                        self.assertTrue(old.exists())
                    entry.parent.mkdir(parents=True, exist_ok=True)
                    if platform == "darwin":
                        entry.mkdir()
                        (entry / "unrelated").touch()
                    else:
                        entry.write_text("unrelated")
                with self.assertRaisesRegex(RuntimeError, "Another application"):
                    shortcuts.install()
                self.assertEqual(shortcuts.remove(), [])
                self.assertTrue(old.exists())
                self.assertTrue(new.exists())

    def test_shortcuts_of_a_deleted_copy_are_replaced_and_those_of_a_working_one_kept(self):
        import plistlib
        import tempfile

        from slideforge.desktop import shortcuts

        for platform in ("linux", "darwin", "win32"):
            for name in ("SlideForge", "SlideHelix"):
                with (
                    self.subTest(platform=platform, name=name),
                    tempfile.TemporaryDirectory() as folder,
                    mock.patch.object(shortcuts.sys, "platform", platform),
                    mock.patch.object(shortcuts.Path, "home", return_value=Path(folder)),
                    mock.patch.object(shortcuts, "_desktop_dir", return_value=None),
                    mock.patch.dict(os.environ, {"APPDATA": folder, "XDG_DATA_HOME": folder}),
                    mock.patch.object(shortcuts, "_windows_target", side_effect=lambda link: Path(link.read_text())),
                    mock.patch.object(shortcuts, "_install_windows", return_value=[]),
                    mock.patch.object(shortcuts, "_install_macos", return_value=[]),
                ):
                    program = Path(folder) / "gone" / "slideforge-gui"
                    entry = shortcuts._launchers(name)[0]
                    if platform == "darwin":
                        script = entry / "Contents" / "MacOS" / name
                        script.parent.mkdir(parents=True)
                        script.write_text(f'#!/bin/sh\nexec "{program}" "$@"\n')
                        (entry / "Contents" / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": "io.github.dmighty007.slideforge"}))
                    else:
                        entry.parent.mkdir(parents=True)
                        entry.write_text(f'[Desktop Entry]\nName={name}\nExec="{program}"\n' if platform == "linux" else str(program))

                    program.parent.mkdir()
                    program.touch()
                    self.assertEqual(shortcuts.remove(), [])
                    if platform == "linux" or name == "SlideHelix":
                        with self.assertRaisesRegex(RuntimeError, "Another application"):
                            shortcuts.install()
                    self.assertTrue(entry.exists())

                    program.unlink()
                    self.assertFalse(shortcuts.rename_after_update(), "a start by itself touched another copy's icon")
                    shortcuts.install()
                    if platform == "linux":
                        self.assertIn(f'Exec="{shortcuts._launcher()}"', entry.read_text())
                    self.assertTrue(shortcuts.remove() or not entry.exists())
                    self.assertFalse(entry.exists())

    @unittest.skipIf(os.name == "nt", "install.sh is for Linux and macOS")
    def test_installer_finishes_when_the_app_cannot_handle_its_shortcuts(self):
        import subprocess
        import tempfile

        script = Path(__file__).resolve().parents[2] / "install.sh"
        with tempfile.TemporaryDirectory() as home:
            programs = Path(home) / ".local" / "bin"
            programs.mkdir(parents=True)

            def run(app, *args):
                for name, text in (("uv", 'echo "uv $1 $2"'), ("slidehelix", app)):
                    (programs / name).write_text(f"#!/bin/sh\n{text}\n")
                    (programs / name).chmod(0o755)
                return subprocess.run(["sh", str(script), *args], env={**os.environ, "HOME": home}, capture_output=True, text=True, timeout=30)

            removed = run("exit 126", "--uninstall")
            self.assertEqual(removed.returncode, 0, removed.stderr)
            self.assertIn("uv tool uninstall", removed.stdout)
            self.assertIn("Delete them by hand", removed.stdout)

            for refused in (True, False):
                installed = run('[ "$1" = --version ] && echo "SlideHelix 9.9.9"' + ("" if refused else "; exit 0"))
                self.assertEqual(installed.returncode, 0, installed.stderr)
                self.assertIn("SlideHelix 9.9.9 is installed", installed.stdout)
                self.assertEqual("could not be added" in installed.stdout, refused)
                self.assertEqual("applications menu or run" in installed.stdout, not refused)

    def test_updated_version_is_read_for_both_command_names(self):
        import tempfile

        from slideforge.desktop import updates

        with tempfile.TemporaryDirectory() as folder:
            updater = updates.Updater(Path(folder))
            for name in ("slidehelix", "slideforge", "slidehelix.exe", "slideforge.exe"):
                console = Path(folder) / name
                console.touch()
                gui = console.with_name(console.stem + "-gui" + console.suffix)
                for command in (console, gui):
                    command.touch()
                    with (
                        self.subTest(command=command),
                        mock.patch.object(updates.sys, "argv", [str(command), "--no-open"]),
                        mock.patch.object(updates.subprocess, "run", return_value=mock.Mock(returncode=0, stdout="SlideHelix 0.10.2")) as run,
                    ):
                        self.assertEqual(updates.restart_command(), [str(command), "--no-open"])
                        self.assertEqual(updater._new_version(), "0.10.2")
                        self.assertEqual(run.call_args.args[0], [str(console), "--version"])

    def test_data_from_slideforge_is_still_used(self):
        import tempfile

        from slideforge.desktop import paths

        base = Path(tempfile.mkdtemp())
        with mock.patch.object(paths, "user_data_dir", side_effect=lambda name, appauthor: str(base / name)):
            self.assertEqual(paths.default_data_dir(), base / "SlideHelix")
            (base / "SlideForge").mkdir()
            self.assertEqual(paths.default_data_dir(), base / "SlideForge")


class DatabaseBackupTests(SimpleTestCase):
    databases = {"default"}

    def test_backup_is_taken_only_when_migrations_are_pending(self):
        import tempfile
        from pathlib import Path

        data = Path(tempfile.mkdtemp())
        db = data / "slideforge.sqlite3"
        import sqlite3

        with sqlite3.connect(db) as conn:
            conn.execute("create table t (x)")
        plan = "django.db.migrations.executor.MigrationExecutor.migration_plan"
        with mock.patch(plan, return_value=[]):
            app._backup_database_before_migrating(db_path=db)
        self.assertFalse((data / "backups").exists())

        with mock.patch(plan, return_value=["pending"]):
            for _ in range(7):
                app._backup_database_before_migrating(db_path=db)
        backups = sorted((data / "backups").glob("slideforge-*.sqlite3"))
        self.assertEqual(len(backups), 5)
        with sqlite3.connect(backups[-1]) as conn:
            self.assertEqual(conn.execute("select name from sqlite_master").fetchall(), [("t",)])


class SaveBeforeCloseTests(SimpleTestCase):
    """Closing the window lets the page save what was just typed first (a word typed right before closing could
    be lost: the window went before the text box handed it over and before the next autosave)."""

    class _Events:
        def __init__(self):
            self.handlers = []

        def __iadd__(self, handler):
            self.handlers.append(handler)
            return self

    class _Window:
        def __init__(self, answers=True):
            self.events = mock.Mock()
            self.events.closing = SaveBeforeCloseTests._Events()
            self.answers = answers
            self.scripts = []
            self.destroyed = threading.Event()

        def run_js(self, script):
            # A page that answers finishes its save on the second look at the flag.
            self.scripts.append(script)
            if "sfFlushBeforeClose" in script:
                return "started"
            polls = sum("__sfCloseFlush ||" in s for s in self.scripts)
            return "done" if self.answers and polls >= 2 else "saving"

        def evaluate_js(self, script, callback=None):
            raise AssertionError("evaluate_js wraps the script in eval(), which the page's CSP blocks")

        def destroy(self):
            self.destroyed.set()

    def test_first_close_waits_for_the_page_then_closes(self):
        window = self._Window()
        app._save_before_close(window)
        [on_closing] = window.events.closing.handlers
        self.assertIs(on_closing(), False)  # held back
        self.assertTrue(window.destroyed.wait(2))
        self.assertIn("sfFlushBeforeClose", window.scripts[0])
        self.assertNotIn("eval(", window.scripts[0])
        self.assertGreaterEqual(len(window.scripts), 3)  # waited for the page to say it had saved
        self.assertIs(on_closing(), True)  # the close that follows goes through

    def test_a_page_that_does_not_answer_does_not_keep_the_window_open(self):
        window = self._Window(answers=False)
        with mock.patch.object(app, "CLOSE_FLUSH_TIMEOUT", 0.2):
            app._save_before_close(window)
            self.assertIs(window.events.closing.handlers[0](), False)
            self.assertTrue(window.destroyed.wait(2))


class OpenFilesFromTheCommandLineTests(SimpleTestCase):
    """`slideforge talk.pptx`: the file is queued for the editor (open_files.py), here or in the running instance."""

    def setUp(self):
        import tempfile

        self.data_dir = Path(tempfile.mkdtemp())
        self.folder = Path(tempfile.mkdtemp())
        self.deck = self.folder / "Talk.pptx"
        self.deck.write_bytes(b"PK\x03\x04 a deck")

    def test_files_given_while_slideforge_runs_open_in_its_window_not_in_a_browser(self):
        from slideforge.desktop import open_files

        (self.data_dir / "instance.json").write_text(json.dumps({"url": "http://127.0.0.1:1234/?token=abc"}))
        running = FileLock(str(self.data_dir / "instance.lock"))
        running.acquire()
        self.addCleanup(running.release)
        keynote = self.folder / "Other.key"
        keynote.write_bytes(b"PK\x03\x04")
        slides = self.folder / "Beamer.pdf"  # a PDF opens too, its pages as slides
        slides.write_bytes(b"%PDF-1.4\n%%EOF\n")
        with (
            mock.patch.dict(os.environ),
            mock.patch.object(app, "_prepare_django") as prepare,
            mock.patch.object(app.webbrowser, "open") as browser,
        ):
            code = app.main(["--data-dir", str(self.data_dir), str(self.deck), str(keynote), str(slides)])
        self.assertEqual(code, 0)
        prepare.assert_not_called()
        browser.assert_not_called()
        queued = open_files.pending(self.data_dir)
        self.assertEqual([(item["name"], item["kind"]) for item in queued], [("Talk.pptx", "pptx"), ("Other.key", "keynote"), ("Beamer.pdf", "pdf")])

    def test_a_new_instance_queues_the_files_before_the_page_loads(self):
        from slideforge.desktop import open_files

        with (
            mock.patch.dict(os.environ),
            mock.patch.object(app, "_prepare_django", side_effect=app.StartupError("stop here")),
            mock.patch.object(app, "_notify"),
        ):
            app.main(["--data-dir", str(self.data_dir), str(self.deck)])
        self.assertEqual([item["name"] for item in open_files.pending(self.data_dir)], ["Talk.pptx"])

    def test_missing_and_unsupported_files_are_refused_before_anything_starts(self):
        notes = self.folder / "notes.txt"
        notes.write_text("not a deck")
        for argument, words in ((str(self.folder / "Missing.pptx"), "No such file"), (str(notes), "Cannot open notes.txt")):
            with (
                mock.patch.dict(os.environ),
                mock.patch.object(app, "_prepare_django") as prepare,
                mock.patch.object(app, "_notify") as notify,
            ):
                code = app.main(["--data-dir", str(self.data_dir), argument])
            self.assertEqual(code, 2, argument)
            prepare.assert_not_called()
            self.assertIn(words, notify.call_args.args[0])
        self.assertFalse((self.data_dir / "open-requests").exists())


def test_an_update_started_during_a_check_stays_the_only_one(tmp_path, monkeypatch):
    from slideforge.desktop import updates

    updater = updates.Updater(tmp_path)
    updater.origin = updates.Origin("pypi", "pip")
    runs = []
    monkeypatch.setattr(updates, "update_command", lambda origin: ["true"])
    monkeypatch.setattr(updater, "_run_update", runs.append)

    def latest_version(origin):  # the user presses Update while the check waits for its answer
        assert updater.start_update()
        return "99.0"

    monkeypatch.setattr(updates, "latest_version", latest_version)
    updater.check()
    assert updater.state == "updating"
    updater.start_update()
    assert len(runs) == 1


def test_a_malformed_update_file_is_ignored(tmp_path):
    from slideforge.desktop import updates

    kind = updates.detect_origin().kind
    for text in ("[]", '{"origin": "%s", "latest": "1.0", "checkedAt": null}' % kind):
        (tmp_path / "updates.json").write_text(text)
        assert updates.Updater(tmp_path).checked_at == 0.0
