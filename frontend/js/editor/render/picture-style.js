// Shared picture artwork for the canvas, style thumbnails, standalone viewer and exports.
function pictureArtwork(data, {prefix, padding = false} = {}) {
  const number = (value, fallback, min, max) => {
    const n = parseFloat(value);
    return Math.min(max, Math.max(min, Number.isFinite(n) ? n : fallback));
  };
  const w = number(data.width, 300, 1, 20000);
  const h = number(data.height, 200, 1, 20000);
  const style = data.pictureStyle || {};
  const color = (value, fallback) => /^#[\da-f]{6}$/i.test(value) ? value : fallback;
  const id = prefix || "sf-picture-" + (pictureArtwork.sequence = (pictureArtwork.sequence || 0) + 1);
  const field = (key, fallback, min, max) => number(style[key], fallback, min, max);
  const corners = style.radius ?? data.styles?.borderRadius;
  const radius = dimension => {
    if (String(corners).endsWith("%")) return number(corners, 0, 0, 50) * dimension / 100;
    return number(corners, 0, 0, Math.min(w, h) / 2);
  };
  const line = field("borderWidth", 0, 0, Math.min(24, w, h));
  const blur = field("shadowBlur", 8, 0, 40);
  const distance = field("shadowDistance", 6, 0, 40);
  const angle = field("shadowAngle", 90, 0, 360) * Math.PI / 180;
  const shadow = style.shadowEnabled === false ? 0 : field("shadowOpacity", 0, 0, 100) / 100;
  const glow = style.glowEnabled === false ? 0 : field("glowOpacity", 0, 0, 100) / 100;
  const glowRadius = field("glowRadius", 8, 0, 40);
  const tiltX = field("tiltX", 0, -35, 35);
  const tiltY = field("tiltY", 0, -35, 35);
  const perspective = Math.max(w, h) * field("perspective", 2, 1, 5);
  // Raster exports have a finite viewport. Keep its centre on the frame centre for PowerPoint rotation.
  let pad = 0;
  if (padding) {
    const bleed = (shadow ? 1.5 * blur + distance + 2 : 0) + (glow ? 1.5 * glowRadius + 2 : 0);
    pad = bleed;
    if (tiltX || tiltY) {
      const xAngle = tiltX * Math.PI / 180;
      const yAngle = tiltY * Math.PI / 180;
      for (const x of [-w / 2 - bleed, w / 2 + bleed]) {
        for (const y of [-h / 2 - bleed, h / 2 + bleed]) {
          const depth = -x * Math.sin(yAngle) + y * Math.sin(xAngle) * Math.cos(yAngle);
          const scale = perspective / Math.max(perspective / 4, perspective - depth);
          const px = (x * Math.cos(yAngle) + y * Math.sin(xAngle) * Math.sin(yAngle)) * scale;
          const py = y * Math.cos(xAngle) * scale;
          pad = Math.max(pad, Math.abs(px) - w / 2, Math.abs(py) - h / 2);
        }
      }
    }
    pad = Math.ceil(pad);
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const node = (parent, tag, attrs) => {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    parent.appendChild(el);
    return el;
  };
  svg.setAttribute("viewBox", [-pad, -pad, w + 2 * pad, h + 2 * pad].join(" "));
  svg.setAttribute("width", w + 2 * pad);
  svg.setAttribute("height", h + 2 * pad);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.style.overflow = "visible";
  svg.classList.add("picture-artwork");
  if (data.altText) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", data.altText);
  } else svg.setAttribute("aria-hidden", "true");
  const defs = node(svg, "defs", {});
  const rect = {x: 0, y: 0, width: w, height: h, rx: radius(w), ry: radius(h)};
  node(node(defs, "clipPath", {id: id + "-clip"}), "rect", rect);
  const plane = node(svg, "g", {});
  if (tiltX || tiltY) {
    plane.style.transformOrigin = w / 2 + "px " + h / 2 + "px";
    plane.style.transform =
        "perspective(" + perspective + "px) rotateY(" + tiltY + "deg) rotateX(" + tiltX + "deg)";
  }
  // Use explicit user-space filter regions so thin logos and shadows at the frame edge stay visible.
  const addFilter = (target, name, dx, dy, sigma, tint, opacity, includeSource) => {
    const bleed = 3 * sigma + Math.max(Math.abs(dx), Math.abs(dy)) + 2;
    const filter = node(defs, "filter", {
      id: id + name,
      filterUnits: "userSpaceOnUse",
      x: -bleed,
      y: -bleed,
      width: w + 2 * bleed,
      height: h + 2 * bleed,
      "color-interpolation-filters": "sRGB"
    });
    node(filter, "feGaussianBlur", {in: "SourceAlpha", stdDeviation: sigma});
    node(filter, "feOffset", {dx, dy, result: "mask"});
    node(filter, "feFlood", {"flood-color": tint, "flood-opacity": opacity});
    node(filter, "feComposite", {in2: "mask", operator: "in", result: "effect"});
    if (includeSource) {
      const merge = node(filter, "feMerge", {});
      node(merge, "feMergeNode", {in: "effect"});
      node(merge, "feMergeNode", {in: "SourceGraphic"});
    }
    target.setAttribute("filter", "url(#" + id + name + ")");
  };
  const outlineShadow = style.shadowShape === "silhouette";
  if (shadow && !outlineShadow) {
    addFilter(
        node(plane, "rect", rect), "-shadow", distance * Math.cos(angle), distance * Math.sin(angle),
        blur / 2, color(style.shadowColor, "#172033"), shadow, false);
  }
  const subject = node(plane, "g", {});
  if (shadow && outlineShadow)
    addFilter(
        subject, "-shadow", distance * Math.cos(angle), distance * Math.sin(angle), blur / 2,
        color(style.shadowColor, "#172033"), shadow, true);
  const illuminated = node(subject, "g", {});
  if (glow)
    addFilter(illuminated, "-glow", 0, 0, glowRadius / 2, color(style.glowColor, "#38bdf8"), glow, true);
  const clipped = node(illuminated, "g", {"clip-path": "url(#" + id + "-clip)"});
  const crop = data.cropTransform;
  const img = node(clipped, "image", {
    x: crop ? number(crop.leftPercent, 0, -100000, 0) * w / 100 : 0,
    y: crop ? number(crop.topPercent, 0, -100000, 0) * h / 100 : 0,
    width: crop ? number(crop.widthPercent, 100, 100, 100000) * w / 100 : w,
    height: crop ? number(crop.heightPercent, 100, 100, 100000) * h / 100 : h,
    preserveAspectRatio: crop ? "none" : (data.pictureFit === "fit" ? "xMidYMid meet" : "xMidYMid slice"),
  });
  img.setAttribute("href", data.content || "");
  if (line) {
    const stroke = node(clipped, "rect", {
      ...rect,
      x: line / 2,
      y: line / 2,
      width: w - line,
      height: h - line,
      rx: Math.max(0, radius(w) - line / 2),
      ry: Math.max(0, radius(h) - line / 2),
      fill: "none",
      stroke: color(style.borderColor, "#334155"),
      "stroke-width": line
    });
    if (style.borderLine === "dashed") stroke.setAttribute("stroke-dasharray", line * 3 + " " + line * 2);
    if (style.borderLine === "dotted") stroke.setAttribute("stroke-dasharray", line + " " + line);
  }
  return svg;
}
