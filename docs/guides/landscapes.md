---
title: Landscape Explorer
description: Draw an energy landscape or any f(x, y) as a heatmap, contours or a 3D surface that you can orbit during a talk.
---

# Landscape Explorer

<p class="sf-page-lead">Draw an energy landscape, or any other function of two variables, from an equation or a grid of values. Orbit it and read off values while you explain it.</p>

Insert **Landscape f(x, y)** from **Plugins → Physics & maths**. Start with an equation such as:

```text
(x^2 - 1)^2 + y^2
```

Choose **Heatmap**, **Contours**, **Heatmap + contours** or **3D surface**. CSV inputs can be a matrix or grid-aligned x,y,value rows.

<div class="sf-row">
<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/landscape.webp"><img src="../../images/current/landscape.webp" alt="The double well as a 3D surface with axes and a colour bar" loading="lazy" width="1920" height="1080"></a><figcaption><strong>3D surface</strong>Drag to orbit it, also during a talk.</figcaption></figure>
<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/landscape-contours.webp"><img src="../../images/current/landscape-contours.webp" alt="The same double well as a heatmap with contour lines" loading="lazy" width="1920" height="1080"></a><figcaption><strong>Heatmap + contours</strong>The same equation from above.</figcaption></figure>
</div>

The equation is an illustration. It is not a measured free-energy surface.

## Inspect and change the view

Select **Explore** in the editor to use the live plot.

- **Top / Front / Side / 3D:** choose a standard orientation.
- **Drag:** orbit the surface. **Shift-drag** or **right-drag:** pan.
- **Wheel, pinch, or zoom controls:** change magnification.
- **Fit surface to the box:** reset zoom and pan.
- **Play / Pause:** toggle automatic rotation. The speed selector appears while rotating.
- **Crop box to content:** fit the object's slide box around the current drawing.

The renderer uses orthographic projection. Top, front and side buttons change orientation rather than projection type.

Editor view changes save automatically after the interaction. The saved view provides the export still. In presentation mode, the live plot starts on the active slide; camera changes during the show remain temporary. Enable **Auto rotate in presentation** to start motion when the slide appears.

## Know the input limits

Equation sampling is bounded to 9–81 points per axis. CSV grids are limited to 60 KB and 81 coordinates per axis. Missing or undefined values remain gaps. Nonuniform grid coordinates are supported; scattered-point interpolation is not.

[CSV examples, Wigner comparisons and display options →](../PLUGINS.md#landscape-explorer)
