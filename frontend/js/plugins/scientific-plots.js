// Shared drawing and input helpers for the built-in scientific plots. Interactive
// overlays use the same logical coordinate system as the saved SVG.
const ScientificPlots = (() => {
    const palette = ["#0072b2", "#d55e00", "#009e73", "#aa4499", "#e69f00", "#56b4e9", "#997700", "#64748b"];
    const missing = cell => /^(?:NA|N\/A|NaN)?$/i.test(String(cell ?? "").trim());
    const num = cell => {
        const s = String(cell ?? "").trim().replace(",", ".").replace("−", "-");
        const n = Number(s);
        return s && Math.abs(n) <= 1e100 && (n === 0 || Math.abs(n) >= 1e-100) ? n : NaN;
    };
    const fmt = value => String(Number(value.toPrecision(6)));
    const colour = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
    function check(condition, message) {
        if (!condition) throw new Error(message);
    }

    function table(text, ctx, maxRows, maxColumns) {
        const rows = ctx.parseTable(text, { maxRows: maxRows + 1, maxColumns: maxColumns + 1 });
        check(rows.length, "Add a table of measurements.");
        check(rows.length <= maxRows && rows.every(row => row.length <= maxColumns),
            `Use at most ${maxRows} rows and ${maxColumns} columns including headers.`);
        return rows;
    }

    // Grace markup in XVG labels: \S super, \s sub, \N normal, \x or \f{Symbol} Greek, \cE\C for Å.
    // Letters without a Unicode super- or subscript are written as ^X or _X.
    const greek = Object.fromEntries([..."abcdefghiklmnopqrstuwxyzABCDEFGHIKLMNOPQRSTUWXYZ"].map((c,i) =>
        [c, [..."αβχδεφγηικλμνοπθρστυωξψζΑΒΧΔΕΦΓΗΙΚΛΜΝΟΠΘΡΣΤΥΩΞΨΖ"][i]]));
    const scripts = {
        S:[..."0123456789+-=()abcdefghijklmnoprstuvwxyz"].map((c,i) => [c,[..."⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ"][i]]),
        s:[..."0123456789+-=()aehijklmnoprstuvx"].map((c,i) => [c,[..."₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ"][i]]),
    };
    scripts.S = new Map(scripts.S);
    scripts.s = new Map(scripts.s);
    function grace(label) {
        if (!label.includes("\\")) return label;
        const runs = [{script:"", text:""}];
        let symbol = false, upper = false;
        for (const [token,code,font,char] of label.matchAll(/\\(?:([fhvzZRTrtl])\{([^}]*)\}|(.))|[^\\]+/gs)) {
            const run = runs.at(-1);
            if (code === "f") symbol = /symbol/i.test(font);
            else if (code) continue;
            else if (char === "x") symbol = true;
            else if (char === "c" || char === "C") upper = char === "c";
            else if (char === "S" || char === "s") runs.push({script:char, text:""});
            else if (char === "N" || char === "B") {
                runs.push({script:"", text:""});
                if (char === "B") symbol = false;
            } else if (char === "\\") run.text += "\\";
            else if (char === undefined) run.text += [...token].map(c => upper ? String.fromCharCode(c.charCodeAt(0) | 128) :
                symbol ? greek[c] || c : c).join("");
        }
        return runs.map(({script,text}) => {
            if (!script || !text) return text;
            const map = scripts[script];
            return [...text].every(c => map.has(c)) ? [...text].map(c => map.get(c)).join("") : (script === "S" ? "^" : "_")+text;
        }).join("");
    }

    // Column names of a PLUMED file, from its "#! FIELDS time phi psi" line.
    function plumedFields(line) {
        const match = line.match(/^\s*#!\s*FIELDS\s+(.*\S)/);
        return match ? match[1].split(/\s+/) : null;
    }

    // Accept one whitespace-delimited XVG or PLUMED dataset as well as ordinary spreadsheet text.
    function trace(text, ctx, columns) {
        const labels = {};
        let fields = null;
        const lines = String(text).split(/\r?\n/).map(s => s.trim()).filter(s => {
            const match = s.match(/^@\s*([xy])axis\s+label\s+"(.*)"/i);
            if (match) labels[match[1].toLowerCase()] = grace(match[2]);
            fields = fields || plumedFields(s);
            check(s !== "&", "Load a single XVG dataset at a time.");
            return s && !/^[@#]/.test(s);
        });
        check(lines.length > 0, "Add data to draw the plot.");
        const rows = /[,;\t]/.test(lines[0]) ? table(lines.join("\n"), ctx, 10001, columns) : lines.map(s => s.split(/\s+/));
        check(rows.length <= 10001 && rows.every(row => row.length <= columns), "Check the number of rows and columns.");
        return { rows, labels, fields };
    }

    // Fixed-width PDB records. Keep chain breaks, insertion codes and the first model.
    // Prefer the shared conformer, then A, then the first seen.
    function backbone(source) {
        const residues = [], modified = new Set();
        let current, segment = 0;
        for (const line of source.split(/\r?\n/)) {
            if (/^ENDMDL|^END\s*$/.test(line)) break;
            if (/^TER\b/.test(line)) { segment++; current = null; continue; }
            if (line.startsWith("MODRES")) modified.add((line[16]?.trim() || "_")+":"+line.slice(12,15).trim()+line.slice(18,23).trim());
            const hetero = line.startsWith("HETATM");
            if (!hetero && !line.startsWith("ATOM  ")) continue;
            const name = line.slice(12,16).trim();
            if (!["N","CA","C"].includes(name)) continue;
            const chain = line[21]?.trim() || "_", number = line.slice(22,27).trim(), type = line.slice(17,20).trim();
            const id = chain + ":" + type + number;
            if (current?.id !== id) {
                if (current && current.chain !== chain) segment++;
                current = {id, chain, segment, hetero, rest:type+number, sequence:parseInt(number,10), priority:{},
                    calcium:/^CA[L2]?$/.test(type)};
                residues.push(current);
            }
            if (name === "CA" && line.slice(76,78).trim().toUpperCase() === "CA") current.calcium = true;
            const rank = line[16] === " " ? 3 : line[16] === "A" ? 2 : 1;
            if (current.priority[name] >= rank) continue;
            const xyz = [30,38,46].map(offset => num(line.slice(offset, offset+8)));
            check(xyz.every(Number.isFinite), "Invalid PDB coordinates for " + id);
            current[name] = xyz;
            current.priority[name] = rank;
        }
        // Modified residues (MSE, SEP) are HETATM records inside the chain. Ligands and ions are not bonded to it.
        const kept = residues.filter((r,i) =>
            !(r.calcium && !r.N && !r.C) &&
            (!r.hetero || modified.has(r.id) || peptideBond(residues[i-1],r) || peptideBond(r,residues[i+1])));
        check(kept.length, "No backbone atoms of a protein found in the first PDB model.");
        // Copies of a molecule can follow each other without TER or a new chain ID. Their numbering starts again.
        const restarts = kept.map((r,i) => i > 0 && kept[i-1].segment === r.segment &&
            r.sequence < kept[i-1].sequence && !peptideBond(kept[i-1],r));
        let extra = 0;
        kept.forEach((r,i) => { r.segment += restarts[i] ? ++extra : extra; });
        // Number the copies when their residue IDs would be the same.
        const ids = new Set(), repeated = new Set();
        for (const r of kept) {
            if (ids.has(r.id)) repeated.add(r.chain);
            ids.add(r.id);
        }
        const copies = new Map();
        for (const r of kept) {
            if (!repeated.has(r.chain)) continue;
            if (!copies.has(r.chain)) copies.set(r.chain, []);
            const seen = copies.get(r.chain);
            if (!seen.includes(r.segment)) seen.push(r.segment);
            r.id = (r.chain === "_" ? "" : r.chain) + (seen.indexOf(r.segment)+1) + ":" + r.rest;
        }
        return kept;
    }

    function peptideBond(a, b) {
        return Boolean(a?.C && b?.N && a.segment === b.segment && Math.hypot(...a.C.map((v,i) => v-b.N[i])) <= 2);
    }

    function axis(min, max, count, ctx) {
        check(Number.isFinite(min) && Number.isFinite(max), "No finite values to plot.");
        if (min === max) {
            const pad = Math.abs(min)*0.1 || 1;
            min -= pad;
            max += pad;
        }
        check(max - min > Math.max(Math.abs(min), Math.abs(max))*1e-10, "Subtract the large common offset before plotting.");
        return ctx.niceTicks(min, max, count);
    }

    function drawing(data, ctx) {
        const size = data.fontSize;
        const ink = ctx.textColor || "#172033";
        const width = Math.max(ctx.width, size*26), height = Math.max(ctx.height, size*18);
        const parts = [], points = [];
        const measure = (s, weight = 400) => ctx.measureText(String(s), { size, weight });
        function text(x, y, s, anchor = "middle", attrs = "") {
            parts.push(`<text x="${x}" y="${y}" text-anchor="${anchor}" ${attrs}>${ctx.escapeXml(String(s))}</text>`);
        }
        function path(d, stroke = ink, attrs = "") {
            parts.push(`<path d="${d}" fill="none" stroke="${stroke}" ${attrs}/>`);
        }
        function dot(x, y, radius, fill, detail, attrs = "") {
            parts.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${radius}" fill="${fill}" ${attrs}/>`);
            points.push({x, y, detail});
        }
        function legend(entries) {
            // Reserve the top left for the editor's Explore button. Centre
            // each legend row independently so square plots stay balanced.
            const rows = [[]], widths = [0];
            const usable = width - 5*size;
            for (const [label, fill] of entries) {
                const space = measure(label,600) + size*2.5;
                check(space <= usable, "Shorten the legend names or widen the plot.");
                if (widths.at(-1) + space > usable) {
                    rows.push([]);
                    widths.push(0);
                }
                rows.at(-1).push({label,fill,space});
                widths[widths.length-1] += space;
            }
            rows.forEach((row,i) => {
                let x = Math.max(4.8*size, (width-widths[i])/2 + .8*size);
                const y = size*(1.15 + i*1.55);
                for (const {label,fill,space} of row) {
                    parts.push(`<circle cx="${x}" cy="${y-size*.34}" r="${size*.32}" fill="${fill}"/>`);
                    text(x + size*.75, y, label, "start", 'font-weight="600"');
                    x += space;
                }
            });
            return (rows.length+1.3)*size;
        }
        function axes(xAxis, yAxis, xlabel, ylabel, top = size, square = false) {
            let left = size*(ylabel ? 2.5 : 1) + Math.max(...yAxis.ticks.map(t => measure(t)));
            let right = width - Math.max(size, measure(xAxis.ticks.at(-1))*.55);
            let bottom = height - size*(xlabel ? 3.15 : 1.85);
            if (square) {
                const dx = xAxis.max-xAxis.min, dy = yAxis.max-yAxis.min;
                const scale = Math.min((right-left)/dx, (bottom-top)/dy);
                left += (right-left-dx*scale)/2;
                right = left + dx*scale;
                top += (bottom-top-dy*scale)/2;
                bottom = top + dy*scale;
            }
            check(right-left >= 6*size && bottom-top >= 5*size, "Enlarge this plot or use smaller text.");
            check(measure(xlabel) < right-left && measure(ylabel) < bottom+top, "Shorten the axis labels or enlarge the plot.");
            const x = v => left + (right-left)*(v-xAxis.min)/(xAxis.max-xAxis.min);
            const y = v => bottom - (bottom-top)*(v-yAxis.min)/(yAxis.max-yAxis.min);
            let end = -Infinity;
            for (const t of xAxis.ticks) {
                const half = measure(t)/2;
                if (x(t)-half < end) continue;
                path(`M${x(t)} ${top}V${bottom}`, ink, t === 0 ? 'opacity=".38"' : 'opacity=".12"');
                text(x(t), bottom+size*1.34, t);
                end = x(t)+half+size*.6;
            }
            for (const t of yAxis.ticks) {
                path(`M${left} ${y(t)}H${right}`, ink, t === 0 ? 'opacity=".38"' : 'opacity=".12"');
                text(left-size*.55, y(t)+size*.33, t, "end");
            }
            if (xlabel) text((left+right)/2, bottom+size*2.85, xlabel, "middle", 'font-weight="600"');
            if (ylabel) text(0, 0, ylabel, "middle", `transform="translate(${left-size*1.5-Math.max(...yAxis.ticks.map(t => measure(t)))} ${(top+bottom)/2}) rotate(-90)" font-weight="600"`);
            return {x, y, left, top, right, bottom};
        }
        return { width, height, ink, size, parts, points, text, path, dot, measure, legend, axes };
    }

    // Matrix labels are sampled for readability. Every cell remains inspectable.
    function matrix(g, { names, cell, detail, key, lower, values }) {
        const {width, height, size, text, parts, measure} = g;
        const length = names.length;
        const label = Math.max(...names.map(n => measure(n))) + size*.8;
        const side = Math.min(height-label-size*2.45, width-label-size*.6);
        check(side >= 6*size, "Shorten the labels or enlarge the matrix.");
        const step = side/length;
        const left = (width + label - side)/2, top = size*.3;
        const stride = Math.max(1, Math.ceil(size*1.22/step));
        const fills = new Map();
        for (let i = 0; i < length; i++) {
            const mid = (i+.5)*step;
            if (i % stride === 0) {
                text(left-size*.5, top+mid+size*.33, names[i], "end");
                text(0, 0, names[i], "end", `transform="translate(${left+mid+size*.33} ${top+side+size*.5}) rotate(-90)"`);
            }
            for (let j = 0; j <= (lower ? i : length-1); j++) {
                const {fill, value, dark} = cell(i,j);
                if (!fills.has(fill)) fills.set(fill, []);
                fills.get(fill).push(`M${j} ${i}h1v1h-1Z`);
                if (values && value && measure(value) + size*.25 <= step && step > size*1.25)
                    text(left+(j+.5)*step, top+mid+size*.34, value, "middle", `fill="${dark ? "#ffffff" : "#172033"}"`);
            }
        }
        parts.unshift(`<g transform="translate(${left} ${top}) scale(${step})" shape-rendering="crispEdges">` +
            Array.from(fills, ([fill,cells]) => `<path fill="${fill}" d="${cells.join("")}"/>`).join("") + "</g>");
        if (step > 9) {
            const grid = [];
            for (let i = 1; i < length; i++) {
                grid.push(`M${left} ${top+i*step}h${lower ? (i+1)*step : side}M${left+i*step} ${top+side}v-${lower ? side-(i-1)*step : side}`);
            }
            g.path(grid.join(""), "#ffffff", 'opacity=".55"');
        }
        const span = key.reduce((s,[label]) => s+measure(label)+size*2.5, 0);
        let x = (width-span)/2 + size*.6;
        check(span <= width, "Widen the matrix to fit the legend.");
        for (const [label,fill] of key) {
            parts.push(`<rect x="${x}" y="${height-size*1.4}" width="${size}" height="${size}" rx="2" fill="${fill}"/>`);
            text(x+size*1.35, height-size*.56, label, "start");
            x += measure(label)+size*2.5;
        }
        g.grid = { length, lower, left, top, step, detail };
    }

    function inspect(host, scene, signal) {
        const { width, height, points, grid } = scene;
        const tip = document.createElement("output");
        tip.style.cssText = "position:absolute;pointer-events:none;white-space:pre-wrap;overflow-wrap:anywhere;max-width:85%;background:#0f172a;color:white;padding:7px 10px;border-radius:6px;font:13px/1.5 system-ui";
        const focus = document.createElement("div");
        focus.style.cssText = "position:absolute;pointer-events:none;box-sizing:border-box;border:2px solid #fff;box-shadow:0 0 0 1.5px #0f172a;transform:translate(-50%,-50%)";
        host.style.background = "transparent";
        host.tabIndex = 0;
        host.setAttribute("aria-label", grid ? "Inspect cells with the arrow keys" : "Inspect points with the left and right arrow keys");
        host.append(focus, tip);
        const hide = () => { focus.hidden = tip.hidden = true; };
        hide();
        let index = 0, row = 0, col = 0;
        function show() {
            const scale = Math.min(host.clientWidth/width, host.clientHeight/height);
            const point = grid ? { x: grid.left+(col+.5)*grid.step, y: grid.top+(row+.5)*grid.step, detail:grid.detail(row,col) } : points[index];
            if (!point) return hide();
            const px = (host.clientWidth-width*scale)/2+point.x*scale;
            const py = (host.clientHeight-height*scale)/2+point.y*scale;
            focus.hidden = tip.hidden = false;
            focus.style.left = px+"px";
            focus.style.top = py+"px";
            focus.style.width = focus.style.height = (grid ? Math.max(6, grid.step*scale) : 15)+"px";
            focus.style.borderRadius = grid ? "2px" : "50%";
            tip.textContent = point.detail;
            tip.style.left = clamp(px+12+tip.offsetWidth > host.clientWidth ? px-tip.offsetWidth-12 : px+12, 0, host.clientWidth-tip.offsetWidth)+"px";
            tip.style.top = Math.max(0, Math.min(py+10, host.clientHeight-tip.offsetHeight-3))+"px";
        }
        host.addEventListener("pointermove", event => {
            const box = host.getBoundingClientRect();
            const scale = Math.min(box.width/width, box.height/height);
            const x = (event.clientX-box.left-(box.width-width*scale)/2)/scale;
            const y = (event.clientY-box.top-(box.height-height*scale)/2)/scale;
            if (grid) {
                const i = Math.floor((y-grid.top)/grid.step), j = Math.floor((x-grid.left)/grid.step);
                if (i < 0 || j < 0 || i >= grid.length || j >= grid.length || (grid.lower && j > i)) return hide();
                row = i;
                col = j;
            } else {
                let best = Infinity;
                points.forEach((p,i) => {
                    const d = (x-p.x)**2 + (y-p.y)**2;
                    if (d < best) { best = d; index = i; }
                });
                if (best > (36/scale)**2) return hide();
            }
            show();
        }, {signal});
        host.addEventListener("keydown", event => {
            const delta = {ArrowLeft:[0,-1], ArrowRight:[0,1], ArrowUp:[-1,0], ArrowDown:[1,0]}[event.key];
            if (!delta) return;
            event.preventDefault();
            if (grid) {
                row = clamp(row+delta[0], 0, grid.length-1);
                col = clamp(col+delta[1], 0, grid.lower ? row : grid.length-1);
            } else index = clamp(index+delta[1]-delta[0], 0, points.length-1);
            show();
        }, {signal});
        host.addEventListener("blur",hide,{signal});
        host.addEventListener("pointerleave",hide,{signal});
    }

    function register(definition, plot) {
        function scene(data, ctx) {
            const g = drawing(data,ctx);
            plot(data,ctx,g);
            return g;
        }
        SlideForgePlugins.register({
            version: "1", sizeAware: true, askOnInsert: false, defaultSize: {width: 580, height: 420},
            ...definition,
            defaultData: { fontSize: 15, ...definition.defaultData },
            fields: [...definition.fields, {key:"fontSize", label:"Text size (px)", type:"number", min:10, max:26, advanced:true}],
            normalize(d) {
                return { ...definition.normalize(d), data:String(d.data ?? ""), fontSize:clamp(+d.fontSize || 15,10,26) };
            },
            render(data,ctx) {
                const g = scene(data,ctx);
                return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g.width} ${g.height}" font-size="${g.size}" font-family="Arial, Helvetica, sans-serif" fill="${g.ink}">${g.parts.join("")}</svg>`;
            },
            mount(host,data,ctx) {
                inspect(host,scene(data,ctx),ctx.signal);
            },
        });
    }
    return { register, palette, check, missing, num, fmt, colour, clamp, table, trace, grace, plumedFields, backbone, peptideBond, axis, matrix };
})();
