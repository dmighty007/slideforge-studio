---
title: Molecules and trajectories
description: Open a structure or a simulation in SlideForge, draw it as ribbons, measure it, save the views you want to stop at, and present it live.
---

# Molecules and trajectories

<p class="sf-page-lead">Open a structure or a whole simulation on the slide. Turn it, measure it and step through its frames, in the editor and in front of the audience.</p>

<figure class="sf-film">
<video autoplay muted loop playsinline preload="metadata" width="960" height="764" poster="../../images/current/opening.webp" aria-label="Adenylate kinase moving from its closed to its open form and back, drawn as ribbons">
<source src="../../images/current/opening.webm" type="video/webm"><source src="../../images/current/opening.mp4" type="video/mp4">
</video>
<button type="button" hidden>Pause</button>
<figcaption>Every one of the 98 frames, rendered by the viewer. The trajectory is the closed-to-open transition of adenylate kinase by Beckstein and co-workers (<em>J. Mol. Biol.</em> 394, 160–176, 2009), from the MDAnalysis test files.</figcaption>
</figure>

## Open a structure

Choose **PDB or Trajectory** in the insert toolbar. Open a structure up to 64 MB in PDB, ENT, GRO, XYZ, MOL2, SDF, CIF or mmCIF format. A multi-frame PDB, GRO or XYZ file plays on its own.

You can also drop a structure and its optional trajectory onto a slide. Drop a trajectory alone onto a selected molecule to attach it. Dropping a structure on an existing viewer replaces its files.

Select the molecule to see atom, residue and frame counts in **Molecule Viewer**. You can change the style, colour, projection and background. To style only some atoms, enter a selection such as `chain A and residue 1-3` or `ligand` under **Representation Layer**. Check the matching atom count before choosing **Add Layer**.

## Choose how it looks

<div class="sf-row sf-row--looks">
<figure><img src="../../images/current/molecule-ribbons.webp" alt="Ubiquitin as ribbons coloured by secondary structure" width="900" height="725" loading="lazy"><figcaption><strong>Secondary structure</strong>The button in Molecule Viewer</figcaption></figure>
<figure><img src="../../images/current/molecule-spectrum.webp" alt="Ubiquitin as a cartoon coloured from one end of the chain to the other" width="900" height="725" loading="lazy"><figcaption><strong>Spectrum</strong>The default, along the chain</figcaption></figure>
<figure><img src="../../images/current/molecule-studio.webp" alt="Ubiquitin ribbons with contact shading" width="900" height="725" loading="lazy"><figcaption><strong>Contact shading</strong>Under Lighting</figcaption></figure>
<figure><img src="../../images/current/molecule-surface.webp" alt="Ubiquitin ribbons inside a translucent surface" width="900" height="725" loading="lazy"><figcaption><strong>A surface layer</strong>32% opacity over the ribbons</figcaption></figure>
<figure><img src="../../images/current/molecule-layers.webp" alt="Ubiquitin ribbons with lysine 48 and lysine 63 as sticks" width="900" height="725" loading="lazy"><figcaption><strong>Residue layers</strong>Lys48 and Lys63 as sticks</figcaption></figure>
<figure><img src="../../images/current/molecule-sticks.webp" alt="All atoms of ubiquitin as sticks with crystal waters" width="900" height="725" loading="lazy"><figcaption><strong>Stick</strong>Coloured by element</figcaption></figure>
</div>

Use **Show** to isolate protein, ligand, solvent or the binding site (whole residues within 5 Å of a ligand when the view is built). Choose **All layers** to restore the original styles. Toggle layers on or off and reorder them with the arrows. Later layers take precedence for the same style.

Under **Lighting**, choose **Publication** for finer meshes and brighter lighting or **Contact shading** for approximate shadows based on local atom packing when the mesh is built. **Chain · colorblind safe** cycles through seven distinct chain colours.

In the editor, use **Orbit** to rotate the structure and **Select** to move its slide box. Double-click the molecule or choose **Reset view** to restore the initial view. During a talk, use **Rotate** to start or stop automatic rotation.

