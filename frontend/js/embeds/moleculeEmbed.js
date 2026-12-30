const MOLECULE_EMBED_NGL_SRC = "vendor/ngl/ngl.js";
const MOLECULE_SUPPORTED_FORMATS = new Set(["pdb", "ent", "gro", "mol2", "xyz", "sdf", "cif", "mmcif"]);
const MOLECULE_INLINE_CONTENT_LIMIT = 2 * 1024 * 1024;
const MOLECULE_LARGE_CONTENT_LIMIT = 64 * 1024 * 1024;

function normalizeMoleculePlayback(raw = {}) {
    const integer = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Math.round(Number(value)))) : fallback;
    const color = (hex, fallback) => typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? hex : fallback;
    return {
        helixStyle: ["rounded", "cylinder"].includes(raw?.helixStyle) ? raw.helixStyle : "ribbon",
        helixColor: color(raw?.helixColor, "#e85256"),
        sheetColor: color(raw?.sheetColor, "#e9a923"),
        loopColor: color(raw?.loopColor, "#7794ae"),
        surfaceOpacity: integer(raw?.surfaceOpacity, 0, 0, 100),
        outline: raw?.outline === true,
        autoplay: raw?.autoplay === true,
        fps: integer(raw?.fps, 10, 1, 60),
        startFrame: integer(raw?.startFrame, 1, 1, 1000000),
        first: integer(raw?.first, 1, 1, 1000000),
        last: integer(raw?.last, 0, 0, 1000000),
        reverse: raw?.reverse === true,
        align: raw?.align === true,
        fitSelection: String(raw?.fitSelection || "not hydrogen").trim().slice(0, 250) || "not hydrogen",
        correctPbc: raw?.correctPbc === true,
        smooth: raw?.smooth === true,
        syncTime: raw?.syncTime === true,
        compactExport: raw?.compactExport === true,
        moviePptx: raw?.moviePptx === true,
        quality: ["publication", "studio"].includes(raw?.quality) ? raw.quality : "auto",
        isolate: ["protein", "ligand", "site", "water"].includes(raw?.isolate) ? raw.isolate : "",
        sync: raw?.sync === true,
        advance: raw?.advance === true,
        showTime: raw?.showTime !== false,
        autoHide: raw?.autoHide !== false,
        hideControls: raw?.hideControls === true,
        mode: ["once", "ping-pong"].includes(raw?.mode) ? raw.mode : "loop",
    };
}

function createDefaultMoleculeContent() {
    return [
        "HEADER    SLIDEFORGE MOLECULE PLACEHOLDER",
        "ATOM      1  N   GLY A   1      -1.250   0.000   0.000  1.00 20.00           N",
        "ATOM      2  CA  GLY A   1       0.000   0.000   0.000  1.00 20.00           C",
        "ATOM      3  C   GLY A   1       1.180   0.720   0.000  1.00 20.00           C",
        "ATOM      4  O   GLY A   1       2.280   0.200   0.000  1.00 20.00           O",
        "ATOM      5  N   SER A   2       0.960   2.020   0.000  1.00 20.00           N",
        "ATOM      6  CA  SER A   2       2.020   2.890   0.000  1.00 20.00           C",
        "ATOM      7  C   SER A   2       3.300   2.150   0.000  1.00 20.00           C",
        "ATOM      8  O   SER A   2       4.420   2.640   0.000  1.00 20.00           O",
        "ATOM      9  CB  SER A   2       1.600   4.340   0.000  1.00 20.00           C",
        "TER",
        "END",
    ].join("\n");
}

function normalizeMoleculeFormat(format = "pdb") {
    const value = String(format || "pdb").toLowerCase().replace(/^\./, "");
    const normalized = value === "ent" ? "pdb" : value;
    return MOLECULE_SUPPORTED_FORMATS.has(normalized) ? normalized : "pdb";
}

function normalizeMoleculeBackgroundColor(value = "#020617") {
    const color = String(value || "").trim();
    if (!color || color.toLowerCase() === "transparent" || /^rgba?\([^)]*,\s*0(?:\.0+)?\s*\)$/i.test(color)) return "transparent";
    if (/^#[0-9a-f]{6}$/i.test(color)) return color;
    if (/^#[0-9a-f]{3}$/i.test(color)) {
        return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
    }
    return "#020617";
}

function isMoleculeContentUrl(value) {
    const text = String(value || "").trim();
    return /^(?:blob:|https?:\/\/|\/media\/|\/static\/|assets\/|\/assets\/)/i.test(text);
}

// A scan can continue across chunks, each ending at a line boundary.
function isMoleculeTrajectoryData(data, format = "pdb", scan = {}) {
    if (isMoleculeContentUrl(data)) return false;
    const text = String(data || "");
    if (format === "xyz" || format === "gro") {
        // XYZ starts with the atom count. GRO has a title, a count and a box after the coordinates.
        for (const [line] of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
            if (format === "gro" && !scan.title) { scan.title = true; continue; }
            if (scan.remaining === undefined) {
                if (!line.trim() && format === "xyz") continue;
                const count = Number(line.trim());
                scan.remaining = Number.isSafeInteger(count) && count > 0 ? count + 1 : Infinity;
            } else if (scan.remaining > 0) {
                scan.remaining--;
            } else if (line.trim()) return true;
        }
        return false;
    }
    if (!["pdb", "ent"].includes(format)) return false;
    for (const [record] of text.matchAll(/^(?:ATOM\b|HETATM|ENDMDL\b|END\b|MODEL\b)/gm)) {
        if (record === "ATOM" || record === "HETATM") {
            if (scan.boundary) return true;
            scan.seenAtoms = true;
        } else if (scan.seenAtoms) {
            scan.boundary = true;
        }
    }
    return false;
}

function createMoleculeElementData({ data, name = "Molecule", format = "pdb", isTrajectory, sourceUrl = "" } = {}) {
    const content = sourceUrl || String(data || createDefaultMoleculeContent());
    return {
        moleculeName: name,
        moleculeFormat: normalizeMoleculeFormat(format),
        moleculeIsTrajectory: Boolean(isTrajectory ?? (!sourceUrl && isMoleculeTrajectoryData(data, format))),
        content,
        moleculeSourceType: sourceUrl ? "url" : "inline",
        moleculeInteractive: true,
        moleculeBackgroundMode: "theme",
        moleculeAutoRotate: false,
        moleculePlayback: normalizeMoleculePlayback(),
        moleculeDepthCue: true,
        moleculeProjection: "perspective",
        moleculeDefaultStyle: "cartoon",
        moleculeDefaultColor: "spectrum",
        moleculeRepresentationLayers: [],
        moleculeViewState: null,
    };
}

function normalizeMoleculeRepresentationLayer(layer = {}) {
    const kind = ["cartoon", "stick", "sphere", "line", "surface", "hidden"].includes(layer.kind) ? layer.kind : "cartoon";
    const colorScheme = ["default", "chain", "amino", "ssJmol", "secondary", "accessible", "spectrum", "custom"].includes(layer.colorScheme)
        ? layer.colorScheme
        : "spectrum";
    const selectionQuery = String(layer.selectionQuery || "all").trim() || "all";
    const customColor = /^#[0-9a-f]{6}$/i.test(String(layer.customColor || "")) ? layer.customColor : "#6366f1";
    const radius = layer.radius != null && Number.isFinite(Number(layer.radius)) ? Math.max(0.01, Math.min(5, Number(layer.radius))) : null;
    const opacity = layer.opacity != null && Number.isFinite(Number(layer.opacity)) ? Math.max(0.02, Math.min(1, Number(layer.opacity))) : null;
    const labelParts = [`${kind[0].toUpperCase()}${kind.slice(1)}`, colorScheme, selectionQuery];
    if (radius != null && ["stick", "sphere", "line", "cartoon"].includes(kind)) labelParts.push(`r ${radius}`);
    if (opacity != null && kind === "surface") labelParts.push(`${Math.round(opacity * 100)}%`);
    const label = String(layer.label || labelParts.join(" · "));
    return {
        id: layer.id || (typeof generateId === "function" ? generateId("mol_layer") : `mol_layer_${Date.now()}_${Math.random().toString(36).slice(2)}`),
        kind,
        visible: layer.visible !== false,
        colorScheme,
        selectionQuery,
        customColor,
        radius,
        opacity,
        label,
    };
}

function normalizeMoleculeViewState(value) {
    if (!value || typeof value !== "object") return null;
    const orientation = Array.isArray(value.orientation) ? value.orientation.map(Number) : [];
    if (orientation.length !== 16 || !orientation.every(Number.isFinite)) return null;
    return { orientation };
}

