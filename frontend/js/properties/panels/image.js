// Properties panel section for image elements.

function buildImagePanel(panel, data) {
  if (data.excalidraw) {
    // A drawing: edit it in Excalidraw; its picture URL and crop controls do not apply.
    const drawingGrp = createGroup("Drawing");
    drawingGrp.innerHTML += `
                <button id="prop-edit-drawing" onclick="editDrawing('${data.id}')" class="w-full py-2 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 hover:bg-slate-800 transition-colors">
                    <i class="fa-solid fa-pen-ruler mr-1"></i> Edit drawing
                </button>
                <p class="text-[11px] text-gray-500 leading-relaxed mt-2">Or double-click the drawing on the slide.</p>
                <div class="flex gap-2 mt-3">
                    <div class="flex-1 flex flex-col gap-1">
                        <label class="text-xs text-slate-600 uppercase font-semibold tracking-wider">Width</label>
                        <input type="number" id="prop-img-w" class="w-full text-xs" value="${parseFloat(data.width) || 0}">
                    </div>
                    <div class="flex-1 flex flex-col gap-1">
                        <label class="text-xs text-slate-600 uppercase font-semibold tracking-wider">Height</label>
                        <input type="number" id="prop-img-h" class="w-full text-xs" value="${parseFloat(data.height) || 0}">
                    </div>
                </div>
                <label class="flex items-center gap-2 cursor-pointer group/chk mt-3">
                    <input type="checkbox" id="prop-img-lock-aspect" ${data.lockAspectRatio ? "checked" : ""} class="aspect-lock-checkbox prop-native-checkbox">
                    <span class="text-xs text-gray-400">Lock Aspect Ratio</span>
                </label>`;
    panel.appendChild(drawingGrp);
    return;
  }
  buildPictureStylePanel(panel, data);
  const imgGrp = createGroup("Image");
  // An embedded or uploaded picture is described, not shown as its raw address (a long data: string); the
  // field stays free for pasting a web address to replace it.
  const content = String(data.content || "");
  const embedded = content.match(/^data:image\/([a-z0-9.+-]+)/i);
  const source = embedded
    ? `Embedded picture · ${embedded[1].replace("svg+xml", "svg").toUpperCase()}`
    : /^\/(media|extracted_figures)\//.test(content)
      ? "Uploaded picture"
      : "";
  imgGrp.appendChild(
    createField(
      source ? "Picture" : "URL",
      source
        ? `<div class="prop-image-source"><i class="fa-regular fa-image"></i><span>${escapeHtml(source)}</span></div>
           <input type="text" id="prop-img" class="w-full mt-1" value="" placeholder="Paste an image web address to replace it">`
        : `<input type="text" id="prop-img" class="w-full" value="${escapeHtml(content)}">`,
    ),
  );
  imgGrp.innerHTML += `
                <label class="picture-description">Alt text<textarea id="prop-picture-alt" rows="2" placeholder="Describe what the picture conveys">${escapeHtml(data.altText || "")}</textarea></label>
                <p id="prop-picture-resolution" class="picture-resolution"></p>
                <label class="picture-setting">Frame fit<select id="prop-picture-fit">
                  <option value="fit" ${data.pictureFit === "fit" && !data.cropTransform ? "selected" : ""}>Fit</option>
                  <option value="fill" ${data.pictureFit !== "fit" || data.cropTransform ? "selected" : ""}>Fill</option>
                </select></label>
                <button id="prop-picture-reposition" type="button" class="picture-action" ${data.pictureFit === "fit" && !data.cropTransform ? "hidden" : ""} onclick="enterCropMode('${data.id}', true)">Reposition picture</button>
                <button onclick="const input=document.getElementById('image-file-upload'); input.dataset.targetImageId='${data.id}'; input.click()" class="w-full mt-2 py-2 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 hover:bg-slate-800 transition-colors">
                    <i class="fa-solid fa-upload mr-1"></i> Replace Image File
                </button>
                <div class="flex gap-2 mt-2">
                    <div class="flex-1 flex flex-col gap-1">
                        <label class="text-xs text-slate-600 uppercase font-semibold tracking-wider">Width</label>
                        <input type="number" id="prop-img-w" class="w-full text-xs" value="${parseFloat(data.width) || 0}">
                    </div>
                    <div class="flex-1 flex flex-col gap-1">
                        <label class="text-xs text-slate-600 uppercase font-semibold tracking-wider">Height</label>
                        <input type="number" id="prop-img-h" class="w-full text-xs" value="${parseFloat(data.height) || 0}">
                    </div>
                </div>
                <label class="flex items-center gap-2 cursor-pointer group/chk mt-3 mb-2">
                    <input type="checkbox" id="prop-img-lock-aspect" ${data.lockAspectRatio ? "checked" : ""} class="aspect-lock-checkbox prop-native-checkbox">
                    <span class="text-xs text-gray-400">Lock Aspect Ratio</span>
                </label>
                <div class="h-px bg-slate-200 my-3"></div>
                <p class="text-[11px] text-gray-500 leading-relaxed">
                    Crop mode lets you drag the image area and trim with the edge handles.
                </p>
                <div class="flex gap-2 mt-2">
                    <button id="prop-crop" class="flex-1 py-2 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 hover:bg-slate-800 transition-colors" onclick="enterCropMode('${data.id}')"><i class="fa-solid fa-crop-simple mr-1"></i> Crop Image</button>
                    <button id="prop-crop-reset" class="flex-1 py-2 rounded bg-white border border-slate-300 text-xs text-slate-700 hover:bg-slate-50 transition-colors">Reset</button>
                </div>
            `;
  panel.appendChild(imgGrp);
}