**Orthographic** projection preserves apparent scale with depth. **Perspective** provides depth-dependent sizing. Neither changes the underlying coordinates.

### Secondary structure

Choose **Secondary structure** for a protein cartoon with <span class="sf-loop">blue-grey loops</span>, <span class="sf-helix">coral helices</span> and <span class="sf-strand">gold β-strands</span>. Arrowheads point along strands from the N terminus towards the C terminus. To apply it to one chain, choose **Cartoon** and **Structure** in a layer. To return to the default colouring, choose **Spectrum**.

Under **Inspect → Browse residues**, search for `helix`, `sheet` or `loop` together with a chain or residue name. The viewer groups turns and other unassigned protein residues with loops. A still structure takes its helices and strands from the `HELIX` and `SHEET` records of its PDB file (or their mmCIF equivalents). A file without them, such as a GRO file or a frame from a simulation, is assigned with DSSP from its backbone hydrogen bonds. A chain with only Cα atoms gets an estimate from their distances.

The viewer respects PDB chain changes and `TER` records even when the two ends are close together. Strands from separate chains can still form a sheet.

Open **Ribbons and surface** to change the colours of helices, sheets and loops independently. Try **Rounded** to thicken the helices or **Cylinder** to show their axes. Cylinders bend with kinked and curved helices. Helices shorter than five residues stay rounded. **Outline ribbons** helps separate overlapping chains. Set **Protein surface opacity** above zero to add a translucent surface over a cartoon. The surface is rebuilt for every frame, which slowed hemoglobin (about 4,800 atoms) to 1 or 2 frames per second in our test. Hide it before you play a trajectory.

**Auto orient** fits the molecule and rotates the camera along its principal axes. The **Publication** button sets a white background, orthographic projection, finer meshes, brighter lighting and antialiasing.

During playback, DSSP assigns each recorded frame, so ribbons fold and unfold with the structure. The open residue browser updates its labels and matches, keeping the selected residue while it still matches. Representation layers selected with `helix`, `sheet` or `loop` follow those changes. Combine selections with `and`, `or` and `not`, for example `chain A and helix` or `helix or loop`.

If helix ends or short strands flicker, enable **Interpolate motion between frames**. The secondary structure preset blends ribbon widths and colours while the atoms move. Inspection and search use the last recorded frame. Pause or step to see its exact ribbon shapes and colours.

## Attach a trajectory

1. Choose **PDB or Trajectory** and select a single-frame structure and its trajectory together in either order. To use a structure already on the slide, select it and choose **Add trajectory** in the properties panel.
2. Use XTC, TRR, DCD with all atoms in every frame, or classic AMBER NetCDF (`.nc` or `.ncdf`). NetCDF-4/HDF5 is unsupported.
3. Check the frame count and test the first and last frames before the talk.

The structure and every frame must have the **same atoms in the same order**. SlideForge checks the atom count. If a frame in a PDB, GRO, XYZ or XTC file is cut off or has other atoms, the frames before it are used and a message says what was left out. Binary coordinates alone cannot confirm atom identity or order. For example, a trajectory containing solvent needs the matching structure with solvent.

Use **Replace trajectory** beside the filename to check another file before switching. A rejected replacement keeps the existing trajectory. An XTC with an unfinished last frame, as from a run still in progress, is accepted up to that frame. When you replace a structure and trajectory together, SlideForge parses the structure, checks the atom count and decodes the first selected frame before changing the slide. A failed check keeps your original files, marks and saved views. A successful **Replace structure** retains your representation layers, colours and projection. It resets the camera, saved views, atom marks and previous trajectory. If a download fails, choose **Retry trajectory** in the viewer.

### Work with large files

Binary files of 8 MiB or more open a frame picker automatically. For smaller files, select an existing structure and choose **Import with range and stride**. Choose the first and last source frames and a stride. For example, 10 through 50 with stride 5 gives nine playable frames. The player numbers these 1 through 9. The gold **File** number shows the corresponding source frame. TRR frames that hold only velocities or forces are skipped.

