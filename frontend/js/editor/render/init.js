// Renderer: load-time listeners. Must load after the other editor/render/*.js files.

const shownMoleculeNotes = new Set();
installMoleculeSync();

window.addEventListener("message", (event) => {
  const message = event.data || {};
  if (["pptmaker:molecule:notes", "pptmaker:molecule:range", "pptmaker:molecule:drop"].includes(message.type)) {
    const frame = document.getElementById(message.elementId)?.querySelector(".molecule-embed-frame");
    if (!frame || frame.contentWindow !== event.source || document.body.classList.contains("play-mode-active")) return;
    const item = state.slides[currentSlideIndex]?.elements.find(el => el.id === message.elementId && el.type === "molecule");
    if (!item || item.locked) return;
    if (message.type === "pptmaker:molecule:drop") {
      const files = message.files;
      if (Array.isArray(files) && files.every(file => file instanceof File)) {
        handleMoleculeFileInsert({ target: { files } }, { dropId: item.id });
      }
      return;
    }
    saveStateToUndo();
    if (message.type === "pptmaker:molecule:range") {
      const { first, last, startFrame } = message;
      item.moleculePlayback = normalizeMoleculePlayback({ ...item.moleculePlayback, first, last, startFrame });
      if (document.getElementById("prop-molecule-info")?.dataset.elementId === item.id) buildPropertiesPanel();
    } else item.moleculeNotes = normalizeMoleculeNotes(message.notes);
    schedulePresentationAutosave?.(150);
    return;
  }
  if (message.type === "pptmaker:molecule:selection-count") {
    const frame = document.getElementById(message.elementId)?.querySelector(".molecule-embed-frame");
    const info = document.getElementById("prop-molecule-info");
    if (!frame || frame.contentWindow !== event.source || info?.dataset.elementId !== message.elementId) return;
    const field = document.getElementById("prop-molecule-layer-selection");
    if (field.value !== message.query) return;
    const count = message.count;
    document.getElementById("prop-molecule-selection-count").textContent = count === null
      ? "Check the selection syntax." : !count ? "No atoms match this selection."
      : count.toLocaleString() + (count === 1 ? " atom selected" : " atoms selected");
    return;
  }
  if (message.type === "pptmaker:molecule:current-frame") {
    const frame = document.getElementById(message.elementId)?.querySelector(".molecule-embed-frame");
    const info = document.getElementById("prop-molecule-info");
    if (!frame || frame.contentWindow !== event.source || info?.dataset.elementId !== message.elementId) return;
    const start = document.getElementById("prop-molecule-start-frame");
    start.value = String(message.frame);
    start.dispatchEvent(new Event("change"));
    return;
  }
  if (message.type === "pptmaker:molecule:ready") {
    const frame = document.getElementById(message.elementId)?.querySelector(".molecule-embed-frame");
    if (!frame || frame.contentWindow !== event.source) return;
    const note = String(message.note || "");
    if (message.frames > 0) delete frame.previousMoleculeFiles;
    frame.moleculeInfo = { atoms: message.atoms, residues: message.residues, frames: message.frames, note, canAlign: message.canAlign };
    syncMoleculePanelInfo(message.elementId);
    // Frames left out of a damaged file: said once, not again each time the viewer is made anew, nor during a talk.
    const key = `${message.elementId}: ${note}`;
    if (note && !shownMoleculeNotes.has(key) && !document.body.classList.contains("play-mode-active")) {
      shownMoleculeNotes.add(key);
      showNotification(note, "info");
    }
    return;
  }
  if (message?.type === "pptmaker:molecule:drawn") {
    scheduleMoleculeThumbnail(message.elementId);
    return;
  }
  if (message?.type === "pptmaker:molecule:keydown") {
    replayMoleculeFrameKey(event.source, message);
    return;
  }
  if (message?.type === "pptmaker:molecule:trajectory-rejected") {
    detachRejectedMoleculeTrajectory(event.source, message);
    return;
  }
  if (!message || message.type !== "pptmaker:molecule:view-state-changed")
    return;
  updateMoleculeViewStateInState(message.elementId, message.viewState, {
    autosave: true,
  });
  scheduleMoleculeThumbnail(message.elementId);
});

// A trajectory the viewer could not use (other atoms than the structure): it is detached, so the slide shows the
// structure and the panel offers "Add trajectory" again, and the reason is shown once.
function detachRejectedMoleculeTrajectory(source, message) {
  const frame = [...document.querySelectorAll(".molecule-embed-frame")].find((iframe) => iframe.contentWindow === source);
  const elementId = frame?.closest(".canvas-element")?.id || "";
  if (!elementId || elementId !== message.elementId) return;
  const el = (state.slides || []).flatMap((slide) => slide.elements || []).find((item) => item.id === elementId);
  if (!el?.moleculeTrajectory) return;
  if (frame.previousMoleculeFiles) {
    Object.assign(el, frame.previousMoleculeFiles);
  } else {
    delete el.moleculeTrajectory;
    el.moleculeIsTrajectory = isMoleculeTrajectoryData(el.content, el.moleculeFormat);
  }
  renderSlidesFromState();
  if (typeof buildPropertiesPanel === "function") buildPropertiesPanel();
  schedulePresentationAutosave?.(150);
  if (typeof showNotification === "function") showNotification(String(message.message || "Trajectory not used"), "error");
}

// A key pressed in a molecule viewer while presenting (moleculeEmbed.js): focus comes back to the page, so the next
// keys reach the slideshow directly, and this one is handled as if pressed here (Escape ends the presentation).
function replayMoleculeFrameKey(source, message) {
  if (!document.body.classList.contains("play-mode-active")) return;
  const frame = [...document.querySelectorAll(".molecule-embed-frame")].find((iframe) => iframe.contentWindow === source);
  if (!frame || typeof message.key !== "string") return;
  frame.blur();
  window.focus();
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: message.key,
      ctrlKey: !!message.ctrlKey,
      metaKey: !!message.metaKey,
      shiftKey: !!message.shiftKey,
      altKey: !!message.altKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}

document.addEventListener("visibilitychange", () =>
  requestAnimationFrame(syncActiveSlideMedia),
);

window.addEventListener("focus", () =>
  requestAnimationFrame(syncActiveSlideMedia),
);

window.addEventListener("blur", () =>
  requestAnimationFrame(syncActiveSlideMedia),
);
