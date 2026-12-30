// Slide presets: the preset picker palette UI.

// A small picture of the preset itself, in the current theme and slide size: its boxes in their colours and its
// text as bars of its size and colour. The cards showed five generic sketches handed out by position in the list.
const _presetPreviewCache = new Map();

function _presetPreviewText(content) {
    if (Array.isArray(content)) return content.map(item => item?.text || "").join(" ");
    return String(content || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function _presetPreviewEscape(value) {
    return String(value ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function presetPreviewSvg(presetId, theme = getPresentationTheme()) {
    const page = typeof getPresentationPageSetupConfig === "function" ? getPresentationPageSetupConfig() : { width: 1024, height: 768 };
    const key = `${presetId}|${theme?.label || ""}|${page.width}x${page.height}`;
    if (_presetPreviewCache.has(key)) return _presetPreviewCache.get(key);
    let slide = null;
    try {
        slide = buildPresetSlideState(presetId, theme, { slideId: "preview" });
    } catch (error) {
        slide = null;
    }
    const W = Number(page.width) || 1024;
    const H = Number(page.height) || 768;
    const palette = typeof _modernPalette === "function" ? _modernPalette(theme) : { canvas: "#F8FAFC" };
    const parts = [];
    const px = value => parseFloat(value) || 0;
    [...(slide?.elements || [])]
        .filter(el => !el.footerRole && !el.presetBackground)
        .sort((a, b) => (Number(a.styles?.zIndex) || 0) - (Number(b.styles?.zIndex) || 0))
        .forEach(el => {
            const x = Number(el.x) || 0;
            const y = Number(el.y) || 0;
            const w = px(el.width);
            const h = px(el.height);
            const st = el.styles || {};
            if (el.shapeType === "arrow-down") {
                parts.push(`<path transform="translate(${x} ${y}) scale(${w/10} ${h/10})" d="M3 0h4v5h3l-5 5-5-5h3z" fill="${_presetPreviewEscape(st.backgroundColor)}"/>`);
                return;
            }
            if (el.type === "shape" || el.type === "image" || el.type === "chart") {
                const fill = el.type === "image" ? (palette.isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.08)") : st.backgroundColor || "transparent";
                const border = String(st.border || "").match(/(#[0-9a-f]{3,8}|rgba?\([^)]*\))/i);
                const radius = Math.min(px(st.borderRadius), Math.min(w, h) / 2);
                parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${_presetPreviewEscape(fill)}"${border ? ` stroke="${_presetPreviewEscape(border[1])}" stroke-width="4"` : ""} opacity="${Number(st.opacity ?? 1)}"/>`);
                return;
            }
            if (el.type === "table" && el.tableData) {
                const t = el.tableData;
                const rows = Math.max(1, Number(t.rows) || 1);
                const rowH = h / rows;
                parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${_presetPreviewEscape(t.bodyFill || "transparent")}" stroke="${_presetPreviewEscape(t.borderColor || "#cbd5e1")}" stroke-width="2"/>`);
                if (t.headerRow !== false) parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${rowH}" fill="${_presetPreviewEscape(t.headerFill || "#e2e8f0")}"/>`);
                for (let r = 1; r < rows; r += 1) parts.push(`<line x1="${x}" y1="${y + r * rowH}" x2="${x + w}" y2="${y + r * rowH}" stroke="${_presetPreviewEscape(t.borderColor || "#cbd5e1")}" stroke-width="2"/>`);
                return;
            }
            if (el.type === "text") {
                const text = _presetPreviewText(el.content);
                if (!text) return;
                const size = Math.max(10, px(st.fontSize) || 18);
                const perLine = Math.max(4, Math.floor(w / (size * 0.55)));
                const bullets = Array.isArray(el.content) ? el.content : null;
                const lines = Math.min(6, bullets ? bullets.length : Math.ceil(text.length / perLine));
                const color = _presetPreviewEscape(st.color || "#334155");
                for (let line = 0; line < lines; line += 1) {
                    const chars = bullets ? String(bullets[line].text || "").length : line === lines - 1 ? text.length - perLine * (lines - 1) : perLine;
                    const barW = Math.min(w, Math.max(size, chars * size * 0.5));
                    const align = st.textAlign === "center" ? (w - barW) / 2 : st.textAlign === "right" ? w - barW : 0;
                    parts.push(`<rect x="${x + align}" y="${y + line * size * 1.3 + size * 0.2}" width="${barW}" height="${size * 0.62}" rx="${size * 0.2}" fill="${color}" opacity="0.85"/>`);
                }
            }
        });
    const svg = `<svg class="preset-preview-svg" viewBox="0 0 ${W} ${H}" style="background:${_presetPreviewEscape(palette.canvasBackground || palette.canvas)}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${parts.join("")}</svg>`;
    _presetPreviewCache.set(key, svg);
    return svg;
}

function renderPresetSlidePalette() {
    const container = document.getElementById("preset-slides-list");
    if (!container) return;
    const query = String(document.getElementById("preset-search-input")?.value || "").trim().toLowerCase();
    const categoryFilter = String(document.getElementById("preset-category-filter")?.value || "recommended");
    const theme = getPresentationTheme();
    const normalize = value => value.toLowerCase().replace(/[-_+]+/g, " ").trim();
    const terms = normalize(query).split(/\s+/);
    const recent = getPresetRecentList();
    const recommended = recommendSlidePresets().map(item => item.id);
    // Search across the catalogue from the default view. Explicit category
    // filters (including Recent) still narrow the search.
    const filter = query && categoryFilter === "recommended" ? "all" : categoryFilter;
    const order = filter === "recommended" ? recommended : filter === "recent" ? recent : null;
    const groups = new Map();
    let count = 0;
    for (const id of order || Object.keys(SLIDE_PRESETS)) {
        const preset = SLIDE_PRESETS[id];
        if (!preset || preset.hiddenInPalette) continue;
        const meta = preset.metadata || {};
        const category = meta.category || "narrative";
        if (!order && filter !== "all" && category !== filter) continue;
        const searchable = normalize([id, preset.name, preset.previousName, category, PRESET_CATEGORY_LABELS[category],
            meta.narrativeRole, ...(meta.keywords || []), ...(meta.contentTypes || [])].join(" "));
        if (!terms.every(term => searchable.includes(term))) continue;
        const group = order ? filter : category;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push([id, preset]);
        count++;
    }
    const page = getPresentationPageSetupConfig();
    const card = ([id, preset]) => {
        const name = escapeHtml(preset.name);
        return `<div class="sf-preset-choice">
            <button type="button" onclick="insertPresetSlide('${id}')" class="preset-card" title="Insert ${name} as a new slide" aria-label="Insert ${name}" data-category="${preset.metadata.category}">
                <span class="preset-preview preset-preview--live" style="--preset-ratio:${page.width}/${page.height}" aria-hidden="true">${presetPreviewSvg(id, theme)}</span>
                <span class="preset-card-name">${name}</span>
            </button>
            <button type="button" class="sf-preset-zoom" data-preview-id="${id}" title="Preview ${name}" aria-label="Preview ${name}">
                <i class="fa-solid fa-expand" aria-hidden="true"></i>
            </button>
        </div>`;
    };
    const labels = { ...PRESET_CATEGORY_LABELS, recommended: "Recommended for this slide", recent: "Recently used" };
    const status = document.getElementById("preset-result-count");
    if (status) status.textContent = count + (count === 1 ? " layout" : " layouts") +
        (query && categoryFilter === "recommended" ? " · All categories" : "");
    container.scrollTop = 0;
    container.innerHTML = count ? [...groups].map(([category, items]) => `
        <section class="preset-group" data-preset-group="${category}">
            <div class="preset-group-header"><span>${escapeHtml(labels[category] || category)}</span><small>${items.length}</small></div>
            <div class="preset-palette">${items.map(card).join("")}</div>
        </section>`).join("") : `
        <div class="preset-empty-state">
            ${filter === "recent" && !recent.length ? "Layouts you use will appear here." : "No matching layouts."}
            <button type="button" data-show-all>Show all layouts</button>
        </div>`;
    container.onclick = event => {
        if (event.target.closest("[data-show-all]")) {
            document.getElementById("preset-category-filter").value = "all";
            document.getElementById("preset-search-input").value = "";
            renderPresetSlidePalette();
            document.getElementById("preset-search-input").focus();
        }
        const preview = event.target.closest("[data-preview-id]");
        if (preview) openDesignPreview("layout", preview.dataset.previewId,
            [...container.querySelectorAll("[data-preview-id]")].map(button => button.dataset.previewId));
    };
}

window.renderPresetSlidePalette = renderPresetSlidePalette;

// Render built-in samples at slide coordinates. Keeping this outside the
// editor renderer avoids selection handles, media loading and undo entries.
function renderDesignSample(canvas, layoutId, theme) {
    const { width, height } = getPresentationPageSetupConfig();
    const sample = buildPresetSlideState(layoutId, theme, { slideId: "design-preview" });
    Object.assign(canvas.style, { width: width + "px", height: height + "px",
        background: theme.cssVars["--slide-bg"], color: theme.defaultTextColor, fontFamily: theme.bodyFont });
    canvas.replaceChildren();
    for (const el of sample.elements) {
        if (el.presetBackground || el.footerRole) continue;
        const node = document.createElement("div");
        Object.assign(node.style, el.styles, { position: "absolute", left: el.x + "px", top: el.y + "px",
            width: el.width, height: el.height });
        if (el.shapeType === "arrow-down") node.style.clipPath = "polygon(30% 0,70% 0,70% 50%,100% 50%,50% 100%,0 50%,30% 50%)";
        if (el.type === "text") {
            if (Array.isArray(el.content)) {
                for (const item of el.content) {
                    const line = document.createElement("div");
                    line.style.paddingLeft = (Number(item.level) || 0) + "em";
                    line.textContent = "•  " + item.text;
                    node.append(line);
                }
            } else node.textContent = _presetPreviewText(el.content);
        }
        if (el.type === "table" && el.tableData) {
            const table = document.createElement("table");
            table.style.cssText = "width:100%;height:100%;table-layout:fixed;border-collapse:collapse";
            const t = el.tableData;
            t.cells.forEach((row, i) => {
                const tr = table.insertRow();
                const header = i === 0 && t.headerRow;
                tr.style.color = header ? t.headerTextColor : t.textColor;
                tr.style.background = header ? t.headerFill : t.zebra && i % 2 === 0 ? t.altFill : t.bodyFill;
                tr.style.fontWeight = header ? "700" : "400";
                for (const cell of row) {
                    const td = tr.insertCell();
                    td.textContent = cell.text;
                    td.style.padding = t.cellPadding + "px";
                    td.style.border = "1px solid " + t.borderColor;
                }
            });
            node.append(table);
        }
        canvas.append(node);
    }
}

function openDesignPreview(mode, layoutId, choices) {
    const themes = mode === "theme";
    const themeId = state.presentationTheme || "blank";
    const layouts = Object.keys(SLIDE_PRESETS).filter(id => !SLIDE_PRESETS[id].hiddenInPalette);
    const ids = choices?.length ? choices : themes ? Object.keys(PRESENTATION_THEMES) : layouts;
    const dialog = document.createElement("dialog");
    dialog.className = "sf-design-preview";
    dialog.setAttribute("aria-labelledby", "sf-design-title");
    dialog.innerHTML = `
        <header><strong id="sf-design-title">${themes ? "Preview themes" : "Preview layouts"}</strong>
            <button type="button" data-close aria-label="Close preview"><i class="fa-solid fa-xmark"></i></button></header>
        <div class="sf-design-tools">
            <button data-step="-1" aria-label="Previous ${mode}"><i class="fa-solid fa-chevron-left"></i></button>
            <select aria-label="${themes ? "Theme" : "Layout"} to preview"></select>
            <button data-step="1" aria-label="Next ${mode}"><i class="fa-solid fa-chevron-right"></i></button>
            ${themes ? '<label>Sample <select aria-label="Sample layout"></select></label>' : ""}
        </div>
        <div class="sf-design-stage"><div class="sf-design-canvas"></div></div>
        <div class="sf-design-info" aria-live="polite"></div>
        <footer><button data-close>Cancel</button>
            ${themes ? "" : '<button data-apply>Apply to slide</button>'}
            <button class="sf-design-confirm">${themes ? "Apply theme to deck" : "Insert new slide"}</button>
        </footer>`;
    const [picker, sample] = dialog.querySelectorAll("select");
    ids.forEach(id => picker.add(new Option(themes ? PRESENTATION_THEMES[id].label : SLIDE_PRESETS[id].name, id)));
    const initial = themes ? themeId : layoutId;
    picker.value = ids.includes(initial) ? initial : ids[0];
    if (sample) {
        layouts.forEach(id => sample.add(new Option(SLIDE_PRESETS[id].name, id)));
        sample.value = layouts.includes(layoutId) && layoutId !== "blank-titled" ? layoutId : "title-page";
    }
    const stage = dialog.querySelector(".sf-design-stage");
    const canvas = stage.firstElementChild;
    const { width, height } = getPresentationPageSetupConfig();
    stage.style.aspectRatio = width + " / " + height;
    const fit = () => {
        const scale = Math.min(stage.clientWidth / width, stage.clientHeight / height);
        canvas.style.transform = `translate(-50%,-50%) scale(${scale})`;
    };
    const refresh = () => {
        const theme = getPresentationTheme(themes ? picker.value : themeId);
        const id = themes ? sample.value : picker.value;
        renderDesignSample(canvas, id, theme);
        const fonts = [...new Set([theme.headingFont, theme.bodyFont].map(font => font.split(",")[0].replace(/["']/g, "")))];
        dialog.querySelector(".sf-design-info").textContent = [
            (picker.selectedIndex + 1) + " of " + ids.length, theme.label, fonts.join(" / "), getPresentationPageSetupConfig().label,
        ].join(" · ");
        fit();
    };
    const step = n => {
        picker.selectedIndex = (picker.selectedIndex + n + ids.length) % ids.length;
        refresh();
    };
    for (const button of dialog.querySelectorAll("[data-step]")) {
        button.disabled = ids.length < 2;
        button.onclick = () => step(Number(button.dataset.step));
    }
    for (const button of dialog.querySelectorAll("[data-close]")) button.onclick = () => dialog.close();
    dialog.onchange = refresh;
    dialog.onkeydown = event => {
        event.stopPropagation();
        if (event.target.tagName === "SELECT" || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            step(event.key === "ArrowLeft" ? -1 : 1);
        }
    };
    dialog.querySelector(".sf-design-confirm").onclick = () => {
        dialog.close();
        if (themes) changePresentationTheme(picker.value);
        else insertPresetSlide(picker.value);
    };
    if (!themes) dialog.querySelector("[data-apply]").onclick = () => {
        dialog.close();
        applyPresetLayoutToCurrentSlide(picker.value);
    };
    const observer = new ResizeObserver(fit);
    dialog.onclose = () => { observer.disconnect(); dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
    refresh();
    observer.observe(stage);
}
