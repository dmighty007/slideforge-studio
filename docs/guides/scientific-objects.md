---
title: Scientific objects
description: Use molecule structures, trajectory playback and Landscape Explorer in the editor and during a talk.
---

<p class="sf-kicker">Guide / scientific objects</p>

# Explore the object while you explain it

<p class="sf-page-lead">Keep a structure, trajectory or mathematical field available for inspection in the native presentation. Save the deck as your editable source.</p>

## Structures and trajectories

Choose **PDB or Trajectory** in the insert toolbar. Open a structure up to 64 MB in PDB, ENT, GRO, XYZ, MOL2, SDF, CIF or mmCIF format. A multi-frame PDB, GRO or XYZ file plays on its own.

Select the molecule to see atom, residue and frame counts in **Molecule Viewer**. You can change the style, colour, projection and background. To style only some atoms, enter a selection such as `chain A and residue 1-3` or `ligand` under **Representation Layer**. Check the matching atom count before choosing **Add Layer**.

<figure class="sf-figure">
<img src="../../images/current/molecule.webp" alt="Ubiquitin, PDB 1UBQ, rendered in the current SlideForge molecular viewer" loading="lazy" width="1280" height="720">
<figcaption>A native molecular view of Ubiquitin, PDB 1UBQ. This is a structure example, not a simulated trajectory.</figcaption>
</figure>

### Attach a binary trajectory

1. Choose **PDB or Trajectory** and select a single-frame structure and its trajectory together in either order. To use a structure already on the slide, select it and choose **Add trajectory** in the properties panel.
2. Use XTC, TRR, DCD with all atoms in every frame, or classic AMBER NetCDF (`.nc` or `.ncdf`). NetCDF-4/HDF5 is unsupported.
3. Check the frame count and test the first and last frames before the talk.

The structure and every frame must have the **same atoms in the same order**. SlideForge checks the atom count. If a frame in a PDB, GRO, XYZ or XTC file is cut off or has other atoms, the frames before it are used and a message says what was left out. Binary coordinates alone cannot confirm atom identity or order. For example, a trajectory containing solvent needs the matching structure with solvent.

Use **Replace trajectory** beside the filename to check another file before switching. A rejected replacement keeps the existing trajectory. **Replace structure** clears the old trajectory unless you also choose a new one. If a download fails, choose **Retry trajectory** in the viewer.

### Control playback

| Control | Behavior |
| --- | --- |
| Play / Pause | Run or hold the trajectory |
| First / Previous / Next / Last | Navigate frames and pause playback |
| Frame slider or frame number | Seek to a frame, starting at 1 |
| Speed slider | Adjust the live rate from 1 to 30 frames per second |
| Loop / Once / Ping-pong | Repeat from the start, stop at the end or reverse at each end |
| Down arrow beside the frame number | Collapse the controls while keeping the frame number visible |
| Properties → Mode | Save the playback mode for the presentation |
| Properties → Speed (FPS) | Save the presentation's default playback rate |
| Properties → Starting frame | Set the initial frame within the available range |
| Properties → Use current | Pause and save the displayed frame as the starting frame |
| Properties → Play on slide entry | Start automatically when the slide becomes active in presentation mode |

Live speed and mode changes are temporary. Save presentation defaults in the properties panel. Hidden slides stop playback. For XTC and TRR files, the viewer shows the recorded simulation time in picoseconds (ps) when available. Changing playback speed leaves those timestamps unchanged.

### Choose how dragging behaves

In the editor, use **Orbit** to rotate the structure and **Select** to move its slide box. Double-click the molecule or choose **Reset view** to restore the initial view. During a talk, use **Rotate** to start or stop automatic rotation.

**Orthographic** projection preserves apparent scale with depth. **Perspective** provides depth-dependent sizing. Neither changes the underlying coordinates.

## Landscape Explorer

Insert **Landscape f(x, y)** from **Plugins → Physics & maths**. Start with an equation such as:

~~~text
(x^2 - 1)^2 + y^2
~~~

Choose **Heatmap**, **Contours**, **Heatmap + contours** or **3D surface**. CSV inputs can be a matrix or grid-aligned x,y,value rows.

<figure class="sf-figure">
<img src="../../images/current/landscape.webp" alt="Landscape Explorer showing a double-well surface and its view controls" loading="lazy" width="1280" height="720">
<figcaption>An illustrative double-well equation in the current 3D viewer. It is not a measured free-energy surface.</figcaption>
</figure>

### Inspect and change the view

Select **Explore** in the editor to use the live plot.

- **Top / Front / Side / 3D:** choose a standard orientation.
- **Drag:** orbit the surface. **Shift-drag** or **right-drag:** pan.
- **Wheel, pinch, or zoom controls:** change magnification.
- **Fit surface to the box:** reset zoom and pan.
- **Play / Pause:** toggle automatic rotation. The speed selector appears while rotating.
- **Crop box to content:** fit the object's slide box around the current drawing.

The renderer uses orthographic projection. Top, front and side buttons change orientation rather than projection type.

Editor view changes save automatically after the interaction. The saved view provides the export still. In presentation mode, the live plot starts on the active slide; camera changes during the show remain temporary. Enable **Auto rotate in presentation** to start motion when the slide appears.

### Know the input limits

Equation sampling is bounded to 9–81 points per axis. CSV grids are limited to 60 KB and 81 coordinates per axis. Missing or undefined values remain gaps. Nonuniform grid coordinates are supported; scattered-point interpolation is not.

[CSV examples, Wigner comparisons and display options →](../PLUGINS.md#landscape-explorer)

## Keep the native source

| Destination | What to expect |
| --- | --- |
| Native SlideForge presentation | Live supported objects and editable inputs |
| PowerPoint / PDF / PNG | Scientific views represented by saved pictures |
| Standalone HTML / shared viewer | Support varies by object; molecules can retain supported interaction, while Landscape Explorer uses its saved still |

[Choose an export format](import-export.md) · [Prepare the talk](presenting.md)
