---
title: Scientific objects
description: Use molecule structures, trajectory playback and Landscape Explorer in the editor and during a talk.
---

<p class="sf-kicker">Guide / scientific objects</p>

# Explore the object while you explain it

<p class="sf-page-lead">Keep a structure, trajectory or mathematical field available for inspection in the native presentation. Save the deck as your editable source.</p>

## Structures and trajectories

Choose **PDB or Trajectory** in the insert toolbar. Open a structure up to 64 MB in PDB, ENT, GRO, XYZ, MOL2, SDF, CIF or mmCIF format. A multi-frame PDB, GRO or XYZ file plays on its own.

You can also drop a structure and its optional trajectory onto a slide. Drop a trajectory alone onto a selected molecule to attach it. Dropping a structure on an existing viewer replaces its files.

Select the molecule to see atom, residue and frame counts in **Molecule Viewer**. You can change the style, colour, projection and background. To style only some atoms, enter a selection such as `chain A and residue 1-3` or `ligand` under **Representation Layer**. Check the matching atom count before choosing **Add Layer**.

Choose **Secondary structure** for a protein cartoon with blue-grey loops, coral helix ribbons and gold β-strands. Arrowheads point along strands from the N terminus towards the C terminus. To apply it to one chain, choose **Cartoon** and **Structure** in a layer. To return to the default colouring, choose **Spectrum**.

Under **Inspect → Browse residues**, search for `helix`, `sheet` or `loop` together with a chain or residue name. The viewer groups turns and other unassigned protein residues with loops. A still structure takes its helices and strands from the `HELIX` and `SHEET` records of its PDB file (or their mmCIF equivalents). A file without them, such as a GRO file or a frame from a simulation, is assigned with DSSP from its backbone hydrogen bonds. A chain with only Cα atoms gets an estimate from their distances.

The viewer respects PDB chain changes and `TER` records even when the two ends are close together. Strands from separate chains can still form a sheet.

During playback, DSSP assigns each recorded frame. The open residue browser updates its labels and matches, keeping the selected residue while it still matches. A layer selected with `helix` or `sheet` keeps the residues it had when it was drawn.

If helix ends or short strands flicker, enable **Interpolate motion between frames**. The secondary structure preset blends ribbon widths and colours while the atoms move. Inspection and search use the last recorded frame. Pause or step to see its exact ribbon shapes and colours.

<figure class="sf-figure">
<img src="../../images/current/molecule.webp" alt="Ubiquitin, PDB 1UBQ, rendered in the current SlideForge molecular viewer" loading="lazy" width="1280" height="720">
<figcaption>A native molecular view of Ubiquitin, PDB 1UBQ. This is a structure example, not a simulated trajectory.</figcaption>
</figure>

Use **Show** to isolate protein, ligand, solvent or the binding site (whole residues within 5 Å of a ligand when the view is built). Choose **All layers** to restore the original styles. Toggle layers on or off and reorder them with the arrows. Later layers take precedence for the same style.

Choose **Publication** for finer meshes and brighter lighting or **Contact shading** for approximate shadows based on local atom packing when the mesh is built. **Chain · colorblind safe** cycles through seven distinct chain colours.

### Attach a binary trajectory

1. Choose **PDB or Trajectory** and select a single-frame structure and its trajectory together in either order. To use a structure already on the slide, select it and choose **Add trajectory** in the properties panel.
2. Use XTC, TRR, DCD with all atoms in every frame, or classic AMBER NetCDF (`.nc` or `.ncdf`). NetCDF-4/HDF5 is unsupported.
3. Check the frame count and test the first and last frames before the talk.

The structure and every frame must have the **same atoms in the same order**. SlideForge checks the atom count. If a frame in a PDB, GRO, XYZ or XTC file is cut off or has other atoms, the frames before it are used and a message says what was left out. Binary coordinates alone cannot confirm atom identity or order. For example, a trajectory containing solvent needs the matching structure with solvent.

Use **Replace trajectory** beside the filename to check another file before switching. A rejected replacement keeps the existing trajectory. **Replace structure** retains your representation layers, colours and projection. It resets the camera, saved views, atom marks and previous trajectory. If a download fails, choose **Retry trajectory** in the viewer.

### Work with large files

Binary files of 8 MiB or more open a frame picker automatically. For smaller files, select an existing structure and choose **Import with range and stride**. Choose the first and last source frames and a stride. For example, 10 through 50 with stride 5 gives nine playable frames. The player numbers these 1 through 9. The gold **File** number shows the corresponding source frame. TRR frames that hold only velocities or forces are skipped.

SlideForge keeps the entire binary file and decodes coordinates on demand, caching up to eight frames. The memory estimate covers the read buffers and coordinate cache. Your browser may buffer the full file separately. Rendering, the structure, the index and offline export need additional memory. Choosing a stride leaves the original file and its size unchanged. **Cancel** stops a file check or upload without replacing the existing slide object.

### Inspect and annotate

Choose **Expand** to work fullscreen where available. In **Inspect → Browse residues**, search by chain, residue name or number and select a result to fit it. The list shows up to 100 matches.

