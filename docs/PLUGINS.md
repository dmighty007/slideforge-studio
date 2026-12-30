# Plugins: new kinds of slide objects

A plugin adds a new kind of object to slides without touching the editor's code. It draws a picture (SVG) from a few settings, and SlideHelix handles the rest: inserting the object, moving and resizing it, undo, saving, the Properties panel, themes, and every export (PowerPoint, PDF, PNG, the HTML viewer and share links).

## Built-in plugins

The [figure gallery](https://dmighty007.github.io/slideforge-studio/figures/) shows each of them drawn from its example.

**Landscape Explorer** adds heatmaps, contours and rotatable surfaces from `f(x, y)` or a CSV grid. Open **Plugins → Physics & maths → Landscape f(x, y)**. See [Landscape Explorer](#landscape-explorer) for inputs and presentation controls.

| Plugin | What it makes |
|---|---|
| Time series (`time-series`) | Up to six traces from a table or an XVG file, with optional trailing means and a live sample inspector. |
| Paired change (`paired-change`) | Matched measurements connected across two conditions, with individual IDs and mean or median change. |
| Study timeline (`study-timeline`) | Phase bars and milestones on a shared calendar or numeric axis, with progress and a reference line. |
| Contact map (`contact-map`) | Residue contacts at a chosen cutoff or a distance matrix from PDB Cα positions or a coordinate table. |
| Ramachandran plot (`ramachandran`) | Backbone φ and ψ angles in degrees from PDB, CSV or XVG, with glycine and proline highlighted. |
| Free energy profile (`free-energy`) | A one-dimensional profile from a table or XVG, with a selectable energy reference and optional uncertainty band. |
| PCA projection (`pca`) | Principal component scores computed from numeric measurements or imported as two columns. |
| Correlation matrix (`correlation-matrix`) | Pearson or Spearman coefficients with pairwise sample counts and a fixed scale from −1 to +1. |
| Chemical structure (`smiles`) | The 2D structure of a molecule from SMILES, or from a compound name looked up on PubChem (once; the result is kept). Reactions from reaction SMILES (`reactants>agents>products`) with text above and below the arrow and names under the structures. Optional caption: name, formula, molar mass (SmilesDrawer). |
| QR code (`qr-code`) | A QR code for a link to a paper, dataset, code or poster, with an optional caption (qrcode-generator). Non-ASCII letters in web links are percent-encoded so every scanner reads them the same. |
| Scale bar (`scale-bar`) | A bar with its length (pm to km) for micrographs and maps. The bar spans the object's box: size the box to the length on the picture. The label keeps its size. Optional end ticks and a dark or light backing. |
| Citation (`citation`) | A reference from a DOI in short, Nature, APA or ACS style, optionally with the doi.org link. Details come from Crossref once and are kept with the deck. The text wraps to the box's width; the box takes its height. |
| Phylogenetic tree (`phylo-tree`) | A rectangular tree from Newick: phylogram (branch lengths, scale bar) or cladogram (tips aligned), support values, italic species names. |
| Sequence (`sequence`) | A DNA, RNA or protein sequence (plain or FASTA) in blocks of ten with position numbers, coloured letters or boxes (A/C/G/T, Clustal classes, or Kyte–Doolittle hydrophobicity), and highlighted regions from a table (start, end, colour, label). |
| Box / violin plot (`box-plot`) | Box (Tukey: whiskers to 1.5 × IQR, outliers beyond), violin (Gaussian kernel density, Silverman's bandwidth) or both, from columns of numbers; points, means, colour-blind-safe colours. Comparison brackets above the plot, by group name or number, with a typed label or a p-value computed by Welch's t-test or the Mann–Whitney U test (exact for small groups without ties, as SciPy), shown as stars or numbers; the panel lists the computed p-values. |
| Forest plot (`forest-plot`) | Estimates with confidence intervals per study or subgroup (label, estimate, lower, upper, weight): squares sized by weight, a pooled diamond, log scale for ratios, values column, "favours" notes. |
| Significance brackets (`significance`) | Brackets with stars, n.s. or p-values between groups of a chart, from a table of comparisons (from group, to group, label). Brackets stack without overlapping; p-values can be shown as stars (* < 0.05, ** < 0.01, *** < 0.001, **** < 0.0001). Place the box over the chart's plot area, as wide as its bars. |
| Structure, RDKit (`rdkit`) | Publication-quality 2D structures from SMILES drawn by RDKit (loaded on first use, about 7 MB): SMARTS substructure highlights, R/S and E/Z labels, colours that follow the theme, and an optional property card beside or below (formula, molar mass, cLogP, TPSA, H-bond donors/acceptors, rotatable bonds). RDKit runs in a web worker because the page's security policy does not allow WebAssembly. |
| Energy diagram (`energy-levels`) | A reaction profile (states and transition states in order, dashed connectors or a smooth curve, energies on the levels, several pathways compared by name) or Jablonski/MO levels side by side in columns with transitions: absorption and emission as solid coloured arrows, IC/ISC/relaxation dashed. |
| Gel electrophoresis (`gel`) | A gel with a 1 kb, 100 bp, protein (kDa) or custom ladder and sample lanes from a table (lane, size, intensity). Bands are placed by the log of their size; a lane with a blank size stays empty. Fluorescent (light on dark) or stained (dark on light) look. |
| Plasmid map (`plasmid-map`) | A circular map from a feature table (name, start, end, strand, colour, type) and restriction sites (name, position). Strands are arrowheads; a feature may cross the origin (start after end); type (gene, promoter, origin, terminator, resistance) picks a colour when none is given. Labels sit outside, pushed apart so they do not overlap, with leader lines; length ticks inside. |
| Sequence logo (`sequence-logo`) | A logo from aligned DNA, RNA or protein sequences (one per line or FASTA, same length): information content in bits (optional small-sample correction) or probabilities, letters stacked by frequency, classic colours, position numbers from a chosen start. |
| Domain architecture (`domain-architecture`) | A protein drawn to scale with domains from a table (name, start, end, colour, shape: box, rounded, oval), sites as lollipops (position, label; close labels go up to three rows) and a residue ruler. Names that do not fit inside a domain go below it. |
| Venn diagram (`venn`) | Two or three sets from region counts (`A`, `B`, `A&B`… each counting that region only) or from lists of items (one column per set). Two sets can be area-proportional (circle areas and overlap match the counts); three use the symmetric layout. Each count sits at the most open point of its region; set names show totals. |
| Curve fit (`curve-fit`) | Points from a table (x, then one column of y per series; repeated x for replicates) with a least-squares fit: four-parameter dose-response (EC50 and Hill slope, on a log x axis), straight line, Michaelis–Menten (Vmax, Km) or one-phase decay (k, half-life). Levenberg–Marquardt; 95% intervals from the covariance and Student's t, as SciPy's `curve_fit` gives them (EC50's interval from log EC50). The values show in the legend and the panel. |
| Function plot (`function-plot`) | Curves y = f(x), one per line as `expression ; colour ; label`, with axes through zero, grid and legend. Expressions are read by the plugin's own parser (no `eval`): `+ - * / ^`, unary minus, brackets, `x`, `pi`, `e`, `sin cos tan asin acos atan sinh cosh tanh exp ln log log10 sqrt abs floor ceil`, and implicit multiplication (`2x`, `2sin(x)`, `(x+1)(x-1)`, `sin x`). `-x^2` is −(x²); `^` is right-associative. Curves break where undefined or where they jump across the plot (tan, 1/x). Errors name the line and character position. The x and y limits may be expressions (`-2pi`). |
| Ray diagram (`ray-optics`) | A thin converging or diverging lens, or a concave or convex mirror, with the object, the three principal rays, focal points (and C for mirrors) and the image: real (solid) or virtual (dashed rays traced back). Computes dᵢ from 1/f = 1/dₒ + 1/dᵢ and m = −dᵢ/dₒ, and says real/virtual, upright/inverted, magnified/reduced. An object at the focal point gives "image at infinity". |
| Feynman diagram (`feynman`) | Diagrams from a short text description (below) or presets: e⁺e⁻ → μ⁺μ⁻, Compton scattering, gluon exchange, Higgs production by gluon fusion, β decay. Fermions with arrows, wavy photons and W/Z, curly gluons, dashed scalars, dotted ghosts, bent lines for loops. |
| Circuit (`circuit`) | A schematic from a short text description (below): nodes placed on a grid, parts between nodes with their symbols (US zigzag or IEC box resistors), names and values (`10k` → 10 kΩ), junction dots where three or more connections meet, ground symbols. |
| Kaplan–Meier curve (`kaplan-meier`) | Survival curves per group from a table (time, event 1/0, optional group): step curves, censoring ticks, 95% confidence bands (Greenwood variance on the log(−log S) scale, as R's `conf.type = "log-log"`), dashed median lines, a numbers-at-risk table under the time axis, and the log-rank test across groups (χ² with k − 1 degrees of freedom). |
| Volcano plot (`volcano`) | log2 fold change against −log10 p from a table (label, log2FC, p): dashed thresholds for \|log2FC\| and p, up/down/not-significant colours with counts in the legend, labels for the top hits placed where they do not overlap. p = 0 is drawn just above the most significant value. Up to 10,000 points. |
| Heatmap (`heatmap`) | A matrix (first row column names, first column row names) as coloured cells: viridis, magma, coolwarm, RdBu or greys, range from the data or even around a centre value, optional row/column z-scores, average-linkage clustering of rows and/or columns (Euclidean or 1 − correlation) with dendrograms, values in cells and a colour bar. Up to 200 × 200; empty or NA cells are grey. |
| Colour bar (`colorbar`) | A standalone colour scale legend (viridis, magma, plasma, inferno, cividis, coolwarm, RdBu, greys) with range, round ticks and label, horizontal or vertical, reversible. |
| Paper badge (`paper-badge`) | A corner badge for a paper or preprint: an arXiv id, DOI or link is shown as `arXiv:…`, `doi:…` or the address under a heading, with an optional QR code to the paper. Nothing is looked up. Uses the QR code plugin's library (`plugins/qr-code/vendor/qrcode.js`). |
| Designer button (`designer-button`) | OriginKit-inspired interactive CTA and micro-interaction buttons (`venom` symbiote pill, `border-beam` aurora laser border, `hold-confirm` press-and-hold progress action, `emoji-burst` star/emoji particle fountain, `pulse-like` live counter, `liquid-morph` wave fill, `neon-shimmer` sweep, and `keycap-3d` tactile mechanical keycap) with slide/URL navigation in presentation mode and vector SVG stills for exports. |

Every plugin is inserted from the **Plugins** menu (the puzzle-piece button at the end of the insert toolbar: plugins grouped by field, with a search box; Enter inserts the first match), the command palette (Ctrl+K, "Add …") or a `/` command.

### Exploring scientific plots

In the editor, choose **Explore** and point at a cell or data point. Use the arrow keys to move through the data and **Escape** to return to editing. During an in-app presentation the inspector opens automatically. After a click on a plot the arrow keys move through its data, while Page Up, Page Down and Space (a clicker) still turn the slides. The editable JSON retains the data. Web ZIP and PowerPoint preserve the figure as a static image.

**Biology → Contact map** accepts a table of residue ID, X, Y, Z and optional segment. Supply positions in ångströms in sequence order. The map supports 2–200 positions. A contact includes distances equal to the cutoff. The legend counts each distinct pair once. Excluding two neighbours skips positions one and two rows away in the same segment. Set this to zero to examine all non-self pairs. Distances are Cartesian and do not apply periodic wrapping.

**Biology → Ramachandran plot** accepts φ, ψ and an optional residue label. Use degrees from −180 to 180. The colours identify glycine and proline by their three-letter codes. This plot displays observations and does not classify conformations as allowed or disallowed.

Both biology plots accept **Load file** with PDB or ENT files up to 8 MiB. The browser reads the backbone from the first model, preferring blank alternate locations and then A. Modified residues such as MSE (`HETATM`) count when they are bonded to the chain or listed in `MODRES`; calcium ions and ligands do not. Copies of a molecule with the same residue IDs are numbered (`1:MET1`, `2:MET1`). It stores the extracted table in the slide. The angle calculation skips termini, incomplete backbones, chain boundaries and C–N gaps over 2 Å. For large structures select a smaller region before importing.

**Chemistry → Free energy profile** accepts an increasing coordinate, sampled energy and optional nonnegative symmetric error. Supply the same energy unit throughout. The band displays the supplied error on both sides of the curve. A one-dimensional PLUMED `fes.dat` can be loaded as it is: its derivative column is ignored, and a column is read as the error only when its name in the `#! FIELDS` line says so (`err`, `sigma`, `std`). An energy of `inf` or `nan` marks an unsampled bin and breaks the curve. Choose the minimum or the first point as zero, or keep the original energies. The inspector also shows the original value after shifting.

**Statistics → PCA projection** accepts 3–2,000 rows with named numeric columns and optional `ID` and `Group` columns. Enter 2–24 features without missing values. The plugin centres each feature, optionally divides by the sample standard deviation and diagonalises the covariance matrix. Axis percentages use the variance of all components. The largest absolute loading on each component is assigned a positive sign. For precomputed projections, choose **Use existing scores** and supply PC1, PC2, optional group and optional ID in that order.

**Statistics → Correlation matrix** reads 2–32 named numeric columns with up to 2,000 observations. Enable **Ignore the first column of IDs** when appropriate. Blank, NA and NaN cells are omitted for each pair separately. Spearman ranks use average ranks for ties after this omission. A dash indicates fewer than two shared observations or a constant variable. Inspect a cell to see its count.

Table files can be up to 60 KB. The angle, energy and precomputed PCA fields also accept one whitespace-delimited XVG dataset. For Ramachandran and energy plots and precomputed PCA scores, use up to 4,000 points.

### Time series

Choose **Plugins → Statistics → Time series**. Paste a table or select **Load file** for CSV, TSV, plain text, a single-dataset XVG file or a PLUMED COLVAR file. The deck keeps up to 60 KB of a table, so a longer file (up to 8 MiB) is reduced to every n-th sample. The panel and the first line of the table say how many samples were kept. Use strictly increasing times and one to six columns of measurements. XVG axis labels and series legends are read automatically, including Grace superscripts, subscripts and Greek letters. For example, paste these two traces into **Traces**.

```csv
Time (ns),Run A,Run B
0,0.12,0.10
5,0.17,0.19
10,,0.22
15,0.21,0.20
```

Blank, NA and NaN values break a line. A **Trailing mean** above 1 averages the current and preceding samples, restarting after each gap. The window counts samples even when time intervals vary, and after a long file was reduced it counts the kept samples. The faint line retains the original observations.

Choose **Explore** and move the pointer across the plot or focus it and use the arrow keys. The readout shows the nearest recorded sample, even when smoothing is on. The same inspector works during an in-app presentation. Exports keep the plotted figure.

### Paired change

Choose **Plugins → Statistics → Paired change**. Each row contains a unique ID and two measurements. A header such as `ID,Baseline,Follow-up` names the conditions. Both values must be present. Up to 250 pairs fit in one table.

The change for a pair is its right value minus its left value. The headline summarises those differences. Short horizontal marks summarise each condition separately. With the median option, the distance between those marks can differ from the median paired change.

### Study timeline

Choose **Plugins → Figures & references → Study timeline**. Enter a phase name and start. Optional columns hold the end, completion percentage and hex colour. Use numbers throughout or dates in `YYYY-MM-DD` format throughout. Dates use UTC day boundaries. Bars run to the specified end boundary. An empty end or identical start and end creates a milestone.

```csv
Phase,Start,End,Progress,Colour
Design,2027-01-04,2027-01-18,100,#0072b2
Collection,2027-01-11,2027-02-12,40,#009e73
Review,2027-02-01,,,#d55e00
```

Use **Reference line** to mark a fixed date or numeric time. Its label stays with the deck. The original table order is preserved unless you select **Sort by start time**.

### Feynman diagram text

One item per line; `#` starts a comment.

- `point name x y` — an end of a line (no dot). `vertex name x y` — a vertex, drawn with a dot. y points up; the diagram is scaled to fit the box.
- `type from to label [bend=0.5] [side=right] [color=#hex]` — a line from one point to another. Types: `fermion` (arrow along from → to), `antifermion` (arrow against it), `photon` and `boson` (wavy), `gluon` (curly), `scalar` (dashed), `ghost` (dotted), `plain`.
- `bend` curves the line (the middle moves `bend` × its length to the left of from → to; negative: to the right), for loops and bubbles.
- `side=right` puts the label on the other side of the line.
- Labels are italic; `gamma` → γ, `mu` → μ, `nu` → ν, `tau` → τ (and other Greek names), a trailing `+`/`-`/`0` becomes ⁺/⁻/⁰, `bar` gives an overbar (`nubar_e` → ν̄ₑ), `_e` a subscript.
- Choosing a preset replaces the text; editing the text makes the diagram your own ("custom").

```
point a -2 1.2
point b -2 -1.2
vertex v1 -0.8 0
vertex v2 0.8 0
fermion b v1 e-
antifermion a v1 e+
photon v1 v2 gamma
```

### Circuit text

One item per line; `#` or `;` starts a comment. The layout is yours: a clear text beats automatic placement.

- `node name x y` — a point on the grid (y points down). Parts run in a straight line between two nodes, any direction; horizontal and vertical look best.
- `name node1 node2 value` — a part. Its kind comes from its name's first letters: `R` resistor, `C` capacitor, `L` inductor, `V` voltage source (+ towards node1), `B` battery, `I` current source, `D` diode (anode at node1), `LED`, `SW` (or `S`) switch, `M` voltmeter, `A` ammeter, `X` lamp, `W` wire (no symbol).
- Values get units: `10k` → 10 kΩ on a resistor, `100n` → 100 nF on a capacitor, `10m` → 10 mH on an inductor, `5` → 5 V on a source. Values with their own unit (`5V`, `2mA`) are kept.
- `gnd node` — a ground symbol under a node.
- A dot marks every node where three or more connections meet.

```
node in 0 0
node a 3 0
node g 3 3
node g0 0 3
V1 in g0 5V
R1 in a 10k
C1 a g 100n
W1 g0 g
gnd g
```

## Landscape Explorer

Start with an equation such as `(x^2 - 1)^2 + y^2`, select axis ranges, then choose **Heatmap**, **Contours**, **Heatmap + contours** or **3D surface**. The safe mathematical parser accepts `x`, `y`, `pi`, `e`, arithmetic (`+ - * / ^`), implicit multiplication (`2xy`) and common functions (`sin`, `cos`, `exp`, `ln`, `log`, `sqrt`, `abs`, and others). `ln` is the natural logarithm; `log` and `log10` are base ten. It does not execute JavaScript. Sampling is bounded to 9–81 points per axis; undefined/nonfinite results are gaps.

For CSV, select **CSV grid** and load or paste either a matrix:

```csv
y/x,-1,0,1
-1,2,1,2
0,1,0,1
1,2,1,2
```

or three columns (`x,y,value`) describing points on a grid, with one optional header. Rows may be shuffled; coordinates can be nonuniform or descending. Duplicate coordinates are rejected. Missing combinations, empty values and `NA`/`NaN`/`null` stay missing. Cells touching a missing sample are masked. Contours and hover values use the same piecewise-linear triangulation. Cell shading uses cell means; smooth shading uses the same interpolated field as inspection. Unstructured scattered-point interpolation is not included: these inputs must describe a grid with at least one complete cell. CSV is limited to 60 KB and 81 distinct coordinates per axis.

Set axis/unit labels and the color-bar label explicitly. **Subtract minimum** changes displayed values relative to the sampled minimum without changing the equation or CSV. It does not convert probabilities into free energies. Fixed color limits let several landscapes share a scale; values outside those limits saturate the palette but remain available in inspection. Blank limits use the data range. **Height exaggeration** affects only surface geometry.

In the editor, click **Explore**. Hover or tap for coordinates and interpolated values; they follow the pointer in a small tip. In a 3D surface, **Top**, **Front**, **Side** and **3D** choose standard orientations. The renderer uses orthographic projection. Drag to orbit, **Shift-drag** or **right-drag** to pan, and use the wheel, pinch or zoom buttons to change magnification. **Fit surface to the box** resets zoom and pan. Arrow keys rotate a focused surface.

Editor view changes save automatically after the gesture, including orbit, pan and zoom, and update the saved still. The previous explicit camera-save button is no longer needed. **Play / Pause** toggles automatic rotation; its speed selector appears while rotating. **Auto rotate in presentation** starts rotation when the slide appears. Presentation-only camera changes are temporary.

**Crop box to content** resizes the object's box to the surface, its labels and colour bar. It preserves the surface's size on the slide and is one undo step. Close the explorer to select or move the object normally. See the [scientific-object guide](guides/landscapes.md) for a shorter walkthrough.

The plot takes all of the box that its title, axis labels and color bar leave free. **Heatmap shading** is **Smooth** (the piecewise-linear field the hover values and contours use) or **Cells** (one color per grid cell, the mean of its corners). **Show color bar** can be turned off; its space then goes to the plot. Axes and the color bar use rounded tick values; a 3D surface is labelled on the outer edges of its box, and labels that would overlap are left out (the color bar, when shown, gives the value scale). Stills contain no instructions.

In the app's presentation mode the live view starts automatically on the active slide. Plot gestures do not advance slides. Camera changes during the show are transient. Escape still exits the show. Live views stop on slide changes, deletion or plugin disabling.

### Mayavi-style interactive surfaces

Choose **Example → Wigner: compare three surfaces**, then **Explore**. This loads an editable three-surface comparison inspired by the [Mayavi Wigner example](https://docs.enthought.com/mayavi/mayavi/auto/example_wigner.html) by Gaël Varoquaux / Enthought. Its cat-state equations, common domain and fixed color limits follow that mathematical example; the renderer runs locally in the browser and does not require Mayavi or Python plotting services.

The surface view uses **WebGL depth testing, interpolated colors and smooth lighting**. Drag to orbit, **Shift-drag or right-drag to pan**, and use the wheel or ± buttons to zoom. On touch screens, drag with one finger or pinch/pan with two. Use **Top**, **Front**, **Side** or **3D** for a standard orientation; editor orbit, pan and zoom changes save automatically. Arrow keys rotate a focused surface; Escape keeps its normal exit behavior.

For your own comparison, select **3D surface**, enable **Compare surfaces**, and enter 2–4 CSV rows of `label,equation`. All surfaces use the same X/Y domain, height transform and color bar. They are not normalized independently. **Subtract minimum** uses the global minimum across the comparison. The hover readout identifies the surface and reports its original local X/Y coordinates. CSV grid input remains available for a single surface.

**Show zero plane** retains signed heights around zero. **3D axes and outline** adds a bounding cage and numeric axis ranges. **Smooth lighting** can be turned off when exact unshaded palette colors are more useful. The Wigner preset uses the rainbow palette and a slate background; both can be changed.

Saved 3D stills use the same WebGL scene, lighting and camera as the live view. When WebGL is unavailable, orbit/pan/inspection remain usable through the canvas compatibility renderer, with simpler surface shading. PowerPoint/PDF still use images; this is not an interactive PowerPoint object, and standalone HTML/share exports remain static.

PowerPoint, PDF, PNG, thumbnails, share links and standalone HTML use the saved still (including its saved camera), without controls/tooltips. Complex drawings use a bitmap inside the SVG preview to fit the saved-image budget; the source equation/CSV remains editable. Interactive standalone HTML/share playback is not included. A machine without the plugin can still show and export the saved image.

## Managing plugins

Open the puzzle-piece **Plugins** menu at the end of the insert toolbar and choose **Manage plugins…**, or run "Manage Plugins" from the command palette (Ctrl+K). The dialog lists every plugin with its version, whether it is built in or yours, and how many objects in the open presentation use it.

Use the **Search plugins** box to filter the list by plugin name, id, description, or author. This also searches plugins that are missing from the installation but still used by the open presentation.

- **On/off switch**: takes effect at once, without a reload, and is remembered. A plugin switched off leaves the Plugins menu and the commands. Objects already on slides keep their last picture and can be moved, resized and exported; they are editable again when the plugin is switched back on.
- **Install from .zip…**: adds a plugin to your plugins folder and switches it on. Installing a newer zip of the same plugin replaces it (reload SlideHelix to run the new version).
- **Remove** (your plugins only): deletes the plugin's folder. Click it twice to confirm.
- **Look again**: rereads the plugins folder after you add or change files there by hand.
- Plugins a presentation uses but this installation lacks are listed as "Not installed".

### Where plugins live

| | Folder | Kept on upgrade |
|---|---|---|
| Built-in | `frontend/plugins/<id>/`, listed in `frontend/plugins/plugins.json` (the list also says they start switched on) | replaced by each version |
| Yours, desktop app | `<data dir>/plugins/<id>/` (the dialog shows the full path and can copy it) | yes |
| Yours, web app | the folder in `SLIDEFORGE_USER_PLUGINS_DIR`; unset means no user plugins | yes |

The on/off switches are saved in `<data dir>/plugin-settings.json` (desktop) or `SLIDEFORGE_PLUGIN_STATE_FILE` (web, default `backend/plugin-settings.json`). A user plugin cannot reuse a built-in plugin's id.

**Who may change plugins**: in the desktop app, the person running it. In the web app, only staff users; everyone else sees the list read-only. Plugins run in every user's editor with the editor's full rights, so on a shared server set `SLIDEFORGE_USER_PLUGINS_DIR` only if staff can be trusted with that, and only install plugins you trust.

### A plugin zip

Either a folder named after the plugin id:

```
my-plugin.zip
└── qr-code/
    ├── plugin.js
    ├── plugin.json
    └── vendor/…
```

or the files at the top of the zip, with the id in `plugin.json`. Limits: 25 MB zipped, 60 MB unpacked, 500 files; no links or paths outside the folder.

### plugin.json

Optional, but it is what the dialog shows before the plugin's code has run:

```json
{
    "id": "qr-code",
    "name": "QR Code",
    "version": "1.2.0",
    "description": "A QR code for a link.",
    "icon": "fa-solid fa-qrcode",
    "author": "Your name",
    "homepage": "https://example.org/qr-plugin"
}
```

## Writing a plugin

1. Make a folder `<id>/` with a `plugin.js` (and a `plugin.json`). The id uses lower-case letters, digits and dashes (`smiles`, `qr-code`) and must match the `id` that `plugin.js` registers.
2. Put the folder in your plugins folder (or zip it and use **Install from .zip…**). For a built-in plugin, put it in `frontend/plugins/` and add its id to `frontend/plugins/plugins.json`.
3. Press **Look again** in the dialog, or reload. The plugin appears in the toolbar's Plugins menu, in the command palette ("Add …") and as a `/` command.

Libraries that compile code at run time (WebAssembly, or `new Function` as Emscripten builds use) cannot run in the editor page, whose Content-Security-Policy forbids that: run them in a Web Worker loaded from the plugin folder, as the `rdkit` plugin does (`worker.js`). Libraries the plugin needs go in its own folder (for example `vendor/`), and are loaded when the plugin first draws, with `context.loadScript("vendor/lib.js")`. They are not loaded at startup. Put their licences next to them (and, for built-in plugins, list them in `THIRD_PARTY_NOTICES.md`).

## plugin.js

```js
SlideForgePlugins.register({
    id: "smiles",                      // must match the folder name
    version: "1",                      // change it when the drawing changes, so old pictures are redrawn
    name: "Chemical Structure",        // the Properties panel section, the layer name
    description: "Draw a 2D structure from a SMILES string",
    icon: "fa-solid fa-flask",         // a Font Awesome 6.5 icon
    insert: { label: "Chemical structure (SMILES)", keywords: "molecule chemistry" },
    defaultSize: { width: 300, height: 220 }, // a new object fits its drawing inside this box
    defaultData: { smiles: "CCO", color: "" },
    fields: [
        { key: "smiles", label: "SMILES", type: "text", primary: true, placeholder: "c1ccccc1", hint: "Press Enter to redraw." },
        { key: "color", label: "Bond colour", type: "color", allowAuto: true },
    ],
    normalize(data) { return { smiles: String(data.smiles || "").trim(), color: data.color || "" }; },
    async render(data, context) { return "<svg …>…</svg>"; },
});
```

- **`insert`**: the `label` shown in the Plugins menu and the command palette, search `keywords`, and the menu `category` the plugin is listed under (`Chemistry`, `Biology`, `Statistics`, `Physics & maths`, `Figures & references`; any other name makes its own group after those, and none puts it under "Other"). The menu also shows `description`; its search box matches the label, description, keywords and category. With `fill: true` (the plots), an object inserted on a slide that holds only its title (and an empty content placeholder) takes the content area, from under the title to the footer; elsewhere it comes in at `defaultSize`. An object inserted from the Plugins menu opens the Properties panel on its options.
- **`defaultData`**: the settings a new object starts with. They are stored in the element as `pluginData` and saved with the deck, so keep them to plain JSON (under 100 KB).
- **`fields`**: the Properties panel is built from these. Types: `text`, `textarea`, `number` (`min`, `max`, `step`), `color` (`allowAuto: true` adds a "Theme colour" box that stores `""`), `checkbox` (`checkboxLabel`), `select` (`options: [{ value, label }]` or plain strings), and `table` (see below). Any field can have a `hint`. The `primary` field (or the first text field) is asked for when the object is inserted and when it is double-clicked. Mark settings changed only now and then (text size, colours, display details) with `advanced: true`: they fold under **More options** at the end of the panel, so the data and main choices come first. `when: { kind: "levels" }` shows a setting only while another setting has that value (or one of a list of values: `when: { kind: ["a", "b"] }`); the panel is rebuilt when that setting changes. Settings for an optional part of the object go together with `section: "Comparisons"`: they fold under that name, before **More options**, and the section opens by itself once one of them differs from the default. A `table` field also gets an **Expand** button that opens its data in a large editor.
- **`table` fields** take CSV, TSV, semicolon-separated text or cells pasted from a spreadsheet, typed in the box or read with **Load CSV…** (up to 60 KB). A comma inside a number is a decimal comma (`0,12`). Thousands separators are removed when the table makes them clear (`1,234,567`, `1,234.5`, or `1,234` next to `12.5`); otherwise `1,234` is an error on the slide, because it can mean 1234 or 1.234. A field may define `thin(text, limit)` to shorten a file over the limit. `columns: ["From", "To", "Label"]` names the columns above the box and `rows` sets its height. The setting holds the text as typed; read it with `context.parseTable(text)`, which returns rows of trimmed cells (quoted cells may hold separators and line breaks; blank lines are skipped). Skipping a header row is up to the plugin. Read blank cells as missing, not as 0 (`Number("")` is 0): a blank survival time became an event at time zero. `summarize(rows)` on the field gives the line under the box ("12 subjects in 2 groups, 4 censored"; the default counts rows and columns). While the box still holds the plugin's `defaultData` it is labelled **Example data**, with a **Clear** button.
- **`sizeAware: true`**: the plugin draws for the object's box (`context.width`, `context.height`, in slide pixels) instead of being scaled to it, and is redrawn when the box is resized. Use it when parts must keep their size, such as a scale bar's label. A new object starts at `defaultSize`.
- **`autoHeight: true`** (with `sizeAware`): the box takes the height of the drawing, as for text that wraps to the box's width.
- **`prepare(data, previous, context)`** (optional, async): a lookup for new settings, such as a name or DOI. The edit itself is saved and shown at once (a new object is placed at once on its slide, marked "Looking up…"); `prepare` then runs in the background and returns the settings with what it found. Only the fields it changed are merged into the object as it is by then, and only if the settings the lookup was for are still the same: an edit made meanwhile is kept, and a lookup for an object that was deleted or undone is dropped. Keep what the lookup finds in the settings, so drawing never needs the network (the citation plugin stores Crossref's answer, the SMILES plugin PubChem's). Throw an `Error` to report a failed lookup: the message is shown in the panel (and on the slide if the object cannot be drawn), with a **Look up again** button, which calls `prepare` with `context.refresh` set (look up again even though the settings have not changed). `previous` is `null` on insert and on Look up again.
- Every plugin object's panel also has **Fill content area** (the slide's width, from under the title to the footer).
- **`exportText(data)`** (optional): for an object that is only text (the citation), returns `{ runs: [{ text, italic, bold }], fontSize, color }`; the PowerPoint export then writes it as a text box a co-author can edit, instead of a picture. Return `null` to export the picture.
- **`onTableData(key, rows, data, previous)`** (optional): called when a table field gets new data (typed, pasted or loaded from a CSV), with its parsed rows; return settings to change with it, such as axis labels taken from the header row while they are still the example's. Return `null` to change nothing.
- **`footnote: true`**: the panel offers "Place as footnote" (across the slide, its last line just above the footer) instead of "Fill content area", for references and similar small text.
- **`askOnInsert: false`**: insert without asking for the first text field (for objects set up in the panel). Double-click then opens the Properties panel.
- **`normalize(data)`** (optional): returns cleaned settings. It runs on every draw and every panel change, with `defaultData` already filled in for missing keys.
- **`render(data, context)`**: returns SVG markup (a string or an `<svg>` element), or throws an `Error` whose message is shown on the slide and in the panel. Give the SVG a `viewBox` fitted tightly around the drawing; the object's box shows it at its own proportions. `context` holds:
  - `textColor`: the theme's text colour. Use it when a colour setting is empty, so the drawing suits light and dark themes.
  - `theme`: the full theme object.
  - `loadScript(path)`: loads a script relative to the plugin folder, once.
  - `baseUrl`: the plugin folder's URL.
  - `parseTable(text)`: rows of cells from a table field.
  - `width`, `height`: the box, for `sizeAware` plugins.
  - `measureText(text, { size, weight, italic, family })`: a line's width in px, to lay out labels. Text written and measured in `Arial, Helvetica, sans-serif` (the default) is drawn in the theme's body font: SlideHelix measures with that font and puts its faces inside the picture where it is shown and exported (the saved drawing stays small). Name another font to keep it (the Feynman diagram's serif, the sequence's monospace).
  - `niceTicks(min, max, count)`: round axis ticks (`{ min, max, step, ticks }`).
  - `escapeXml(text)`: text made safe to put in SVG markup.
  - `fetchJson(url)`: JSON from a web service, with a readable error when it cannot be reached (`error.status` holds the HTTP status). Only hosts the page's Content-Security-Policy allows can be reached: `connect-src` in the desktop and web settings lists PubChem and Crossref. A plugin that needs another service needs that host added there.
- **`status(data)`** (optional): a short line shown in the Properties panel above the fields, for what the settings do not show themselves, such as what a lookup found ("Looked up on PubChem: “caffeine” is Caffeine · C₈H₁₀N₄O₂").
- **`edit(data, context)`** (optional): a custom editor for double-click. Resolve to the changed settings, or `null` to cancel.
- **`mount(host, data, context)`** (optional, may be async): an opt-in live view over the saved SVG in the main editor or app presentation. The editor offers **Explore**; presenting mounts the active slide automatically. Return a cleanup function. `context` includes the usual drawing helpers, `fontFamily`, `isPresenting`, an `AbortSignal` named `signal`, and `update(changes)` for explicit undoable editor changes (disabled during the show). Bind listeners with the signal and dispose any workers, observers or animation frames in cleanup. Async mounts must check `signal.aborted` after awaiting. The runtime aborts and disposes the view when its host disappears, settings change or the slide/mode changes. Other plugins, thumbnails and exports continue to use `render()` and the saved SVG. Pointer and wheel events inside the live host are isolated from slide/object gestures; Escape is reserved for closing the editor explorer or exiting presentation mode. During a show Page Up, Page Down and Space also reach the slides, except Space on a focused button or field; call `preventDefault()` to keep one.

The returned SVG is cleaned before it is kept: scripts, event handlers, `<foreignObject>`, animation elements and outside links are removed. Embedded pictures must be `data:image/…` URLs. Labels should use common fonts (Arial, Helvetica, sans-serif): the SVG is shown as a picture and cannot load web fonts.

## How plugin objects are stored

```json
{
  "type": "plugin",
  "pluginId": "smiles",
  "pluginData": { "smiles": "CCO", "color": "" },
  "pluginPreview": "data:image/svg+xml,…",
  "pluginPreviewKey": "…"
}
```

`pluginPreview` is the last drawing. The editor shows it at once and redraws when the settings, the plugin version or the theme colour change. A deck opened where the plugin is missing still shows, moves and exports that picture; the Properties panel says the plugin is not installed.

Exports turn each plugin object into a picture of its box: PowerPoint gets a PNG, the HTML viewer and share links an SVG file. PDF and PNG exports use the saved still for live plugins, hiding their transient controls and camera state while capturing.

## Scripting

`window.SlideForgePlugins` has:

| Call | What it does |
|---|---|
| `register(definition)` | Adds a plugin (see above). |
| `get(id)`, `list()` | A registered plugin, or all of them. |
| `ready` | A promise that resolves once the switched-on plugins have loaded. |
| `enable(id)`, `disable(id)` | Loads or unloads a plugin in the open editor only (the dialog also saves the switch on the server). |
| `catalogue()`, `count(id)` | The installed plugins as the server listed them; how many objects in the deck use a plugin. |
| `insert(id, data?, { ask })` | Adds an object to the current slide. `ask: false` skips the prompt. Resolves to the new id. |
| `update(elementId, changes)` | Changes some settings of an object, as one undo step. |
| `edit(elementId)` | Opens the double-click editor. |
| `draw(element)` | Resolves to `{ dataUrl, width, height }` for an element's settings. |

The code is in `frontend/js/plugins/plugins.js` (registry, drawing, insert, exports), `frontend/js/properties/panels/plugin.js` (the panel), `frontend/js/ui/plugin-manager.js` (the dialog) and `backend/slideforge/studio/plugins.py` with `plugin_views.py` (`GET /api/plugins/`, `POST /api/plugins/<id>/ {"enabled": …}`, `POST /api/plugins/install/`, `DELETE /api/plugins/<id>/`; user plugin files at `/user-plugins/<id>/…`).
