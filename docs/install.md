---
title: Install
description: Install SlideHelix on Linux, macOS or Windows with one line, or from PyPI with pip.
---

# Install SlideHelix

<p class="sf-page-lead">One line in a terminal. No administrator rights, no Python to set up first, no account.</p>

## Recommended: the installer

The installer sets up Python and the app for your user, then adds a menu entry and a desktop icon. It needs an
internet connection.

These commands download and run a script from this project's GitHub repository. You can read the [Linux/macOS script](https://github.com/dmighty007/slideforge-studio/blob/main/install.sh)
or the [Windows script](https://github.com/dmighty007/slideforge-studio/blob/main/install.ps1) first.

=== "Linux and macOS"

    Open **Terminal**, paste this command, and press Enter:

    ```bash
    curl -fsSL https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.sh | sh
    ```

=== "Windows"

    Open **PowerShell**, paste this command, and press Enter:

    ```powershell
    irm https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.ps1 | iex
    ```

Wait for the installer to finish, then launch **SlideHelix** from your applications menu.
The installer uses the latest source from GitHub's `main` branch. For a published PyPI
release instead, see the [desktop guide](DESKTOP.md#install).

[Make your first presentation →](getting-started.md){ .md-button .md-button--primary }

## Alternative: install with pip

Use this if you already have a working Python environment. It installs the latest
published release from PyPI.

=== "Linux and macOS"

    ```bash
    python -m pip install "slideforge-studio[qt]"
    ```

=== "Windows"

    ```powershell
    python -m pip install slideforge-studio
    ```

Then start the app, or add shortcuts:

```bash
slidehelix
slidehelix --install-shortcut
```

## Update or remove

The app offers an update when a newer version is available. You can also run the
installer again. See [update options](DESKTOP.md#updates) for details.

To uninstall an installer-managed copy:

=== "Linux and macOS"

    ```bash
    curl -fsSL https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.sh | sh -s -- --uninstall
    ```

=== "Windows"

    ```powershell
    $env:SLIDEFORGE_UNINSTALL = "1"
    irm https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.ps1 | iex
    Remove-Item Env:SLIDEFORGE_UNINSTALL
    ```

Your saved presentations are kept. For a pip installation, run `slidehelix --remove-shortcut`
before `python -m pip uninstall slideforge-studio` so the app can remove its own shortcuts.

## Need help?

If the window does not open, or Qt reports an error, see [Troubleshooting](troubleshooting.md). Storage locations,
updates and logs are in the [desktop guide](DESKTOP.md). To run from source, use the [development guide](DEVELOPMENT.md).
