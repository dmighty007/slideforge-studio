import { SvgGraphRenderer } from "../../graph/renderers/SvgGraphRenderer.js";
import { layoutTextBlock } from "../typography/TextLayoutEngine.js";
import { attrsToString, escapeAttr, escapeXml, sanitizeSvgFragment } from "../serializers/SvgSerializer.js";

// ── CSS backgrounds as SVG ────────────────────────────────────────────────────────────────────────────────────
// Splits at commas that are not inside parentheses.
function splitTopLevel(text, separator = ",") {
    const parts = [];
    let depth = 0;
    let current = "";
    for (const ch of String(text)) {
        if (ch === "(") depth += 1;
        if (ch === ")") depth -= 1;
        if (ch === separator && depth === 0) {
            parts.push(current.trim());
            current = "";
        } else {
            current += ch;
        }
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
}

// A CSS colour as an SVG colour and opacity ("transparent" and rgba() included).
function svgColor(value) {
    const raw = String(value || "").trim();
    if (!raw || /^transparent$/i.test(raw)) return { color: "#000000", opacity: 0 };
    const rgba = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (rgba) return { color: `rgb(${rgba[1]}, ${rgba[2]}, ${rgba[3]})`, opacity: rgba[4] === undefined ? 1 : Number(rgba[4]) };
    return { color: raw, opacity: 1 };
}

// One (repeating-)linear-gradient(...) layer: its angle in degrees (CSS: 0 = to top) and its stops, each at a
// position in px or as a fraction of the gradient line (resolved once the line's length is known).
function parseLinearGradient(layer) {
    const match = String(layer).match(/^(repeating-)?linear-gradient\((.*)\)$/is);
    if (!match) return null;
    const args = splitTopLevel(match[2]);
    let angle = 180;
    const first = (args[0] || "").toLowerCase();
    const directions = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };
    if (/^-?[\d.]+deg$/.test(first)) {
        angle = parseFloat(first);
        args.shift();
    } else if (directions[first] !== undefined) {
        angle = directions[first];
        args.shift();
    }
    const stops = [];
    args.forEach(arg => {
        const tokens = splitTopLevel(arg, " ").filter(Boolean);
        const color = tokens.shift();
        const positions = tokens.map(t => (t.endsWith("%") ? { frac: parseFloat(t) / 100 } : /^-?[\d.]+(px)?$/.test(t) ? { px: parseFloat(t) } : null));
        if (!positions.length) stops.push({ color, pos: null });
        positions.forEach(pos => stops.push({ color, pos }));
    });
    return stops.length ? { angle, repeating: !!match[1], stops } : null;
}

// One radial-gradient(...) layer, as the themes write their soft glows: "[circle|ellipse] [W% H%] [at X% Y%]",
// then stops as in a linear gradient. Sizes default to the farthest corner, the centre to the middle.
function parseRadialGradient(layer) {
    const match = String(layer).match(/^radial-gradient\((.*)\)$/is);
    if (!match) return null;
    const args = splitTopLevel(match[1]);
    const shape = String(args[0] || "").trim().toLowerCase()
        .match(/^(circle|ellipse)?\s*(?:([\d.]+)%\s+([\d.]+)%)?\s*(?:at\s+(-?[\d.]+)%\s+(-?[\d.]+)%)?$/);
    const geometry = shape && shape[0] ? { circle: shape[1] === "circle", w: shape[2], h: shape[3], x: shape[4], y: shape[5] } : null;
    if (geometry) args.shift();
    const stops = [];
    args.forEach(arg => {
        const tokens = splitTopLevel(arg, " ").filter(Boolean);
        const color = tokens.shift();
        const positions = tokens.map(t => (t.endsWith("%") ? { frac: parseFloat(t) / 100 } : /^-?[\d.]+(px)?$/.test(t) ? { px: parseFloat(t) } : null));
        if (!positions.length) stops.push({ color, pos: null });
        positions.forEach(pos => stops.push({ color, pos }));
    });
    return stops.length ? { ...(geometry || {}), stops } : null;
}

