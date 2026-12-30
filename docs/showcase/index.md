---
title: Showcase
description: Play scientific and animation examples made with SlideHelix's own editor and offline web export.
hide:
  - toc
---

# Showcase

<p class="sf-page-lead">Two decks made in SlideHelix and exported with <strong>Web (ZIP)</strong>. They play here as they would on any computer, offline.</p>

<div class="sf-cards">
<a class="sf-card" href="capabilities/"><img src="decks/capabilities/slides/03.png" alt="" width="1280" height="720"><strong>Capabilities deck</strong><span>Charts, fits, survival curves, maps, trees, chemistry, physics, and a protein you can turn.</span></a>
<a class="sf-card" href="animations/"><img src="decks/animations/slides/05.png" alt="" width="1280" height="720"><strong>Animation deck</strong><span>Entrances, emphasis, exits, motion paths, lines that draw themselves and lists that build.</span></a>
</div>

## How to explore

Click inside the presentation, then use **→** and **←** to move through builds and slides. On the molecular example, drag the protein to turn it. For more space, open a deck in a new tab and use its presentation menu.

The protein is ubiquitin, PDB 1UBQ. The values in the other figures are illustrative.

!!! note "A viewer is not the source editor"
    The native SlideHelix deck keeps editable scientific inputs. PowerPoint and PDF can use still images for specialized objects. Standalone HTML retains supported viewer interactions, but Landscape Explorer is currently a saved still. See [format support](../guides/import-export.md).

[Install SlideHelix](../install.md){ .md-button .md-button--primary }
[Make your first presentation](../getting-started.md){ .md-button }

??? info "How the playable examples are made"
    Both decks are rebuilt with the real editor for site deployment using
    [tools/build-showcase.cjs](https://github.com/dmighty007/slideforge-studio/blob/main/tools/build-showcase.cjs).
    The page screenshots are captured separately with
    [tools/capture-docs-visuals.cjs](https://github.com/dmighty007/slideforge-studio/blob/main/tools/capture-docs-visuals.cjs)
    from the running app.
