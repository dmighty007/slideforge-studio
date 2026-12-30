// Properties panel section for molecule (NGL) elements.

function buildMoleculePanel(panel, data) {
  const moleculeGrp = createGroup("Molecule Viewer");
  const moleculeName = escapeHtml(String(data.moleculeName || "Molecule"));
  const playback = normalizeMoleculePlayback(data.moleculePlayback);
  const controls = playback.hideControls ? "never" : playback.autoHide ? "idle" : "always";
  const partners = state.slides[currentSlideIndex].elements.filter(el => el.type === "molecule" &&
    el.id !== data.id && !el.locked && (el.moleculeIsTrajectory || el.moleculeTrajectory?.url));
  const trajectoryName = escapeHtml(String(data.moleculeTrajectory?.name || "Trajectory"));
  const moleculeBackground =
    typeof normalizeMoleculeBackgroundColor === "function"
      ? normalizeMoleculeBackgroundColor(
          data.styles?.backgroundColor || "#020617",
        )
      : data.styles?.backgroundColor || "#020617";
  const moleculeBackgroundInput = _normalizeColorForInput(
    moleculeBackground,
    "#020617",
  );
  const backgroundMode = data.moleculeBackgroundMode || (moleculeBackground === "transparent" ? "transparent" : "custom");
  const ribbons = data.moleculeDefaultStyle === "cartoon" && data.moleculeDefaultColor === "secondary";
  const moleculeLayers = (
    Array.isArray(data.moleculeRepresentationLayers)
      ? data.moleculeRepresentationLayers
      : []
  )
    .map((layer) =>
      typeof normalizeMoleculeRepresentationLayer === "function"
        ? normalizeMoleculeRepresentationLayer(layer)
        : layer,
    )
    .slice(0, 12);
  moleculeGrp.innerHTML += `
                <div class="mol-files">
                    <input type="text" id="prop-molecule-name" class="w-full text-xs" value="${moleculeName}" placeholder="Molecule name" aria-label="Molecule name">
                    <div class="mol-info" id="prop-molecule-info" data-element-id="${escapeHtml(data.id)}" role="status"></div>
                    <button type="button" id="prop-molecule-secondary" aria-pressed="${ribbons}" title="Show protein cartoon ribbons. Arrows point from N to C.">
                        Secondary structure
                        <span class="mol-ribbon-key">
                            <span><svg aria-hidden="true" viewBox="0 0 24 12"><path d="M2 9 Q5 0 12 6 T22 3" data-color="loopColor" stroke="${playback.loopColor}" stroke-width="3" fill="none" stroke-linecap="round"/></svg>Loop</span>
                            <span><svg aria-hidden="true" viewBox="0 0 24 12"><path d="M1 8 L5 1 H11 L7 8 Z M13 11 L17 4 H23 L19 11 Z" fill="#a12b40"/><path d="M5 1 H11 L19 11 H13 Z" data-color="helixColor" fill="${playback.helixColor}"/></svg>Helix</span>
                            <span><svg aria-hidden="true" viewBox="0 0 24 12"><path d="M1 3 H14 V0 L24 6 L14 12 V9 H1 Z" data-color="sheetColor" fill="${playback.sheetColor}"/></svg>β-sheet</span>
                        </span>
                    </button>
                    <button type="button" onclick="document.getElementById('molecule-file-upload').click()" title="Select a structure, optionally together with a trajectory">
                        <i class="fa-solid fa-rotate" aria-hidden="true"></i> Replace structure
                    </button>
                    ${data.moleculeTrajectory?.url ? `
                    <div class="mol-attachment">
                        <i class="fa-solid fa-film" aria-hidden="true"></i>
                        <span title="${trajectoryName}">${trajectoryName}</span>
                        <button id="prop-molecule-replace-trajectory" title="Replace trajectory" aria-label="Replace trajectory"><i class="fa-solid fa-rotate"></i></button>
                        <button id="prop-molecule-remove-trajectory" title="Remove trajectory" aria-label="Remove the trajectory"><i class="fa-solid fa-xmark"></i></button>
                    </div>` : `
                    <div id="prop-molecule-attach">
                        <button id="prop-molecule-add-trajectory" type="button"><i class="fa-solid fa-film" aria-hidden="true"></i> Add trajectory</button>
                        <p class="mol-info">XTC, TRR, DCD or NetCDF with the same atoms in the same order.</p>
                    </div>`}
                    <button type="button" id="prop-molecule-import-range">Import with range and stride…</button>
                </div>
                <div class="mol-playback" id="prop-molecule-playback" hidden>
                    <strong>Presentation playback</strong>
                    ${partners.length && !data.locked ? `<div class="mol-playback-grid">
                        <label>Compare with<select id="prop-molecule-partner">
                          ${partners.map((el,i) => `<option value="${escapeHtml(el.id)}">${i+1} · ${escapeHtml(el.moleculeName || "Molecule")}</option>`).join("")}
                        </select></label>
                        <button id="prop-molecule-compare" title="Arrange both viewers across the slide and sync playback">Side by side</button>
                    </div>` : ""}
                    <label><input id="prop-molecule-autoplay" type="checkbox" ${playback.autoplay ? "checked" : ""}> Play on slide entry</label>
                    <div class="mol-playback-grid">
                        <label>Mode
                            <select id="prop-molecule-mode">
                                ${[["loop", "Loop"], ["once", "Once"], ["ping-pong", "Ping-pong"]].map(([value, label]) => `<option value="${value}" ${playback.mode === value ? "selected" : ""}>${label}</option>`).join("")}
                            </select>
                        </label>
                        <label>Speed (FPS)<input id="prop-molecule-fps" type="number" min="1" max="60" step="1" value="${playback.fps}"></label>
                        <label>Starting frame<input id="prop-molecule-start-frame" type="number" min="1" step="1" value="${playback.startFrame}"></label>
                        <button type="button" id="prop-molecule-use-frame" title="Pause and save the displayed frame as the starting frame">Use current</button>
                        <label>Range start<input id="prop-molecule-first" type="number" min="1" step="1" value="${playback.first}"></label>
                        <label>Range end<input id="prop-molecule-last" type="number" min="1" step="1" placeholder="Last" value="${playback.last || ""}"></label>
                    </div>
                    ${[["reverse", "Play backwards"], ["smooth", "Interpolate motion between frames"], ["correctPbc", "Repair bonds across periodic cells"], ["align", "Align to the loaded structure"], ["sync", "Sync with viewers on this slide"], ["syncTime", "Sync by time when available"], ["showTime", "Show simulation time"]].map(([key, text]) =>
                      `<label><input id="prop-molecule-${key}" type="checkbox" ${playback[key] ? "checked" : ""}> ${text}</label>`).join("")}
                    <label for="prop-molecule-fitSelection">Alignment atoms</label>
                    <input class="w-full text-xs" id="prop-molecule-fitSelection" list="mol-fit-options" maxlength="250" value="${escapeHtml(playback.fitSelection)}" placeholder="e.g. chain A and resid 1-50">
                    <datalist id="mol-fit-options"><option value="not hydrogen">Heavy atoms, no solvent</option><option value="backbone">Backbone</option><option value="protein and .CA">Cα</option></datalist>
                    <p class="mol-info">Drag across the timeline to set the range. Click All to reset it.</p>
                    <p class="mol-info">After clicking the molecule, use Space to play, comma and period to step, and R to reverse.</p>
                </div>
                <div class="mol-playback-grid mb-2">
                  ${[["quality","Lighting",[["auto","Standard"],["publication","Publication"],["studio","Contact shading"]]],
                     ["isolate","Show",[["","All layers"],["protein","Protein"],["ligand","Ligand"],["site","Binding site · 5 Å"],["water","Solvent"]]],
                     ["controls","Controls in talks",[["idle","Hide when idle"],["always","Always show"],["never","Never show"]]]].map(([id,label,values]) =>
                    `<label class="text-[11px]">${label}<select class="w-full text-xs" id="prop-molecule-${id}">${values.map(([key,title]) =>
                       `<option value="${key}" ${(id === "controls" ? controls : playback[id]) === key ? "selected" : ""}>${title}</option>`).join("")}</select></label>`).join("")}
                </div>
                <details class="mol-options">
                    <summary>Ribbons and surface</summary>
                    <p class="mol-info">Choose Secondary structure to see ribbon shapes and colours.</p>
                    <div class="mol-playback-grid">
                        <label>Helices<select id="prop-molecule-helixStyle">
                          ${[["ribbon","Ribbon"],["rounded","Rounded"],["cylinder","Cylinder"]].map(([id,title]) =>
                            `<option value="${id}" ${playback.helixStyle === id ? "selected" : ""}>${title}</option>`).join("")}
                        </select></label>
                        ${[["helixColor","Helix"],["sheetColor","β-sheet"],["loopColor","Loop"]].map(([id,title]) =>
                          `<label>${title}<input id="prop-molecule-${id}" type="color" value="${playback[id]}"></label>`).join("")}
                    </div>
                    <label><input id="prop-molecule-outline" type="checkbox" ${playback.outline ? "checked" : ""}> Outline ribbons</label>
                    <label>Protein surface opacity (%)
                        <input id="prop-molecule-surfaceOpacity" class="w-16" type="number" min="0" max="100" step="1" value="${playback.surfaceOpacity}">
                    </label>
                    <p class="mol-info">Use 0 to hide the surface over a cartoon.</p>
                    <div class="mol-playback-grid">
                        <button type="button" id="prop-molecule-orient" title="Fit and rotate along the principal axes">Auto orient</button>
                        <button type="button" id="prop-molecule-publication" title="White background, orthographic camera and publication lighting">Publication</button>
                    </div>
                </details>
                <details class="mol-options">
                    <summary>Export molecule</summary>
                    <div class="flex gap-2">
                      ${["png","mp4","gif"].map(key => `<button class="rounded border px-2 py-1 text-xs" data-mol-export="${key}">${key === "png" ? "PNG · 4×" : key.toUpperCase()}</button>`).join("")}
                    </div>
                    <p class="mol-info">PNG has a transparent background. Movies use the selected frames and speed, up to 600 frames.</p>
                    <label><input id="prop-molecule-moviePptx" type="checkbox" ${playback.moviePptx ? "checked" : ""}> Embed MP4 in PowerPoint</label>
                    <label ${data.moleculeTrajectory?.url ? "" : "hidden"}><input id="prop-molecule-compactExport" type="checkbox" ${playback.compactExport ? "checked" : ""}> Web ZIP with selected binary frames only</label>
                </details>
                <details class="mol-options">
                    <summary>Saved views and presenting</summary>
                    <p class="mol-info">Choose Inspect on the molecule, enter a name and save the current frame and camera together.</p>
                    <label><input id="prop-molecule-advance" type="checkbox" ${playback.advance ? "checked" : ""}> Click molecule to advance views</label>
                </details>
                <button id="prop-molecule-toggle" class="w-full py-2 rounded border border-slate-300 bg-white text-xs text-slate-700 font-semibold mb-2">
                    ${data.moleculeInteractive ? '<i class="fa-solid fa-cube mr-1"></i> Drag rotates the molecule' : '<i class="fa-solid fa-up-down-left-right mr-1"></i> Drag moves the box'}
                </button>
                <div class="flex flex-col gap-2 mb-2">
                    <label class="text-[11px] text-slate-500" for="prop-molecule-bg-mode">Background</label>
                    <select id="prop-molecule-bg-mode" class="w-full text-xs">
                        ${[["theme", "Match slide"], ["transparent", "Transparent"], ["custom", "Custom colour"]].map(([value, label]) => `<option value="${value}" ${backgroundMode === value ? "selected" : ""}>${label}</option>`).join("")}
                    </select>
                    <input id="prop-molecule-bg" aria-label="Molecule background colour" type="color" class="w-full h-8 rounded bg-transparent" value="${moleculeBackgroundInput}" ${backgroundMode === "custom" ? "" : "disabled"}>
                </div>
                <div class="grid grid-cols-2 gap-2 mb-2">
                    <label class="flex flex-col gap-1 text-[11px] text-slate-500">
                        Style
                        <select id="prop-molecule-style" class="w-full text-xs">
                            <option value="cartoon" ${data.moleculeDefaultStyle === "cartoon" ? "selected" : ""}>Cartoon</option>
                            <option value="stick" ${data.moleculeDefaultStyle === "stick" ? "selected" : ""}>Stick</option>
                            <option value="sphere" ${data.moleculeDefaultStyle === "sphere" ? "selected" : ""}>Sphere</option>
                            <option value="line" ${data.moleculeDefaultStyle === "line" ? "selected" : ""}>Line</option>
                            <option value="surface" ${data.moleculeDefaultStyle === "surface" ? "selected" : ""}>Surface</option>
                        </select>
                    </label>
                    <label class="flex flex-col gap-1 text-[11px] text-slate-500">
                        Color
                        <select id="prop-molecule-color" class="w-full text-xs">
                            <option value="accessible" ${data.moleculeDefaultColor === "accessible" ? "selected" : ""}>Chain · colorblind safe</option>
                            <option value="spectrum" ${data.moleculeDefaultColor === "spectrum" ? "selected" : ""}>Spectrum</option>
                            <option value="default" ${data.moleculeDefaultColor === "default" ? "selected" : ""}>Element</option>
                            <option value="chain" ${data.moleculeDefaultColor === "chain" ? "selected" : ""}>Chain</option>
                            <option value="amino" ${data.moleculeDefaultColor === "amino" ? "selected" : ""}>Residue</option>
                            <option value="secondary" ${data.moleculeDefaultColor === "secondary" ? "selected" : ""}>Structure</option>
                            <option value="ssJmol" ${data.moleculeDefaultColor === "ssJmol" ? "selected" : ""}>SS Jmol</option>
                        </select>
                    </label>
                </div>
                <div class="grid grid-cols-2 gap-2 mb-2">
                    <label class="flex items-center gap-2 h-8 px-2 rounded border border-slate-300 bg-white text-[11px] text-slate-700" title="Atoms further away fade into the background">
                        <input id="prop-molecule-depth-cue" type="checkbox" ${data.moleculeDepthCue !== false ? "checked" : ""}>
                        Depth cue
                    </label>
                    <button id="prop-molecule-reset-view" class="py-2 rounded border border-slate-300 bg-white text-xs text-slate-700 font-semibold" title="Fit the whole molecule in the box, as when it was loaded (double-click on the molecule does the same)">
                        <i class="fa-solid fa-arrows-to-dot mr-1"></i> Reset view
                    </button>
                </div>
                <div class="grid grid-cols-2 gap-2">
                    <button id="prop-molecule-rotate" class="py-2 rounded border text-xs font-semibold ${data.moleculeAutoRotate ? "bg-primary border-primary text-white" : "border-slate-300 bg-white text-slate-700"}">${data.moleculeAutoRotate ? "Auto-rotate: on" : "Auto-rotate: off"}</button>
                    <button id="prop-molecule-projection" class="py-2 rounded border border-slate-300 bg-white text-xs text-slate-700 font-semibold">
                        ${data.moleculeProjection === "orthographic" ? "View: orthographic" : "View: perspective"}
                    </button>
                </div>
                <div class="mt-3 pt-3 border-t border-slate-200 space-y-2">
                    <div class="text-[11px] text-slate-500 font-semibold uppercase tracking-wide">Representation Layer</div>
                    <input type="hidden" id="prop-molecule-layer-edit-id" value="">
                    <input type="text" id="prop-molecule-layer-selection" aria-label="Atom selection" aria-describedby="prop-molecule-selection-count" list="mol-selections" class="w-full text-xs" value="all" placeholder="chain A and resi 42">
                    <datalist id="mol-selections">
                        ${["all", "protein", "helix", "sheet", "loop", "ligand", "backbone", "sidechain", "water", "ion", "nucleic", "chain A", "resi 42"].map(value => `<option value="${value}"></option>`).join("")}
                    </datalist>
                    <div class="mol-info" id="prop-molecule-selection-count" role="status"></div>
                    <button id="prop-molecule-focus" type="button" class="w-full text-xs py-2 rounded border">Fit selection</button>
                    <div class="grid grid-cols-2 gap-2">
                        <select id="prop-molecule-layer-style" aria-label="Layer style" class="w-full text-xs">
                            <option value="cartoon">Cartoon</option>
                            <option value="stick">Stick</option>
                            <option value="sphere">Sphere</option>
                            <option value="line">Line</option>
                            <option value="surface">Surface</option>
                            <option value="hidden">Hidden</option>
                        </select>
                        <select id="prop-molecule-layer-color" aria-label="Layer colour" class="w-full text-xs">
                            <option value="accessible">Chain · colorblind safe</option>
                            <option value="spectrum">Spectrum</option>
                            <option value="default">Element</option>
                            <option value="chain">Chain</option>
                            <option value="amino">Residue</option>
                            <option value="secondary">Structure</option>
                            <option value="ssJmol">SS Jmol</option>
                            <option value="custom">Custom</option>
                        </select>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <label class="flex flex-col gap-1 text-[11px] text-slate-500">
                            Size
                            <input type="number" id="prop-molecule-layer-radius" class="w-full text-xs" min="0.01" max="5" step="0.05" value="1">
                        </label>
                        <label class="flex flex-col gap-1 text-[11px] text-slate-500">
                            Opacity
                            <input type="number" id="prop-molecule-layer-opacity" class="w-full text-xs" min="0.02" max="1" step="0.01" value="0.68">
                        </label>
                    </div>
                    <input type="color" id="prop-molecule-layer-custom" aria-label="Custom layer colour" class="w-full h-8 rounded bg-transparent" value="#6366f1">
                    <div class="grid grid-cols-[1fr_auto] gap-2">
                        <button id="prop-molecule-add-layer" class="py-2 rounded bg-accent/20 border border-accent/40 text-xs text-accent font-semibold">
                            Add Layer
                        </button>
                        <button id="prop-molecule-cancel-layer-edit" class="hidden px-3 py-2 rounded border border-slate-300 bg-white text-xs text-slate-700 font-semibold">
                            Cancel
                        </button>
                    </div>
                </div>
                <div class="mt-3 space-y-1">
                    <div class="flex items-center justify-between">
                        <span class="text-[11px] text-slate-500 font-semibold uppercase tracking-wide">Saved Layers</span>
                        <button id="prop-molecule-clear-layers" class="text-[11px] text-slate-500 hover:text-red-400" ${moleculeLayers.length ? "" : "disabled"}>Clear</button>
                    </div>
                    <div id="prop-molecule-layer-list" class="space-y-1">
                        ${
                          moleculeLayers.length
                            ? moleculeLayers
                                .map((layer, index) => {
                                  const layerLabel =
                                    typeof escapeHtml === "function"
                                      ? escapeHtml(layer.label || "Layer")
                                      : String(layer.label || "Layer");
                                  const layerTitle = String(
                                    layer.label || "Layer",
                                  ).replace(/"/g, "&quot;");
                                  return `
                            <div class="molecule-layer-row flex items-center gap-2 rounded border border-slate-200 bg-slate-50 px-2 py-1.5">
                                <span class="w-2 h-2 rounded-full shrink-0" style="background:${layer.kind === "hidden" ? "#94a3b8" : layer.colorScheme === "custom" ? layer.customColor : "var(--editor-accent, #6366f1)"}"></span>
                                <span class="min-w-0 flex-1 truncate text-[11px] text-slate-700" title="${layerTitle}">${layerLabel}</span>
                                <button data-mol-layer="${index}" data-action="toggle" class="text-[11px]" aria-pressed="${layer.visible}" title="Toggle layer">${layer.visible ? "On" : "Off"}</button>
                                <button data-mol-layer="${index}" data-action="up" aria-label="Move layer up" ${index ? "" : "disabled"}>↑</button>
                                <button data-mol-layer="${index}" data-action="down" aria-label="Move layer down" ${index + 1 < moleculeLayers.length ? "" : "disabled"}>↓</button>
                                <button class="prop-molecule-edit-layer text-[11px] font-semibold text-slate-600 hover:text-primary" data-layer-id="${escapeHtml(String(layer.id))}">Edit</button>
                                <button class="prop-molecule-remove-layer text-[13px] text-red-500 hover:text-red-600" title="Remove this layer" aria-label="Remove this layer" data-layer-id="${escapeHtml(String(layer.id))}">×</button>
                            </div>
                        `;
                                })
                                .join("")
                            : `<div class="text-[11px] text-slate-500 italic">No layers: the style above is used for everything</div>`
                        }
                    </div>
                </div>
                <p class="text-[11px] text-gray-500 leading-relaxed mt-3">
                    A layer restyles just its selection (a cartoon layer of chain A recolours chain A; Hidden removes it). Layers are kept in exports and presentations.
                </p>
            `;
  panel.appendChild(moleculeGrp);
}