// Report the decoded asset's pixels, including any downsampling performed during insertion.
function showPictureResolution(output, data) {
  if (!output || output.dataset.pictureId !== data.id) return;
  const sw = Number(output.dataset.sourceWidth), sh = Number(output.dataset.sourceHeight);
  if (!(sw > 0 && sh > 0)) return;
  const w = parseFloat(data.width), h = parseFloat(data.height);
  if (!(w > 0 && h > 0)) return;
  const crop = data.cropTransform;
  const scale = crop
    ? Math.max(w * crop.widthPercent / (100 * sw), h * crop.heightPercent / (100 * sh))
    : (data.pictureFit === "fit" ? Math.min : Math.max)(w / sw, h / sh);
  output.textContent = `${sw} × ${sh} source px · ${Math.round(scale * 100)}% at slide size` +
    (scale > 1.005 ? " · Enlarged" : "");
}

function bindImagePanel(data, onCommit) {
  const alt = document.getElementById("prop-picture-alt");
  if (alt) alt.onchange = () => {
    if ((data.altText || "") === alt.value) return;
    onCommit(() => {
      updateElementState(data.id, {altText: alt.value});
      renderSlidesFromState();
      schedulePresentationAutosave();
    });
  };
  const resolution = document.getElementById("prop-picture-resolution");
  if (resolution) {
    resolution.dataset.pictureId = data.id;
    if (_isSvgPicture(data.content)) resolution.textContent = "Vector image · Scales with the frame";
    else _getImageSourceDimensions(data.content).then(({width, height}) => {
      if (!resolution.isConnected) return;
      resolution.dataset.sourceWidth = width;
      resolution.dataset.sourceHeight = height;
      showPictureResolution(resolution, data);
    }).catch(() => { resolution.textContent = "Source dimensions unavailable"; });
  }
  const fit = document.getElementById("prop-picture-fit");
  if (fit) fit.onchange = () => onCommit(() => {
    updateElementState(data.id, {pictureFit: fit.value, cropTransform: null, heightSetManually: true,
      imageAspectRatio: parseFloat(data.width) / parseFloat(data.height)});
    renderSlidesFromState();
    selectElement(data.id);
  });
  const imageUrl = document.getElementById("prop-img");
  if (imageUrl) {
    const commitImage = async () => {
      const nextUrl = imageUrl.value.trim();
      if (!nextUrl) return;
      if (nextUrl === data.content) return;
      try {
        await _getImageSourceDimensions(nextUrl);
      } catch {
        setProjectSaveHint?.("Could not load that picture", "danger");
        return;
      }
      if (imageUrl.value.trim() !== nextUrl || !imageUrl.isConnected || data.content === nextUrl) return;
      onCommit(() => {
        updateElementState(data.id, replacementPictureFields(data, nextUrl));
        renderSlidesFromState();
        selectElement(data.id);
      });
    };
    imageUrl.onchange = commitImage;
  }

  const imgW = document.getElementById("prop-img-w");
  const imgH = document.getElementById("prop-img-h");
  const imgLock = document.getElementById("prop-img-lock-aspect");

  if (imgLock) {
    imgLock.onchange = (e) => {
      saveStateToUndo();
      const locked = e.target.checked;
      const ratio = data.cropTransform
        ? (parseFloat(data.width) || 1) /
          Math.max(1, parseFloat(data.height) || 1)
        : typeof getImageAspectRatio === "function"
          ? getImageAspectRatio(data)
          : (parseFloat(data.width) || 1) /
            Math.max(1, parseFloat(data.height) || 1);
      updateElementState(data.id, {
        lockAspectRatio: locked,
        imageAspectRatio: ratio,
      });
      data.lockAspectRatio = locked;
      data.imageAspectRatio = ratio;
    };
  }

  if (imgW && imgH) {
    const commitDim = (isWidth) => {
      onCommit(() => {
        let newW = parseFloat(imgW.value);
        let newH = parseFloat(imgH.value);
        if (isNaN(newW) || newW < 10) newW = 10;
        if (isNaN(newH) || newH < 10) newH = 10;

        if (data.lockAspectRatio) {
          const ratio = data.cropTransform
            ? (parseFloat(data.width) || newW) /
              Math.max(1, parseFloat(data.height) || newH)
            : typeof getImageAspectRatio === "function"
              ? getImageAspectRatio(data)
              : (parseFloat(data.width) || newW) /
                Math.max(1, parseFloat(data.height) || newH);
          if (isWidth) {
            newH = newW / ratio;
            imgH.value = Math.round(newH);
          } else {
            newW = newH * ratio;
            imgW.value = Math.round(newW);
          }
        }

        const updates = {
          width: newW + "px",
          height: newH + "px",
          heightSetManually: true,
        };
        if (data.lockAspectRatio)
          updates.imageAspectRatio = data.cropTransform
            ? newW / Math.max(1, newH)
            : typeof getImageAspectRatio === "function"
              ? getImageAspectRatio(data)
              : newW / Math.max(1, newH);
        updateElementState(data.id, updates);
        data.width = newW + "px";
        data.height = newH + "px";
        data.heightSetManually = true;
        if (updates.imageAspectRatio)
          data.imageAspectRatio = updates.imageAspectRatio;
        const dom = document.getElementById(data.id);
        if (dom) {
          dom.style.width = newW + "px";
          dom.style.height = newH + "px";
          if (data.pictureStyle) dom.querySelector(":scope > .picture-artwork")?.replaceWith(pictureArtwork(data));
        }
        showPictureResolution(resolution, data);
        updateGroupBound();
      });
    };
    imgW.onchange = () => commitDim(true);
    imgW.onblur = () => commitDim(true);
    imgH.onchange = () => commitDim(false);
    imgH.onblur = () => commitDim(false);
  }

  const cropResetBtn = document.getElementById("prop-crop-reset");
  if (cropResetBtn) {
    cropResetBtn.onclick = () => {
      onCommit(() => {
        delete data.cropTransform;
        updateElementState(data.id, { cropTransform: null });
        if (window.renderSlidesFromState) window.renderSlidesFromState();
        buildPropertiesPanel();
      });
    };
  }
}

