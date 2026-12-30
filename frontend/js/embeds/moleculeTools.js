// Only plain, bounded data crosses the sandbox boundary or enters the deck.
function normalizeMoleculeNotes(value) {
    const marks = [], views = [];
    for (const item of Array.isArray(value?.marks) ? value.marks.slice(0, 32) : []) {
        const atoms = item?.atoms;
        if (!Array.isArray(atoms) || ![1, 2, 3].includes(atoms.length) ||
            !atoms.every(i => Number.isSafeInteger(i) && i >= 0) || new Set(atoms).size !== atoms.length) continue;
        marks.push({ atoms: atoms.slice(), text: String(item.text || "").slice(0, 60) });
    }
    for (const item of Array.isArray(value?.views) ? value.views.slice(0, 32) : []) {
        const view = normalizeMoleculeViewState(item);
        const image = item?.thumbnail;
        const preview = typeof image === "string" && image.length <= 16384 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)
            ? { thumbnail: image } : {};
        if (view) views.push({ ...view, ...preview, name: String(item.name || "View").slice(0, 60),
            frame: Math.max(1, Math.min(1000000, Math.round(Number(item.frame) || 1))) });
    }
    const pins = Array.isArray(value?.pins) ? [...new Set(value.pins.slice(0, 64).filter(i => Number.isSafeInteger(i) && i >= 0))] : [];
    return pins.length ? { marks, views, pins } : { marks, views };
}

// Relays only within the originating slide, in the editor and the Web ZIP.
function installMoleculeSync() {
    const leaders = new WeakMap();
    window.addEventListener("message", event => {
        const data = event.data;
        if (data?.type !== "pptmaker:molecule:sync" || !Number.isFinite(data.progress)) return;
        const source = Array.from(document.querySelectorAll("iframe[data-sf-molecule]")).find(f => f.contentWindow === event.source);
        const slide = source?.closest("section, .slide") || source?.closest("[data-slide-index]");
        if (!slide) return;
        const leader = leaders.get(slide);
        if (!data.manual && leader?.isConnected && source !== leader && data.playing) return;
        if (data.playing) leaders.set(slide, source);
        else leaders.delete(slide);
        for (const other of slide.querySelectorAll("iframe[data-sf-molecule]")) {
            if (other !== source) other.contentWindow?.postMessage({
                type: "pptmaker:molecule:follow", time: data.time, progress: data.progress, playing: data.playing === true, manual: data.manual === true,
            }, "*");
        }
    });
}

