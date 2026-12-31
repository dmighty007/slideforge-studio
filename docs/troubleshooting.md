---
title: Troubleshooting
description: Fixes for a window that does not open, missing fonts, trajectories that do not load and exports that look different.
---

# Troubleshooting

<p class="sf-page-lead">Find the message or the symptom you see. If it is not here, open an <a href="https://github.com/dmighty007/slideforge-studio/issues">issue on GitHub</a> with the message and your operating system.</p>

## The app does not start

### Failed to create wl_display, or a Qt platform plugin error { #ubuntu-wayland-or-qt-platform-plugin-error }

Qt could not reach your desktop session. Let Qt choose the platform:

```bash
env -u QT_QPA_PLATFORM slidehelix
```

On an X11 desktop, or with XWayland, ask for X11:

```bash
QT_QPA_PLATFORM=xcb slidehelix
```

Forcing `QT_QPA_PLATFORM=wayland` works only inside a running Wayland session.

### libxcb-cursor.so.0 is missing

Install the system package. Reinstalling SlideHelix does not add it.

```bash
sudo apt install libxcb-cursor0
```

### It opens in the browser instead of a window

The native window needs a GUI backend. With pip, install the Qt one:

```bash
python -m pip install "slideforge-studio[qt]"
```

The editor in the browser is the same one, so you can also stay there: `slidehelix --browser`.

### There is no desktop, for example over SSH

```bash
slidehelix --no-open
```

This only starts the server and prints its address. Open the whole address, including `?token=…`. The server listens on the machine itself, so forward the port to reach it from elsewhere.

## Saving presentations

### The server cannot be reached

Keep the editor open. SlideHelix retries the save automatically and clears the warning when it succeeds.
For a separate copy while you wait, export the presentation as JSON.

### Another window changed or deleted the project

If another window saved a different version, export your current edits as JSON before choosing which copy to keep.
Reload to use the other window's version, or press ++ctrl+s++ to save your version over it.
If the other window deleted the project, ++ctrl+s++ saves the open deck as a new project.

## Trajectories and structures

### The trajectory is rejected

The structure needs the same atoms as the trajectory, in the same order. If the trajectory was written without water, use a structure without water. For DCD, every frame has to hold all atoms. NetCDF-4/HDF5 files are not supported; convert them to XTC or DCD.

### The molecule breaks apart or stretches across the box

Turn on **Repair bonds across periodic cells**. If a still GRO structure is drawn with ribbons across the whole cell, make it whole first, for example with `gmx trjconv -pbc mol`.

### Helices flicker during playback

SlideHelix assigns secondary structure again on every frame. A helix end whose hydrogen bond comes and goes changes with it. That is in your data. Turn on **Interpolate motion between frames** to blend the ribbons from one frame to the next, or choose **Spectrum** if the changes distract from your point.

### MP4 and GIF export are not available

They need [FFmpeg](DESKTOP.md#external-tools) on the computer that runs SlideHelix.

## Imported decks

### Lines break differently from the original

A font is missing. SlideHelix lists those it could not find and offers to download the ones Google Fonts has. **Add Font Files…** in the command palette takes your own files. See [fonts in imported presentations](DESKTOP.md#fonts-in-imported-presentations).

### Something is missing or turned into a picture

Open **Review import** in the toolbar. It lists the changes slide by slide.

## Presenting

### The presenter window is empty where a molecule or web page is

The presenter view does not draw embedded viewers. The audience still sees them on the main screen.

### The recording shows the whole window

The desktop app, and browsers other than Chrome and Edge, record the window. Hide the timer with ++t++ first, or record from Chrome or Edge.

## Where the log is

SlideHelix prints its data folder when it starts. The log and your presentations are in it. [Your data](DESKTOP.md#your-data) lists the default places.