SlideForge keeps the entire binary file and decodes coordinates on demand, caching up to eight frames. The memory estimate covers the read buffers and coordinate cache. Your browser may buffer the full file separately. Rendering, the structure, the index and offline export need additional memory. Choosing a stride leaves the original file and its size unchanged. **Cancel** stops a file check or upload without replacing the existing slide object.

## Play it

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/trajectory.webp"><img src="../../images/current/trajectory.webp" alt="A trajectory open in the editor: the playback bar with an RMSD plot below the molecule, and the playback settings in the properties panel" loading="lazy" width="2000" height="1250"></a>
<figcaption>Frame 60 of 98. The bar plots the RMSD of the 214 Cα atoms from the loaded structure; the settings on the right are saved with the deck.</figcaption></figure>

The bar under the molecule changes playback at once, for now:

| Control | What it does |
| --- | --- |
| Play / Pause | Run or hold the trajectory |
| First / Previous / Next / Last | Navigate frames and pause playback |
| Frame slider or frame number | Seek to a frame, starting at 1 |
| Speed slider | Adjust the live rate from 1 to 60 frames per second, subject to rendering speed |
| Loop / Once / Ping-pong | Repeat from the start, stop at the end or reverse at each end |
| Down arrow beside the frame number | Collapse the controls while keeping the frame number visible |

Click the molecule, then press **Space** to play or pause, **,** or **.** to step, and **R** to reverse. Live speed and mode changes are temporary. Save presentation defaults in the properties panel. Returning focus resumes a playing trajectory and preserves a manual pause.

The **Presentation playback** settings in the properties panel are saved with the deck:

| Setting | What it does |
| --- | --- |
| Mode | Save the playback mode for the presentation |
| Speed (FPS) | Save the presentation's default playback rate |
| Starting frame | Set the initial frame within the available range |
| Use current | Pause and save the displayed frame as the starting frame |
| Play on slide entry | Start automatically when the slide becomes active in presentation mode |
| Range start / Range end | Limit playback and seeking to those frames |
| Play backwards | Start from the end of the range and run in reverse |
| Align to the loaded structure | Fit using at least three matching atoms. Choose heavy atoms (water and ions are left out), backbone, Cα or a selection such as `chain A and resid 1-50` |
| Repair bonds across periodic cells | Use each frame’s periodic box and the structure’s bonds to reconnect split fragments. Independent molecules retain their own positions. A PDB or GRO structure that is itself split across its cell is rejoined too |
| Interpolate motion between frames | Blend the display between adjacent recorded frames. An atom that crosses the periodic cell takes the short way. Pausing restores the last confirmed frame |
| Sync with viewers on this slide | Enable on both viewers to link playback and seeking by relative position within each range. Pausing either one stops both |

### Plot along the trajectory

Click the timeline to seek or drag at least five pixels across it to save a playback range. **All** resets the range. Gold marks show saved views. Plots sample up to 200 recorded frames across the range. Hover to read the nearest sample without seeking. The vertical white line follows playback.

- **RMSD** measures deviation from the loaded structure using your alignment selection. Enable alignment to remove rigid translation and rotation.
- **Radius of gyration** reports the root mean square distance of those atoms from their geometric centre. Each selected atom has equal weight.
- **Distance** follows the first measured atom pair. Further pairs appear by name or number in the plot menu.
- **Secondary structure** shows the proportions of helix, sheet and loop from top to bottom. The readout gives the number of protein residues in each group.

The first three plots show distances and sampled peaks in ångströms and use the active periodic corrections.

### Compare trajectories

With two unlocked trajectories on a slide, choose the other viewer under **Compare with** and click **Side by side**. SlideForge resizes and aligns both viewers across the slide and enables synchronized seeking and playback. Undo restores both boxes. Other viewers with sync enabled on the slide stay linked.

### Follow simulation time