// SVG stop colours: a "transparent" stop takes its neighbour's colour at zero opacity. CSS fades to transparent
// with premultiplied alpha; SVG fades the colour itself, so transparent black left a dark halo round each glow.
function svgStopColors(stops) {
    const colors = stops.map(stop => svgColor(stop.color));
    return colors.map((entry, i) => {
        if (entry.opacity > 0 || !/^transparent$/i.test(String(stops[i].color || "").trim())) return entry;
        const near = [...colors.slice(i + 1), ...colors.slice(0, i).reverse()].find(other => other.opacity > 0);
        return near ? { color: near.color, opacity: 0 } : entry;
    });
}

// A radial layer as an SVG radialGradient: the ellipse is a circle of radius rx stretched to ry.
function radialGradientDef(gradient, page, id) {
    const cx = gradient.x !== undefined ? (parseFloat(gradient.x) / 100) * page.width : page.width / 2;
    const cy = gradient.y !== undefined ? (parseFloat(gradient.y) / 100) * page.height : page.height / 2;
    const farX = Math.max(cx, page.width - cx);
    const farY = Math.max(cy, page.height - cy);
    let rx = gradient.w !== undefined ? (parseFloat(gradient.w) / 100) * page.width : farX * Math.SQRT2;
    let ry = gradient.h !== undefined ? (parseFloat(gradient.h) / 100) * page.height : farY * Math.SQRT2;
    if (gradient.circle && gradient.w === undefined) rx = ry = Math.hypot(farX, farY);
    rx = Math.max(0.5, rx);
    ry = Math.max(0.5, ry);
    const resolved = resolveStops(gradient.stops, rx, false);
    const colors = svgStopColors(resolved);
    const stops = resolved.map((stop, i) => {
        const { color, opacity } = colors[i];
        const offset = Math.max(0, Math.min(1, stop.at / rx));
        return `<stop offset="${offset.toFixed(5)}" stop-color="${escapeAttr(color)}" stop-opacity="${opacity}"/>`;
    }).join("");
    const stretch = `translate(${cx.toFixed(2)} ${cy.toFixed(2)}) scale(1 ${(ry / rx).toFixed(5)}) translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})`;
    return `<radialGradient id="${escapeAttr(id)}" gradientUnits="userSpaceOnUse" cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${rx.toFixed(2)}" gradientTransform="${stretch}">${stops}</radialGradient>`;
}

// Stop positions in px along a gradient line of the given length, with missing ones filled in as CSS does
// (first 0, last the end, the rest spread evenly, never going backwards).
function resolveStops(stops, length, repeating) {
    const at = stops.map(stop => (stop.pos ? (stop.pos.px ?? stop.pos.frac * length) : NaN));
    if (!Number.isFinite(at[0])) at[0] = 0;
    if (!Number.isFinite(at[at.length - 1])) at[at.length - 1] = repeating ? at[0] : length;
    for (let i = 1; i < at.length; i += 1) {
        if (Number.isFinite(at[i])) {
            at[i] = Math.max(at[i], at[i - 1]);
            continue;
        }
        let j = i;
        while (!Number.isFinite(at[j])) j += 1;
        const step = (at[j] - at[i - 1]) / (j - i + 1);
        for (let k = i; k < j; k += 1) at[k] = at[i - 1] + step * (k - i + 1);
    }
    return stops.map((stop, i) => ({ color: stop.color, at: at[i] }));
}

