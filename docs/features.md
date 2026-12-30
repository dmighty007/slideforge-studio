---
title: Capabilities
description: What SlideHelix can build, present, import and export, and where its limits are.
---

# Capabilities

<p class="sf-page-lead">What SlideHelix can do, on one page, with the limits beside it.</p>

## Data and figures

| Tool | You give it | You get |
| --- | --- | --- |
| Charts and tables | Cells from a spreadsheet | Bar, line, scatter, pie and doughnut charts that stay editable in PowerPoint |
| Curve fits | An x column and one column per series | Dose-response, straight line, Michaelis–Menten or one-phase decay, with 95% intervals |
| Simulation plots | XVG, PLUMED, PDB or CSV | Time series, free energy profiles, contact maps, Ramachandran plots |
| Statistics | A table | Box and violin plots with tests, survival curves, forest and volcano plots, PCA, correlations, clustered heatmaps |
| Chemistry | SMILES or a compound name | Structures, reactions, energy diagrams |
| Biology | Sequences, Newick, feature lists | Plasmid maps, domains, logos, trees, gels |
| Physics and maths | An equation or a few lines of text | Landscapes, function plots, ray diagrams, Feynman diagrams, circuits |
| Equations | LaTeX | A crisp equation at any size |

[Figure gallery](figures.md) · [Scientific plots](guides/scientific-plots.md)

The plots compute what they say they compute. They do not check your units, your sampling or whether a test suits your data.

## Live scientific objects

| Object | Reads | During a talk |
| --- | --- | --- |
| Molecules | PDB, mmCIF, GRO, XYZ, MOL2, SDF | Turn, zoom, step through saved views |
| Trajectories | XTC, TRR, DCD, AMBER NetCDF, multi-frame PDB, GRO and XYZ | Play, seek, loop, reverse |
| Landscapes | `f(x, y)` or a CSV grid | Orbit, pan, read off values |

A trajectory needs a structure with the same atoms in the same order. A landscape needs a grid; scattered points are not interpolated. [How live objects work](guides/scientific-objects.md)

## Diagrams and motion

- Flowcharts typed as Mermaid or drawn with shapes and connectors, and hand-drawn sketches.
- Entrances, emphasis, exits and motion paths, by click or automatic. Diagrams and lists build one step at a time.
- Presenter view, talk timer, laser pointer, spotlight, chalkboard, and a recorder for the show with your voice.

[Play the animation deck](showcase/animations.md) · [Presenting and recording](guides/presenting.md)

## Delivery and extension

- **Opens** PowerPoint, Keynote, PDF and its own files, and lists what an import changed.
- **Exports** PowerPoint, PDF, PNG, SVG, an offline web presentation and view-only links.
- **Extends** with plugins: a small JavaScript file that draws from a few settings.

[Imports and exports](guides/import-export.md) · [Write a plugin](PLUGINS.md#writing-a-plugin)

!!! info "What needs the internet"
    Editing and presenting do not. Installing, updates, font downloads, compound and DOI lookups, web embeds, AI providers and public share links do. Presentations and files stay in the app's [data folder](DESKTOP.md#your-data) on your computer.