**Show simulation time** displays recorded picoseconds when available in XTC, TRR and supported AMBER NetCDF files. Enable **Sync by time when available** on the driving viewer to seek the nearest timestamp in each linked viewer. Without timestamps, sync uses relative progress.

## Measure and label

Choose **Expand** to work fullscreen where available. In **Inspect → Browse residues**, search by chain, residue name or number and select a result to fit it. Search for `helix`, `sheet` or `loop` to filter by secondary structure. The arrows page through all matches in groups of 100. The sequence shows the protein residues on the current page. Hover over a letter to preview a residue, click to pin its highlight or click again to unpin it. You can save up to 64 highlights per viewer.

Choose **Inspect** in the viewer and click an atom to see its chain, residue, atom name, element and serial. **Fit residue** zooms to its residue. You can also type a query in **Representation Layer** and choose **Fit selection**.

- Choose **Distance** and click two atoms for a distance in ångströms. For **Angle**, click three atoms with the vertex second.
- Enter a name and choose **Add label** to annotate a picked atom. Leave the name blank for a residue and atom label. **Remove last mark** removes the most recent measurement or label.
- **Manage marks and views** lets you rename, reorder or delete individual items. Select a distance or angle to follow its value during playback.
- Marks made in the editor follow their atoms during playback and are saved with the deck. Marks added while presenting are temporary.

Under **Inspect → Contacts and coordinates**, choose **Hydrogen bonds** or **All contacts** to see interactions inferred by the viewer, excluding water. These overlays are temporary. The readout shows playback speed and memory used by the coordinate and secondary structure caches.

**Save frame as PDB** pauses playback and downloads the displayed coordinates, including any alignment and periodic corrections. The filename includes the original frame number. PDB export supports up to 99,999 atoms. PDB columns are narrow, so residue numbers restart after 9999, longer names are cut to four letters and chains with longer names get a free single letter. The viewer and the file's remarks list these changes.

## Present it

Pause on a frame and adjust the camera. Open **Inspect**, enter a name and choose **Save view**. A view keeps its frame's number in the original file, so it still fits after you import another range or stride. If that frame is left out, the menu says so and the nearest one opens. Repeat for each stop in your talk. New bookmarks include small previews under **Inspect → Manage marks and views**. Click a preview or recall a bookmark from **Saved views** or select it and choose **Delete view** in Inspect.

Under **Saved views and presenting**, enable **Click molecule to advance views**. During the talk, close Inspect and click the molecule to visit the next saved frame and camera position. Use the fullscreen button where supported.

During a talk, the buttons and playback bar fade after three seconds without input and return when you move the pointer or press a key. **Controls in talks** changes this: **Always show** keeps them on screen, and **Never show** leaves only the molecule, without the atom label under the pointer. With **Never show** you can still drag and zoom, click through saved views and use the playback keys after clicking the molecule. Turn on **Play on slide entry** if the trajectory should start by itself.

!!! warning "The presenter view leaves molecules out"
    The audience sees the molecule. Your presenter window shows an empty box in its place, so keep an eye on the main screen for those slides.

## Export it

Open **Export molecule** in the properties panel. **PNG · 4×** captures the current view with a transparent background. **MP4** and **GIF** render one pass through the selected range, using the saved speed and direction. Only recorded frames are included. Movie encoding requires FFmpeg on the app server. Use 2–600 frames and up to 128 MiB of rendered PNG data. GIF timing may round to the nearest supported delay.

Enable **Embed MP4 in PowerPoint** to include a playable movie and poster. The default PowerPoint export uses a still, and so does a molecule whose movie could not be made. A movie has no transparency, so a transparent molecule gets the slide’s solid colour, or the average colour of a gradient theme. **Web ZIP with selected binary frames only** copies the imported stride and playback range into the offline viewer while retaining original frame numbers. The editable deck keeps the full trajectory. Compact export supports DCD, XTC, TRR and record-based AMBER NetCDF.

Web ZIP export stops if a trajectory cannot be included. Check the named file and slide, reconnect or replace the file, then export again.