// A slide background written in CSS (layers of gradients over a colour) as SVG defs and rects, bottom layer first.
function renderCssBackground(css, page, idPrefix) {
    const layers = splitTopLevel(css).reverse();
    const defs = [];
    const rects = [];
    layers.forEach((layer, index) => {
        const radial = parseRadialGradient(layer);
        if (radial) {
            const id = `${idPrefix}-bg-${index}`;
            defs.push(radialGradientDef(radial, page, id));
            rects.push(`<rect x="0" y="0" width="${page.width}" height="${page.height}" fill="url(#${escapeAttr(id)})"/>`);
            return;
        }
        const gradient = parseLinearGradient(layer);
        if (!gradient) {
            // Another kind of layer (conic, an image) cannot be drawn here: leave it out rather than paint it black.
            if (/\(/.test(layer) && !/^rgba?\(/i.test(layer.trim())) return;
            const { color, opacity } = svgColor(layer);
            rects.push(`<rect x="0" y="0" width="${page.width}" height="${page.height}" fill="${escapeAttr(color)}" fill-opacity="${opacity}"/>`);
            return;
        }
        const theta = (gradient.angle * Math.PI) / 180;
        const dx = Math.sin(theta);
        const dy = -Math.cos(theta);
        // CSS's gradient line: through the centre, long enough that its ends touch the far corners.
        const length = Math.abs(page.width * dx) + Math.abs(page.height * dy);
        const x0 = page.width / 2 - (dx * length) / 2;
        const y0 = page.height / 2 - (dy * length) / 2;
        const stops = resolveStops(gradient.stops, length, gradient.repeating);
        const start = stops[0].at;
        const span = gradient.repeating ? Math.max(0.5, stops[stops.length - 1].at - start) : length;
        const origin = gradient.repeating ? start : 0;
        const id = `${idPrefix}-bg-${index}`;
        const colors = svgStopColors(stops);
        const stopMarkup = stops.map((stop, i) => {
            const { color, opacity } = colors[i];
            const offset = Math.max(0, Math.min(1, (stop.at - origin) / span));
            return `<stop offset="${offset.toFixed(5)}" stop-color="${escapeAttr(color)}" stop-opacity="${opacity}"/>`;
        }).join("");
        const ax = x0 + dx * origin;
        const ay = y0 + dy * origin;
        defs.push(`<linearGradient id="${escapeAttr(id)}" gradientUnits="userSpaceOnUse"${gradient.repeating ? ' spreadMethod="repeat"' : ""} x1="${ax.toFixed(2)}" y1="${ay.toFixed(2)}" x2="${(ax + dx * span).toFixed(2)}" y2="${(ay + dy * span).toFixed(2)}">${stopMarkup}</linearGradient>`);
        rects.push(`<rect x="0" y="0" width="${page.width}" height="${page.height}" fill="url(#${escapeAttr(id)})"/>`);
    });
    return `${defs.length ? `<defs>${defs.join("")}</defs>` : ""}${rects.join("")}`;
}

function transformAttr(node = {}) {
    const rotate = Number(node.transform?.rotate) || 0;
    if (!rotate) return "";
    const b = node.bounds || {};
    return ` rotate(${rotate} ${(b.x || 0) + (b.width || 0) / 2} ${(b.y || 0) + (b.height || 0) / 2})`;
}

function dashArray(style = {}) {
    if (style.strokeStyle === "dashed") return `${Math.max(1, style.strokeWidth) * 3} ${Math.max(1, style.strokeWidth) * 2}`;
    if (style.strokeStyle === "dotted") return `${Math.max(1, style.strokeWidth)} ${Math.max(1, style.strokeWidth) * 2}`;
    return "";
}

// Shape text as SVG lines, aligned like the editor draws it (centred both ways unless set otherwise).
function renderShapeTextSvg(node = {}) {
    const text = String(node.shapeText || "");
    if (!text.trim()) return "";
    const b = node.bounds || {};
    const style = node.shapeTextStyle || {};
    const size = Number.parseFloat(style.fontSize) || 20;
    const lineHeight = size * 1.2;
    const lines = text.split("\n");
    const padX = b.width * 0.1;
    const anchor = style.textAlign === "left" ? "start" : style.textAlign === "right" ? "end" : "middle";
    const x = anchor === "start" ? b.x + padX : anchor === "end" ? b.x + b.width - padX : b.x + b.width / 2;
    const blockHeight = lines.length * lineHeight;
    const top = style.verticalAlign === "top"
        ? b.y + b.height * 0.08
        : style.verticalAlign === "bottom"
            ? b.y + b.height * 0.92 - blockHeight
            : b.y + (b.height - blockHeight) / 2;
    const tspans = lines
        .map((line, i) => `<tspan x="${x}" y="${top + size * 0.95 + i * lineHeight}">${escapeXml(line)}</tspan>`)
        .join("");
    return `<text ${attrsToString({
        fill: style.color || "#172033",
        "font-size": size,
        "font-family": String(style.fontFamily || "sans-serif").replace(/"/g, "'"),
        "font-weight": style.fontWeight || "600",
        "font-style": style.fontStyle || "normal",
        "text-anchor": anchor,
    })}>${tspans}</text>`;
}

function renderShape(node = {}) {
    const b = node.bounds || {};
    const s = node.vectorStyle || {};
    const common = {
        fill: s.fill || "transparent",
        stroke: s.hasStroke ? s.stroke : "none",
        "stroke-width": s.hasStroke ? s.strokeWidth : 0,
        "stroke-linejoin": "round",
        opacity: node.opacity ?? s.opacity ?? 1,
    };
    const dash = dashArray(s);
    if (dash) common["stroke-dasharray"] = dash;
    const gTransform = transformAttr(node);
    const wrap = content => `<g data-node-id="${escapeAttr(node.id)}" transform="${gTransform.trim()}">${content}${renderShapeTextSvg(node)}</g>`;
    if (node.geometry?.primitive === "ellipse") {
        return wrap(`<ellipse ${attrsToString({
            ...common,
            cx: b.x + b.width / 2,
            cy: b.y + b.height / 2,
            rx: b.width / 2,
            ry: b.height / 2,
        })}/>`); 
    }
    if (node.geometry?.primitive === "polygon") {
        const points = (node.geometry.points || [])
            .map(([x, y]) => `${b.x + (x / 100) * b.width},${b.y + (y / 100) * b.height}`)
            .join(" ");
        return wrap(`<polygon ${attrsToString({ ...common, points })}/>`); 
    }
    return wrap(`<rect ${attrsToString({
        ...common,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        rx: s.radius || 0,
        ry: s.radius || 0,
    })}/>`); 
}

function renderText(node = {}) {
    const b = node.bounds || {};
    const style = node.style || {};
    if (node.textDocument && typeof window !== "undefined" && window.SlideForgeText?.layoutTextDocument) {
        const layout = window.SlideForgeText.layoutTextDocument(node.textDocument, b, style);
        const baseFontSize = Number.parseFloat(String(style.fontSize || "24").replace("px", "")) || 24;
        const align = style.textAlign || "left";
        const lineNodes = (layout.lines || []).map((line, lineIndex) => {
            const runs = line.runs || [];
            const lineWidth = runs.reduce((sum, run) => sum + (Number(run.width) || 0), 0);
            const lineOffset =
                align === "center"
                    ? Math.max(0, (b.width - lineWidth) / 2)
                    : align === "right"
                      ? Math.max(0, b.width - lineWidth)
                      : 0;
            // One <text> per line, its runs as <tspan>s that follow each other: placed word by word at fixed x, the
            // words had uneven gaps wherever the font differed (another viewer, a missing font).
            const lineX = b.x + (line.x || 0);
            const anchorX = align === "center" ? lineX + Math.max(lineWidth, b.width - (line.x || 0)) / 2 : align === "right" ? b.x + b.width : lineX + lineOffset;
            const bullet =
                lineIndex === 0 || layout.lines[lineIndex - 1]?.block?.id !== line.block?.id
                    ? line.block?.type === "listItem"
                        ? line.block
                        : null
                    : null;
            const bulletNode = bullet
                ? `<text ${attrsToString({
                      x: b.x + (Number(bullet.list?.level) || 0) * 20,
                      y: b.y + line.y,
                      fill: style.color || "#111827",
                      "font-family": style.fontFamily || "Inter, Arial, sans-serif",
                      "font-size": baseFontSize,
                  })}>${bullet.list?.kind === "numbered" ? `${bullet.list?.ordinal || 1}.` : "•"}</text>`
                : "";
            const spans = runs.map(run => {
                const runStyle = run.style || style;
                return `<tspan ${attrsToString({
                    fill: runStyle.color || style.color || "#111827",
                    "font-family": runStyle.fontFamily || style.fontFamily || "Inter, Arial, sans-serif",
                    "font-size": Number.parseFloat(String(runStyle.fontSize || style.fontSize || baseFontSize).replace("px", "")) || baseFontSize,
                    "font-weight": runStyle.fontWeight || style.fontWeight || "400",
                    "font-style": runStyle.fontStyle || style.fontStyle || undefined,
                    "text-decoration": runStyle.textDecoration || undefined,
                })}>${escapeXml(run.text)}</tspan>`;
            });
            const lineAttrs = {
                x: anchorX,
                y: b.y + line.y,
                "text-anchor": align === "center" ? "middle" : align === "right" ? "end" : undefined,
                "xml:space": "preserve",
                fill: style.color || "#111827",
                "font-family": style.fontFamily || "Inter, Arial, sans-serif",
                "font-size": baseFontSize,
            };
            if (style.textShadow && style.textShadow !== "none") {
                lineAttrs.filter = `url(#text-shadow-${escapeAttr(node.id)})`;
            }
            const runNodes = spans.length ? [`<text ${attrsToString(lineAttrs)}>${spans.join("")}</text>`] : [];
            return `${bulletNode}${runNodes.join("")}`;
        });
        const shadowDef =
            style.textShadow && style.textShadow !== "none"
                ? `<defs><filter id="text-shadow-${escapeAttr(node.id)}" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="1" dy="1" stdDeviation="1" flood-color="rgba(0,0,0,0.35)"/></filter></defs>`
                : "";
        return `<g data-node-id="${escapeAttr(node.id)}" opacity="${node.opacity ?? 1}" transform="${transformAttr(node).trim()}">${shadowDef}${lineNodes.join("")}</g>`;
    }
    const layout = layoutTextBlock(node);
    const fill = style.color || "#111827";
    const fontFamily = style.fontFamily || "Inter, Arial, sans-serif";
    const fontWeight = style.fontWeight || "400";
    const textAnchor = style.textAlign === "center" ? "middle" : style.textAlign === "right" ? "end" : "start";
    const x = textAnchor === "middle" ? b.x + b.width / 2 : textAnchor === "end" ? b.x + b.width : b.x;
    const lines = layout.lines.map((line, index) => {
        const y = b.y + layout.fontSize + index * layout.lineHeightPx;
        return `<text ${attrsToString({
            x,
            y,
            fill,
            "font-family": fontFamily,
            "font-size": layout.fontSize,
            "font-weight": fontWeight,
            "text-anchor": textAnchor,
        })}>${escapeXml(line)}</text>`;
    });
    return `<g data-node-id="${escapeAttr(node.id)}" opacity="${node.opacity ?? 1}" transform="${transformAttr(node).trim()}">${lines.join("")}</g>`;
}

// A plugin's drawing (an SVG picture) written into the export as a nested <svg>: as an <image> of an SVG data URL,
// LibreOffice and other SVG readers dropped it, and it stays vector this way. Its ids get the object's id in front
// (two plots both had a clip path "plot").
function renderInlineSvgPicture(node = {}) {
    if (!node.pluginId || typeof DOMParser === "undefined") return null;
    const src = String(node.src || "");
    if (!src.startsWith("data:image/svg+xml")) return null;
    try {
        const comma = src.indexOf(",");
        const text = /;base64/i.test(src.slice(0, comma)) ? decodeURIComponent(escape(atob(src.slice(comma + 1)))) : decodeURIComponent(src.slice(comma + 1));
        const doc = new DOMParser().parseFromString(text, "image/svg+xml");
        const svg = doc.documentElement;
        if (!svg || svg.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) return null;
        const b = node.bounds || {};
        svg.setAttribute("x", String(b.x ?? 0));
        svg.setAttribute("y", String(b.y ?? 0));
        svg.setAttribute("width", String(b.width ?? 0));
        svg.setAttribute("height", String(b.height ?? 0));
        svg.setAttribute("preserveAspectRatio", node.fit === "meet" ? "xMidYMid meet" : "xMidYMid slice");
        svg.setAttribute("overflow", "hidden");
        let markup = new XMLSerializer().serializeToString(svg);
        const prefix = `${String(node.id || "plugin").replace(/[^\w-]/g, "")}-`;
        const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
        ids.forEach(id => {
            const safe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            markup = markup
                .replace(new RegExp(`(\\sid=")${safe}"`, "g"), `$1${prefix}${id}"`)
                .replace(new RegExp(`url\\(#${safe}\\)`, "g"), `url(#${prefix}${id})`)
                .replace(new RegExp(`(href=")#${safe}"`, "g"), `$1#${prefix}${id}"`);
        });
        const transform = transformAttr(node).trim();
        return `<g data-node-id="${escapeAttr(node.id)}" opacity="${node.opacity ?? 1}"${transform ? ` transform="${transform}"` : ""}>${markup}</g>`;
    } catch (_error) {
        return null;
    }
}

function renderImage(node = {}) {
    const b = node.bounds || {};
    if (!node.src) return renderPlaceholder(node, node.pluginId ? `Plugin: ${node.pluginId}` : "Image");
    if (node.pictureStyle || node.pictureFit) {
        const art = pictureArtwork({...b, styles: node.style, content: node.src, altText: node.altText, cropTransform: node.cropTransform,
            pictureFit: node.pictureFit, pictureStyle: node.pictureStyle}, {prefix: "pic-" + String(node.id).replace(/[^a-zA-Z0-9_-]/g, "_")});
        art.setAttribute("x", b.x);
        art.setAttribute("y", b.y);
        return `<g ${attrsToString({"data-node-id":node.id, opacity:node.opacity, transform:transformAttr(node).trim() || undefined})}>${new XMLSerializer().serializeToString(art)}</g>`;
    }
    const inline = renderInlineSvgPicture(node);
    if (inline) return inline;
    return `<image ${attrsToString({
        "data-node-id": node.id,
        href: node.src,
        "aria-label": node.altText || undefined,
        role: node.altText ? "img" : undefined,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        opacity: node.opacity ?? 1,
        preserveAspectRatio: node.fit === "meet" ? "xMidYMid meet" : "xMidYMid slice",
        transform: transformAttr(node).trim() || undefined,
    })}/>`;
}

// A picture behind the slide, fitted as in the editor.
function renderPictureBackground(background, page) {
    if (background.kind !== "image" || !background.src) return "";
    const preserveAspectRatio = { contain: "xMidYMid meet", fill: "none" }[background.fit] || "xMidYMid slice";
    return `<image ${attrsToString({ href: background.src, x: 0, y: 0, width: page.width, height: page.height, preserveAspectRatio })}/>`;
}

function renderTable(node = {}) {
    const b = node.bounds || {};
    const table = node.tableData || {};
    const rows = Math.max(1, Number(table.rows) || table.cells?.length || 1);
    const cols = Math.max(1, Number(table.cols) || table.cells?.[0]?.length || 1);
    // Columns and rows in their own proportions (equal shares when the table does not say), and merged cells drawn
    // as one: the first cell spans the merge, the cells under it are not drawn.
    const shares = (sizes, count, total) => {
        const values = Array.from({ length: count }, (_, i) => Math.max(1, Number(sizes?.[i]) || 1));
        const sum = values.reduce((a, v) => a + v, 0);
        const starts = [0];
        values.forEach(v => starts.push(starts[starts.length - 1] + (v / sum) * total));
        return starts;
    };
    const xs = shares(table.colWidths, cols, b.width);
    const ys = shares(table.rowHeights, rows, b.height);
    const layout = typeof tableMergeLayout === "function" ? tableMergeLayout(table.merges) : { anchors: new Map(), covered: new Set() };
    const parts = [];
    for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
            if (layout.covered.has(`${row},${col}`)) continue;
            const merge = layout.anchors.get(`${row},${col}`);
            const lastCol = Math.min(cols, col + (merge?.colSpan || 1));
            const lastRow = Math.min(rows, row + (merge?.rowSpan || 1));
            const cell = table.cells?.[row]?.[col] || {};
            const x = b.x + xs[col];
            const y = b.y + ys[row];
            const cellWidth = xs[lastCol] - xs[col];
            const cellHeight = ys[lastRow] - ys[row];
            parts.push(`<rect ${attrsToString({
                x,
                y,
                width: cellWidth,
                height: cellHeight,
                fill: cell.styles?.backgroundColor || (row === 0 && table.headerRow ? table.headerFill || "#f8fafc" : table.bodyFill || "#ffffff"),
                stroke: table.borderColor || "#cbd5e1",
                "stroke-width": table.borderWidth ?? 1,
            })}/>`);
            if (cell.text || cell.content) {
                parts.push(`<text ${attrsToString({
                    x: x + 8,
                    y: y + Math.min(cellHeight - 8, 20),
                    fill: cell.styles?.color || table.textColor || "#111827",
                    "font-size": table.fontSize || 14,
                    "font-family": table.fontFamily || "Inter, Arial, sans-serif",
                })}>${escapeXml(cell.text || cell.content)}</text>`);
            }
        }
    }
    return `<g data-node-id="${escapeAttr(node.id)}" opacity="${node.opacity ?? 1}">${parts.join("")}</g>`;
}

