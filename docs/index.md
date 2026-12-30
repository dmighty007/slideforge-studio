---
title: SlideForge
description: Paste a table, type an equation or open a trajectory, and SlideForge turns it into a figure you can still edit on the slide where you present it. Free, open source, for Linux, macOS and Windows.
hide:
  - navigation
  - toc
  - path
---

<div class="sf-home" markdown="1">

<div class="sf-hero" markdown="1">
<div class="sf-hero-in" markdown="1">
<div class="sf-hero-text" markdown="1">

# Scientific figures. Presentation ready.

Paste a table, type an equation or open a trajectory. SlideForge turns it into a figure you can still edit, on the slide where you present it.

<div class="sf-actions" markdown="1">

[Install SlideForge](install.md){ .md-button .md-button--primary }
[Play a deck](showcase/index.md){ .md-button }

</div>
</div>
<figure class="sf-film">
<video autoplay muted loop playsinline preload="auto" width="960" height="764" poster="images/current/opening.webp" aria-label="Adenylate kinase moving from its closed to its open form and back, drawn as ribbons">
<source src="images/current/opening.webm" type="video/webm"><source src="images/current/opening.mp4" type="video/mp4">
</video>
<button type="button" hidden>Pause</button>
<figcaption>Adenylate kinase opens over 98 frames. <span class="sf-helix">Helices</span>, <span class="sf-strand">strands</span> and <span class="sf-loop">loops</span> are assigned again on each one.</figcaption>
</figure>
</div>
</div>

<p class="sf-facts"><span>Linux, macOS and Windows</span><span>Your decks stay on your computer</span><span>No account</span><span>Free and open source</span></p>

## Put in what you already have

Each figure below comes from the text beside it. Change the text and the figure follows, now or a year from now.

<!-- sf:inputs -->

<div class="sf-split" markdown="1">
<div markdown="1">

## The figure and the slide are one document

Here one PDB file gives the ribbons and the Ramachandran plot. Select either one and its inputs open on the right, ready to change. Nothing on the slide is a pasted screenshot.

[Make your first presentation](getting-started.md){ .sf-more }

</div>
<figure class="sf-figure"><a class="sf-zoom" href="images/current/editor.webp"><img src="images/current/editor.webp#only-light" alt="The SlideForge editor: ubiquitin as ribbons beside its Ramachandran plot, slide thumbnails on the left and the molecule's settings on the right" width="2000" height="1250"><img src="images/current/editor-dark.webp#only-dark" alt="The SlideForge editor in dark mode: ubiquitin as ribbons beside its Ramachandran plot, slide thumbnails on the left and the molecule's settings on the right" width="2000" height="1250"></a></figure>
</div>

<div class="sf-split sf-split--flip" markdown="1">
<div markdown="1">

## Play the simulation, not a movie of it

Open the structure with its XTC, TRR, DCD or NetCDF file. Step through frames, fit them, plot the RMSD, measure a distance, and save the views you want to stop at. In the talk you can still turn it.

[Molecules and trajectories](guides/molecules.md){ .sf-more }

</div>
<figure class="sf-figure"><a class="sf-zoom" href="images/current/trajectory.webp"><img src="images/current/trajectory.webp" alt="A 98-frame trajectory of adenylate kinase in the editor, with the RMSD plotted along the playback bar" width="2000" height="1250" loading="lazy"></a></figure>
</div>

## Start from a figure your field already uses

Statistics, biology, chemistry, physics, and the small things every slide needs, such as a scale bar or a QR code. All of them are plugins, and you can write your own.

<!-- sf:figures kaplan-meier,contact-map,free-energy,volcano,plasmid-map,time-series,heatmap,ramachandran -->

[Search all the figures](figures.md){ .sf-more }

<div class="sf-split" markdown="1">
<div markdown="1">

## Give the talk from the same window

Reveal a mechanism one step at a time, draw on the slide, or put a laser pointer on it. The presenter view keeps your notes, the next slide and the clock in front of you. Record the show with your voice when nobody could come.

[Presenting and recording](guides/presenting.md){ .sf-more }

</div>
<figure class="sf-figure"><a class="sf-zoom" href="images/current/presenter-view.webp"><img src="images/current/presenter-view.webp" alt="Presenter view with the current slide, the next slide, speaker notes and timers" width="2000" height="1250" loading="lazy"></a></figure>
</div>

## Bring a deck, take a deck

| Open | Save as |
| --- | --- |
| PowerPoint and Keynote files, with a list of what changed on each slide | **PowerPoint**, with text, tables and charts still editable |
| A PDF or Beamer talk, one page per slide, links working | **PDF**, with searchable text |
| CSV, XVG, PLUMED, PDB, GRO, CIF, SMILES, Newick | **Web (ZIP)**, which plays offline in any browser |

Plots, molecules and equations go into PowerPoint as pictures, so keep the SlideForge deck to edit them later. [What survives each format](guides/import-export.md)

<div class="sf-get" markdown="1">

## Install it with one line

=== "Linux and macOS"

    ```bash
    curl -fsSL https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.sh | sh
    ```

=== "Windows"

    ```powershell
    irm https://raw.githubusercontent.com/dmighty007/slideforge-studio/main/install.ps1 | iex
    ```

No administrator rights and no Python to set up first. [Other ways to install](install.md)

</div>

</div>