// Counts belong to the actual loaded files, so keep them on the frame rather than in the deck.
function syncMoleculePanelInfo(elementId) {
  const info = document.getElementById("prop-molecule-info");
  if (!info || info.dataset.elementId !== elementId) return;
  const loaded = document.getElementById(elementId)?.querySelector(".molecule-embed-frame")?.moleculeInfo;
  if (!loaded) return;
  const { atoms, residues, frames, note } = loaded;
  const count = (value, label) => `${value.toLocaleString()} ${label}${value === 1 ? "" : "s"}`;
  const counts = [count(atoms, "atom"), count(residues, "residue")];
  if (frames) counts.push(count(frames, "frame"));
  info.textContent = counts.join(" · ") + (note ? `. ${note}` : "");
  const attach = document.getElementById("prop-molecule-attach");
  if (attach) attach.hidden = frames > 1;
  document.getElementById("prop-molecule-import-range").hidden = !!attach && frames > 1;
  document.getElementById("prop-molecule-playback").hidden = frames <= 1;
  const start = document.getElementById("prop-molecule-start-frame");
  for (const field of document.querySelectorAll('[data-mol-export]:not([data-mol-export="png"]), #prop-molecule-moviePptx')) field.disabled = frames <= 1;
  if (frames > 1) {
    start.max = String(frames);
    start.value = String(Math.min(frames, Number(start.value)));
    for (const field of ["first", "last"]) {
      const input = document.getElementById("prop-molecule-" + field);
      input.max = String(frames);
      if (input.value) input.value = String(Math.min(frames, Number(input.value)));
    }
    const align = document.getElementById("prop-molecule-align");
    align.disabled = loaded.canAlign === false;
    if (align.disabled) align.parentElement.title = "Alignment requires at least three non-hydrogen atoms.";
  }
}