function renderGraph(node = {}) {
    const b = node.bounds || {};
    let svg = "";
    if (node.graphDocument?.nodes?.length) {
        svg = SvgGraphRenderer.render(node.graphDocument, { selectedIds: [], showConnectHandles: false, showResizeHandles: false });
    } else {
        svg = node.svgContent || "";
    }
    svg = sanitizeSvgFragment(svg)
        .replace(/<\?xml[^>]*>/gi, "")
        .replace(/<!doctype[^>]*>/gi, "");
    if (!svg) return renderPlaceholder(node, "Diagram");
    return `<g data-node-id="${escapeAttr(node.id)}" transform="translate(${b.x} ${b.y}) ${transformAttr({ ...node, bounds: { x: 0, y: 0, width: b.width, height: b.height } }).trim()}">
        <svg x="0" y="0" width="${b.width}" height="${b.height}" viewBox="0 0 ${b.width} ${b.height}" preserveAspectRatio="xMidYMid meet">${svg}</svg>
    </g>`;
}

function renderAnnotationLayer(node = {}) {
    const annotations = node.annotations || [];
    const paths = annotations.map(annotation => {
        const kind = annotation.kind || annotation.type;
        const style = annotation.style || annotation;
        const points = annotation.points || annotation.geometry?.points || [];
        if (points.length) {
            const d = points.map((point, index) => `${index ? "L" : "M"} ${Number(point.x) || 0} ${Number(point.y) || 0}`).join(" ");
            return `<path ${attrsToString({
                d,
                fill: "none",
                stroke: style.strokeColor || style.color || "#1f2937",
                "stroke-width": style.strokeWidth || 3,
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                opacity: annotation.opacity ?? style.opacity ?? 1,
            })}/>`;
        }
        if (kind === "label" && annotation.text) {
            return `<text ${attrsToString({
                x: annotation.x || annotation.geometry?.x || 0,
                y: annotation.y || annotation.geometry?.y || 0,
                fill: style.strokeColor || "#1f2937",
                "font-size": style.fontSize || 18,
            })}>${escapeXml(annotation.text)}</text>`;
        }
        return "";
    });
    return `<g data-node-id="${escapeAttr(node.id)}" data-layer="annotations">${paths.join("")}</g>`;
}