Choose **Inspect** in the viewer and click an atom to see its chain, residue, atom name, element and serial. **Fit residue** zooms to its residue. You can also type a query in **Representation Layer** and choose **Fit selection**.

- Choose **Distance** and click two atoms for a distance in ångströms. For **Angle**, click three atoms with the vertex second.
- Enter a name and choose **Add label** to annotate a picked atom. Leave the name blank for a residue and atom label. **Remove last mark** removes the most recent measurement or label.
- **Manage marks and views** lets you rename, reorder or delete individual items. Select a distance or angle to follow its value during playback.
- Marks made in the editor follow their atoms during playback and are saved with the deck. Marks added while presenting are temporary.

### Control playback

| Control | Behavior |
| --- | --- |
| Play / Pause | Run or hold the trajectory |
| First / Previous / Next / Last | Navigate frames and pause playback |
| Frame slider or frame number | Seek to a frame, starting at 1 |
| Speed slider | Adjust the live rate from 1 to 60 frames per second, subject to rendering speed |
| Loop / Once / Ping-pong | Repeat from the start, stop at the end or reverse at each end |
| Down arrow beside the frame number | Collapse the controls while keeping the frame number visible |
| Properties → Mode | Save the playback mode for the presentation |
| Properties → Speed (FPS) | Save the presentation's default playback rate |
| Properties → Starting frame | Set the initial frame within the available range |
| Properties → Use current | Pause and save the displayed frame as the starting frame |
| Properties → Play on slide entry | Start automatically when the slide becomes active in presentation mode |
| Range start / Range end | Limit playback and seeking to those frames |
| Play backwards | Start from the end of the range and run in reverse |
| Align to the loaded structure | Fit using at least three matching atoms. Choose heavy atoms (water and ions are left out), backbone, Cα or a selection such as `chain A and resid 1-50` |
| Repair bonds across periodic cells | Use each frame’s periodic box and the structure’s bonds to reconnect split fragments. Independent molecules retain their own positions. A PDB or GRO structure that is itself split across its cell is rejoined too |
| Interpolate motion between frames | Blend the display between adjacent recorded frames. An atom that crosses the periodic cell takes the short way. Pausing restores the last confirmed frame |
| Sync with viewers on this slide | Enable on both viewers to link playback and seeking by relative position within each range. Pausing either one stops both |

Click the molecule, then press **Space** to play or pause, **,** or **.** to step, and **R** to reverse. Live speed and mode changes are temporary. Save presentation defaults in the properties panel. Returning focus resumes a playing trajectory and preserves a manual pause.

**Show simulation time** displays recorded picoseconds when available in XTC, TRR and supported AMBER NetCDF files. Enable **Sync by time when available** on the driving viewer to seek the nearest timestamp in each linked viewer. Without timestamps, sync uses relative progress.

Click the timeline to seek or drag at least five pixels across it to save a playback range. **All** resets the range. Gold marks show saved views. Choose **RMSD** for the deviation of the alignment atoms from the loaded structure, or **Distance** for the first saved atom pair. Plots sample up to 200 recorded frames across the range and report the nearest sample and sampled peak in ångströms. They use the active alignment and periodic corrections.

### Present saved views

Pause on a frame and adjust the camera. Open **Inspect**, enter a name and choose **Save view**. A view keeps its frame's number in the original file, so it still fits after you import another range or stride. If that frame is left out, the menu says so and the nearest one opens. Repeat for each stop in your talk. Recall a bookmark from **Saved views** or select it and choose **Delete view** in Inspect.

Under **Saved views and presenting**, enable **Click molecule to advance views**. During the talk, close Inspect and click the molecule to visit the next saved frame and camera position. Use the fullscreen button where supported.

During a talk, the buttons and playback bar fade after three seconds without input and return when you move the pointer or press a key. **Controls in talks** changes this: **Always show** keeps them on screen, and **Never show** leaves only the molecule, without the atom label under the pointer. With **Never show** you can still drag and zoom, click through saved views and use the playback keys after clicking the molecule. Turn on **Play on slide entry** if the trajectory should start by itself.

### Export a structure or trajectory

Open **Export molecule** in the properties panel. **PNG · 4×** captures the current view with a transparent background. **MP4** and **GIF** render one pass through the selected range, using the saved speed and direction. Only recorded frames are included. Movie encoding requires FFmpeg on the app server. Use 2–600 frames and up to 128 MiB of rendered PNG data. GIF timing may round to the nearest supported delay.

Enable **Embed MP4 in PowerPoint** to include a playable movie and poster. The default PowerPoint export uses a still, and so does a molecule whose movie could not be made. A movie has no transparency, so a transparent molecule gets the slide’s solid colour, or the average colour of a gradient theme. **Web ZIP with selected binary frames only** copies the imported stride and playback range into the offline viewer while retaining original frame numbers. The editable deck keeps the full trajectory. Compact export supports DCD, XTC, TRR and record-based AMBER NetCDF.

Web ZIP export stops if a trajectory cannot be included. Check the named file and slide, reconnect or replace the file, then export again.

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