function bindMoleculePanel(data, onCommit) {
  syncMoleculePanelInfo(data.id);
  for (const id of ["prop-molecule-add-trajectory", "prop-molecule-replace-trajectory", "prop-molecule-import-range"]) {
    const button = document.getElementById(id);
    if (button) button.onclick = () => {
      const picker = document.getElementById("molecule-trajectory-upload");
      picker.dataset.chooseFrames = String(id === "prop-molecule-import-range");
      picker.click();
    };
  }
  document.getElementById("prop-molecule-use-frame").onclick = () => {
    const frame = document.getElementById(data.id)?.querySelector(".molecule-embed-frame");
    frame?.contentWindow?.postMessage({ type: "pptmaker:molecule:use-frame" }, "*");
  };
  // The molecule on the slide (not its thumbnail copy), changed in place; only a new file reloads the viewer.
  const refreshMoleculeDom = (updates = {}) => {
    const dom = [...document.querySelectorAll(`[id="${data.id}"]`)].find(
      (node) => !node.closest("#slide-previews"),
    );
    if (!dom) return;
    const merged = {
      ...data,
      ...updates,
      styles: { ...(data.styles || {}), ...(updates.styles || {}) },
    };
    const iframe = dom.querySelector(".molecule-embed-frame");
    const needsRebuild = ["content", "moleculeFormat", "moleculeIsTrajectory", "moleculeTrajectory"].some((key) => key in updates);
    if (iframe && needsRebuild) {
      if (iframe._moleculeDataBridgeCleanup) iframe._moleculeDataBridgeCleanup();
      attachMoleculeDataBridge(iframe, merged);
      iframe.srcdoc = buildMoleculeEmbedSrcdoc({ ...merged, moleculeFogColor: moleculeFogColor(state.slides[currentSlideIndex]) });
      return;
    }
    syncMoleculeElementNode(dom, merged, state.slides[currentSlideIndex]);
  };
  document.querySelectorAll("[data-mol-export]").forEach(button => {
    button.onclick = () => exportMoleculeMedia(data, button.dataset.molExport);
  });
  const compare = document.getElementById("prop-molecule-compare");
  if (compare) compare.onclick = () => {
    const slide = state.slides[currentSlideIndex];
    const partner = document.getElementById("prop-molecule-partner").value;
    const pair = [data.id, partner].map(id => slide.elements.find(el => el.id === id));
    if (pair.some(el => el?.type !== "molecule" || el.locked)) return;
    const { width, height } = getSlideDimensions();
    const w = Math.floor((width - 36) / 2);
    const h = Math.min(height - 24, Math.max(...pair.map(el => parseFloat(el.height) || height / 2)));
    const y = Math.max(12, Math.min(height - h - 12, Number(pair[0].y) || 0));
    onCommit(() => {
      pair.forEach((el, i) => {
        updateElementState(el.id, {
          x: 12 + i * (w + 12), y, width: w + "px", height: h + "px",
          moleculePlayback: normalizeMoleculePlayback({ ...el.moleculePlayback, sync: true }),
        });
        syncMoleculeElementNode(document.getElementById(el.id), el, slide);
      });
      buildPropertiesPanel();
      schedulePresentationAutosave?.(150);
    });
  };
  const options = ["fitSelection", "quality", "isolate", "helixStyle", "helixColor", "sheetColor", "loopColor", "surfaceOpacity"];
  const flags = ["outline", "smooth", "correctPbc", "syncTime", "compactExport", "moviePptx", "reverse", "align", "sync", "showTime", "advance"];
  const commitPlayback = event => onCommit(() => {
    const fps = document.getElementById("prop-molecule-fps");
    const start = document.getElementById("prop-molecule-start-frame");
    const first = document.getElementById("prop-molecule-first");
    const last = document.getElementById("prop-molecule-last");
    const max = Number(start.max) || 1000000;
    const low = Math.max(1, Math.min(max, Math.round(Number(first.value))));
    const high = Math.max(low, Math.min(max, Math.round(Number(last.value)) || max));
    const reverse = document.getElementById("prop-molecule-reverse");
    if (event.target === reverse) start.value = reverse.checked ? high : low;
    const playback = normalizeMoleculePlayback({
      autoplay: document.getElementById("prop-molecule-autoplay").checked,
      mode: document.getElementById("prop-molecule-mode").value,
      fps: fps.value || 10,
      startFrame: Math.max(low, Math.min(Number(start.value), high)),
      first: low, last: last.value ? high : 0,
      autoHide: document.getElementById("prop-molecule-controls").value !== "always",
      hideControls: document.getElementById("prop-molecule-controls").value === "never",
      ...Object.fromEntries(options.map(key => [key, document.getElementById("prop-molecule-" + key).value])),
      ...Object.fromEntries(flags.map(key => [key, document.getElementById("prop-molecule-" + key).checked])),
    });
    document.getElementById("prop-molecule-surfaceOpacity").value = playback.surfaceOpacity;
    for (const key of ["helixColor", "sheetColor", "loopColor"]) {
      document.getElementById("prop-molecule-secondary").querySelector("[data-color=" + key + "]")
        .setAttribute(key === "loopColor" ? "stroke" : "fill", playback[key]);
    }
    first.value = String(playback.first);
    last.value = playback.last || "";
    fps.value = String(playback.fps);
    start.value = String(playback.startFrame);
    data.moleculePlayback = playback;
    updateElementState(data.id, { moleculePlayback: playback });
    refreshMoleculeDom({ moleculePlayback: playback });
    schedulePresentationAutosave?.(150);
  });
  for (const id of ["autoplay", "mode", "fps", "start-frame", "first", "last", "controls", ...options, ...flags].map(key => "prop-molecule-" + key)) {
    const field = document.getElementById(id);
    if (field) field.onchange = commitPlayback;
  }
  const normalizedLayers = () =>
    (Array.isArray(data.moleculeRepresentationLayers)
      ? data.moleculeRepresentationLayers
      : []
    )
      .map((layer) =>
        typeof normalizeMoleculeRepresentationLayer === "function"
          ? normalizeMoleculeRepresentationLayer(layer)
          : layer,
      )
      .slice(0, 12);

  const nameInput = document.getElementById("prop-molecule-name");
  if (nameInput) {
    const commitName = () => {
      onCommit(() => {
        const next = nameInput.value.trim() || "Molecule";
        data.moleculeName = next;
        updateElementState(data.id, { moleculeName: next });
        refreshMoleculeDom({ moleculeName: next });
      });
    };
    nameInput.onchange = commitName;
  }

  const bgInput = document.getElementById("prop-molecule-bg");
  const bgMode = document.getElementById("prop-molecule-bg-mode");
  const applyBackground = (mode, color) => {
    onCommit(() => {
      data.moleculeBackgroundMode = mode;
      data.styles = { ...data.styles, ...(color ? { backgroundColor: color } : {}) };
      syncElementSurface(data, state.slides[currentSlideIndex]);
      updateElementState(data.id, { moleculeBackgroundMode: mode, styles: { ...data.styles } });
      refreshMoleculeDom({ moleculeBackgroundMode: mode, styles: { ...data.styles } });
      refreshPreviews?.();
      schedulePresentationAutosave?.(150);
    });
  };
  if (bgInput) bgInput.onchange = event => applyBackground("custom", event.target.value);
  if (bgMode) bgMode.onchange = () => {
    applyBackground(bgMode.value, bgMode.value === "custom" ? bgInput.value : null);
    buildPropertiesPanel();
  };

  const removeTrajectoryBtn = document.getElementById("prop-molecule-remove-trajectory");
  if (removeTrajectoryBtn) removeTrajectoryBtn.onclick = () => removeMoleculeTrajectory(data.id);

  const depthCue = document.getElementById("prop-molecule-depth-cue");
  if (depthCue) {
    depthCue.onchange = () => {
      onCommit(() => {
        data.moleculeDepthCue = depthCue.checked;
        updateElementState(data.id, { moleculeDepthCue: depthCue.checked });
        refreshMoleculeDom({ moleculeDepthCue: depthCue.checked });
      });
    };
  }
  const resetViewBtn = document.getElementById("prop-molecule-reset-view");
  if (resetViewBtn) {
    resetViewBtn.onclick = () => {
      const dom = [...document.querySelectorAll(`[id="${data.id}"]`)].find((node) => !node.closest("#slide-previews"));
      dom?.querySelector(".molecule-embed-frame")?.contentWindow?.postMessage({ type: "pptmaker:molecule:reset-view" }, "*");
    };
  }

  const toggleBtn = document.getElementById("prop-molecule-toggle");
  if (toggleBtn) {
    toggleBtn.onclick = () => {
      onCommit(() => {
        const next = !data.moleculeInteractive;
        data.moleculeInteractive = next;
        updateElementState(data.id, { moleculeInteractive: next });
        refreshMoleculeDom({ moleculeInteractive: next });
        buildPropertiesPanel();
      });
    };
  }

  const styleField = document.getElementById("prop-molecule-style");
  const colorField = document.getElementById("prop-molecule-color");
  const secondary = document.getElementById("prop-molecule-secondary");
  const setAppearance = (style, color) => {
    if (data.moleculeDefaultStyle === style && data.moleculeDefaultColor === color) return;
    onCommit(() => {
      const updates = { moleculeDefaultStyle: style, moleculeDefaultColor: color };
      Object.assign(data, updates);
      styleField.value = style;
      colorField.value = color;
      secondary.setAttribute("aria-pressed", String(style === "cartoon" && color === "secondary"));
      updateElementState(data.id, updates);
      refreshMoleculeDom(updates);
    });
  };
  secondary.onclick = () => setAppearance("cartoon", "secondary");
  styleField.onchange = () => setAppearance(styleField.value, data.moleculeDefaultColor || "spectrum");
  colorField.onchange = () => setAppearance(data.moleculeDefaultStyle || "cartoon", colorField.value);

  const rotateBtn = document.getElementById("prop-molecule-rotate");
  if (rotateBtn) {
    rotateBtn.onclick = () => {
      onCommit(() => {
        const next = !data.moleculeAutoRotate;
        data.moleculeAutoRotate = next;
        updateElementState(data.id, { moleculeAutoRotate: next });
        refreshMoleculeDom({ moleculeAutoRotate: next });
        buildPropertiesPanel();
      });
    };
  }

  document.getElementById("prop-molecule-orient").onclick = () => {
    document.getElementById(data.id)?.querySelector(".molecule-embed-frame")?.contentWindow
      ?.postMessage({ type: "pptmaker:molecule:orient" }, "*");
  };
  document.getElementById("prop-molecule-publication").onclick = () => onCommit(() => {
    const updates = {
      moleculeProjection: "orthographic", moleculeBackgroundMode: "custom",
      styles: { ...data.styles, backgroundColor: "#ffffff" },
      moleculePlayback: normalizeMoleculePlayback({ ...data.moleculePlayback, quality: "publication" }),
    };
    Object.assign(data, updates);
    syncElementSurface(data, state.slides[currentSlideIndex]);
    updateElementState(data.id, updates);
    refreshMoleculeDom(updates);
    buildPropertiesPanel();
    schedulePresentationAutosave?.(150);
  });
  const projectionBtn = document.getElementById(
    "prop-molecule-projection",
  );
  if (projectionBtn) {
    projectionBtn.onclick = () => {
      onCommit(() => {
        const next =
          data.moleculeProjection === "orthographic"
            ? "perspective"
            : "orthographic";
        data.moleculeProjection = next;
        updateElementState(data.id, { moleculeProjection: next });
        refreshMoleculeDom({ moleculeProjection: next });
        buildPropertiesPanel();
      });
    };
  }

  const layerColorField = document.getElementById(
    "prop-molecule-layer-color",
  );
  const layerCustomField = document.getElementById(
    "prop-molecule-layer-custom",
  );
  const layerStyleField = document.getElementById(
    "prop-molecule-layer-style",
  );
  const layerSelectionField = document.getElementById(
    "prop-molecule-layer-selection",
  );
  const layerRadiusField = document.getElementById(
    "prop-molecule-layer-radius",
  );
  const layerOpacityField = document.getElementById(
    "prop-molecule-layer-opacity",
  );
  const layerEditIdField = document.getElementById(
    "prop-molecule-layer-edit-id",
  );
  const cancelLayerEditBtn = document.getElementById(
    "prop-molecule-cancel-layer-edit",
  );
  const layerSizeLabel = layerRadiusField?.closest("label")?.firstChild;
  let selectionTimer;
  const checkSelection = () => {
    clearTimeout(selectionTimer);
    document.getElementById("prop-molecule-selection-count").textContent = "";
    selectionTimer = setTimeout(() => {
      if (!layerSelectionField.isConnected) return;
      const frame = document.getElementById(data.id)?.querySelector(".molecule-embed-frame");
      frame?.contentWindow?.postMessage({ type: "pptmaker:molecule:selection", query: layerSelectionField.value }, "*");
    }, 180);
  };
  layerSelectionField.oninput = checkSelection;
  document.getElementById("prop-molecule-focus").onclick = () => {
    const frame = document.getElementById(data.id)?.querySelector(".molecule-embed-frame");
    frame?.contentWindow?.postMessage({ type: "pptmaker:molecule:focus", query: layerSelectionField.value }, "*");
  };
  layerSelectionField.onfocus = () => {
    if (layerSelectionField.value === "all") layerSelectionField.select();
    checkSelection();
  };
  if (layerColorField && layerCustomField) {
    const syncCustomVisibility = () => {
      layerCustomField.classList.toggle(
        "hidden",
        layerColorField.value !== "custom",
      );
    };
    layerColorField.onchange = syncCustomVisibility;
    syncCustomVisibility();
  }
  const layerDefaults = {
    cartoon: { radius: 1, opacity: 1, sizeLabel: "Thickness (1 = normal)" },
    stick: { radius: 0.18, opacity: 1, sizeLabel: "Stick Width" },
    sphere: { radius: 0.35, opacity: 1, sizeLabel: "Sphere Radius" },
    line: { radius: 2, opacity: 1, sizeLabel: "Line Width" },
    surface: { radius: 0, opacity: 0.68, sizeLabel: "Size" },
    hidden: { radius: 0, opacity: 1, sizeLabel: "Size" },
  };
  const syncLayerParameterControls = ({ resetValues = false } = {}) => {
    const kind = layerStyleField?.value || "cartoon";
    const defaults = layerDefaults[kind] || layerDefaults.cartoon;
    if (layerSizeLabel) layerSizeLabel.textContent = defaults.sizeLabel;
    if (layerRadiusField) {
      layerRadiusField.disabled = kind === "surface" || kind === "hidden";
      layerRadiusField.classList.toggle(
        "opacity-50",
        layerRadiusField.disabled,
      );
      if (resetValues) layerRadiusField.value = String(defaults.radius);
    }
    if (layerOpacityField) {
      layerOpacityField.disabled = kind !== "surface";
      layerOpacityField.classList.toggle(
        "opacity-50",
        layerOpacityField.disabled,
      );
      if (resetValues) layerOpacityField.value = String(defaults.opacity);
    }
  };
  const resetLayerForm = () => {
    if (layerEditIdField) layerEditIdField.value = "";
    if (layerSelectionField) layerSelectionField.value = "all";
    checkSelection();
    if (layerStyleField) layerStyleField.value = "cartoon";
    if (layerColorField) layerColorField.value = "spectrum";
    if (layerCustomField) layerCustomField.value = "#6366f1";
    if (addLayerBtn) addLayerBtn.textContent = "Add Layer";
    if (cancelLayerEditBtn) cancelLayerEditBtn.classList.add("hidden");
    if (layerColorField && layerCustomField)
      layerCustomField.classList.add("hidden");
    syncLayerParameterControls({ resetValues: true });
  };
  const populateLayerForm = (layer) => {
    const normalized =
      typeof normalizeMoleculeRepresentationLayer === "function"
        ? normalizeMoleculeRepresentationLayer(layer)
        : layer;
    if (layerEditIdField) layerEditIdField.value = normalized.id || "";
    if (layerSelectionField)
      layerSelectionField.value = normalized.selectionQuery || "all";
    checkSelection();
    if (layerStyleField)
      layerStyleField.value = normalized.kind || "cartoon";
    if (layerColorField)
      layerColorField.value = normalized.colorScheme || "spectrum";
    if (layerCustomField) {
      layerCustomField.value = normalized.customColor || "#6366f1";
      layerCustomField.classList.toggle(
        "hidden",
        (normalized.colorScheme || "spectrum") !== "custom",
      );
    }
    syncLayerParameterControls({ resetValues: true });
    if (layerRadiusField && normalized.radius != null)
      layerRadiusField.value = String(normalized.radius);
    if (layerOpacityField && normalized.opacity != null)
      layerOpacityField.value = String(normalized.opacity);
    if (addLayerBtn) addLayerBtn.textContent = "Update Layer";
    if (cancelLayerEditBtn) cancelLayerEditBtn.classList.remove("hidden");
  };
  if (layerStyleField) {
    layerStyleField.onchange = () =>
      syncLayerParameterControls({ resetValues: true });
    syncLayerParameterControls({ resetValues: true });
  }
  if (cancelLayerEditBtn) cancelLayerEditBtn.onclick = resetLayerForm;

  document.querySelectorAll("[data-mol-layer]").forEach(button => {
    button.onclick = () => onCommit(() => {
      const layers = normalizedLayers(), i = Number(button.dataset.molLayer);
      if (button.dataset.action === "toggle") layers[i].visible = !layers[i].visible;
      else {
        const j = i + (button.dataset.action === "up" ? -1 : 1);
        [layers[i], layers[j]] = [layers[j], layers[i]];
      }
      data.moleculeRepresentationLayers = layers;
      updateElementState(data.id, { moleculeRepresentationLayers: layers });
      refreshMoleculeDom({ moleculeRepresentationLayers: layers });
      buildPropertiesPanel();
    });
  });
  const addLayerBtn = document.getElementById("prop-molecule-add-layer");
  if (addLayerBtn) {
    addLayerBtn.onclick = () => {
      if (!layerEditIdField.value && normalizedLayers().length >= 12) {
        showNotification("This viewer has 12 layers. Remove a layer before adding another.", "info");
        return;
      }
      onCommit(() => {
        const selectionQuery =
          layerSelectionField?.value?.trim() || "all";
        const kind = layerStyleField?.value || "cartoon";
        const colorScheme = layerColorField?.value || "spectrum";
        const customColor = layerCustomField?.value || "#6366f1";
        const editingId = layerEditIdField?.value || "";
        const radius = Number(layerRadiusField?.value);
        const opacity = Number(layerOpacityField?.value);
        const rawLayer = {
          ...(editingId ? { id: editingId } : {}),
          selectionQuery,
          kind,
          colorScheme,
          customColor,
          ...(Number.isFinite(radius) &&
          !["surface", "hidden"].includes(kind)
            ? { radius }
            : {}),
          ...(Number.isFinite(opacity) && kind === "surface"
            ? { opacity }
            : {}),
        };
        const layer =
          typeof normalizeMoleculeRepresentationLayer === "function"
            ? normalizeMoleculeRepresentationLayer(rawLayer)
            : {
                ...rawLayer,
                id: generateId("mol_layer"),
                label: `${kind} · ${selectionQuery}`,
              };
        const existingLayers = normalizedLayers();
        const nextLayers = editingId
          ? existingLayers.map((item) =>
              String(item.id) === String(editingId) ? { ...layer, visible: item.visible } : item,
            )
          : [...existingLayers, layer].slice(0, 12);
        data.moleculeRepresentationLayers = nextLayers;
        updateElementState(data.id, {
          moleculeRepresentationLayers: nextLayers,
        });
        refreshMoleculeDom({ moleculeRepresentationLayers: nextLayers });
        buildPropertiesPanel();
      });
    };
  }

  document
    .querySelectorAll(".prop-molecule-edit-layer")
    .forEach((btn) => {
      btn.onclick = () => {
        const layerId = btn.dataset.layerId;
        const layer = normalizedLayers().find(
          (item) => String(item.id) === String(layerId),
        );
        if (layer) populateLayerForm(layer);
      };
    });

  document
    .querySelectorAll(".prop-molecule-remove-layer")
    .forEach((btn) => {
      btn.onclick = () => {
        onCommit(() => {
          const layerId = btn.dataset.layerId;
          const nextLayers = normalizedLayers().filter(
            (layer) => String(layer.id) !== String(layerId),
          );
          data.moleculeRepresentationLayers = nextLayers;
          updateElementState(data.id, {
            moleculeRepresentationLayers: nextLayers,
          });
          refreshMoleculeDom({
            moleculeRepresentationLayers: nextLayers,
          });
          buildPropertiesPanel();
        });
      };
    });

  const clearLayersBtn = document.getElementById(
    "prop-molecule-clear-layers",
  );
  if (clearLayersBtn) {
    clearLayersBtn.onclick = () => {
      onCommit(() => {
        data.moleculeRepresentationLayers = [];
        updateElementState(data.id, { moleculeRepresentationLayers: [] });
        refreshMoleculeDom({ moleculeRepresentationLayers: [] });
        buildPropertiesPanel();
      });
    };
  }
}