function renderSketch(node = {}) {
    const b = node.bounds || {};
    const strokes = node.strokes || [];
    const paths = strokes.map(stroke => {
        const points = stroke.points || [];
        if (points.length < 2) return "";
        const d = points.map((point, index) => `${index ? "L" : "M"} ${Number(point.x) || 0} ${Number(point.y) || 0}`).join(" ");
        return `<path ${attrsToString({
            d,
            fill: "none",
            stroke: stroke.color || "#000000",
            "stroke-width": stroke.width || 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            opacity: 0.8,
        })}/>`;
    }).join("");

    return `<g data-node-id="${escapeAttr(node.id)}" opacity="${node.opacity ?? 1}" transform="translate(${b.x} ${b.y})${transformAttr({ ...node, bounds: { x: 0, y: 0, width: b.width, height: b.height } })}">
        <rect x="0" y="0" width="${b.width}" height="${b.height}" fill="#ffffff" opacity="1"/>
        ${paths}
    </g>`;
}

function renderPlaceholder(node = {}, label = "Unsupported") {
    const b = node.bounds || {};
    return `<g data-node-id="${escapeAttr(node.id)}" opacity="0.86">
        <rect ${attrsToString({ x: b.x, y: b.y, width: b.width, height: b.height, fill: "#f8fafc", stroke: "#94a3b8", "stroke-dasharray": "6 6", "stroke-width": 1 })}/>
        <text ${attrsToString({ x: b.x + b.width / 2, y: b.y + b.height / 2, fill: "#475569", "font-size": 14, "text-anchor": "middle", "dominant-baseline": "middle" })}>${escapeXml(label)}</text>
    </g>`;
}