// Runs inside the viewer. NGL representations keep labels and measurements on
// the atoms during playback, rotation and high-resolution still exports.
function installMoleculeTools(api) {
    const { stage, component, payload } = api;
    const byId = id => document.getElementById(id);
    const panel = byId("inspect-panel"), toggle = byId("inspect-toggle");
    const mode = byId("inspect-mode"), result = byId("inspect-result"), name = byId("inspect-name");
    const views = byId("mol-views"), remove = byId("mol-remove-view");
    const label = byId("inspect-label"), focus = byId("inspect-focus"), undo = byId("inspect-undo");
    let chosen = [], atom, activeView = -1, drawings = [];
    let authoredNotes = structuredClone(payload.notes);
    let anchors = [];
    function layoutLabels() {
        if (anchors.length < 2) return;
        const placed = [];
        for (const anchor of anchors) {
            const pos = component.structure.getAtomProxy(anchor.index).positionToVector3();
            const { x, y } = stage.viewerControls.getPositionOnCanvas(pos);
            let lane = 0;
            while (placed.some(p => Math.abs(p.x-x) < 110 && Math.abs(p.y-y-22*lane) < 20)) lane++;
            placed.push({ x, y: y+22*lane });
            if (lane !== anchor.lane) {
                anchor.repr.setParameters({ yOffset: 1 + lane * 2.8 });
                anchor.lane = lane;
            }
        }
    }
    function updateViews() {
        const strip = byId("mol-previews");
        strip.replaceChildren();
        views.replaceChildren(new Option("Saved views", ""));
        payload.notes.views.forEach((v, i) => {
            const at = api.locate(v.frame);
            if (v.thumbnail) {
                const button = document.createElement("button");
                const img = document.createElement("img");
                img.src = v.thumbnail;
                img.alt = v.name;
                button.title = v.name + " · source frame " + v.frame;
                button.append(img, document.createTextNode(v.name));
                button.setAttribute("aria-pressed", String(activeView === i));
                button.onclick = () => visit(i);
                strip.append(button);
            }
            views.add(new Option(v.name + (api.frames() < 2 ? "" : at.exact ? " · " + (at.index + 1) : " · nearest to " + v.frame), String(i)));
        });
        if (activeView >= payload.notes.views.length) activeView = -1;
        views.value = activeView < 0 ? "" : String(activeView);
        views.hidden = payload.notes.views.length === 0;
        remove.disabled = activeView < 0;
    }
    const manager = byId("mol-items");
    function populateItems() {
        const previous = manager.value;
        manager.replaceChildren(new Option("Choose a mark or view", ""));
        for (const [key, items] of Object.entries({ marks: payload.notes.marks, views: payload.notes.views })) items.forEach((item,i) => {
            const type = item.atoms ? ["","Label","Distance","Angle"][item.atoms.length] : "View";
            manager.add(new Option(type + " · " + (item.name || item.text || item.atoms?.join(", ")), key + "-" + i));
        });
        manager.value = previous;
        if (manager.selectedIndex < 0) manager.selectedIndex = 0;
    }
    manager.onchange = () => {
        resetPicks();
        const [key, index] = manager.value.split("-");
        const item = payload.notes[key]?.[index];
        byId("mol-rename").value = item?.name || item?.text || "";
        measuring = item?.atoms?.length > 1 && item.atoms.every(i => i < component.structure.atomCount) ? item : null;
        updateFrame();
    };
    for (const button of panel.querySelectorAll("[data-item]")) button.onclick = () => {
        if (!manager.value || api.presenting() || payload.locked) return;
        const [key, raw] = manager.value.split("-"), list = payload.notes[key];
        const index = Number(raw), action = button.dataset.item;
        if (action === "rename") {
            const value = byId("mol-rename").value.trim();
            if (!value) return;
            list[index][key === "views" ? "name" : "text"] = value;
        } else if (action === "delete") {
            list.splice(index, 1);
            manager.value = "";
        } else {
            const j = index + (action === "up" ? -1 : 1);
            if (!list[j]) return;
            [list[index], list[j]] = [list[j], list[index]];
            manager.value = key + "-" + j;
        }
        if (key === "views") activeView = -1;
        commit();
        manager.onchange();
    };
    const residues = byId("mol-residues"), query = byId("mol-search");
    const browser = query.closest("details"), sequence = byId("mol-sequence");
    const prev = byId("mol-page-prev"), next = byId("mol-page-next");
    const pageSize = 100;
    let resultsStale = true, offset = 0, hover, pinned;
    const structure = component.structure;
    function selection(indices) {
        const atoms = [];
        for (const index of indices) {
            if (index >= structure.residueStore.count) continue;
            const res = structure.getResidueProxy(index);
            for (let j = 0; j < res.atomCount; j++) atoms.push(res.atomOffset + j);
        }
        return atoms.length ? "@" + atoms.join(",") : "";
    }
    function highlight(repr, indices, color) {
        const sele = selection(indices);
        if (!component.reprList.includes(repr)) repr = null;
        if (!sele) {
            if (repr) component.removeRepresentation(repr);
            return null;
        }
        if (repr?.repr.selection.string === sele) return repr;
        if (repr) repr.setSelection(sele);
        else repr = component.addRepresentation("ball+stick", { sele, color, radiusSize: 0.24 });
        // Each temporary hover otherwise leaves an atom-sized bitset in NGL.
        delete structure.atomSetCache[sele];
        return repr;
    }
    function preview(index) {
        hover = highlight(hover, index == null ? [] : [index], "#67e8f9");
    }
    function updatePins() {
        const pins = payload.notes.pins || [];
        const { helixColor, sheetColor, loopColor } = payload.playback;
        sequence.style.setProperty("--helix", helixColor);
        sequence.style.setProperty("--sheet", sheetColor);
        sequence.style.setProperty("--loop", loopColor);
        pinned = highlight(pinned, pins, "#f97316");
        byId("mol-clear-pins").hidden = !pins.length;
        for (const button of sequence.children) {
            button.setAttribute("aria-pressed", String(pins.includes(Number(button.dataset.index))));
        }
    }
    byId("mol-clear-pins").onclick = () => { delete payload.notes.pins; commit(); };
    function refreshResidues() {
        resultsStale = false;
        const selected = residues.value;
        const tokens = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const matches = [];
        const res = structure.getResidueProxy();
        const title = type => [res.chainname, res.resname + res.resno + (res.inscode || ""), type].filter(Boolean).join(" · ");
        for (let i = 0; tokens.length && i < structure.residueStore.count; i++) {
            res.index = i;
            const lower = title(api.secondaryType(res)).toLowerCase();
            if (!tokens.every(token => lower.includes(token))) continue;
            if (selected && i === Number(selected)) offset = Math.floor(matches.length / pageSize) * pageSize;
            matches.push(i);
        }
        const total = tokens.length ? matches.length : structure.residueStore.count;
        offset = Math.min(offset, Math.floor(Math.max(0, total - 1) / pageSize) * pageSize);
        const page = Array.from({length: Math.min(total - offset, pageSize)}, (_, i) => {
            const index = tokens.length ? matches[offset + i] : offset + i;
            res.index = index;
            const type = api.secondaryType(res);
            return { title: title(type), index, letter: type ? res.getResname1() : "", type };
        });
        byId("mol-page-count").textContent = total ? (offset + 1) + "–" + (offset + page.length) + " of " + total : "0 results";
        prev.disabled = offset === 0;
        next.disabled = offset + page.length >= total;
        // Keep keyboard focus and the selected residue when assignments change.
        if (residues.length === page.length + 1 && page.every(({title, index}, i) =>
            residues.options[i + 1].value === String(index) && residues.options[i + 1].text === title)) return;
        // Ordinary frame changes only affect the labels and colours. Avoid
        // detaching focused buttons and rebuilding the sequence during playback.
        if (residues.length === page.length + 1 && page.every((item, i) => residues.options[i + 1].value === String(item.index))) {
            let letter = 0;
            page.forEach((item, i) => {
                residues.options[i + 1].text = item.title;
                if (!item.letter) return;
                const button = sequence.children[letter++];
                button.title = item.title;
                button.dataset.type = item.type;
                button.setAttribute("aria-label", item.title);
            });
            return;
        }
        const focused = sequence.contains(document.activeElement) ? document.activeElement.dataset.index : null;
        preview(null);
        residues.replaceChildren(new Option(total ? "Fit a residue…" : "No matches", ""),
            ...page.map(item => new Option(item.title, String(item.index))));
        if (page.some(item => String(item.index) === selected)) residues.value = selected;
        sequence.replaceChildren();
        for (const item of page) {
            if (!item.letter) continue;
            const button = document.createElement("button");
            button.textContent = item.letter;
            button.title = item.title;
            button.setAttribute("aria-label", item.title);
            button.dataset.index = item.index;
            button.dataset.type = item.type;
            button.onmouseenter = button.onfocus = () => preview(item.index);
            button.onmouseleave = button.onblur = () => preview(null);
            button.onclick = () => {
                const pins = payload.notes.pins || [];
                if (pins.includes(item.index)) payload.notes.pins = pins.filter(i => i !== item.index);
                else if (pins.length < 64) payload.notes.pins = [...pins, item.index];
                else { result.textContent = "Clear a highlight before adding another."; return; }
                if (!payload.notes.pins.length) delete payload.notes.pins;
                preview(null);
                commit();
            };
            sequence.append(button);
            if (String(item.index) === focused) button.focus({ preventScroll: true });
        }
        byId("mol-sequence-help").hidden = !sequence.childElementCount;
        updatePins();
    }
    function refreshIfOpen() {
        if (resultsStale && !panel.hidden && browser.open) refreshResidues();
        if (panel.hidden || !browser.open) preview(null);
    }
    function goToPage(start) {
        offset = start;
        residues.value = "";
        refreshResidues();
    }
    prev.onclick = () => goToPage(offset - pageSize);
    next.onclick = () => goToPage(offset + pageSize);
    query.oninput = () => goToPage(0);
    browser.ontoggle = refreshIfOpen;
    residues.onchange = () => {
        if (!residues.value) return;
        api.pause();
        api.focus(selection([Number(residues.value)]));
    };
    const contacts = byId("mol-contacts");
    let contactLayer, contactFrame;
    function showContacts() {
        if (component.reprList.includes(contactLayer)) component.removeRepresentation(contactLayer);
        contactLayer = null;
        if (!contacts.value) return;
        contactFrame = api.sourceFrame();
        const all = contacts.value === "all";
        contactLayer = component.addRepresentation("contact", {
            sele: "not water", hydrogenBond: true, backboneHydrogenBond: true,
            halogenBond: all, hydrophobic: all, ionicInteraction: all,
            metalCoordination: all, piStacking: all, cationPi: all,
            radiusSize: 0.07, disablePicking: true,
        });
    }
    contacts.onchange = showContacts;
    function thumbnail() {
        try {
            const source = stage.viewer.renderer.domElement;
            if (!source.width || !source.height) return;
            const canvas = document.createElement("canvas");
            canvas.width = 128;
            canvas.height = 80;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = payload.backgroundColor === "transparent" ? "#0f172a" : payload.backgroundColor;
            ctx.fillRect(0, 0, 128, 80);
            const scale = Math.min(128 / source.width, 80 / source.height);
            const w = source.width * scale, h = source.height * scale;
            stage.viewer.render();
            ctx.drawImage(source, (128 - w) / 2, (80 - h) / 2, w, h);
            return canvas.toDataURL("image/jpeg", 0.8);
        } catch {
            // A camera bookmark is still useful when the GPU cannot supply a preview.
            return undefined;
        }
    }
    // PDB has fixed columns. NGL's own writer lets a long residue number or name
    // push the coordinates out of theirs, and other programs then misread them.
    function pdbFile(remark) {
        const notes = new Set(), chains = new Map(), lines = [];
        const names = new Set();
        structure.eachChain(chain => names.add(chain.chainname || " "));
        const free = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"].filter(id => !names.has(id));
        for (const name of names) {
            if (name.length > 1 && !free.length) return { error: "Too many chains for the one-letter names of a PDB file." };
            chains.set(name, name.length > 1 ? free.shift() : name);
            if (name.length > 1) notes.add("chain " + name + " is now " + chains.get(name));
        }
        const cut = (text, width, what) => {
            if (text.length > width) notes.add(what + " names are cut to " + width + " letters");
            return text.slice(0, width);
        };
        let serial = 0, model = 0, error = "";
        const many = structure.modelStore.count > 1;
        structure.eachModel(part => {
            if (many) lines.push("MODEL     " + String(++model).padStart(4));
            part.eachAtom(atom => {
                const name = cut(atom.atomname, 4, "atom"), residue = cut(atom.resname, 4, "residue");
                const xyz = [atom.x, atom.y, atom.z].map(v => v.toFixed(3).padStart(8));
                if (xyz.some(v => v.length > 8)) error = "The coordinates are too large for a PDB file.";
                if (atom.resno > 9999) notes.add("residue numbers restart after 9999");
                const charge = atom.formalCharge;
                lines.push((atom.hetero ? "HETATM" : "ATOM  ") + String(++serial).padStart(5) + " " +
                    (name.length < 4 && atom.element.length < 2 ? " " + name : name).padEnd(4) + (atom.altloc || " ") +
                    residue.padStart(3).padEnd(4) + chains.get(atom.chainname || " ") +
                    String(atom.resno % 10000).padStart(4) + (atom.inscode || " ") + "   " + xyz.join("") +
                    (atom.occupancy ?? 1).toFixed(2).padStart(6) + Math.min(999.99, atom.bfactor || 0).toFixed(2).padStart(6) +
                    " ".repeat(10) + atom.element.padStart(2) + (charge ? Math.abs(charge) + (charge > 0 ? "+" : "-") : ""));
            });
            if (many) lines.push("ENDMDL");
        });
        const remarks = [remark, ...notes].map(note => "REMARK   1 " + note);
        return { error, notes: [...notes], text: [...remarks, ...lines, "END", ""].join("\n") };
    }
    byId("mol-pdb").onclick = () => {
        api.pause();
        const frame = api.sourceFrame();
        if (structure.atomCount > 99999) {
            result.textContent = "Too many atoms for five-digit PDB serials.";
            return;
        }
        const file = pdbFile("SlideHelix displayed coordinates, source frame " + frame);
        if (file.error) { result.textContent = file.error; return; }
        const link = document.createElement("a");
        link.download = payload.name.replace(/\.[^.]*$/, "") + "-frame-" + frame + ".pdb";
        link.href = URL.createObjectURL(new Blob([file.text], { type: "chemical/x-pdb" }));
        link.click();
        if (file.notes.length) result.textContent = "Saved to fit PDB columns: " + file.notes.join(", ") + ".";
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    };
    function draw() {
        if (contacts.value && !component.reprList.includes(contactLayer)) showContacts();
        if (measuring && !payload.notes.marks.includes(measuring)) {
            resetPicks();
            byId("mol-rename").value = "";
        }
        populateItems();
        updatePins();
        drawings.forEach(r => { if (component.reprList.includes(r)) component.removeRepresentation(r); });
        drawings = [];
        const labels = {}, pairs = [], triples = [];
        for (const mark of payload.notes.marks) {
            if (mark.atoms.some(i => i >= component.structure.atomCount)) continue;
            if (mark.atoms.length === 1) labels[mark.atoms[0]] = mark.text;
            if (mark.atoms.length === 2) pairs.push(mark.atoms);
            if (mark.atoms.length === 3) triples.push(mark.atoms);
        }
        const style = { color: "#f97316", labelColor: "#ffffff", labelSize: 2.2, labelBackground: true, labelBackgroundColor: "#0f172a" };
        if (pairs.length) drawings.push(component.addRepresentation("distance", { ...style, atomPair: pairs, labelUnit: "angstrom" }));
        if (triples.length) drawings.push(component.addRepresentation("angle", { ...style, atomTriple: triples, sectorVisible: false }));
        anchors = Object.keys(labels).map(key => {
            const repr = component.addRepresentation("label", {
                sele: "@" + key, labelType: "text", labelText: labels,
                color: "#ffffff", backgroundColor: "#0f172a", showBackground: true, backgroundOpacity: 0.85,
                zOffset: 2, yOffset: 1, radiusType: "size", radiusSize: 2.2,
            });
            drawings.push(repr);
            return { index: Number(key), repr, lane: 0 };
        });
        layoutLabels();
        api.changed();
        undo.disabled = !payload.notes.marks.length;
        api.drawn();
    }
    function commit() {
        updateViews();
        draw();
        if (api.presenting() || payload.locked) return;
        authoredNotes = structuredClone(payload.notes);
        window.parent.postMessage({
            type: "pptmaker:molecule:notes", elementId: payload.elementId, notes: payload.notes,
        }, "*");
    }
    function addMark(atoms, text = "") {
        if (payload.notes.marks.length >= 32) {
            result.textContent = "Remove a mark before adding another.";
            return;
        }
        payload.notes.marks.push({ atoms, text });
        commit();
    }
    function visit(i) {
        const target = payload.notes.views[i];
        if (!target) return;
        activeView = i;
        updateViews();
        api.visit(target);
    }
    function describe(a) {
        return [a.chainname, a.resname + a.resno + (a.inscode || ""), a.atomname].filter(Boolean).join(" · ");
    }
    let measuring;
    let picked = null; // the line about the atom clicked, written again for each frame
    function updateFrame() {
        if (contacts.value && contactFrame !== api.sourceFrame()) showContacts();
        if (!panel.hidden) byId("mol-performance").textContent = api.performance();
        if (picked && !measuring) result.textContent = picked();
        if (!measuring || panel.hidden || !payload.notes.marks.includes(measuring)) return;
        const [u,v,w] = measuring.atoms.map(i => component.structure.getAtomProxy(i).positionToVector3());
        result.textContent = w ? (u.sub(v).angleTo(w.sub(v)) * 180 / Math.PI).toFixed(1) + "°" : u.distanceTo(v).toFixed(2) + " Å";
    }
    function resetPicks() {
        measuring = null;
        picked = null;
        chosen = [];
        atom = null;
        label.disabled = focus.disabled = true;
        result.textContent = ["Click an atom to inspect it.", "Choose two atoms.", "Choose three atoms. The second is the vertex."][mode.selectedIndex];
    }
    function pick(proxy) {
        const a = proxy?.atom || proxy?.closestBondAtom;
        if (!a) return;
        api.pause();
        measuring = null;
        atom = a.index;
        focus.disabled = label.disabled = false;
        const info = describe(a);
        const index = a.index;
        const line = () => [info, a.element, "#" + a.serial, api.secondaryType(component.structure.getAtomProxy(index))].filter(Boolean).join(" · ");
        result.textContent = line();
        if (mode.value === "inspect") {
            picked = line;
            return;
        }
        if (chosen.includes(atom)) { result.textContent = "Choose a different atom."; return; }
        chosen.push(atom);
        const needed = mode.value === "distance" ? 2 : 3;
        if (chosen.length < needed) {
            result.textContent = info + " · " + chosen.length + " of " + needed;
            return;
        }
        addMark(chosen);
        measuring = payload.notes.marks.find(mark => mark.atoms === chosen);
        updateFrame();
        chosen = [];
    }
    toggle.hidden = false;
    toggle.onclick = () => {
        panel.hidden = !panel.hidden;
        refreshIfOpen();
        toggle.setAttribute("aria-expanded", String(!panel.hidden));
        resetPicks();
        updateFrame();
    };
    mode.onchange = resetPicks;
    focus.onclick = () => {
        if (atom == null) return;
        const residue = component.structure.getAtomProxy(atom).residueIndex;
        const selected = [];
        component.structure.eachAtom(a => { if (a.residueIndex === residue) selected.push(a.index); });
        api.focus("@" + selected.join(","));
    };
    label.onclick = () => {
        if (atom == null) return;
        addMark([atom], name.value.trim() || describe(component.structure.getAtomProxy(atom)));
        name.value = "";
    };
    undo.onclick = () => { payload.notes.marks.pop(); commit(); };
    byId("mol-save-view").onclick = () => {
        const state = api.view();
        if (!state) return;
        if (payload.notes.views.length >= 32) { result.textContent = "Remove a saved view first."; return; }
        api.pause();
        activeView = payload.notes.views.length;
        payload.notes.views.push({ ...state, thumbnail: thumbnail(), frame: api.sourceFrame(), name: name.value.trim() || "View " + (activeView + 1) });
        name.value = "";
        commit();
    };
    views.onchange = () => {
        if (views.value) visit(Number(views.value));
        else { activeView = -1; updateViews(); }
    };
    remove.onclick = () => {
        if (activeView < 0) return;
        payload.notes.views.splice(activeView, 1);
        activeView = -1;
        commit();
    };
    stage.signals.clicked.add(proxy => {
        if (!panel.hidden) pick(proxy);
        else if (api.presenting() && payload.playback.advance && payload.notes.views.length) {
            visit((activeView + 1) % payload.notes.views.length);
        }
    });
    resetPicks();
    updateViews();
    draw();
    return {
        draw, updateFrame, layoutLabels,
        structureChanged() {
            resultsStale = true;
            refreshIfOpen();
        },
        updateViews,
        reset() {
            activeView = -1;
            updateViews();
            panel.hidden = true;
            toggle.setAttribute("aria-expanded", "false");
            preview(null);
            contacts.value = "";
            showContacts();
            if (JSON.stringify(authoredNotes) !== JSON.stringify(payload.notes)) {
                payload.notes = structuredClone(authoredNotes);
                updateViews();
                draw();
            }
        },
        sync(notes) {
            if (JSON.stringify(notes) === JSON.stringify(payload.notes)) return;
            payload.notes = notes;
            authoredNotes = structuredClone(notes);
            updateViews();
            draw();
        },
    };
}