let copiedPictureStyle = null;

function buildPictureStylePanel(panel, data, pictures = [data]) {
  const multiple = pictures.length > 1;
  const group = createGroup("Picture Style");
  const button = (label, action) => {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.onclick = action;
    return control;
  };
  const commit = updates => {
    saveStateToUndo();
    for (const picture of pictures) {
      updateElementState(picture.id, {pictureStyle: updates.pictureStyle ? {...updates.pictureStyle} : null});
    }
    renderSlidesFromState();
    if (!multiple) selectElement(data.id);
    else updateGroupBound();
    buildPropertiesPanel();
    schedulePresentationAutosave();
  };
  const gallery = document.createElement("div");
  gallery.className = "picture-gallery";
  const presets = {
    Original: null,
    "Thin frame": {borderWidth: 2, borderColor: "#475569"},
    "Soft shadow": {shadowOpacity: 40, shadowBlur: 14, shadowDistance: 7},
    "Accent glow": {glowOpacity: 90, glowRadius: 14},
    "Tilt left": {tiltY: -22, tiltX: 6, shadowOpacity: 35},
    "Tilt right": {tiltY: 22, tiltX: 6, shadowOpacity: 35},
  };
  const summary = document.createElement("p");
  summary.className = "picture-style-summary";
  group.appendChild(summary);
  function describe(style = {}) {
    style ||= {};
    const name = Object.keys(presets).find(label => {
      const preset = presets[label] || {};
      return Object.keys(style).length === Object.keys(preset).length &&
        Object.keys(style).every(key => style[key] === preset[key]);
    }) || "Custom";
    const effects = [];
    if (style.borderWidth > 0) effects.push(style.borderWidth + " px border");
    if (style.shadowOpacity > 0 && style.shadowEnabled !== false) effects.push("Shadow");
    if (style.glowOpacity > 0 && style.glowEnabled !== false) effects.push("Glow");
    if (style.tiltX || style.tiltY) effects.push("3D tilt");
    summary.textContent = [name, ...effects].join(" · ");
    for (const tile of gallery.children) tile.setAttribute("aria-pressed", String(tile.dataset.preset === name));
  }
  for (const [label, preset] of Object.entries(presets)) {
    const tile = button(label, () => commit({pictureStyle: preset && {...preset}}));
    const art = pictureArtwork({...data, pictureStyle: preset});
    art.setAttribute("preserveAspectRatio", "xMidYMid meet");
    art.setAttribute("aria-hidden", "true");
    tile.dataset.preset = label;
    tile.prepend(art);
    gallery.append(tile);
  }
  describe(data.pictureStyle);
  if (multiple) {
    const first = data.pictureStyle || {};
    const mixed = pictures.some(picture => {
      const style = picture.pictureStyle || {};
      return Object.keys(style).length !== Object.keys(first).length ||
        Object.keys(style).some(key => style[key] !== first[key]);
    });
    summary.textContent = pictures.length + " pictures · " + (mixed ? "Mixed styles" : summary.textContent);
    if (mixed) for (const tile of gallery.children) tile.setAttribute("aria-pressed", "false");
  }
  group.appendChild(gallery);

  const actions = document.createElement("div");
  actions.className = "flex gap-2 text-xs";
  const paste = button("Paste style", () => commit({pictureStyle: {...copiedPictureStyle}}));
  paste.disabled = !copiedPictureStyle;
  if (!multiple) actions.append(button("Copy style", () => {
    copiedPictureStyle = {...data.pictureStyle, radius: data.pictureStyle?.radius ?? data.styles?.borderRadius ?? 0};
    paste.disabled = false;
  }));
  actions.append(paste);
  group.appendChild(actions);
  if (multiple) { panel.appendChild(group); return; }

  // Preview a pending change directly on the slide. The saved state changes once, on release.
  function setting(key, label, initial, spec) {
    const row = document.createElement("div");
    row.className = "picture-setting";
    row.textContent = label;
    const choices = Array.isArray(spec) && typeof spec[0] === "string";
    const input = document.createElement(choices ? "select" : "input");
    input.setAttribute("aria-label", label);
    if (choices) {
      for (const value of spec) input.add(new Option(value, value));
    } else if (spec) {
      input.type = "range";
      [input.min, input.max, input.step] = spec;
    } else input.type = "color";
    const value = data.pictureStyle?.[key] ?? initial;
    input.value = input.type === "range" ? parseFloat(value) : value;
    const changes = () => ({...data.pictureStyle, [key]: input.type === "range" ? Number(input.value) : input.value});
    const preview = () => {
      describe(changes());
      const host = document.getElementById(data.id);
      const old = host?.querySelector(":scope > .picture-artwork, :scope > img, :scope > div:has(> img)");
      if (old) old.replaceWith(pictureArtwork({...data, pictureStyle: changes()}));
      input.title = input.value;
    };
    input.oninput = preview;
    input.onchange = () => { describe(changes()); commit({pictureStyle: changes()}); };
    row.append(input);
    if (input.type === "range") {
      const exact = document.createElement("input");
      exact.type = "number";
      exact.setAttribute("aria-label", label + " value");
      exact.min = input.min;
      exact.max = input.max;
      exact.step = input.step;
      exact.value = input.value;
      const unit = label.includes("%") ? "%" : label.includes("°") ? "°" : key === "perspective" ? "×" : "px";
      const numberField = document.createElement("span");
      numberField.className = "picture-number";
      numberField.append(exact, unit);
      row.classList.add("picture-range");
      row.append(numberField);
      input.oninput = () => { exact.value = input.value; preview(); };
      exact.onchange = () => {
        if (!Number.isFinite(exact.valueAsNumber)) { exact.value = input.value; return; }
        input.value = exact.value;
        exact.value = input.value;
        input.onchange();
      };
    }
    return row;
  }
  const sections = {
    Border: [
      ["borderWidth", "Width", 0, [0, 24, 1]],
      ["borderColor", "Color", "#334155"],
      ["borderLine", "Line", "solid", ["solid", "dashed", "dotted"]],
      ["radius", "Corners", parseFloat(data.styles?.borderRadius) || 0, [0, 100, 1]],
    ],
    Shadow: [
      ["shadowOpacity", "Opacity (%)", 0, [0, 100, 1]],
      ["shadowColor", "Color", "#172033"],
      ["shadowBlur", "Blur", 8, [0, 40, 1]],
      ["shadowDistance", "Distance", 6, [0, 40, 1]],
      ["shadowAngle", "Angle (°)", 90, [0, 360, 1]],
      ["shadowShape", "Cast from", "frame", ["frame", "silhouette"]],
    ],
    Glow: [
      ["glowOpacity", "Intensity (%)", 0, [0, 100, 1]],
      ["glowColor", "Color", "#38bdf8"],
      ["glowRadius", "Radius", 8, [0, 40, 1]],
    ],
    "3D tilt": [
      ["tiltY", "Horizontal (°)", 0, [-35, 35, 1]],
      ["tiltX", "Vertical (°)", 0, [-35, 35, 1]],
      ["perspective", "Viewing distance", 2, [1, 5, 0.1]],
    ],
  };
  for (const [name, fields] of Object.entries(sections)) {
    const controls = fields.map(field => setting(...field));
    const effect = name === "Shadow" || name === "Glow" ? name.toLowerCase() : null;
    if (effect) {
      const enabledKey = effect + "Enabled";
      const opacityKey = effect + "Opacity";
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = data.pictureStyle?.[enabledKey] ?? (data.pictureStyle?.[opacityKey] > 0);
      const label = document.createElement("label");
      label.className = "picture-toggle";
      label.append(toggle, "Enable " + effect);
      for (const row of controls) {
        for (const field of row.querySelectorAll("input, select")) field.disabled = !toggle.checked;
      }
      toggle.onchange = () => {
        const style = {...data.pictureStyle, [enabledKey]: toggle.checked};
        if (toggle.checked && !style[opacityKey]) style[opacityKey] = effect === "shadow" ? 40 : 90;
        toggle.blur();
        commit({pictureStyle: style});
      };
      controls.unshift(label);
    }
    controls.push(button("Reset " + name, () => {
      const style = {...data.pictureStyle};
      for (const [key] of fields) delete style[key];
      if (effect) delete style[effect + "Enabled"];
      commit({pictureStyle: Object.keys(style).length ? style : null});
    }));
    group.appendChild(createMoreSection(name, controls, "picture-" + name));
  }
  panel.appendChild(group);
}