export class SvgRenderer {
    static renderNode(node = {}) {
        switch (node.type) {
            case "shape":
                return renderShape(node);
            case "text":
                return renderText(node);
            case "image":
                return renderImage(node);
            case "table":
                return renderTable(node);
            case "graph":
                return renderGraph(node);
            case "annotationLayer":
                return renderAnnotationLayer(node);
            case "sketch":
                return renderSketch(node);
            default:
                return renderPlaceholder(node, node.type || "Unsupported");
        }
    }

    static renderSlide(slide = {}, scene = {}) {
        const page = scene.deck?.page || { width: 1024, height: 768 };
        const background = slide.background || { kind: "solid", color: "#ffffff" };
        const bg = background.kind === "css"
            ? renderCssBackground(background.css, page, String(slide.id || "slide").replace(/[^a-zA-Z0-9_-]/g, ""))
            : background.kind === "solid"
              ? renderCssBackground(background.color || "#ffffff", page, String(slide.id || "slide").replace(/[^a-zA-Z0-9_-]/g, ""))
              : `<rect x="0" y="0" width="${page.width}" height="${page.height}" fill="#ffffff"/>${renderPictureBackground(background, page)}`;
        const nodes = (slide.layers || [])
            .flatMap(layer => layer.nodes || [])
            .map(node => this.renderNode(node))
            .join("");
        return `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}" height="${page.height}" viewBox="0 0 ${page.width} ${page.height}" role="img" data-slide-id="${escapeAttr(slide.id)}">
            <title>${escapeXml(slide.title || "Slide")}</title>
            ${bg}
            ${nodes}
        </svg>`;
    }

    static renderScene(scene = {}) {
        const page = scene.deck?.page || { width: 1024, height: 768 };
        const slides = (scene.slides || []).map(slide => {
            const svg = this.renderSlide(slide, scene);
            return `<g data-slide-id="${escapeAttr(slide.id)}" transform="translate(0 ${(slide.index || 0) * page.height})">${svg}</g>`;
        });
        return `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}" height="${page.height * Math.max(1, scene.slides?.length || 1)}" viewBox="0 0 ${page.width} ${page.height * Math.max(1, scene.slides?.length || 1)}" role="img" data-slideforge-render-scene="${escapeAttr(scene.schemaVersion || 1)}">${slides.join("")}</svg>`;
    }
}