function _escapeMoleculeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function _serializeMoleculePayload(payload) {
    return JSON.stringify(payload)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

function _moleculeSrcdocScript(payload) {
    return `
(() => {
const payload = ${_serializeMoleculePayload(payload)};
const root = document.getElementById("viewer");
const status = document.getElementById("status");
const framePanel = document.getElementById("trajectory-panel");
const playBtn = document.getElementById("traj-play");
const frameInput = document.getElementById("traj-frame");
const frameLabel = document.getElementById("traj-label");
const speedInput = document.getElementById("traj-speed");
const speedLabel = document.getElementById("traj-speed-label");
const frameNumber = document.getElementById("traj-number");
const presentRotateBtn = document.getElementById("present-rotate");
let stage = null;
let tools = null;
let component = null;
let trajectory = null;
let timer = null;
let frameCount = 0;
let currentFrame = 0;
let direction = 1;

const timeLabel = document.getElementById("traj-time");
const modeInput = document.getElementById("traj-mode");
let frameRequest = null;
let pendingFrame = null;
let lastFrameTime = 0;
let resizeQueued = false;
let lifecycleActive = payload.active !== false;
let slideVisible = lifecycleActive;
let pendingEntry = false;
let spinRequested = Boolean(payload.autoRotate);
let resumeTrajectoryOnActive = false;
let presenting = Boolean(payload.presentationMode);
let viewStateBroadcastTimer = null;

// This frame sits in a slide that is scaled to the window (editor zoom, presenting) with a CSS transform, which the
// frame cannot see: NGL sized its canvas for the frame's own CSS pixels and the picture was stretched and blurred.
// The page reports the scale (pptmaker:molecule:render-scale); NGL reads devicePixelRatio for both drawing and
// picking, so answering with the screen's pixels per CSS pixel keeps the two in step.
let renderScale = 1;
// Chromium keeps it on the window itself, other browsers on Window.prototype.
const nativePixelRatio = (Object.getOwnPropertyDescriptor(window, "devicePixelRatio") ||
  Object.getOwnPropertyDescriptor(Window.prototype, "devicePixelRatio"))?.get;
function effectivePixelRatio() {
  if (payload.capture) return 1;
  const native = Number(nativePixelRatio?.call(window)) || 1;
  // At most about 8 megapixels, so a large viewer on a 4K screen still turns smoothly.
  const area = Math.max(1, window.innerWidth * window.innerHeight);
  return Math.max(1, Math.min(native * renderScale, 4, Math.sqrt(8000000 / area)));
}
try {
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: effectivePixelRatio });
} catch (_err) { /* left at the screen's ratio */ }

// The status line is shown while loading and when loading fails (it used to be hidden always, so a file the
// viewer could not read left an empty black box), and hidden once the molecule is drawn.
function setStatus(text, mode) {
  status.textContent = text;
  status.parentElement.className = "top" + (mode ? " is-" + mode : "");
}
// One bad frame (cut off while the simulation was still writing, or with other atoms) must not hide the good ones:
// the frames before it are used, and the editor says what was left out.
let frameNote = "";
function framesLeftOut(error, kept) {
  return error.message.replace(/\\.$/, "") + ". " + (kept === 1 ? "Only the first frame is shown." : "Only the first " + kept + " frames are used.");
}
// XYZ files (one or more frames of "count / comment / element x y z" lines) as PDB text, which NGL can read.
function xyzToPdb(text) {
  const lines = String(text || "").split(/\\r?\\n/);
  const frames = [];
  let i = 0;
  try {
    while (i < lines.length) {
      const count = Number.parseInt(lines[i], 10);
      if (!lines[i].trim()) { i++; continue; }
      if (!Number.isFinite(count) || count <= 0 || i + 2 + count > lines.length) {
        throw new Error("Invalid atom count or incomplete XYZ frame " + (frames.length + 1));
      }
      if (frames.length && count !== frames[0].length) throw new Error("XYZ frame " + (frames.length + 1) + " has a different atom count");
      const atoms = [];
      for (let j = i + 2; j < i + 2 + count && j < lines.length; j += 1) {
        const parts = lines[j].trim().split(/\\s+/);
        const coords = parts.slice(1, 4).map(Number);
        if (parts.length < 4 || coords.some(v => !Number.isFinite(v))) throw new Error("Invalid coordinates on XYZ line " + (j + 1));
        const element = (parts[0].charAt(0).toUpperCase() + parts[0].slice(1).toLowerCase()).replace(/[^A-Za-z]/g, "").slice(0, 2);
        if (frames.length && frames[0][atoms.length].slice(12, 16).trim() !== element) {
          throw new Error("XYZ atom order changes in frame " + (frames.length + 1));
        }
        const serial = String(atoms.length + 1).padStart(5);
        const name = element.padEnd(4).slice(0, 4);
        atoms.push("HETATM" + serial + " " + name + " MOL A   1    " + coords.map(v => v.toFixed(3).padStart(8)).join("") + "  1.00  0.00          " + element.toUpperCase().padStart(2));
      }
      if (atoms.length) frames.push(atoms);
      i += 2 + count;
    }
  } catch (error) {
    if (!frames.length) throw error;
    frameNote = framesLeftOut(error, frames.length);
  }
  if (!frames.length) return "";
  if (frames.length === 1) return frames[0].join("\\n") + "\\nEND\\n";
  return frames.map((atoms, index) => "MODEL     " + String(index + 1).padStart(4) + "\\n" + atoms.join("\\n") + "\\nENDMDL").join("\\n") + "\\nEND\\n";
}
function hasNgl() { return Boolean(window.NGL && window.NGL.Stage); }
function fmt(value) { return String(value || "pdb").toLowerCase() === "ent" ? "pdb" : String(value || "pdb").toLowerCase(); }
${isMoleculeContentUrl.toString()}
${isMoleculeTrajectoryData.toString()}
function normalizeEndDelimitedPdbTrajectory(data) {
  const lines = String(data || "").split(/\\r?\\n/);
  const header = [];
  const frames = [];
  let current = [];
  let frameStarted = false;
  for (const line of lines) {
    if (/^(ATOM\\b|HETATM)/.test(line)) frameStarted = true;
    if (!frameStarted) {
      if (line.trim()) header.push(line);
      continue;
    }
    if (/^END\\s*$/.test(line)) {
      if (current.length) frames.push(current);
      current = [];
      frameStarted = false;
      continue;
    }
    if (line.trim()) current.push(line);
  }
  if (current.length) frames.push(current);
  if (frames.length <= 1) return String(data || "");
  const output = [];
  frames.forEach((frame, index) => {
    output.push("MODEL     " + String(index + 1).padStart(4, " "));
    if (index === 0) for (const line of header) output.push(line);
    for (const line of frame) output.push(line);
    output.push("ENDMDL");
  });
  output.push("END");
  return output.join("\\n");
}
// NGL can silently pad a short model or display the wrong atom when the order changes. Returns the data up to the
// first frame that does not match.
function matchingTextFrames(data, format) {
  const names = [];
  let frame = 1, atom = 0, end = 0;
  function check(name) {
    if (frame === 1) names.push(name);
    else if (names[atom] !== name) throw new Error("Atom " + (atom + 1) + " in frame " + frame + " does not match the first frame.");
    atom++;
  }
  function finish() {
    if (atom !== names.length) throw new Error("Frame " + frame + " has " + atom + (atom === 1 ? " atom." : " atoms.") + " Expected " + names.length + ".");
    frame++;
    atom = 0;
  }
  try {
    if (format === "gro") {
      const lines = data.matchAll(/[^\\n]*\\n|[^\\n]+$/g);
      for (const [title] of lines) {
        const count = Number(lines.next().value?.[0]);
        if (!title.trim() && Number.isNaN(count)) break;
        if (!Number.isInteger(count) || count < 1) throw new Error("Invalid atom count in GRO frame " + frame);
        for (let i = 0; i < count; i++) {
          const line = lines.next().value?.[0];
          if (!line || line.length < 23) throw new Error("Incomplete GRO frame " + frame);
          check(line.slice(0, 15));
        }
        const box = lines.next().value;
        if (!box) throw new Error("Missing box in GRO frame " + frame);
        finish();
        end = box.index + box[0].length;
      }
    } else {
      for (const { 0: line, index } of data.matchAll(/^(?:ATOM\\b|HETATM|MODEL\\b|ENDMDL\\b|END\\b).*$/gm)) {
        if (line.startsWith("ATOM") || line.startsWith("HETATM")) check(line.slice(12, 27));
        else if (atom) {
          finish();
          end = line.startsWith("MODEL") ? index : index + line.length;
        }
      }
      if (atom) finish();
    }
  } catch (error) {
    if (!end) throw error;
    frameNote = framesLeftOut(error, frame - 1);
    return data.slice(0, end) + (format === "gro" ? "" : "\\nEND\\n");
  }
  return data;
}
function requestMoleculeDataFromParent(url, binary = false) {
  return new Promise((resolve, reject) => {
    const requestId = "mol_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("Timed out while loading molecule data"));
    }, 30000);
    function onMessage(event) {
      const message = event.data || {};
      if (!message || message.type !== "pptmaker:molecule:data-response" || message.requestId !== requestId) return;
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      if (message.error) reject(new Error(message.error));
      else resolve(binary ? message.data : String(message.data || ""));
    }
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "pptmaker:molecule:data-request", requestId, url, binary }, "*");
  });
}
async function resolveMoleculeData() {
  if (!payload.dataUrl) return String(payload.data || "");
  setStatus("Loading molecule data…", "loading");
  try {
    return await requestMoleculeDataFromParent(payload.dataUrl);
  } catch (_parentErr) {
    const response = await fetch(payload.dataUrl, { credentials: "same-origin" });
    if (!response.ok) throw new Error("Could not fetch molecule file");
    return await response.text();
  }
}
// The frames of a binary trajectory, fetched by the editor (this frame has no access to the app) unless they are
// in the page itself (an exported HTML file).
async function resolveTrajectoryData(url) {
  if (/^data:/i.test(url)) {
    // Not with fetch: the editor's content policy refuses data: addresses there.
    const text = atob(url.slice(url.indexOf(",") + 1));
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    return bytes.buffer;
  }
  try {
    return await requestMoleculeDataFromParent(url, true);
  } catch (_parentErr) {
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) throw new Error("Could not fetch the trajectory file");
    return await response.blob();
  }
}
let rejectedTrajectoryMessage = "";
let trajectoryNotReached = false;
${indexMoleculeTrajectory.toString()}
${moleculeCellVectors.toString()}
${moleculeTextCells.toString()}
${moleculeNearestImage.toString()}
${moleculeBondsAcrossCell.toString()}
${moleculeBondUnwrapper.toString()}
${moleculeStructureAssigner.toString()}
${installMoleculeTimeline.toString()}
let timeline, reference, unwrap, alignment, preview, blended;
// The cell of each frame in a text file. For a binary trajectory, the structure's own.
let textCells = [];
const recent = new Set();
let indexed = null;
let sourceFirst = 0, sourceStep = 1;
function sourceIndex(i) { return sourceFirst + i * sourceStep; }
function originalNumber(i) {
  return (Number(payload.trajectory?.originalFirst) || 1) + sourceIndex(i) * (Number(payload.trajectory?.originalStep) || 1);
}
function nearestTime(time, fallback) {
  if (!indexed?.hasTime || !Number.isFinite(time)) return fallback;
  if (!indexed.orderedTimes) {
    // A concatenated run may restart its clock. Search those timestamps exactly.
    let best = fallback, distance = Infinity;
    for (let i = rangeStart(); i <= rangeEnd(); i++) {
      const d = Math.abs(indexed.time(sourceIndex(i)) - time);
      if (d < distance) { best = i; distance = d; }
    }
    return best;
  }
  let low = rangeStart(), high = rangeEnd();
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (indexed.time(sourceIndex(mid)) < time) low = mid + 1;
    else high = mid;
  }
  return low > rangeStart() && time - indexed.time(sourceIndex(low - 1)) <= indexed.time(sourceIndex(low)) - time ? low - 1 : low;
}
async function decodeXtc(bytes) {
  const frames = await NGL.autoLoad(new Blob([bytes]), { ext: "xtc" });
  return frames.coordinates[0];
}
// Saved views keep the frame's number in the file, so another range or stride does not move them.
function locateFrame(number) {
  const wanted = (number - originalNumber(0)) / (originalNumber(1) - originalNumber(0));
  const index = Math.max(rangeStart(), Math.min(Math.round(wanted), rangeEnd()));
  return { index, exact: index === wanted };
}
// NGL 2.4.0 finds the right fit but writes the moved atoms back four numbers apart in an array that holds three
// for each, which scrambles every atom but the first. Its matrix is applied here instead.
function fitToReference(coords) {
  const picked = this.coords1;
  this.selectionIndices.forEach((atom, i) => {
    for (let k = 0; k < 3; k++) picked[3 * i + k] = coords[3 * atom + k];
  });
  const m = new window.NGL.Superposition(picked, this.coords2).transformationMatrix.elements;
  for (let i = 0; i < coords.length; i += 3) {
    const x = coords[i], y = coords[i + 1], z = coords[i + 2];
    for (let k = 0; k < 3; k++) coords[i + k] = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
  }
}
function checkCoordinates(coords, i) {
  if (!coords || coords.length !== structureAtomCount() * 3 || !coords.every(Number.isFinite)) {
    throw new Error("Invalid coordinates in frame " + (sourceIndex(i) + 1));
  }
  return coords;
}
function checkAtomCount(count, index) {
  const atoms = structureAtomCount();
  if (count !== atoms) {
    const where = index ? "Frame " + (index + 1) + " has " + count + " atoms" : "The trajectory has " + count + " atoms per frame";
    throw new Error(where + " but the structure has " + atoms + ". Choose files with the same atoms in the same order.");
  }
}

async function loadBinaryTrajectory(localFile) {
  const source = payload.trajectory;
  setStatus("Loading trajectory…", "loading");
  let buffer;
  try {
    buffer = localFile || await resolveTrajectoryData(source.url);
  } catch (error) {
    // Says nothing about the file: the server was away, or the connection dropped.
    throw Object.assign(new Error("Trajectory could not be loaded: " + (error?.message || error)), { notReached: true });
  }
  const file = await indexMoleculeTrajectory(buffer, source.format);
  checkAtomCount(file.atoms, 0);
  frameNote = file.note;
  const clamp = (n, fallback) => Math.max(1, Math.min(file.count, Math.round(Number(n)) || fallback));
  sourceFirst = clamp(source.first, 1) - 1;
  sourceStep = clamp(source.stride, 1);
  const last = Math.max(sourceFirst, clamp(source.last, file.count) - 1);
  frameCount = Math.floor((last - sourceFirst) / sourceStep) + 1;
  let initial = checkCoordinates(await file.read(sourceFirst, decodeXtc), 0);
  if (localFile) return;
  indexed = file;
  // NGL asks for the first frame during construction. Subsequent reads go through
  // loadPendingFrame, so a failed async decode cannot wedge NGL’s callback queue.
  const provide = (done, i) => {
    if (i === undefined) return done(frameCount);
    done(i, undefined, initial, frameCount);
  };
  trajectory = getTrajectoryFromComponent(component.addTrajectory(provide, { initialFrame: 0, sele: "not hydrogen" }));
  initial = null;
}
function esc(value) { return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch])); }
// NGL's background colour is also the colour distant atoms fade into (depth cue). With a transparent background
// that is the colour of the slide behind, sent by the editor; NGL also paints its canvas element with it, which
// made "transparent" a white box, so the canvas is cleared again here.
function fogColor() {
  return payload.backgroundColor === "transparent" ? (payload.fogColor || "#ffffff") : (payload.backgroundColor || "#020617");
}
function applyBackground(color) {
  const transparent = color === "transparent";
  const bg = transparent ? "transparent" : (color || "#020617");
  document.documentElement.style.background = bg;
  document.body.style.background = bg;
  root.style.background = bg;
  if (stage && stage.setParameters) {
    stage.setParameters({ backgroundColor: fogColor() });
    requestRender();
    announceDrawn();
  }
}
// Depth cue: atoms further away fade into the background, which helps read depth in a still picture.
function applyDepthCue() {
  if (!stage?.setParameters) return;
  const ribbon = payload.defaultStyle === "cartoon" && payload.defaultColor === "secondary";
  stage.setParameters(payload.depthCue === false ? { fogNear: 100, fogFar: 100 } : { fogNear: ribbon ? 65 : 50, fogFar: 100 });
  requestRender();
  announceDrawn();
}
// Tells the editor the picture changed, so it can update the slide's thumbnail.
let drawnTimer = null;
function announceDrawn() {
  if (drawnTimer) window.clearTimeout(drawnTimer);
  drawnTimer = window.setTimeout(() => {
    drawnTimer = null;
    if (component) window.parent.postMessage({ type: "pptmaker:molecule:drawn", elementId: payload.elementId || "" }, "*");
  }, 250);
}
function requestRender() {
  if (stage?.viewer?.requestRender) stage.viewer.requestRender();
  else if (stage?.viewer?.render) stage.viewer.render();
}
function normalizeViewMatrix(value) {
  const raw = Array.isArray(value)
    ? value
    : Array.isArray(value?.elements)
      ? value.elements
      : (typeof value?.toArray === "function" ? value.toArray() : []);
  const matrix = raw.map(Number);
  return matrix.length === 16 && matrix.every(Number.isFinite) ? matrix : null;
}
// The view is only reported once the structure is loaded and fitted at a real size. Asked earlier (every autosave
// asks each viewer, also one still loading on a hidden slide) it was the empty stage's view, looking at the origin,
// and that was saved: on the next load the molecule sat off in a corner of its box.
function getViewState() {
  if (!component || !initialOrientation || fittedWhileCollapsed) return null;
  const orientation = normalizeViewMatrix(stage?.viewerControls?.getOrientation?.());
  return orientation ? { orientation } : null;
}
// A saved view centred exactly on the origin, for a structure whose centre is elsewhere, is such an empty-stage view
// (saved by older versions): it is not applied, and the molecule is fitted instead.
function isEmptyStageView(orientation) {
  if (!orientation || orientation.slice(12, 15).some(value => Math.abs(value) > 1e-6)) return false;
  try {
    const centre = component?.structure?.center || component?.structure?.getCenter?.();
    return Boolean(centre) && Math.hypot(centre.x, centre.y, centre.z) > 1;
  } catch (_err) {
    return false;
  }
}
function applyViewState(viewState) {
  const orientation = normalizeViewMatrix(viewState?.orientation);
  const controls = stage?.viewerControls;
  if (!orientation || !controls || isEmptyStageView(orientation)) return false;
  try {
    if (typeof controls.orient === "function") {
      let matrix = orientation;
      const Matrix4 = window.NGL?.Matrix4 || window.THREE?.Matrix4;
      if (Matrix4) {
        matrix = new Matrix4();
        if (typeof matrix.fromArray === "function") matrix.fromArray(orientation);
        else matrix.elements = orientation.slice();
      }
      controls.orient(matrix);
    } else if (typeof controls.setOrientation === "function") {
      controls.setOrientation(orientation);
    } else {
      return false;
    }
    requestRender();
    return true;
  } catch (_err) {
    return false;
  }
}
function scheduleViewStateBroadcast() {
  if (viewStateBroadcastTimer) window.clearTimeout(viewStateBroadcastTimer);
  viewStateBroadcastTimer = window.setTimeout(() => {
    viewStateBroadcastTimer = null;
    tools?.layoutLabels();
    window.parent.postMessage({
      type: "pptmaker:molecule:view-state-changed",
      elementId: payload.elementId || "",
      viewState: getViewState(),
    }, "*");
  }, 180);
}
// While a picture is drawn (in tiles, over several frames) the viewer keeps the size it was given for it: a resize
// in between (the page reporting a new scale, or the frame's own resize) put a hidden viewer back to 0 x 0 and NGL
// failed drawing its next tile. Resizes asked for meanwhile happen once the picture is done.
let loading = true;
let snapshotting = false;
let resizeAfterSnapshot = false;
function resizeViewer() {
  if (snapshotting) {
    resizeAfterSnapshot = true;
    return;
  }
  if (!stage || resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    if (stage.handleResize) stage.handleResize();
    refitIfFittedCollapsed();
    requestRender();
  });
}
// The first view: fitted to the molecule, then the saved turn and zoom on top.
let fittedWhileCollapsed = false;
// Fit to what is drawn. NGL fits every atom, so the crystal waters and ions of a PDB entry (not drawn) set the
// zoom, and a protein came out a third of its box: small, and drawn with few pixels.
function fitStructure(duration = 0) {
  const shown = "not (water or ion)";
  let sele = "";
  try {
    if (component.structure.getView(new NGL.Selection(shown)).atomCount > 0) sele = shown;
  } catch (_err) { /* fit everything */ }
  const box = scaleClipToStructure(sele);
  if (sele) component.autoView(sele, duration);
  else component.autoView(duration);
  if (box && !duration) fitBoxWithAtoms(box);
}
// A small molecule (under 8 Å): NGL's fit, made for proteins, either left it a speck (with its 10 Å margin) or cut
// off the balls round its outermost atoms (it fits atom centres). Its bounding sphere, with an atom's drawn radius
// added, fills about 90 % of the view instead, and stays inside it however the molecule is turned. Larger structures
// keep NGL's fit.
function fitBoxWithAtoms(box) {
  const extent = ["x", "y", "z"].map(axis => box.max[axis] - box.min[axis]);
  if (Math.max(...extent) >= 8) return;
  const radius = 0.5 * Math.hypot(...extent) + 0.6;
  const viewer = stage.viewer;
  const halfFov = ((viewer.perspectiveCamera?.fov || 40) * Math.PI) / 360;
  // NGL's fov is vertical; a box narrower than it is tall fits the width.
  const aspect = Math.min(1, viewer.width / Math.max(1, viewer.height));
  const distance = radius / 0.9 / aspect / Math.tan(halfFov);
  if (Number.isFinite(distance) && distance > 0) stage.viewerControls.distance(distance);
}
// NGL keeps the camera's near plane a fixed 10 Å (clipDist) in front of it and adds those 10 Å to the distance it
// fits at: nothing for a protein, but most of the distance for a small molecule, which then filled a fifth of its box
// (moved closer, it was cut off by that plane). For a small molecule (under 8 Å) the margin is a quarter of its size
// (at least 0.5 Å); larger structures keep 10 Å. Returns the structure's box (null if it could not be measured).
function scaleClipToStructure(sele) {
  try {
    const box = sele ? component.structure.getBoundingBox(new NGL.Selection(sele)) : component.structure.getBoundingBox();
    const size = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    const clipDist = size < 8 ? Math.max(0.5, size / 4) : 10;
    if (Number.isFinite(clipDist) && stage.parameters?.clipDist !== clipDist) stage.setParameters({ clipDist });
    return Number.isFinite(size) ? box : null;
  } catch (_err) {
    return null;
  }
}
function fitInitialView() {
  if (!component) return;
  fitStructure(0);
  initialOrientation = stage.viewerControls?.getOrientation?.()?.clone?.() || null;
  if (applyViewState(payload.viewState)) {
    setTimeout(() => applyViewState(payload.viewState), 80);
  }
  // Fitted on a hidden slide (0 x 0): the fit is wrong for the real size, so fit again once there is one.
  fittedWhileCollapsed = (stage.viewer?.width || 0) < 8 || (stage.viewer?.height || 0) < 8;
}
function refitIfFittedCollapsed() {
  if (!fittedWhileCollapsed || (stage.viewer?.width || 0) < 8 || (stage.viewer?.height || 0) < 8) return;
  fittedWhileCollapsed = false;
  fitInitialView();
}
function normalizeSelectionItems(value) {
  const items = String(value || "").split(/[,;|]/).map(item => item.trim()).filter(Boolean);
  return items.flatMap(item => {
    const range = item.match(/^(-?\\d+)\\s*-\\s*(-?\\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || Math.abs(end - start) > 10000) return [item];
      const step = start <= end ? 1 : -1;
      const values = [];
      for (let next = start; step > 0 ? next <= end : next >= end; next += step) values.push(String(next));
      return values;
    }
    return [item];
  }).filter(Boolean);
}
function parseSelection(query) {
  const q = String(query || "").trim();
  if (!q || /^all$/i.test(q)) return "all";
  const lower = q.toLowerCase();
  if (lower === "protein") return "protein";
  if (lower === "ligand") return "ligand";
  if (lower === "water" || lower === "solvent") return "water";
  if (lower === "backbone") return "backbone";
  if (lower === "sidechain") return "sidechainAttached";
  const selectors = [];
  const parts = q.split(/\\s+(?:and|&)\\s+/i).map(part => part.trim()).filter(Boolean);
  for (const part of parts.length ? parts : [q]) {
    let m = part.match(/^(?:chain|ch)\\s*[:=]?\\s*(.+)$/i);
    if (m) {
      const chains = normalizeSelectionItems(m[1]).map(value => ":" + value.replace(/^:/, ""));
      if (chains.length) selectors.push(chains.length === 1 ? chains[0] : "(" + chains.join(" or ") + ")");
      continue;
    }
    m = part.match(/^(?:residue\\s+name|resname|resn)\\s*[:=]?\\s*(.+)$/i);
    if (m) {
      const names = normalizeSelectionItems(m[1]).map(value => value.toUpperCase());
      if (names.length) selectors.push(names.length === 1 ? names[0] : "(" + names.join(" or ") + ")");
      continue;
    }
    m = part.match(/^(?:residue|resid|resi)\\s*[:=]?\\s*(.+)$/i);
    if (m) {
      const residues = normalizeSelectionItems(m[1]);
      if (residues.length) selectors.push(residues.length === 1 ? residues[0] : "(" + residues.join(" or ") + ")");
      continue;
    }
    m = part.match(/^(?:atom(?!index)|name)\\s*[:=]?\\s*(.+)$/i);
    if (m) {
      const atoms = normalizeSelectionItems(m[1]).map(value => "." + value.replace(/^\\./, "").toUpperCase());
      if (atoms.length) selectors.push(atoms.length === 1 ? atoms[0] : "(" + atoms.join(" or ") + ")");
      continue;
    }
    m = part.match(/^(?:element|elem)\\s*[:=]?\\s*(.+)$/i);
    if (m) {
      const elements = normalizeSelectionItems(m[1]).map(value => "_" + value.replace(/^_/, ""));
      if (elements.length) selectors.push(elements.length === 1 ? elements[0] : "(" + elements.join(" or ") + ")");
      continue;
    }
    m = part.match(/^(?:serial|index|atomindex)\\s*[:=]?\\s*(.+)$/i);
    if (m) {
      const indices = normalizeSelectionItems(m[1]);
      if (indices.length) selectors.push(indices.length === 1 ? "@" + indices[0] : "(" + indices.map(value => "@" + value).join(" or ") + ")");
      continue;
    }
    selectors.push(part);
  }
  // NGL has no word for a loop. Expand it wherever it stands, as in "helix or loop",
  // but not in names such as :loop, .loop or [loop].
  return selectors.length ? selectors.join(" and ").replace(/β-sheet/gi, "sheet")
    .replace(/(^|[\\s(])loop(?=$|[\\s)])/gi, "$1(protein and not (helix or sheet))") : "all";
}
window.addEventListener("message", event => {
  const message = event.data;
  if (event.source !== window.parent || message?.type !== "pptmaker:molecule:selection" || !component) return;
  const query = message.query;
  let count = 0;
  try {
    const selection = new NGL.Selection(parseSelection(query));
    if (selection.selection?.error) count = null;
    else component.structure.eachAtom(() => count++, selection);
  } catch (_err) {
    count = null;
  }
  window.parent.postMessage({ type: "pptmaker:molecule:selection-count", elementId: payload.elementId, query, count }, "*");
});
// Each residue has a secondary structure from the file's records or from DSSP (assignStructure).
// Use the same groups for the ribbon profile, colours and inspector.
function secondaryType(residue) {
  if (!residue.isProtein()) return "";
  if (residue.isHelix()) return "Helix";
  if (residue.isSheet()) return "β-sheet";
  return "Loop";
}

// NGL samples the backbone at "steps" intervals per residue. A profile holds until
// the secondary structure changes (showStructure).
let ribbonProfiles = new WeakMap();
function ribbonProfile(polymer, steps, changes) {
  const count = polymer.residueCount, cyclic = polymer.isCyclic;
  const residue = polymer.structure.getResidueProxy();
  const typeOf = r => changes?.get(r.index) || secondaryType(r);
  const types = Array.from({length: count}, (_, i) => {
    residue.index = polymer.residueIndexStart + i;
    return typeOf(residue);
  });
  // A layer or a hidden range can cut a strand short. Only place an arrow
  // at a real strand end, never at the selection boundary.
  const next = residue.getNextConnectedResidue();
  const continues = !cyclic && next && !assigner.chainBreaks.has(next.index) && typeOf(next) === "β-sheet";
  const typeAt = i => types[cyclic ? (i + count) % count : i];
  const samples = (cyclic ? count : count - 1) * steps + 1;
  const loop = 0.26;
  const cylinders = [], style = payload.playback.helixStyle;
  if (style === "cylinder") {
    for (let i = 0; i < count; i++) {
      if (types[i] !== "Helix") continue;
      const start = i;
      while (types[i + 1] === "Helix") i++;
      if (i - start >= 4) cylinders.push([start, i]);
    }
  }
  const round = new Uint8Array(count);
  for (const [start, end] of cylinders) round.fill(1, start, end + 1);
  const widths = new Float32Array(samples).fill(loop);
  const depths = new Float32Array(samples).fill(loop);
  for (let i = 0; i < samples; i++) {
    const x = i / steps, index = Math.round(x), type = typeAt(index);
    if (!type || type === "Loop") continue;
    // Ease into a flat ribbon across the half-residue colour boundary.
    const sheet = type === "β-sheet";
    let blend = 1;
    if (typeAt(index - 1) !== type && (index > 0 || cyclic)) blend = Math.min(1, (x - index + 0.5) / 0.38);
    if (!sheet && typeAt(index + 1) !== type && (index < count - 1 || cyclic)) {
      blend = Math.min(blend, (index + 0.5 - x) / 0.38);
    }
    const cylinder = round[index % count];
    widths[i] = loop + blend * ((sheet ? 1.08 : cylinder ? 1.65 : 1.2) - loop);
    depths[i] = loop + blend * ((sheet || style === "ribbon" ? 0.21 : cylinder ? 1.65 : 0.57) - loop);
    if (!sheet) continue;

    // Flare at the shoulder, then taper towards the C terminus. A single
    // isolated bridge has no strand direction to mark.
    const last = typeAt(index + 1) !== type ? index : index + 1;
    if (last === count - 1 && continues) continue;
    if (typeAt(last + 1) === type || typeAt(last - 1) !== type) continue;
    const tip = last + (!cyclic && last === count - 1 ? 0 : 0.5);
    const distance = tip - x;
    if (distance < 1.15) widths[i] = loop + (1.98 - loop) * distance / 1.15;
    else if (distance < 1.25) widths[i] = 1.08 + 0.9 * (1.25 - distance) / 0.1;
  }
  return { widths, depths, cylinders };
}

// Move complete helical turns onto their local axis, leaving the connecting
// loops and the underlying atom positions alone. The axis may bend: helices
// that touch, kinks and coiled coils would leave a single straight rod far from
// the backbone. Short turns keep a rounded ribbon profile. Each entry of parts is
// [spans, share]. Interpolation mixes this frame's helices with the next one's.
function followHelixAxes(spline, parts, steps) {
  const position = spline.getPosition();
  const axes = spline.getSubdividedOrientation();
  const shift = new Float32Array(position.length), heading = new Float32Array(position.length);
  const strength = new Float32Array(position.length / 3);
  for (const [spans, share] of parts) for (const [start, end] of spans) {
    // Averages over a turn suppress the C-alpha spiral.
    const centers = [];
    for (let i = start; i + 3 <= end; i++) {
      const sum = [0, 0, 0];
      for (let j = i; j < i + 4; j++) for (let d = 0; d < 3; d++) sum[d] += position[3 * j * steps + d] / 4;
      centers.push(sum);
    }
    // Blend out to the original trace over half a residue on either side.
    for (let i = Math.max(0, Math.ceil((start - 0.5) * steps)); i <= (end + 0.5) * steps && i < strength.length; i++) {
      const x = i / steps, weight = share * Math.min(1, 1 + 2 * Math.min(x - start, end - x));
      if (weight <= 0) continue;
      // A line fitted to the nearby averages gives the axis and its direction,
      // also beyond the first and last average.
      const at = Math.max(0, Math.min(centers.length - 1, x - start - 1.5));
      const from = Math.max(0, Math.ceil(at - 6)), to = Math.min(centers.length - 1, Math.floor(at + 6));
      let total = 0, mean = 0, spread = 0;
      const middle = [0, 0, 0], slope = [0, 0, 0], near = k => Math.exp(-((k - at) ** 2) / 8);
      for (let k = from; k <= to; k++) {
        const w = near(k);
        total += w;
        mean += w * k;
        for (let d = 0; d < 3; d++) middle[d] += w * centers[k][d];
      }
      mean /= total;
      for (let k = from; k <= to; k++) {
        const w = near(k) * (k - mean);
        spread += w * (k - mean);
        for (let d = 0; d < 3; d++) slope[d] += w * centers[k][d];
      }
      const length = Math.hypot(...slope) || 1;
      for (let d = 0; d < 3; d++) {
        const point = middle[d] / total + slope[d] / spread * (x - start - 1.5 - mean);
        shift[3 * i + d] += weight * (point - position[3 * i + d]);
        heading[3 * i + d] += weight * slope[d] / length;
      }
      strength[i] += weight;
    }
  }
  const tangent = new NGL.Vector3(), normal = new NGL.Vector3(), binormal = new NGL.Vector3();
  for (let i = 0; i < strength.length; i++) {
    if (!strength[i]) continue;
    for (let d = 3 * i; d < 3 * i + 3; d++) {
      position[d] += shift[d];
      tangent.setComponent(d % 3, axes.tangent[d] * (1 - strength[i]) + heading[d]);
    }
    // In a helix the ribbon's thin direction points away from the axis, so it
    // stays well defined and turns smoothly from the loops into the tube.
    tangent.normalize();
    binormal.fromArray(axes.binormal, 3 * i).addScaledVector(tangent, -binormal.dot(tangent)).normalize();
    if (!tangent.lengthSq() || !binormal.lengthSq()) continue;
    const flip = normal.crossVectors(tangent, binormal).dot(new NGL.Vector3().fromArray(axes.normal, 3 * i)) < 0;
    if (flip) normal.negate();
    tangent.toArray(axes.tangent, 3 * i);
    normal.toArray(axes.normal, 3 * i);
    binormal.toArray(axes.binormal, 3 * i);
  }
  spline.getSubdividedPosition = () => ({ position });
  spline.getSubdividedOrientation = () => axes;
}
function registerSecondaryCartoon() {
  // Keep NGL's continuous backbone spline, picking IDs and trajectory updates.
  // A single aspect ratio flattens loops too. Scale the two cross-section axes
  // separately in Å before NGL builds the mesh. Leave nucleic acids unchanged.
  class SecondaryCartoon extends NGL.CartoonRepresentation {
    updateData(what, data) {
      // Refresh the vertex colours together with the geometry, including
      // the first exact frame after interpolation stops.
      if (what?.position) {
        const mixing = Boolean(preview?.changes);
        if (mixing || this.wasMixing) what = { ...what, color: true };
        this.wasMixing = mixing;
      }
      super.updateData(what, data);
    }
    getAspectRatio(polymer) {
      return polymer.isProtein() ? 1 : super.getAspectRatio(polymer);
    }
    getSpline(polymer) {
      const spline = super.getSpline(polymer);
      if (!polymer.isProtein()) return spline;
      if (!ribbonProfiles.has(polymer)) ribbonProfiles.set(polymer, ribbonProfile(polymer, this.subdiv));
      const { widths, depths, cylinders } = ribbonProfiles.get(polymer);
      const mix = preview?.changes ? preview.weight : 0;
      if (mix && !preview.profiles.has(polymer)) {
        preview.profiles.set(polymer, ribbonProfile(polymer, this.subdiv, preview.changes));
      }
      const target = mix && preview.profiles.get(polymer);
      if (cylinders.length || target?.cylinders?.length) {
        followHelixAxes(spline, target ? [[cylinders, 1 - mix], [target.cylinders, mix]] : [[cylinders, 1]], this.subdiv);
      }
      const orientation = spline.getSubdividedOrientation.bind(spline);
      spline.getSubdividedOrientation = () => {
        const axes = orientation();
        for (let i = 0; i < widths.length; i++) {
          const width = target ? widths[i] + (target.widths[i] - widths[i]) * mix : widths[i];
          const depth = target ? depths[i] + (target.depths[i] - depths[i]) * mix : depths[i];
          for (let j = i * 3; j < i * 3 + 3; j++) {
            axes.normal[j] *= width;
            axes.binormal[j] *= depth;
          }
        }
        return axes;
      };
      // Width and depth already include the default size. Keep the user’s
      // layer thickness as a multiplier (0.7 is the standard cartoon scale).
      spline.getSubdividedSize = params => ({ size: new Float32Array(widths.length).fill(params.scale / 0.7) });
      return spline;
    }
  }
  NGL.RepresentationRegistry.add("sf-secondary", SecondaryCartoon);
}
function representationKind(kind, color) {
  if (kind === "cartoon" && color === "secondary") return "sf-secondary";
  if (kind === "stick") return "licorice";
  if (kind === "sphere") return "spacefill";
  if (kind === "surface") return "surface";
  if (kind === "line") return "line";
  return "cartoon";
}
const schemes = new Map();
function schemeFor(base, shaded) {
  const key = base + (shaded ? "-shade" : "");
  if (schemes.has(key)) return schemes.get(key);
  const registry = NGL.ColormakerRegistry;
  const palette = [0x56b4e9,0xe69f00,0x009e73,0xcc79a7,0xf0e442,0x0072b2,0xd55e00];
  const id = registry.addScheme(function(params) {
    const plain = registry.getScheme({ ...params, scheme: base === "secondary" ? "element" : base });
    const rgb = hex => parseInt(hex.slice(1), 16);
    const colors = { "Helix": rgb(payload.playback.helixColor), "β-sheet": rgb(payload.playback.sheetColor), "Loop": rgb(payload.playback.loopColor) };
    this.atomColor = atom => {
      let rgb = base === "accessible" ? palette[atom.chainIndex % palette.length]
        : base === "secondary" ? colors[secondaryType(atom)] ?? plain.atomColor(atom) : plain.atomColor(atom);
      if (base === "secondary" && preview?.weight && preview.changes) {
        const target = colors[preview.changes.get(atom.residueIndex)];
        if (target !== undefined) {
          const channel = shift => Math.round(((rgb >> shift) & 255) * (1 - preview.weight) +
            ((target >> shift) & 255) * preview.weight);
          rgb = (channel(16) << 16) | (channel(8) << 8) | channel(0);
        }
      }
      if (!shaded) return rgb;
      // Approximate ambient occlusion from local packing and shade contacts
      // under a fixed directional light. Sample once when building the mesh.
      const st = component.structure, store = st.atomStore;
      let occlusion = 0;
      st.spatialHash?.within(atom.x, atom.y, atom.z, 6).forEach(j => {
        if (j === atom.index) return;
        const x = store.x[j]-atom.x, y = store.y[j]-atom.y, z = store.z[j]-atom.z;
        const d = Math.sqrt(x*x+y*y+z*z);
        occlusion += (1-d/6) * (1 + Math.max(0, (y+z-x)/(1.732*d || 1)));
      });
      const f = 1 - Math.min(0.42, occlusion * 0.014);
      return ((rgb >> 16)*f << 16) | (((rgb >> 8)&255)*f << 8) | ((rgb&255)*f | 0);
    };
  }, key);
  schemes.set(key,id);
  return id;
}
function colorParams(color, customHex) {
  if (color === "accessible" || color === "secondary") return { colorScheme: schemeFor(color, false) };
  if (color === "custom") return { color: customHex || "#6366f1" };
  if (color === "chain") return { colorScheme: "chainid" };
  if (color === "amino") return { colorScheme: "resname" };
  if (color === "ssJmol") return { colorScheme: "sstruc" };
  if (color === "spectrum") return { colorScheme: "residueindex" };
  return { colorScheme: "element" };
}
function representationParams(kind, color, customHex, selection, layerOptions = {}) {
  const params = { sele: selection || "all", quality: meshQuality(kind), ...colorParams(color, customHex) };
  const radius = layerOptions.radius;
  const opacity = layerOptions.opacity;
  if (kind === "surface") {
    params.opacity = opacity == null ? 0.68 : Math.max(0.02, Math.min(1, opacity));
    params.useWorker = false;
    if (color !== "custom") params.color = "#ffffff";
  }
  if (kind === "sphere") params.radiusScale = radius == null ? 0.35 : Math.max(0.01, Math.min(5, radius));
  if (kind === "stick") params.radius = radius == null ? 0.18 : Math.max(0.01, Math.min(5, radius));
  if (kind === "line") params.linewidth = radius == null ? 2 : Math.max(1, Math.min(20, radius));
  // Cartoon "size" is a thickness relative to the normal one. It used to be NGL's absolute radius, so a new
  // cartoon layer (size 1) came out as a thick tube over the thin default cartoon.
  if (kind === "cartoon") {
    params.radiusScale = 0.7 * (radius == null ? 1 : Math.max(0.1, Math.min(3, radius)));
    params.aspectRatio = 5;
    if (color === "secondary") params.smoothSheet = true;
  }
  return params;
}
// How fine the drawn mesh is. "medium" left visible facets on cartoons and spheres of ordinary proteins; large
// structures still get a lighter mesh, or the first drawing takes seconds and turning the molecule stutters.
// Surfaces are built on this thread, so they step down sooner.
function meshQuality(kind = "") {
  if (payload.playback.quality === "publication") return "high";
  const atoms = structureAtomCount();
  const limit = kind === "surface" ? 5000 : 15000;
  if (atoms <= limit) return "high";
  return atoms <= limit * 2 ? "medium" : "low";
}
function structureAtomCount() {
  return Number(component?.structure?.atomCount || 0);
}
function structureResidueCount() {
  return Number(component?.structure?.residueStore?.count || component?.structure?.residueCount || 0);
}
// How many chain positions (protein C-alpha or nucleic-acid P atoms) the structure has: a cartoon needs a chain.
function structureChainLength() {
  try {
    return Number(component.structure.getView(new NGL.Selection("polymer and (.CA or .P)")).atomCount || 0);
  } catch (_err) {
    return 0;
  }
}
function excluding(selection, others) {
  const list = others.filter(Boolean);
  if (!list.length) return selection;
  const out = list.map(item => "(" + item + ")").join(" or ");
  return selection === "all" ? "not (" + out + ")" : "(" + selection + ") and not (" + out + ")";
}
// What to draw: the base style for the whole structure, then each layer for its selection. Where a layer has the
// same style as the base (or a later layer of that style overlaps it), the earlier one leaves those atoms to it,
// so a "cartoon of chain A in red" recolours chain A instead of drawing a second cartoon in the same place.
// Hidden layers take their atoms out of everything.
function representationPlan() {
  let kind = payload.defaultStyle || "cartoon";
  let color = payload.defaultColor || "spectrum";
  const atoms = structureAtomCount();
  // A cartoon of something with no chain (a ligand, a small molecule from an .sdf/.xyz/.mol2 file) draws nothing,
  // which left an empty black box. Those are shown as sticks coloured by element.
  const smallMolecule = kind === "cartoon" && atoms > 0 && (atoms < 20 || structureChainLength() < 4);
  if ((kind === "surface" && atoms > 120000) || smallMolecule) {
    kind = atoms > 120000 ? "line" : "stick";
    if (smallMolecule && (color === "spectrum" || color === "secondary")) color = "default";
  }
  const isolate = payload.playback.isolate;
  document.getElementById("mol-hint").textContent = "";
  if (isolate) {
    const st = component.structure;
    let sele = isolate;
    if (isolate === "site") {
      const near = st.getAtomSetWithinSelection(new NGL.Selection("ligand"), 5);
      const indices = [];
      st.getAtomSetWithinGroup(near).forEach(i => indices.push(i));
      sele = indices.length ? "@" + indices.join(",") : "none";
    }
    if (sele !== "none" && st.getAtomIndices(new NGL.Selection(sele)).length) {
      const style = isolate === "protein" && !smallMolecule ? "cartoon" : isolate === "water" ? "sphere" : "stick";
      return [[representationKind(style, color), representationParams(style, isolate === "protein" ? color : "default", null, sele)]];
    }
    document.getElementById("mol-hint").textContent = "No matching atoms. Showing all layers.";
  }
  const layers = (Array.isArray(payload.layers) ? payload.layers : []).filter(layer => layer.visible !== false).map(layer => ({ ...layer, sele: parseSelection(layer.selectionQuery || "all") }));
  const hidden = layers.filter(layer => layer.kind === "hidden").map(layer => layer.sele);
  const shown = layers.filter(layer => layer.kind !== "hidden");
  const plan = [];
  const base = excluding("all", [...hidden, ...shown.filter(layer => layer.kind === kind).map(layer => layer.sele)]);
  if (smallMolecule) {
    // Balls and sticks, each atom as large as its element (a third of its van der Waals radius; bonds a tenth): as thin sticks an
    // atom with no bond found (lead and iodide in a perovskite, an ion, a metal centre) was only a dot, and a crystal
    // looked like scattered specks.
    const { radius: _fixedStickRadius, ...stickParams } = representationParams("stick", color, null, base);
    plan.push(["ball+stick", { ...stickParams, radiusType: "vdw", radiusScale: 0.1, aspectRatio: 3.2 }]);
  } else {
    plan.push([representationKind(kind, color), representationParams(kind, color, null, base)]);
  }
  if (kind === "cartoon") {
    // Ligands and cofactors bound to the chain would otherwise be invisible; metal ions too (the two zinc ions of a
    // metallo-β-lactamase were not drawn, and its drug was a thin line under the cartoon). Balls and sticks, and ions
    // as spheres, so the bound part of the picture can be seen from the back of the room.
    if (payload.playback.surfaceOpacity) {
      plan.push(["surface", representationParams("surface", "custom", "#94a3b8", excluding("protein", hidden),
        { opacity: payload.playback.surfaceOpacity / 100 })]);
    }
    plan.push(["ball+stick", { sele: excluding("ligand", hidden), colorScheme: "element", radius: 0.28, aspectRatio: 1.7, quality: meshQuality() }]);
    plan.push(["spacefill", { sele: excluding("ion", hidden), colorScheme: "element", radiusScale: 0.55, quality: meshQuality() }]);
  }
  if ((kind === "line" || kind === "stick") && !smallMolecule) {
    plan.push(["spacefill", { sele: excluding("water", hidden), color: "#38bdf8", opacity: 0.72, radiusScale: 0.18, quality: meshQuality() }]);
  }
  shown.forEach((layer, index) => {
    const later = shown.slice(index + 1).filter(other => other.kind === layer.kind).map(other => other.sele);
    const sele = excluding(layer.sele, [...hidden, ...later]);
    plan.push([representationKind(layer.kind, layer.colorScheme), { ...representationParams(layer.kind, layer.colorScheme, layer.customColor, sele, layer), sele }]);
  });
  return plan;
}
let drawnPlanKey = "";
let initialOrientation = null;
let representationJob = null;
let representationAgain = false;
// Rebuilds the drawing only when what is drawn changes (a new name or background used to redraw everything),
// one rebuild at a time, and adds the new representations before removing the old ones: no blank frame.
async function applyRepresentations() {
  if (!component) return;
  if (representationJob) {
    representationAgain = true;
    return representationJob;
  }
  representationJob = (async () => {
    do {
      representationAgain = false;
      const plan = representationPlan();
      const quality = payload.playback.quality;
      const { helixStyle, helixColor, sheetColor, loopColor, outline } = payload.playback;
      const key = JSON.stringify([quality, plan, helixStyle, helixColor, sheetColor, loopColor, outline]);
      if (key === drawnPlanKey) continue;
      // New ones first, then the old ones go, in the same task: the picture never shows nothing in between.
      // (Hidden representations are only built when shown, which made the first drawing of a large file slower.)
      stage.setParameters(quality === "publication" ? { sampleLevel: 2, lightIntensity: 1.35, ambientIntensity: 0.48 }
        : quality === "studio" ? { sampleLevel: 1, lightIntensity: 1.6, ambientIntensity: 0.42 }
        : { sampleLevel: 0, lightIntensity: 1.2, ambientIntensity: 0.3 });
      if (quality === "studio") for (const [, params] of plan) {
        if (params.colorScheme) params.colorScheme = schemeFor(params.colorScheme, true);
      }
      const old = (component.reprList || []).slice();
      for (const [type, params] of plan) {
        component.addRepresentation(type, params);
        if (type === "sf-secondary" && outline) {
          const { colorScheme, ...shape } = params;
          component.addRepresentation(type, { ...shape, color: "#111827", side: "back",
            radiusScale: params.radiusScale * 1.09, disablePicking: true });
        }
      }
      old.forEach(repr => component.removeRepresentation(repr));
      tools?.draw();
      drawnPlanKey = key;
      requestRender();
      announceDrawn();
      // Frames are not drawn in a viewer on a hidden slide, so do not wait for one there: loading stopped at
      // "Drawing…" and never fitted the camera or applied the saved view.
      await new Promise(resolve => { requestAnimationFrame(resolve); setTimeout(resolve, 100); });
    } while (representationAgain);
  })();
  try {
    await representationJob;
  } finally {
    representationJob = null;
  }
}
// Back to the view the molecule was loaded with: its turn as well as its zoom (autoView alone kept the turn).
function resetView(duration = 400) {
  if (!component) return;
  if (initialOrientation && stage.animationControls?.orient) stage.animationControls.orient(initialOrientation, duration);
  else fitStructure(duration);
  requestRender();
  window.setTimeout(scheduleViewStateBroadcast, duration + 30);
}
function updateStatus() {
  if (!component) return;
  const count = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  setStatus((payload.name || "Molecule") + " · " + count(structureAtomCount(), "atom") + " · " + count(structureResidueCount(), "residue") + (frameCount > 1 ? " · " + count(frameCount, "frame") : ""));
}
function applySpin() {
  if (!stage) return;
  stage.setSpin(Boolean(!snapshotting && lifecycleActive && spinRequested));
  presentRotateBtn.setAttribute("aria-pressed", String(spinRequested));
  presentRotateBtn.textContent = spinRequested ? "Stop rotation" : "Rotate";
  requestRender();
}
// A viewer that another one on the slide is playing: its button says Pause, and stops them both.
let following = false;
function stop(options = {}) {
  restoreFrame();
  const wasPlaying = timer !== null;
  resumeTrajectoryOnActive = Boolean(wasPlaying && options.remember);
  following = false;
  if (timer !== null) cancelAnimationFrame(timer);
  timer = null;
  // An in-flight NGL load can finish, but paused/hidden slides must not drain queued requests.
  if (!options.keepPending) pendingFrame = null;
  if (playBtn) playBtn.textContent = "Play";
  playBtn.setAttribute("aria-pressed", "false");
  if (frameCount > 1) announceDrawn();
  if (wasPlaying) tools?.updateFrame();
  if (wasPlaying && !options.keepPending && !options.quiet) broadcastFrame();
}
function rangeStart() { return Math.min(frameCount, payload.playback.first || 1) - 1; }
function rangeEnd() { return Math.max(rangeStart(), Math.min(frameCount, payload.playback.last || frameCount) - 1); }
function terminalFrame() { return direction < 0 ? rangeStart() : rangeEnd(); }
function updateRange() {
  frameInput.min = rangeStart();
  frameInput.max = rangeEnd();
  frameNumber.min = rangeStart() + 1;
  frameNumber.max = rangeEnd() + 1;
  playBtn.disabled = rangeStart() === rangeEnd();
  frameLabel.textContent = "/ " + frameCount;
  tools?.updateViews();
  queueMicrotask(() => timeline?.refresh());
}
function syncFrameControls() {
  if (frameInput) {
    frameInput.value = String(currentFrame);
    frameInput.setAttribute("aria-valuetext", "Frame " + (currentFrame + 1) + " of " + frameCount);
  }
  if (frameLabel) frameLabel.textContent = "/ " + frameCount;
  if (document.activeElement !== frameNumber) frameNumber.value = String(currentFrame + 1);
  const time = indexed?.time(sourceIndex(currentFrame));
  timeLabel.hidden = !Number.isFinite(time) || payload.playback.showTime === false;
  if (!timeLabel.hidden) timeLabel.textContent = Number(time.toPrecision(7)) + " ps";
  const original = originalNumber(1) !== 2 || originalNumber(0) !== 1 ? "Source frame " + originalNumber(currentFrame) : "";
  const source = document.getElementById("traj-source");
  source.hidden = !original;
  source.textContent = original ? "File " + originalNumber(currentFrame) : "";
  source.title = original;
  timeline?.draw();
  frameNumber.title = original || "Go to frame";
  frameInput.title = [original, !timeLabel.hidden && timeLabel.textContent].filter(Boolean).join(" · ");
}
const completedFrames = [];
function performanceSummary() {
  if (frameCount < 2) return "";
  const elapsed = completedFrames.at(-1) - completedFrames[0];
  const rate = timer == null && !following ? "Paused" : elapsed > 0 ? ((completedFrames.length - 1) * 1000 / elapsed).toFixed(1) + " FPS" : "Playing";
  let bytes = frameStructures.size * assigner.protein.length;
  for (const i of recent) bytes += trajectory.frameCache[i]?.byteLength || 0;
  const memory = bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / 1048576).toFixed(2) + " MiB";
  return rate + " · " + recent.size + (recent.size === 1 ? " cached frame" : " cached frames") + " · " + memory + " cache";
}
function frameChanged(index) {
  if (!Number.isInteger(Number(index)) || Number(index) < 0) return;
  if ((timer !== null || following) && currentFrame !== Number(index)) {
    completedFrames.push(performance.now());
    if (completedFrames.length > 20) completedFrames.shift();
  }
  currentFrame = Number(index);
  tools?.updateFrame();
  tools?.layoutLabels();
  syncFrameControls();
}
function requestedFrame() {
  return pendingFrame ?? frameRequest?.index ?? currentFrame;
}
function bondUnwrapper(cell) {
  return unwrap ||= moleculeBondUnwrapper(component.structure, reference, textCells[0] || cell, assigner.chainBreaks);
}
// The atoms and coordinates every frame is fitted to, rebuilt only when a setting they depend on changes.
function currentAlignment() {
  const { align, fitSelection, correctPbc } = payload.playback;
  const key = JSON.stringify([align, fitSelection, correctPbc]);
  if (alignment?.key === key) return alignment;
  const find = query => {
    const selection = new NGL.Selection(parseSelection(query));
    return selection.selection.error ? [] : Array.from(component.structure.getAtomIndices(selection));
  };
  let ids = find(fitSelection || "not hydrogen");
  // Solvent diffuses freely, so by default the fit follows only what is left without it.
  if (fitSelection === "not hydrogen") {
    const solute = find("not hydrogen and not water and not ion");
    if (solute.length >= 3) ids = solute;
  }
  let target = reference;
  if (correctPbc && textCells[0]) {
    target = reference.slice();
    bondUnwrapper()(target, textCells[0]);
  }
  const fit = { key, atoms: ids, selectionIndices: ids, reference: target, superpose: Boolean(align && ids.length >= 3),
    coords1: new Float32Array(3 * ids.length), coords2: new Float32Array(3 * ids.length) };
  ids.forEach((atom, i) => fit.coords2.set(target.subarray(3 * atom, 3 * atom + 3), 3 * i));
  return alignment = fit;
}
let applied = null;
function configureTransform() {
  const fit = currentAlignment();
  if (fit === applied) return;
  applied = fit;
  const { selectionIndices, superpose, coords1, coords2 } = fit;
  Object.assign(trajectory, { selectionIndices, superpose, coords1, coords2 });
  document.getElementById("traj-warning").textContent = payload.playback.align && !superpose ? "Alignment needs at least three matching atoms." : "";
  document.getElementById("traj-cell").textContent = "";
  preview = null;
  recent.clear();
  trajectory.frameCache = {};
  trajectory.boxCache = {};
  trajectory.frameCacheSize = 0;
}
function cellOf(i) {
  return indexed ? indexed.box(sourceIndex(i)) : textCells[i];
}
// Never modify an original text frame. NGL and the chart each get their own working copy.
function readCoordinates(i, report = true) {
  const raw = indexed ? indexed.read(sourceIndex(i), decodeXtc) : component.structure.frames[i].slice();
  if (!payload.playback.correctPbc) return raw;
  const box = cellOf(i);
  function correct(xyz, cell) {
    const valid = bondUnwrapper(cell)(xyz, cell);
    if (report) document.getElementById("traj-cell").textContent = valid ? "" : "Bond repair needs bonds and a periodic cell.";
    return xyz;
  }
  return raw instanceof Promise || box instanceof Promise ? Promise.all([raw, box]).then(([x,b]) => correct(x,b)) : correct(raw, box);
}
async function processedCoordinates(i) {
  const xyz = checkCoordinates(await readCoordinates(i, false), i);
  const fit = currentAlignment();
  if (fit.superpose) fitToReference.call(fit, xyz);
  return xyz;
}
// The next frame with every atom at its periodic image nearest to where it is drawn now. An atom that leaves
// through one side of the cell then moves a little, instead of sweeping across to the other side.
async function nextCoordinates(job, from) {
  const i = job.index;
  const xyz = checkCoordinates(await readCoordinates(i, false), i);
  const cell = await cellOf(i);
  // Preview just the visual transition. Picking, searches and selections
  // continue to use the last confirmed frame's unmodified DSSP assignment.
  if (job === preview && assigner.residues && component.reprList.some(r => r.repr.smoothSheet)) {
    if (!frameStructures.has(i)) cacheStructure(i, xyz, payload.playback.correctPbc ? null : cell);
    const codes = frameStructures.get(i);
    const changes = new Map();
    assigner.protein.forEach((r, k) => {
      if (component.structure.residueStore.sstruc[r] === codes[k]) return;
      const code = String.fromCharCode(codes[k]);
      changes.set(r, code === "e" ? "β-sheet" : code === "l" ? "Loop" : "Helix");
    });
    if (changes.size) {
      job.changes = changes;
      job.profiles = new WeakMap();
    }
  }
  const fit = currentAlignment();
  // The cell turns with the fitted atoms: its corners are fitted along with them.
  const all = new Float32Array(xyz.length + 12);
  all.set(xyz);
  if (cell) all.set(cell, xyz.length + 3);
  if (fit.superpose) fitToReference.call(fit, all);
  const next = all.subarray(0, xyz.length), corner = all.subarray(xyz.length);
  const nearest = cell && moleculeNearestImage(Array.from({ length: 9 }, (_, k) => corner[3 + k] - corner[k % 3]));
  if (nearest) for (let a = 0; a < next.length; a += 3) nearest(next, a, from, a);
  return next;
}
function restoreFrame() {
  preview = null;
  if (blended && trajectory?.frameCache[currentFrame]) component.structure.updatePosition(trajectory.frameCache[currentFrame]);
  blended = null;
}
function interpolate(fraction) {
  if (!payload.playback.smooth || currentFrame === terminalFrame() || snapshotting || frameRequest) return;
  const next = currentFrame + direction, from = trajectory.frameCache[currentFrame];
  if (!from) return;
  if (!preview || preview.index !== next) {
    const job = preview = { index: next };
    nextCoordinates(job, from).then(xyz => { job.xyz = xyz; }).catch(() => {});
  }
  const to = preview.xyz;
  if (!to) return;
  preview.weight = fraction;
  blended ||= new Float32Array(from.length);
  for (let i = 0; i < from.length; i++) blended[i] = from[i] + (to[i] - from[i]) * fraction;
  component.structure.updatePosition(blended);
}
async function loadPendingFrame() {
  if (snapshotting || frameRequest || pendingFrame === null || !trajectory?.setFrame) return;
  const request = { index: pendingFrame };
  pendingFrame = null;
  frameRequest = request;
  framePanel.setAttribute("aria-busy", "true");
  try {
    restoreFrame();
    configureTransform();
    if (!trajectory.frameCache[request.index] || (assigner.residues && !frameStructures.has(request.index))) {
      const raw = readCoordinates(request.index);
      const xyz = checkCoordinates(raw instanceof Promise ? await raw : raw, request.index);
      const assigned = assignFrame(request.index, xyz);
      if (assigned) await assigned;
      // Cache through NGL so its fit and frame bookkeeping run exactly once.
      if (!trajectory.frameCache[request.index]) trajectory._process(request.index, undefined, xyz, frameCount);
    }
    showStructure(frameStructures.get(request.index));
    trajectory.setFrame(request.index, () => {
      // NGL otherwise retains every visited frame indefinitely.
      recent.delete(request.index);
      recent.add(request.index);
      const limit = Math.max(2, Math.min(8, Math.floor(16777216 / (12 * structureAtomCount()))));
      while (recent.size > limit) {
        const key = recent.values().next().value;
        recent.delete(key);
        delete trajectory.frameCache[key];
        delete trajectory.boxCache[key];
        trajectory.frameCacheSize--;
      }
      if (frameRequest !== request) return;
      frameRequest = null;
      framePanel.setAttribute("aria-busy", "false");
      frameChanged(trajectory.currentFrame);
      if (!rejectedTrajectoryMessage && status.parentElement.classList.contains("is-error")) updateStatus();
      lastFrameTime = performance.now();
      requestRender();
      if (timer === null) announceDrawn();
      if (modeInput.value === "once" && currentFrame === terminalFrame() && pendingFrame === null) stop();
      // Rapid seeks coalesce to one latest target instead of building a frame backlog.
      loadPendingFrame();
    });
  } catch (error) {
    frameRequest = null;
    framePanel.setAttribute("aria-busy", "false");
    stop();
    syncFrameControls();
    setStatus("Could not load trajectory frame: " + (error?.message || error), "error");
  }
}
function setFrame(index) {
  if (!frameCount) return;
  pendingFrame = Math.max(rangeStart(), Math.min(Math.round(Number(index) || 0), rangeEnd()));
  syncFrameControls();
  loadPendingFrame();
}
function broadcastFrame(manual = false) {
  if (!payload.playback.sync || !lifecycleActive || frameCount < 2) return;
  const progress = (requestedFrame() - rangeStart()) / Math.max(1, rangeEnd() - rangeStart());
  window.parent.postMessage({ type: "pptmaker:molecule:sync", progress, time: payload.playback.syncTime ? indexed?.time(sourceIndex(requestedFrame())) : undefined, playing: timer !== null, manual }, "*");
}
function play({ restart = true, manual = false } = {}) {
  if (rangeEnd() <= rangeStart() || !lifecycleActive) return;
  stop({ keepPending: true });
  if (restart && modeInput.value === "once" && requestedFrame() === terminalFrame()) {
    setFrame(direction < 0 ? rangeEnd() : rangeStart());
  }
  completedFrames.length = 0;
  lastFrameTime = performance.now();
  const tick = now => {
    if (!lifecycleActive) { stop(); return; }
    const delay = 1000 / Math.max(1, Math.min(60, Number(speedInput.value) || 10));
    if (now - lastFrameTime < delay) interpolate(Math.max(0, now - lastFrameTime) / delay);
    // Pace from completed loads: never overlap requests or catch up with a burst after a slow frame.
    if (!snapshotting && !frameRequest && pendingFrame === null && !trajectory?.inProgress && now - lastFrameTime >= delay) {
      if (currentFrame === terminalFrame()) {
        if (modeInput.value === "once") { stop(); return; }
        if (modeInput.value === "ping-pong") direction *= -1;
      }
      setFrame(currentFrame === terminalFrame() ? (direction < 0 ? rangeEnd() : rangeStart()) : currentFrame + direction);
      broadcastFrame();
    }
    // setFrame can stop playback if NGL throws.
    if (timer !== null) timer = requestAnimationFrame(tick);
  };
  timer = requestAnimationFrame(tick);
  playBtn.textContent = "Pause";
  playBtn.setAttribute("aria-pressed", "true");
  broadcastFrame(manual);
}
function applyPlaybackDefaults() {
  updateRange();
  direction = payload.playback.reverse ? -1 : 1;
  modeInput.value = payload.playback.mode || "loop";
  speedInput.value = String(payload.playback.fps);
  speedLabel.textContent = speedInput.value + " FPS";
  setFrame(payload.playback.startFrame - 1);
  if (presenting && payload.playback.autoplay) play({ restart: false });
}
function setLifecycleActive(nextActive, nextPresenting = presenting, onScreen = nextActive) {
  const enteredSlide = !slideVisible && onScreen;
  slideVisible = onScreen;
  const enteredShow = !presenting && Boolean(nextPresenting);
  const exitedShow = presenting && !nextPresenting;
  presenting = Boolean(nextPresenting);
  document.body.classList.toggle("presentation-mode", presenting);
  if (enteredShow || exitedShow || enteredSlide) {
    tools?.reset();
    revealControls();
  }
  if (exitedShow) {
    stop();
    spinRequested = payload.autoRotate;
    applySpin();
  }
  if (!presenting || !onScreen) pendingEntry = false;
  else if (enteredShow || enteredSlide) pendingEntry = true;
  const next = Boolean(nextActive);
  if (next === lifecycleActive && !enteredShow && !enteredSlide) return;
  lifecycleActive = next;
  if (!lifecycleActive) {
    stop({ remember: true });
    if (stage) stage.setSpin(false);
    return;
  }
  applySpin();
  const restart = pendingEntry;
  pendingEntry = false;
  if (restart && frameCount > 1) {
    stop();
    applyPlaybackDefaults();
  } else if (resumeTrajectoryOnActive) {
    resumeTrajectoryOnActive = false;
    play();
  } else {
    requestRender();
  }
}
function setupTrajectoryControls() {
  const hasFrames = frameCount > 1;
  framePanel.hidden = !hasFrames;
  if (!hasFrames) return;
  applyPlaybackDefaults();
}
function getTrajectoryFromComponent(trajComponent) {
  if (trajComponent?.trajectory) return trajComponent.trajectory;
  if (trajComponent?.traj) return trajComponent.traj;
  const list = component?.trajList || component?.trajectoryList || [];
  const first = list[0];
  return first?.trajectory || first?.traj || first || null;
}
async function attachBinaryTrajectory() {
  trajectoryNotReached = false;
  rejectedTrajectoryMessage = "";
  try {
    await loadBinaryTrajectory();
  } catch (error) {
    trajectory = null;
    frameCount = 0;
    trajectoryNotReached = Boolean(error?.notReached);
    rejectedTrajectoryMessage = trajectoryNotReached ? error.message : "Trajectory not used. " + (error?.message || error);
  }
}
function showLoadedStructure(multi = false) {
  trajectory?.signals?.frameChanged?.add(frameChanged);
  if (trajectory) trajectory._doSuperpose = fitToReference;
  if (!tools) tools = (${installMoleculeTools.toString()})({
    stage, component, payload, secondaryType, drawn: announceDrawn, pause: stop, view: getViewState,
    frames: () => frameCount, sourceFrame: () => originalNumber(currentFrame), changed: () => timeline?.refresh(), locate: locateFrame, presenting: () => presenting,
    focus: focusSelection, performance: performanceSummary,
    visit(target) {
      if (frameCount > 1) seek(locateFrame(target.frame).index);
      const matrix = stage.viewerControls.getOrientation().clone().fromArray(target.orientation);
      stage.animationControls.orient(matrix, 600);
      setTimeout(scheduleViewStateBroadcast, 650);
    },
  });
  updateStatus();
  if (frameCount > 1 && !timeline) timeline = installMoleculeTimeline({
    count: frameCount, payload, fitted: currentAlignment, current: () => currentFrame, coordinates: processedCoordinates,
    async structureAt(i) {
      if (!assigner.residues) return null;
      if (!frameStructures.has(i)) await assignFrame(i, checkCoordinates(await readCoordinates(i, false), i));
      return frameStructures.get(i);
    },
    start: rangeStart, end: rangeEnd, locate: locateFrame, seek, editable: () => !presenting && !payload.locked,
    range(a, b) {
      const limits = { first: a + 1, last: b + 1, startFrame: (payload.playback.reverse ? b : a) + 1 };
      Object.assign(payload.playback, limits);
      updateRange();
      seek(limits.startFrame - 1);
      window.parent.postMessage({ type: "pptmaker:molecule:range", elementId: payload.elementId, ...limits }, "*");
    },
  });
  setupTrajectoryControls();
  window.parent.postMessage({
    type: "pptmaker:molecule:ready", elementId: payload.elementId,
    atoms: structureAtomCount(), residues: structureResidueCount(), frames: frameCount, note: frameNote,
    canAlign: trajectory?.selectionIndices?.length >= 3,
  }, "*");
  announceDrawn();
  if (!rejectedTrajectoryMessage) return;
  setStatus(rejectedTrajectoryMessage, "error");
  if (trajectoryNotReached) {
    // A temporary connection failure leaves both the structure and the attachment intact.
    const retry = document.createElement("button");
    retry.textContent = "Retry trajectory";
    retry.onclick = async () => {
      loading = true;
      try {
        await attachBinaryTrajectory();
        showLoadedStructure();
      } finally {
        loading = false;
      }
    };
    status.appendChild(retry);
  } else if (!multi) {
    window.parent.postMessage({ type: "pptmaker:molecule:trajectory-rejected", elementId: payload.elementId, message: rejectedTrajectoryMessage }, "*");
  }
}
// Secondary structure of the loaded file, then of each frame shown. A still keeps the records of its file, if it has
// any; frames all go through DSSP, so that the ribbons change with the structure and by one rule.
let assigner = null;
const frameStructures = new Map();
function assignStructure(data, format) {
  assigner = moleculeStructureAssigner(component.structure, format, data);
  if (/^(HELIX |SHEET |_struct_conf\\.|_struct_sheet_range\\.)/m.test(data)) return;
  const { position } = component.structure.getAtomData({ what: { position: true } });
  // A chain split across the periodic box has its hydrogen bonds split too.
  if (textCells[0]) moleculeBondUnwrapper(component.structure, position, textCells[0], assigner.chainBreaks)(position, textCells[0]);
  showStructure(assigner.assign(position));
}
// Assigned once for each frame, from its coordinates as read (before the fit turns them away from the cell), and
// kept: a byte for each residue, up to 32 MB.
function assignFrame(index, xyz) {
  if (!assigner?.residues || frameStructures.has(index)) return;
  const box = payload.playback.correctPbc ? null : cellOf(index);
  if (box instanceof Promise) return box.then(cell => cacheStructure(index, xyz, cell));
  cacheStructure(index, xyz, box);
}
function cacheStructure(index, xyz, cell) {
  let whole = xyz;
  if (cell) bondUnwrapper(cell)(whole = xyz.slice(), cell);
  const codes = assigner.assign(whole);
  frameStructures.set(index, codes);
  if (frameStructures.size > Math.max(16, 33554432 / codes.length)) frameStructures.delete(frameStructures.keys().next().value);
}
// Before the frame's positions are drawn: they rebuild the ribbon with its new widths. Colours need asking for.
function showStructure(codes) {
  if (!codes || !assigner.apply(codes)) return;
  ribbonProfiles = new WeakMap();
  tools?.structureChanged();
  // NGL caches the membership of each selection. Rebuild changing layers
  // after the new coordinates arrive, including layers that hide residues.
  if (payload.layers.some(layer => layer.visible !== false && /\\b(helix|sheet|loop)\\b/i.test(layer.selectionQuery))) {
    queueMicrotask(() => {
      const cache = component.structure.atomSetCache;
      for (const key of Object.keys(cache)) {
        if (/\\b(helix|sheet)\\b/i.test(key)) delete cache[key];
      }
      drawnPlanKey = "";
      applyRepresentations();
    });
  }
  for (const element of component.reprList || []) {
    if (/secondary|sstruc/.test(element.repr.colorScheme)) element.update({ color: true });
  }
}
function initializeStage() {
  applyBackground(payload.backgroundColor);
  registerSecondaryCartoon();
  stage = new window.NGL.Stage(root, {
    backgroundColor: fogColor(),
    quality: "high",
    sampleLevel: 0,
    impostor: true,
    cameraType: payload.projection === "orthographic" ? "orthographic" : "perspective",
  });
  stage.tooltip?.classList.add("atom-tip"); // NGL's label of the atom under the pointer
  if (stage.mouseControls?.remove) {
    stage.mouseControls.remove("scroll-shift");
    stage.mouseControls.remove("drag-middle");
  }
  applyBackground(payload.backgroundColor);
  applyDepthCue();
}
async function load(files) {
  try {
    if (!hasNgl()) throw new Error("The molecule viewer could not be loaded");
    if (!files) initializeStage();
    let moleculeData = files ? await files.structure.text() : await resolveMoleculeData();
    if (!moleculeData) throw new Error("Molecule file is empty");
    let format = fmt(payload.format);
    if (format === "xyz") {
      moleculeData = xyzToPdb(moleculeData);
      if (!moleculeData) throw new Error("no atoms found in this XYZ file");
      format = "pdb";
    }
    // Blank lines after the last GRO box would read as another frame.
    if (format === "gro") moleculeData = moleculeData.trimEnd() + "\\n";
    let multi = isMoleculeTrajectoryData(moleculeData, format);
    if (multi && payload.format !== "xyz") {
      moleculeData = matchingTextFrames(moleculeData, format);
      multi = isMoleculeTrajectoryData(moleculeData, format);
    }
    if (multi && format === "pdb" && !/^MODEL\\b/m.test(moleculeData)) moleculeData = normalizeEndDelimitedPdbTrajectory(moleculeData);
    textCells = moleculeTextCells(moleculeData, format);
    const blob = new Blob([moleculeData], { type: "text/plain" });
    const options = { ext: format === "mmcif" ? "cif" : format, asTrajectory: multi };
    if (files) {
      if (multi) throw new Error("Choose a single frame structure.");
      component = { structure: await NGL.autoLoad(blob, options) };
      if (!structureAtomCount()) throw new Error("No atoms found in the new structure.");
      return await loadBinaryTrajectory(files.motion);
    }
    component = await stage.loadFile(blob, options);
    if (!structureAtomCount()) throw new Error("no atoms were found in it");
    assignStructure(moleculeData, format);
    if (multi || payload.trajectory?.url) reference = component.structure.getAtomData({ what: { position: true } }).position.slice();
    if (multi && component?.addTrajectory) {
      trajectory = getTrajectoryFromComponent(component.addTrajectory("", { sele: "not hydrogen" }));
      frameCount = trajectory?.frameCount || 0;
      if (payload.trajectory?.url) rejectedTrajectoryMessage = "This structure already has frames. Remove the separate trajectory or choose a single frame structure.";
    } else if (payload.trajectory?.url) {
      await attachBinaryTrajectory();
    }
    setStatus("Drawing " + (payload.name || "molecule") + "…", "loading");
    await applyRepresentations();
    fitInitialView();
    applySpin();
    stage.setParameters({ cameraType: payload.projection === "orthographic" ? "orthographic" : "perspective" });
    requestRender();
    showLoadedStructure(multi);
    root.addEventListener("dblclick", () => resetView());
    ["pointerup", "wheel", "touchend"].forEach(type => {
      root.addEventListener(type, scheduleViewStateBroadcast, { passive: true });
    });
    new ResizeObserver(resizeViewer).observe(root);
    setTimeout(resizeViewer, 120);
    setTimeout(resizeViewer, 650);
    setTimeout(resizeViewer, 1400);
  } catch (err) {
    if (files) throw err;
    setStatus("Could not show this file: " + (err && err.message ? err.message : err), "error");
  }
}
// A drop on the interactive canvas never bubbles through the iframe to the slide.
document.addEventListener("dragover", event => {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
}, true);
document.addEventListener("drop", event => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  event.stopPropagation();
  if (!presenting && !payload.locked && payload.elementId) {
    window.parent.postMessage({ type: "pptmaker:molecule:drop", elementId: payload.elementId,
      files: Array.from(event.dataTransfer.files) }, "*");
  }
}, true);
function focusSelection(sele) {
  const selection = new NGL.Selection(sele);
  if (selection.selection?.error || !component.structure.getAtomIndices(selection).length) return;
  component.autoView(sele, 400);
  setTimeout(scheduleViewStateBroadcast, 450);
}
presentRotateBtn.addEventListener("click", () => {
  spinRequested = !spinRequested;
  applySpin();
});
document.getElementById("present-reset").addEventListener("click", () => resetView());
const full = document.getElementById("present-full");
const expand = document.getElementById("mol-expand");
expand.hidden = full.hidden = !document.fullscreenEnabled;
expand.onclick = () => full.click();
full.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    full.title = "Fullscreen is unavailable in this browser";
  }
};
document.addEventListener("fullscreenchange", () => {
  expand.textContent = document.fullscreenElement ? "Collapse" : "Expand";
  full.setAttribute("aria-label", document.fullscreenElement ? "Exit fullscreen" : "Fullscreen molecule");
  resizeViewer();
});
let idleTimer;
function revealControls() {
  clearTimeout(idleTimer);
  document.body.classList.remove("idle");
  document.body.classList.toggle("no-controls", presenting && payload.playback.hideControls === true);
  if (presenting && payload.playback.autoHide !== false) {
    idleTimer = setTimeout(() => {
      if (document.getElementById("inspect-panel").hidden) document.body.classList.add("idle");
    }, 3000);
  }
}
for (const type of ["pointermove", "pointerdown", "keydown", "focusin"]) window.addEventListener(type, revealControls);
revealControls();
const toggleControls = document.getElementById("traj-toggle");
toggleControls.addEventListener("click", () => {
  const compact = framePanel.classList.toggle("compact");
  toggleControls.setAttribute("aria-expanded", String(!compact));
  toggleControls.title = compact ? "Show playback controls" : "Collapse playback controls";
  toggleControls.setAttribute("aria-label", toggleControls.title);
});
function togglePlay() {
  if (timer !== null || following) { stop({ quiet: true }); broadcastFrame(true); }
  else play({ manual: true });
}
playBtn.addEventListener("click", togglePlay);
modeInput.addEventListener("change", () => { direction = payload.playback.reverse ? -1 : 1; });
function seek(index) {
  stop({ quiet: true });
  direction = payload.playback.reverse ? -1 : 1;
  setFrame(index);
  broadcastFrame(true);
}
frameInput.addEventListener("input", () => seek(frameInput.value));
if (speedInput) speedInput.addEventListener("input", () => { speedLabel.textContent = speedInput.value + " FPS"; });
frameNumber.addEventListener("focus", () => { stop(); frameNumber.select(); });
frameNumber.addEventListener("change", () => {
  if (frameNumber.value) seek(Number(frameNumber.value) - 1);
  frameNumber.value = String(currentFrame + 1);
});
frameNumber.addEventListener("keydown", event => {
  if (event.key === "Enter") frameNumber.blur();
});
for (const [id, target] of [["traj-first", () => 0], ["traj-prev", () => requestedFrame() - 1], ["traj-next", () => requestedFrame() + 1], ["traj-last", () => frameCount - 1]]) {
  document.getElementById(id)?.addEventListener("click", () => seek(target()));
}
window.addEventListener("message", async event => {
  const message = event.data || {};
  if (message.type === "pptmaker:molecule:follow" && event.source === window.parent && payload.playback.sync && frameCount > 1 && lifecycleActive) {
    const wasPlaying = timer !== null;
    // The other viewer stopping by itself (its last frame, a pick) concerns only those it was playing.
    if (!message.playing && !message.manual && !following && !wasPlaying) return;
    stop({ quiet: true });
    setFrame(nearestTime(message.time, rangeStart() + (rangeEnd() - rangeStart()) * message.progress));
    if (message.playing) {
      following = true;
      playBtn.textContent = "Pause";
      playBtn.setAttribute("aria-pressed", "true");
    } else if (wasPlaying) broadcastFrame(); // after any frame already on its way, so no viewer is left saying Pause
    return;
  }
  if (message.type === "pptmaker:molecule:orient" && event.source === window.parent && component) {
    stop();
    fitStructure(0);
    const solute = component.structure.getView(new NGL.Selection("not (water or ion)"));
    const target = solute.atomCount >= 3 ? solute : component.structure;
    const rotation = target.getPrincipalAxes().getRotationQuaternion();
    solute.dispose();
    if (rotation.toArray().every(Number.isFinite)) stage.animationControls.rotate(rotation, 400);
    setTimeout(scheduleViewStateBroadcast, 450);
    return;
  }
  if (message.type === "pptmaker:molecule:focus" && event.source === window.parent && component) {
    focusSelection(parseSelection(message.query));
    return;
  }
  if (message.type === "pptmaker:molecule:use-frame" && event.source === window.parent && frameCount > 1) {
    stop();
    window.parent.postMessage({ type: "pptmaker:molecule:current-frame", elementId: payload.elementId, frame: currentFrame + 1 }, "*");
    return;
  }
  if (event.source !== window.parent || message.type !== "pptmaker:molecule:update") return;
  if (message.notes) tools?.sync(message.notes);
  if (message.playback) {
    const previous = payload.playback;
    payload.playback = message.playback;
    revealControls();
    if (speedInput && previous.fps !== payload.playback.fps) {
      speedInput.value = String(payload.playback.fps); speedLabel.textContent = payload.playback.fps + " FPS";
    }
    if (previous.mode !== payload.playback.mode) {
      modeInput.value = payload.playback.mode || "loop";
    }
    const next = payload.playback;
    if (previous.helixStyle !== next.helixStyle) ribbonProfiles = new WeakMap();
    if (["quality", "isolate", "helixStyle", "helixColor", "sheetColor", "loopColor", "outline", "surfaceOpacity"]
        .some(key => previous[key] !== next[key])) await applyRepresentations();
    if (previous.isolate !== next.isolate && next.isolate) focusSelection(representationPlan()[0][1].sele);
    if (previous.reverse !== next.reverse || previous.mode !== next.mode) direction = next.reverse ? -1 : 1;
    if (frameCount > 1) {
      updateRange();
      syncFrameControls();
      if (previous.startFrame !== next.startFrame || previous.first !== next.first || previous.last !== next.last) seek(next.startFrame - 1);
      else if (previous.align !== next.align || previous.fitSelection !== next.fitSelection || previous.correctPbc !== next.correctPbc || previous.smooth !== next.smooth) seek(currentFrame);
    }
  }
  if (Object.prototype.hasOwnProperty.call(message, "fogColor")) payload.fogColor = message.fogColor || "";
  if (Object.prototype.hasOwnProperty.call(message, "backgroundColor") || Object.prototype.hasOwnProperty.call(message, "fogColor")) {
    if (Object.prototype.hasOwnProperty.call(message, "backgroundColor")) payload.backgroundColor = message.backgroundColor || "#020617";
    applyBackground(payload.backgroundColor);
  }
  if (Object.prototype.hasOwnProperty.call(message, "depthCue")) {
    payload.depthCue = message.depthCue !== false;
  }
  if (Object.prototype.hasOwnProperty.call(message, "name")) {
    payload.name = String(message.name || "Molecule");
    if (component && !rejectedTrajectoryMessage && !status.parentElement.matches(".is-loading,.is-error")) updateStatus();
  }
  if (Object.prototype.hasOwnProperty.call(message, "autoRotate") && stage && Boolean(message.autoRotate) !== spinRequested) {
    payload.autoRotate = Boolean(message.autoRotate);
    spinRequested = payload.autoRotate;
    applySpin();
  }
  if (Object.prototype.hasOwnProperty.call(message, "projection") && stage?.setParameters) {
    const projection = message.projection === "orthographic" ? "orthographic" : "perspective";
    if (projection !== payload.projection) {
      payload.projection = projection;
      stage.setParameters({ cameraType: projection });
      requestRender();
    }
  }
  const representationChanged =
    Object.prototype.hasOwnProperty.call(message, "defaultStyle") ||
    Object.prototype.hasOwnProperty.call(message, "defaultColor") ||
    Object.prototype.hasOwnProperty.call(message, "layers");
  if (representationChanged) {
    if (Object.prototype.hasOwnProperty.call(message, "defaultStyle")) payload.defaultStyle = message.defaultStyle || "cartoon";
    if (Object.prototype.hasOwnProperty.call(message, "defaultColor")) payload.defaultColor = message.defaultColor || "spectrum";
    if (Object.prototype.hasOwnProperty.call(message, "layers")) payload.layers = Array.isArray(message.layers) ? message.layers : [];
    await applyRepresentations();
  }
  if (representationChanged || Object.prototype.hasOwnProperty.call(message, "depthCue")) applyDepthCue();
  if (Object.prototype.hasOwnProperty.call(message, "active")) {
    setLifecycleActive(message.active);
  }
});
window.addEventListener("message", event => {
  if (event.data?.type === "pptmaker:molecule:reset-view") resetView();
});
// Keys pressed after the molecule was dragged land in this frame, not on the slideshow: Escape did not end the
// presentation. The slideshow's keys go to the page (init.js), which acts on them only while presenting. Keys typed
// on the trajectory controls stay there, except Escape.
window.addEventListener("keydown", event => {
  const onControl = ["INPUT", "SELECT", "BUTTON", "TEXTAREA"].includes(event.target?.tagName || "");
  if (event.key === "Escape" && document.fullscreenElement) return;
  if (event.key !== "Escape" && onControl) return;
  if (frameCount > 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
    const actions = {
      " ": togglePlay, ",": () => seek(requestedFrame() - 1), ".": () => seek(requestedFrame() + 1),
      r: () => { direction *= -1; if (timer === null) play({ manual: true }); },
    };
    const action = actions[event.key.toLowerCase()];
    if (typeof action === "function") { event.preventDefault(); action(); return; }
  }
  const { key, ctrlKey, metaKey, shiftKey, altKey } = event;
  window.parent.postMessage({ type: "pptmaker:molecule:keydown", key, ctrlKey, metaKey, shiftKey, altKey }, "*");
});
window.addEventListener("message", event => {
  const message = event.data || {};
  if (message.type !== "pptmaker:molecule:render-scale") return;
  const next = Math.max(0.25, Math.min(8, Number(message.scale) || 1));
  if (Math.abs(next - renderScale) < 0.01) return;
  renderScale = next;
  // The stage made later reads the ratio itself.
  if (snapshotting) resizeAfterSnapshot = true;
  else if (stage) {
    stage.handleResize();
    requestRender();
  }
});
window.addEventListener("message", event => {
  const message = event.data || {};
  if (!message || message.type !== "pptmaker:molecule:lifecycle") return;
  setLifecycleActive(message.active, message.presenting ?? presenting, message.onScreen);
});
window.addEventListener("message", event => {
  const message = event.data || {};
  if (!message || message.type !== "pptmaker:molecule:view-state-request") return;
  window.parent.postMessage({
    type: "pptmaker:molecule:view-state-response",
    requestId: message.requestId,
    viewState: getViewState(),
  }, "*");
});
// A small picture for the slide's thumbnail: a copy of what is on screen, scaled down. Unlike makeImage below it
// draws nothing again, so it costs next to nothing even for a large structure.
window.addEventListener("message", event => {
  const message = event.data || {};
  if (message.type !== "pptmaker:molecule:thumbnail-request") return;
  let dataUrl = null;
  try {
    const source = stage?.viewer?.renderer?.domElement;
    if (source && component && source.width && source.height) {
      const width = Math.min(source.width, Math.max(60, Number(message.width) || 320));
      const copy = document.createElement("canvas");
      copy.width = width;
      copy.height = Math.round(source.height * width / source.width);
      const context = copy.getContext("2d");
      if (payload.backgroundColor !== "transparent") {
        context.fillStyle = payload.backgroundColor || "#020617";
        context.fillRect(0, 0, copy.width, copy.height);
      }
      context.drawImage(source, 0, 0, copy.width, copy.height);
      dataUrl = copy.toDataURL("image/png");
    }
  } catch (_err) {
    dataUrl = null;
  }
  window.parent.postMessage({ type: "pptmaker:molecule:thumbnail-response", requestId: message.requestId, dataUrl }, "*");
});
// Movie capture runs only in a temporary off-screen viewer owned by the exporting page.
window.addEventListener("message", async event => {
  if (event.source !== window.parent || event.data?.type !== "pptmaker:molecule:movie" || !payload.capture) return;
  const send = data => window.parent.postMessage({ type: "pptmaker:molecule:movie-frame", ...data }, "*");
  try {
    const first = rangeStart(), last = rangeEnd(), total = last - first + 1;
    if (!trajectory || total < 2) throw new Error("Choose at least two trajectory frames.");
    if (total > 600) throw new Error("Choose a playback range of up to 600 frames.");
    if (rejectedTrajectoryMessage) throw new Error(rejectedTrajectoryMessage);
    stop();
    stage.setSpin(false);
    for (let k = 0; k < total; k++) {
      const index = payload.playback.reverse ? last - k : first + k;
      setFrame(index);
      while (frameRequest || pendingFrame !== null) await new Promise(resolve => setTimeout(resolve, 8));
      if (currentFrame !== index || status.parentElement.classList.contains("is-error")) throw new Error("Could not capture frame " + (index + 1));
      // NGL paints an opaque background in linear light, much darker than on the slide. Put the colour in here.
      const picture = await createImageBitmap(await stage.makeImage({ factor: 1, antialias: true, trim: false, transparent: true }));
      const canvas = new OffscreenCanvas(picture.width, picture.height), ctx = canvas.getContext("2d");
      ctx.fillStyle = fogColor();
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(picture, 0, 0);
      picture.close();
      send({ blob: await canvas.convertToBlob({ type: "image/png" }), total, number: k + 1 });
    }
  } catch (error) { send({ error: error.message }); }
});
// A picture of the current view, for exports (PDF, PNG, PowerPoint) that cannot look inside this frame.
window.addEventListener("message", async event => {
  const message = event.data || {};
  if (!message || message.type !== "pptmaker:molecule:snapshot-request") return;
  // The page asks again every 300 ms until it has a picture. A second makeImage started meanwhile drew its tiles
  // while the first one put the viewer back to its size (0 x 0 on a hidden slide): NGL failed on every tile. One
  // picture at a time; the one being drawn answers.
  if (loading || snapshotting || frameRequest || pendingFrame !== null) return;
  let dataUrl = null;
  restoreFrame();
  snapshotting = true;
  try {
    if (stage && component) {
      if (spinRequested) stage.setSpin(false);
      // Transparent unless a background was asked for: the element's own background shows through on the slide.
      const factor = Math.max(1, Math.min(4, Number(message.factor) || 2));
      // A viewer on a slide Reveal has hidden (display: none) measures 0 x 0, and the picture came out 2 x 2
      // pixels (a black box in PowerPoint). Draw at the element's size for the picture, then fit back.
      // Without a size from the page, the frame's own (a viewer left collapsed after its slide was hidden).
      const wantWidth = Number(message.width) || window.innerWidth || 0;
      const wantHeight = Number(message.height) || window.innerHeight || 0;
      const canvas = stage.viewer.renderer?.domElement;
      const collapsed = (stage.viewer.width || 0) < 8 || (stage.viewer.height || 0) < 8 || !canvas?.width || !canvas?.height;
      const resized = collapsed && wantWidth >= 8 && wantHeight >= 8;
      if (resized) {
        stage.viewer.setSize(wantWidth, wantHeight);
        if (fittedWhileCollapsed) {
          fitStructure(0);
          applyViewState(payload.viewState);
        }
      }
      let blob;
      try {
        blob = await stage.makeImage({ factor, antialias: true, trim: false, transparent: message.transparent !== false });
      } finally {
        if (resized || resizeAfterSnapshot) stage.handleResize();
        resizeAfterSnapshot = false;
      }
      dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }
  } catch (_err) {
    dataUrl = null;
  } finally {
    snapshotting = false;
    if (spinRequested) applySpin();
    loadPendingFrame();
  }
  window.parent.postMessage({ type: "pptmaker:molecule:snapshot-response", requestId: message.requestId, dataUrl }, "*");
});
window.addEventListener("resize", resizeViewer);
// For tests and debugging from the browser's console.
window.sfMoleculeViewer = { stage: () => stage, component: () => component, trajectory: () => trajectory, initialOrientation: () => initialOrientation };
if (payload.validate) {
  window.addEventListener("message", event => {
    if (event.source !== window.parent || !event.ports[0]) return;
    const port = event.ports[0];
    load(event.data).then(() => port.postMessage({}), err => {
      const reason = err.message || String(err);
      port.postMessage({ error: reason + (/[.!?]$/.test(reason) ? " " : ". ") + "The current molecule has been kept." });
    });
  });
} else load().finally(() => { loading = false; });
})();
`;
}

function buildMoleculeEmbedSrcdoc(elementData = {}) {
    const rawContent = String(elementData.content || "");
    const externalContent = isMoleculeContentUrl(rawContent);
    const payload = {
        validate: elementData.moleculeValidate === true,
        capture: elementData.moleculeCapture === true,
        data: externalContent ? "" : String(rawContent || createDefaultMoleculeContent()),
        dataUrl: externalContent ? rawContent : "",
        elementId: String(elementData.id || ""),
        notes: normalizeMoleculeNotes(elementData.moleculeNotes),
        locked: Boolean(elementData.locked),
        format: normalizeMoleculeFormat(elementData.moleculeFormat || "pdb"),
        name: String(elementData.moleculeName || "Molecule"),
        autoRotate: Boolean(elementData.moleculeAutoRotate),
        playback: normalizeMoleculePlayback(elementData.moleculePlayback),
        projection: elementData.moleculeProjection === "orthographic" ? "orthographic" : "perspective",
        defaultStyle: ["cartoon", "stick", "sphere", "line", "surface"].includes(elementData.moleculeDefaultStyle)
            ? elementData.moleculeDefaultStyle
            : "cartoon",
        defaultColor: ["default", "chain", "amino", "ssJmol", "secondary", "accessible", "spectrum", "custom"].includes(elementData.moleculeDefaultColor)
            ? elementData.moleculeDefaultColor
            : "spectrum",
        layers: Array.isArray(elementData.moleculeRepresentationLayers)
            ? elementData.moleculeRepresentationLayers.map(normalizeMoleculeRepresentationLayer).slice(0, 12)
            : [],
        presentationMode: Boolean(elementData.moleculePresentationMode),
        active: elementData.moleculeActive !== false,
        viewState: normalizeMoleculeViewState(elementData.moleculeViewState),
        backgroundColor: normalizeMoleculeBackgroundColor(elementData.styles?.backgroundColor || "#020617"),
        fogColor: String(elementData.moleculeFogColor || ""),
        trajectory: elementData.moleculeTrajectory?.url
            ? { originalFirst: elementData.moleculeTrajectory.originalFirst, originalStep: elementData.moleculeTrajectory.originalStep, first: elementData.moleculeTrajectory.first, last: elementData.moleculeTrajectory.last, stride: elementData.moleculeTrajectory.stride, url: String(elementData.moleculeTrajectory.url), format: String(elementData.moleculeTrajectory.format || "xtc").toLowerCase() }
            : null,
        depthCue: elementData.moleculeDepthCue !== false,
    };
    const title = _escapeMoleculeHtml(payload.name);
    const background = payload.backgroundColor === "transparent" ? "transparent" : payload.backgroundColor;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="normal">
<script>
(() => {
  const ignorePatterns = [
    "useLegacyLights has been deprecated",
    "STAGE LOG",
    "EDTSurface fillvoxels",
    "EDTSurface fastdistancemap",
    "EDTSurface.getVolume"
  ];
  const shouldIgnore = args => ignorePatterns.some(pattern => args.map(value => String(value)).join(" ").includes(pattern));
  const originalLog = console.log.bind(console);
  const originalWarn = console.warn.bind(console);
  console.log = (...args) => { if (!shouldIgnore(args)) originalLog(...args); };
  console.warn = (...args) => { if (!shouldIgnore(args)) originalWarn(...args); };
})();
<\/script>
<script src="${MOLECULE_EMBED_NGL_SRC}"><\/script>
<style>
/* The page paints the background; NGL paints its canvas with its own background colour on every change, which
   turned "transparent" into a filled box. */
#viewer canvas{background-color:transparent !important}
html,body{width:100%;height:100%;margin:0;overflow:hidden;background:${background};color:#e2e8f0;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
#viewer{position:absolute;inset:0;background:${background}}
[hidden]{display:none!important}
.hud{position:absolute;inset:0;pointer-events:none}
.panel{box-sizing:border-box;pointer-events:auto;border:1px solid #ffffff30;background:rgba(15,23,42,.94);border-radius:12px;padding:7px;box-shadow:0 4px 14px #02061726}
.trajectory-controls{position:absolute;bottom:8px;left:50%;transform:translateX(-50%);width:min(620px,calc(100% - 16px));display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:5px 10px;font-size:12px;font-variant-numeric:tabular-nums}
.transport,.trajectory-speed,.frame-position,.timeline{display:flex;align-items:center;gap:4px;min-width:0}
.timeline{grid-column:1/-1;gap:8px}
#traj-toggle{height:26px;width:26px;flex:none;padding:0;font-size:15px}
.trajectory-controls.compact{display:block;width:fit-content;max-width:calc(100% - 16px);padding:4px 7px}
.compact :is(.transport,.trajectory-speed,#traj-mode,#traj-frame){display:none}
.compact #traj-toggle{transform:rotate(180deg)}
.trajectory-controls input[type=range]{min-width:0;flex:1;accent-color:#a5b4fc;height:18px;margin:0;cursor:pointer}
.trajectory-controls .transport button{padding:0;width:30px;height:30px;font-size:19px;line-height:1;border:0;background:transparent}
.trajectory-controls #traj-play{width:56px;background:#4f46e5;font-size:12px}
#traj-number,#traj-mode{box-sizing:border-box;height:27px;border:1px solid #64748b;background:#1e293b;color:#f8fafc;border-radius:6px;padding:2px 5px;color-scheme:dark}
#traj-number{width:66px;text-align:center}
#traj-mode{max-width:100%;cursor:pointer}
#traj-speed-label{min-width:43px;text-align:right}
.analysis{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:6px;grid-column:1/-1}
.analysis select{max-width:min(32vw,140px);color:#e2e8f0;background:#1e293b;border:1px solid #64748b;border-radius:5px;font-size:11px;padding:3px}
#traj-plot{width:100%;height:16px;background:#1e293b;border-radius:4px;touch-action:none;cursor:crosshair}
#traj-plot.graph{height:52px}
#traj-stat,#traj-warning,#traj-cell{grid-column:1/-1;color:#fed7aa;font-size:11px}
#traj-stat{color:#a5f3fc}
#traj-warning:empty,#traj-cell:empty,.compact .analysis,.presentation-mode #traj-all{display:none}
#traj-source{white-space:nowrap;color:#fcd34d}
#traj-time{color:#a5f3fc}
.trajectory-frame-label,.trajectory-speed,#traj-time{white-space:nowrap}
.trajectory-frame-label,.trajectory-speed{color:#e2e8f0}
.trajectory-speed input{max-width:100px}
.trajectory-speed{justify-content:end}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #67e8f9;outline-offset:1px}
.trajectory-controls .transport button:hover,.presentation-controls button:hover{background:#475569}
.trajectory-controls #traj-play:hover{background:#6366f1}
.top{display:none;position:absolute;inset:0;align-items:center;justify-content:center;padding:16px;text-align:center;pointer-events:none}
.top.is-loading,.top.is-error{display:flex}
.status{max-width:80%;padding:8px 12px;border-radius:8px;background:rgba(15,23,42,.78);color:#cbd5e1;font-size:12px;line-height:1.4}
.top.is-error .status{color:#fecaca;border:1px solid rgba(248,113,113,.5)}
.status button{display:block;margin:8px auto 0;pointer-events:auto}
input,select,button{font:inherit}
button{border:1px solid rgba(99,102,241,.35);background:rgba(79,70,229,.86);color:white;border-radius:6px;padding:6px 8px;font-size:11px;font-weight:700;cursor:pointer}
button.secondary{background:rgba(30,41,59,.9);border-color:rgba(100,116,139,.55);color:#cbd5e1}
.presentation-only{display:none}
body.presentation-mode .presentation-only{display:flex}
.presentation-controls{position:absolute;top:8px;right:8px;gap:4px;padding:4px}
.presentation-controls button[aria-pressed=true]{background:#4338ca}
.inspect-strip{position:absolute;left:8px;top:8px;display:flex;gap:5px;pointer-events:auto;max-width:calc(100% - 130px)}
.inspect-strip select,.inspect-panel :is(input,select){color-scheme:dark;background:#1e293b;color:#f8fafc;border:1px solid #64748b;border-radius:6px;font-size:12px;min-width:0;padding:5px}
.inspect-strip select{width:130px;min-width:40px}.inspect-strip{max-width:calc(100% - 16px)}
.inspect-panel{position:absolute;top:43px;left:8px;width:min(218px,calc(100% - 16px));display:grid;grid-template-columns:1fr 1fr;gap:5px;font-size:12px;max-height:calc(100% - 50px);overflow:auto;z-index:2}
.inspect-panel :is(select,input,output){grid-column:1/-1}
.inspect-panel details{grid-column:1/-1;min-width:0}
#mol-previews{display:flex;gap:4px;overflow-x:auto}
#mol-previews button{flex:none;width:88px;overflow:hidden;text-overflow:ellipsis;padding:2px;background:#334155}
#mol-previews img{display:block;width:100%;margin-bottom:2px}
#mol-previews button[aria-pressed=true]{background:#4338ca}
#mol-performance:not(:empty){display:block;font-size:11px;margin-top:4px}
.mol-pages{display:flex;align-items:center;justify-content:space-between}
#mol-sequence{display:grid;grid-template-columns:repeat(10,minmax(0,1fr));gap:2px;max-height:134px;overflow:auto;margin:4px 0}
#mol-sequence button{padding:0;height:24px;border:0;border-bottom:3px solid var(--loop);background:color-mix(in srgb,var(--loop) 38%,#0f172a);color:#f8fafc;border-radius:3px;font:600 13px monospace}
#mol-sequence button[data-type="Helix"]{border-color:var(--helix);background:color-mix(in srgb,var(--helix) 38%,#0f172a)}
#mol-sequence button[data-type="β-sheet"]{border-color:var(--sheet);background:color-mix(in srgb,var(--sheet) 38%,#0f172a)}
#mol-sequence button[aria-pressed=true]{box-shadow:inset 0 0 0 2px #fb923c;border-color:#fb923c}
#mol-sequence button:is(:hover,:focus-visible){background:#67e8f9;color:#0f172a}
#mol-sequence-help{margin-top:5px;color:#cbd5e1;font-size:11px}
.inspect-panel summary{padding:4px 0;cursor:pointer}
.inspect-panel details :is(select,input){box-sizing:border-box;width:100%;margin:3px 0}
.inspect-panel output{overflow-wrap:anywhere;color:#a5f3fc;padding:3px}
.inspect-panel button:disabled{opacity:.5;cursor:default}
.inspect-strip button[aria-expanded=true]{background:#4338ca}
.presentation-mode .inspect-strip{max-width:calc(100% - 218px)}
.presentation-mode .edit-view{display:none}
.presentation-mode .presentation-controls{top:8px;right:8px}
.hud{transition:opacity .25s}
.no-controls :is(.hud,.atom-tip){visibility:hidden}
.presentation-mode.idle .hud:not(:has(:focus-visible)){opacity:0}
.presentation-mode.idle .hud:not(:has(:focus-visible)) *{pointer-events:none}
@media(max-width:420px){
  .presentation-mode .inspect-strip{max-width:calc(100% - 16px);top:50px}
  .presentation-mode .inspect-panel{top:83px;max-height:calc(100% - 90px)}
}
@media(max-width:460px){
  .trajectory-controls{grid-template-columns:1fr auto;gap:5px 6px}
  .trajectory-speed{grid-row:3;grid-column:1/-1;justify-content:center}
  .trajectory-speed input{max-width:150px}
  .trajectory-controls .transport button{width:26px}
  #traj-number{width:55px}
}
@media(max-width:305px){
  .trajectory-controls{grid-template-columns:1fr;justify-items:center;max-height:calc(100% - 12px);overflow:auto;bottom:5px}
  .timeline,.trajectory-speed{width:100%}
  .timeline{flex-wrap:wrap}
  #traj-frame{min-width:48px}
  .trajectory-controls .transport button{width:20px}
  #traj-time{font-size:10px}
}
</style>
</head>
<body class="${payload.presentationMode ? "presentation-mode" : ""}">
<div id="viewer" aria-label="${title} molecular viewer"></div>
<div class="top is-loading"><div id="status" class="status" role="status">Loading ${title}…</div></div>
<div class="hud">
  <div class="inspect-strip">
    <button id="mol-expand" class="secondary edit-view" hidden>Expand</button>
    <button id="inspect-toggle" class="secondary" aria-controls="inspect-panel" aria-expanded="false" hidden>Inspect</button>
    <select id="mol-views" aria-label="Saved views" hidden></select>
  </div>
  <output id="mol-hint" style="position:absolute;top:44px;left:8px;font-size:12px;background:#0f172a"></output>
  <div id="inspect-panel" class="panel inspect-panel" hidden>
    <select id="inspect-mode" aria-label="Inspect atoms"><option value="inspect">Atom details</option><option value="distance">Distance · 2 atoms</option><option value="angle">Angle · 3 atoms</option></select>
    <output id="inspect-result" aria-live="polite"></output>
    <input id="inspect-name" aria-label="Label or view name" placeholder="Label or view name" maxlength="60">
    <button id="inspect-label">Add label</button><button id="inspect-focus" class="secondary">Fit residue</button>
    <button id="mol-save-view" class="edit-view">Save view</button><button id="mol-remove-view" class="secondary edit-view">Delete view</button>
    <details><summary>Browse residues</summary>
      <input type="search" id="mol-search" aria-label="Find chain, residue or secondary structure" placeholder="Chain, residue, helix, sheet…">
      <select id="mol-residues" aria-label="Residues"></select>
      <div class="mol-pages"><button id="mol-page-prev" aria-label="Previous residues">‹</button>
        <output id="mol-page-count"></output><button id="mol-page-next" aria-label="Next residues">›</button></div>
      <div id="mol-sequence-help" hidden>Hover to preview · Click to pin</div>
      <div id="mol-sequence" role="group" aria-label="Protein sequence"></div>
      <button id="mol-clear-pins" class="secondary" hidden>Clear highlights</button>
    </details>
    <details class="edit-view"><summary>Manage marks and views</summary>
      <div id="mol-previews"></div>
      <select id="mol-items" aria-label="Marks and views"></select>
      <input id="mol-rename" maxlength="60" aria-label="New name" placeholder="New name">
      <button data-item="rename">Rename</button> <button data-item="delete">Delete</button>
      <button data-item="up" aria-label="Move up">↑</button> <button data-item="down" aria-label="Move down">↓</button>
    </details>
    <details><summary>Contacts and coordinates</summary>
      <select id="mol-contacts" aria-label="Show interactions">
        <option value="">Hide contacts</option><option value="hydrogen">Hydrogen bonds</option><option value="all">All contacts</option>
      </select>
      <button id="mol-pdb" class="secondary" title="Download the displayed coordinates as a PDB file">Save frame as PDB</button>
      <output id="mol-performance" title="Coordinate and secondary structure cache only"></output>
    </details>
    <button id="inspect-undo" class="secondary" style="grid-column:1/-1">Remove last mark</button>
  </div>
  <div class="panel presentation-controls presentation-only">
    <button id="present-reset" class="secondary" type="button">Reset view</button>
    <button id="present-rotate" class="secondary" type="button">Rotate</button>
    <button id="present-full" class="secondary" type="button" aria-label="Fullscreen molecule" title="Fullscreen molecule">⛶</button>
  </div>
  <div id="trajectory-panel" class="panel trajectory-controls" role="group" aria-label="Trajectory playback" hidden>
    <div class="analysis">
      <select id="traj-metric" aria-label="Plot trajectory"><option value="">Timeline</option><option value="rmsd">RMSD</option><option value="gyration">Radius of gyration</option><option value="structure">Secondary structure</option><option value="distance">Distance</option></select>
      <canvas id="traj-plot" title="Click to seek · Drag to set the playback range · Gold marks saved views"></canvas>
      <button id="traj-all" class="secondary" title="Reset playback range">All</button>
      <output id="traj-stat" hidden></output>
    </div>
    <span id="traj-warning"></span><span id="traj-cell"></span>
    <div class="timeline">
      <input id="traj-frame" type="range" min="0" max="0" value="0" aria-label="Trajectory frame">
      <div class="frame-position">
        <input id="traj-number" type="number" min="1" value="1" step="1" aria-label="Go to frame">
        <span id="traj-label" class="trajectory-frame-label">/ 0</span>
      </div>
      <span id="traj-source" hidden></span>
      <span id="traj-time" hidden></span>
      <button id="traj-toggle" type="button" class="secondary" aria-expanded="true" title="Collapse playback controls" aria-label="Collapse playback controls">⌄</button>
    </div>
    <div class="transport">
      <button id="traj-first" type="button" aria-label="First frame" title="First frame">|‹</button>
      <button id="traj-prev" type="button" aria-label="Previous frame" title="Previous frame">‹</button>
      <button id="traj-play" type="button" aria-label="Play or pause trajectory" aria-pressed="false">Play</button>
      <button id="traj-next" type="button" aria-label="Next frame" title="Next frame">›</button>
      <button id="traj-last" type="button" aria-label="Last frame" title="Last frame">›|</button>
    </div>
    <label class="trajectory-speed"><input id="traj-speed" type="range" min="1" max="60" step="1" value="10" aria-label="Trajectory speed, frames per second" title="Frames per second"><output id="traj-speed-label">10 FPS</output></label>
    <select id="traj-mode" aria-label="Playback mode" title="Playback mode">
      <option value="loop">Loop</option><option value="once">Once</option><option value="ping-pong">Ping-pong</option>
    </select>
  </div>
</div>
<script>${_moleculeSrcdocScript(payload)}<\/script>
</body>
</html>`;
}

function applyMoleculeEmbedSandbox(iframe) {
    iframe.allowFullscreen = true;
    iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-downloads");
    iframe.setAttribute("referrerpolicy", "no-referrer");
    // A frame whose colour scheme differs from its page's gets an opaque backdrop: in dark mode a "transparent"
    // molecule sat in a white box. The frame's document says "normal" too.
    iframe.style.colorScheme = "normal";
    iframe.dataset.sfMolecule = "1";
    // A new document in the frame has not been told its scale yet.
    iframe.addEventListener("load", () => {
        delete iframe.dataset.sfRenderScale;
        syncMoleculeRenderScales();
    });
    watchMoleculeRenderScales();
}

// Tells each molecule viewer how many screen pixels one of its own CSS pixels covers, so it draws sharp in a slide
// scaled to the window instead of stretching its picture (see effectivePixelRatio in the viewer).
function syncMoleculeRenderScales() {
    document.querySelectorAll("iframe[data-sf-molecule]").forEach(iframe => {
        if (!iframe.offsetWidth) return;
        const scale = Math.round((iframe.getBoundingClientRect().width / iframe.offsetWidth) * 100) / 100;
        if (!Number.isFinite(scale) || scale <= 0 || iframe.dataset.sfRenderScale === String(scale)) return;
        iframe.dataset.sfRenderScale = String(scale);
        iframe.contentWindow?.postMessage({ type: "pptmaker:molecule:render-scale", scale }, "*");
    });
}

// Slides are rescaled by window resizes, editor zoom, presenting and slide transitions, with no one event for all.
// A light check twice a second (a few rectangles, nothing while the page is hidden) catches every one of them.
function watchMoleculeRenderScales() {
    if (window.__sfMoleculeRenderScaleWatch) return;
    window.__sfMoleculeRenderScaleWatch = true;
    const sync = () => {
        if (document.visibilityState !== "hidden") syncMoleculeRenderScales();
    };
    window.addEventListener("resize", sync);
    document.addEventListener("fullscreenchange", sync);
    setInterval(sync, 500);
}

// The colour of the slide behind a molecule, for a transparent viewer's depth cue to fade into: the slide's own
// colour, else the middle of the theme's background.
function moleculeFogColor(slide) {
    const own = String(slide?.backgroundColor || slide?.background?.color || "").trim();
    if (/^#[0-9a-f]{6}$/i.test(own)) return own;
    const theme = typeof getPresentationTheme === "function" ? getPresentationTheme() : null;
    const css = String(theme?.cssVars?.["--slide-bg"] || "");
    const colours = (css.match(/#[0-9a-f]{6}\b/gi) || []).map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
    if (!colours.length) return "";
    const mean = [0, 1, 2].map(c => Math.round(colours.reduce((sum, rgb) => sum + rgb[c], 0) / colours.length));
    return `#${mean.map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

// Everything about a molecule's look that its viewer can change in place, as one update message.
function moleculeEmbedSettingsMessage(elData, slide) {
    return {
        type: "pptmaker:molecule:update",
        name: elData.moleculeName || "Molecule",
        backgroundColor: normalizeMoleculeBackgroundColor(elData.styles?.backgroundColor || "#020617"),
        fogColor: moleculeFogColor(slide),
        depthCue: elData.moleculeDepthCue !== false,
        autoRotate: Boolean(elData.moleculeAutoRotate),
        playback: normalizeMoleculePlayback(elData.moleculePlayback),
        notes: normalizeMoleculeNotes(elData.moleculeNotes),
        projection: elData.moleculeProjection === "orthographic" ? "orthographic" : "perspective",
        defaultStyle: ["cartoon", "stick", "sphere", "line", "surface"].includes(elData.moleculeDefaultStyle) ? elData.moleculeDefaultStyle : "cartoon",
        defaultColor: ["default", "chain", "amino", "ssJmol", "secondary", "accessible", "spectrum", "custom"].includes(elData.moleculeDefaultColor) ? elData.moleculeDefaultColor : "spectrum",
        layers: Array.isArray(elData.moleculeRepresentationLayers)
            ? elData.moleculeRepresentationLayers.map(normalizeMoleculeRepresentationLayer).slice(0, 12)
            : [],
    };
}

// Brings a molecule element already on the page up to date with its data without reloading the viewer: its box,
// background, orbit/select mode and the viewer's settings.
function syncMoleculeElementNode(node, elData, slide) {
    if (!node || !elData) return;
    syncElementSurface(elData, slide);
    const background = normalizeMoleculeBackgroundColor(elData.styles?.backgroundColor || "#020617");
    node.style.transform = typeof canvasElementTransform === "function" ? canvasElementTransform(elData) : `translate(${elData.x}px, ${elData.y}px)`;
    node.setAttribute("data-x", elData.x);
    node.setAttribute("data-y", elData.y);
    if (elData.width) node.style.width = elData.width;
    if (elData.height) node.style.height = elData.height;
    node.style.backgroundColor = background;
    const wrapper = node.querySelector(".molecule-embed-wrapper");
    if (wrapper) wrapper.style.backgroundColor = background;
    const interactive = Boolean(elData.moleculeInteractive);
    node.classList.toggle("molecule-interactive", interactive);
    node.setAttribute("data-molecule-interactive", interactive ? "true" : "false");
    const shield = node.querySelector(".molecule-editor-shield");
    if (shield) shield.hidden = interactive;
    const toggle = node.querySelector(".molecule-editor-toggle");
    if (toggle) {
        toggle.classList.toggle("active", interactive);
        toggle.title = interactive ? "Switch to select and resize mode" : "Enable 3D orbit mode";
        toggle.setAttribute("aria-label", interactive ? "Switch molecule to select and resize mode" : "Enable molecule 3D orbit mode");
        const icon = toggle.querySelector("i");
        if (icon) icon.className = `fa-solid ${interactive ? "fa-cube" : "fa-arrow-pointer"}`;
        const label = toggle.querySelector("span");
        if (label) label.textContent = interactive ? "Orbit" : "Select";
    }
    node.querySelector(".molecule-embed-frame")?.contentWindow?.postMessage(moleculeEmbedSettingsMessage(elData, slide), "*");
}

// What a molecule's viewer must be reloaded for (its file); everything else is changed in place.
const MOLECULE_IN_PLACE_KEYS = new Set([
    "x", "y", "width", "height", "moleculeName", "moleculeInteractive", "moleculeAutoRotate", "moleculeProjection",
    "moleculePlayback", "moleculeNotes", "moleculeDefaultStyle", "moleculeDefaultColor", "moleculeRepresentationLayers", "moleculeDepthCue", "moleculeViewState", "moleculeBackgroundMode",
]);
function moleculeReloadSignature(elData) {
    const rest = {};
    Object.keys(elData || {}).forEach(key => {
        if (!MOLECULE_IN_PLACE_KEYS.has(key)) rest[key] = elData[key];
    });
    if (rest.styles) {
        const { backgroundColor: _bg, ...styles } = rest.styles;
        rest.styles = styles;
    }
    return rest;
}

// Live bridges by iframe. Slide re-renders replace iframes without telling us, so each new attach sweeps the
// bridges whose iframe has left the page; otherwise every render would leak a window "message" listener.
const _moleculeDataBridges = new Map();

function _sweepDetachedMoleculeBridges() {
    for (const [frame, cleanup] of _moleculeDataBridges) {
        if (!frame.isConnected) {
            cleanup();
            _moleculeDataBridges.delete(frame);
        }
    }
}

function attachMoleculeDataBridge(iframe, elementData = {}) {
    const trajectoryUrl = String(elementData.moleculeTrajectory?.url || "");
    const contentUrl = isMoleculeContentUrl(elementData.content) ? String(elementData.content || "") : "";
    const fetchable = trajectoryUrl && !/^data:/i.test(trajectoryUrl) ? trajectoryUrl : "";
    if (!iframe || (!contentUrl && !fetchable)) return null;
    _sweepDetachedMoleculeBridges();
    _moleculeDataBridges.get(iframe)?.();
    const onMessage = async event => {
        if (!iframe.isConnected && iframe._moleculeDataBridgeAttached) {
            window.removeEventListener("message", onMessage);
            _moleculeDataBridges.delete(iframe);
            return;
        }
        const message = event.data || {};
        if (!message || message.type !== "pptmaker:molecule:data-request") return;
        if (event.source !== iframe.contentWindow) return;
        if (!message.url || (message.url !== contentUrl && message.url !== fetchable)) return;
        try {
            const response = await fetch(message.url, { credentials: "same-origin" });
            if (!response.ok) throw new Error(`Molecule fetch failed (${response.status})`);
            // Blobs support disk-backed slices. Only the header and requested frames need JS buffers.
            const data = message.binary ? await response.blob() : await response.text();
            iframe.contentWindow?.postMessage({
                type: "pptmaker:molecule:data-response",
                requestId: message.requestId,
                data,
            }, "*");
        } catch (err) {
            iframe.contentWindow?.postMessage({
                type: "pptmaker:molecule:data-response",
                requestId: message.requestId,
                error: err?.message || "Could not load molecule data",
            }, "*");
        }
    };
    window.addEventListener("message", onMessage);
    iframe.addEventListener("load", () => {
        iframe._moleculeDataBridgeAttached = true;
    }, { once: true });
    const cleanup = () => window.removeEventListener("message", onMessage);
    iframe._moleculeDataBridgeCleanup = cleanup;
    _moleculeDataBridges.set(iframe, cleanup);
    return cleanup;
}
