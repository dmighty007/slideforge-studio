---
title: Slides, text and pictures
description: Themes, layouts, tables, charts, equations, diagrams and pictures in the SlideHelix editor.
---

# Slides, text and pictures

<p class="sf-page-lead">Everything on a slide is an object on a free canvas. Insert it from the toolbar, drag it where it belongs, and change it in the properties panel on the right.</p>

## Start a deck

The start screen opens a blank deck, a deck in a theme, or an example with a calibration chart and its equation. Your recent decks are beside them.

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/start-screen.webp"><img src="../../images/current/start-screen.webp" alt="The start screen: new presentation, scientific example, themes and recent presentations" loading="lazy" width="2000" height="1250"></a></figure>

A new deck is 16:9. With nothing selected, **Base → Slide Size** also offers 16:10, 4:3, a portrait handout and a conference poster.

## Pick a theme

A theme sets the background, the fonts and the chart colours of every slide. Change it at any time under **Base → Theme**, and your content stays.

Open **Browse theme previews** to filter by light or dark backgrounds. Click a swatch to apply the theme immediately. To compare designs first, choose **Preview on a slide**. Pick a sample layout and step through the themes with the arrow buttons. **Apply theme to deck** updates every slide. **Cancel** or Escape leaves the deck unchanged.

<!-- sf:themes -->

## Choose a layout

Open **Layout → Preview layouts** to see sample text and shapes in the current theme and slide size. Choose **Apply to slide** to rearrange the current slide or **Insert new slide** to add the sample as a new slide.

**Suggested layouts** ranks layouts for the current slide. Type a search such as `paper figure` to find layouts across the full collection, or select a category to narrow the results. **Recent** shows your last six choices in order of use. Click a card to insert a slide, or use the expand button to preview the matching layouts first.

## Text, tables and equations

- **Text:** double-click to edit. **Auto fit text to box** shrinks long text, or let the box grow with it. Paragraph, list and link settings are in the panel. The [shortcuts](../shortcuts.md#text) match PowerPoint's.
- **Tables:** paste cells from a spreadsheet. Click a cell and type to replace it. **Split table across slides** divides a long table and repeats its header.
- **Equations:** choose **Science → LaTeX Equation** and type LaTeX. Double-click to change it later.

## Charts

Bar, line, scatter, pie and doughnut charts have an editable data table. Double-click the chart to open it, or paste a block from a spreadsheet. Add axis titles, grid lines, numbers on the bars and error bars from a ± column. These charts stay editable in PowerPoint.

For a fit, a distribution or anything with statistics, use a [scientific plot](scientific-plots.md) instead.

## Diagrams

Choose **Graphics → Flowchart / Mermaid Diagram** and type the steps:

```text
flowchart LR
  E1[E1 activates ubiquitin] --> E2[E2 carries it]
  E2 --> E3[E3 attaches it to a protein]
  E3 --> P[Lys48 chains: degraded by the proteasome]
  E3 --> S[Lys63 chains: DNA repair and signalling]
```

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/mechanism.webp"><img src="../../images/current/mechanism.webp" alt="The flowchart made by the text above, on a slide" loading="lazy" width="1920" height="1080"></a></figure>

You can also draw shapes and join them with **Connect**; the lines follow when a shape moves. **Drawing (Excalidraw)** gives a hand-drawn look. A diagram can [appear one step at a time](presenting.md#build-in-steps).

## Pictures

Drop a picture on the slide to insert it, or on another picture to replace it. The new one keeps the old frame. **Frame fit** chooses between showing the whole picture and filling the frame, and **Reposition picture** moves it inside.

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/picture-styles.webp"><img src="../../images/current/picture-styles.webp" alt="One picture in the six styles: original, thin frame, soft shadow, accent glow, tilt left and tilt right" loading="lazy" width="1920" height="1080"></a>
<figcaption>The six ready-made styles. Border, shadow, glow and tilt can each be set by hand, and <strong>Copy style</strong> carries a look to other pictures.</figcaption></figure>

Write **Alt text** for each picture that carries meaning. It is read from and written to PowerPoint files. Animated GIFs keep playing in the editor, the web export and PowerPoint.

## Videos, sounds and web pages

**Media** inserts videos from a file or an address, sounds, a PDF or an HTML file. A sound can play on a click or when the slide opens, with or without a visible player. Videos in other formats are converted to MP4, which needs [FFmpeg](../DESKTOP.md#external-tools).

## Keep it tidy

- The wand in the lower right corner opens the quick actions. **Tidy this slide's layout** lines objects up with the grid, margins and centre lines. ++ctrl+z++ takes it back.
- Hold ++alt++ to move or resize without snapping, and ++shift++ to keep proportions.
- Right-click a slide in the rail and choose **Hide slide when presenting** for backup slides.
- Several presentations can be open at once, each in a tab above the canvas. Closing a tab does not delete anything.
