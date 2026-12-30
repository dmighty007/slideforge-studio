---
title: Scientific plots
description: Turn CSV, XVG, PLUMED and PDB files into time series, free energy profiles, contact maps, Ramachandran plots and more, and read values off them during a talk.
---

# Scientific plots

<p class="sf-page-lead">Load the file your analysis wrote, and get a plot that keeps its numbers. Point at it during the talk to read a value out.</p>

<!-- sf:figures time-series,free-energy,contact-map,ramachandran,pca,correlation-matrix,paired-change,study-timeline -->

## From file to figure

1. Open the puzzle-piece **Plugins** menu at the end of the insert toolbar. Type a word such as `energy` and press ++enter++.
2. In the properties panel, choose **Load file** (**Load CSV** for plots that take only a table), or paste a table from a spreadsheet over the example.
3. Set the axis labels and units. The header row fills them in where it can.
4. Choose **Fill content area** to give the plot the slide's width.

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/plugin-menu.webp"><img src="../../images/current/plugin-menu.webp" alt="The Plugins menu open in the editor, with a search box and plugins grouped by field" loading="lazy" width="2000" height="1250"></a></figure>

## Which files it reads

| You have | Use | Notes |
| --- | --- | --- |
| GROMACS `.xvg`, one dataset | Time series, free energy profile, Ramachandran plot | Axis labels and series names are read from the file |
| PLUMED `COLVAR` | Time series | Up to six columns of measurements |
| PLUMED `fes.dat`, one-dimensional | Free energy profile | The derivative column is ignored. `inf` marks an unsampled bin and breaks the curve |
| A PDB file, up to 8 MiB | Contact map, Ramachandran plot | The backbone of the first model |
| CSV, TSV or cells from a spreadsheet | Every plot | Up to 60 KB. A longer time series is thinned to every n-th sample, and the table says so |

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/contacts.webp"><img src="../../images/current/contacts.webp" alt="Contact map of ubiquitin with 151 pairs of Cα atoms within 8 ångströms" loading="lazy" width="1920" height="1080"></a>
<figcaption>Ubiquitin, PDB 1UBQ, loaded as it is: 151 Cα pairs within 8 Å, leaving out the three nearest neighbours on each side.</figcaption></figure>

## Read values off the plot

Choose **Explore** and point at a cell or a data point, or move through the data with the arrow keys. ++esc++ returns to editing. The inspector opens by itself during a talk. The paired change plot and the study timeline have no inspector.

After you click a plot in a show, the arrow keys move through its data. ++page-up++, ++page-down++ and ++space++, the keys a clicker sends, still turn the slides.

## Check these before you show it

- **Free energy profile:** the band is the error you supply, on both sides of the curve. SlideForge does not estimate it. Use one energy unit throughout.
- **Contact map:** distances are Cartesian and ignore the periodic box, so make the molecule whole first.
- **Ramachandran plot:** it shows your angles, without judging them as allowed or not.
- **Time series:** the trailing mean counts samples, not time. After thinning it counts the samples that were kept.
- **Commas:** `1,234` can be a thousand or a decimal. When the table does not settle it, the slide asks instead of guessing.

Curve fits, box and violin plots, forest plots, Kaplan–Meier curves, volcano plots and heatmaps work the same way. Their statistics are described in the [plugin reference](../PLUGINS.md), and all of them are in the [figure gallery](../figures.md).
