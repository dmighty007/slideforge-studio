// Numeric traces with optional trailing means. The saved SVG is also the
// background of the live inspector, so exports and talks use identical axes.
(() => {
    const colours = ["#0072b2", "#d55e00", "#009e73", "#cc79a7", "#e69f00", "#56b4e9"];
    const fmt = n => String(Number(n.toPrecision(12)));
    const number = v => v == null || v === "" ? NaN : Number(v.replace(",", "."));
    const maxRows = 20001;

    // Every n-th sample of a trace that is too long to keep in the deck, with the axis labels, legends and column
    // names. The first line records it, so the count stays with the table.
    function thin(text, limit) {
        const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        if (lines.includes("&")) throw new Error("Use a single XVG dataset with one column per run.");
        const head = lines.filter(line => /^@\s*(s[0-5]\s+legend|[xy]axis\s+label)\s/i.test(line) || ScientificPlots.plumedFields(line));
        if (head.length > 9) head.length = 9;
        const body = lines.filter(line => !/^[@#]/.test(line));
        if (!body.length) throw new Error("Add a time column and at least one trace.");
        const spaced = !/[,;\t]/.test(body[0]);
        if (!Number.isFinite(number(body[0].split(spaced ? /\s+/ : /[,;\t]/)[0]))) head.push(body.shift());
        // XVG columns are padded: "   100.0000000    0.2000000" is "100 0.2".
        const short = spaced ? body.map(line => line.split(/\s+/).map(cell => /^-?\d+\.\d*0$|^-?\d+\.$/.test(cell) ?
            cell.replace(/\.?0*$/, "") : cell).join(" ")) : body;
        const size = short.reduce((sum,line) => sum + line.length + 1, 0);
        for (let step = Math.max(1, Math.floor(size/limit)); step < short.length; step++) {
            const kept = step === 1 ? short : short.filter((_,i) => i % step === 0);
            const note = step === 1 ? [] : [`# Every ${ordinal(step)} of ${short.length} samples`];
            const result = [...note, ...head, ...kept].join("\n");
            if (result.length <= limit && kept.length < maxRows) return result;
        }
        throw new Error("The rows of this file are too long. Keep the time and up to six value columns.");
    }
    const ordinal = n => n + (n % 100 > 10 && n % 100 < 14 ? "th" : ["th","st","nd","rd"][n % 10] || "th");

    function read(text, parse) {
        const lines = text.trim().split(/\r?\n/);
        const names = [];
        let xTitle = "", yTitle = "", thinned = "", fields = null;
        const body = lines.filter(line => {
            const match = line.match(/^\s*@\s*(s[0-5]\s+legend|[xy]axis\s+label)\s+"(.*)"/i);
            if (match) {
                const key = match[1].toLowerCase();
                const label = ScientificPlots.grace(match[2]);
                if (key[0] === "s") names[Number(key[1])] = label;
                else if (key[0] === "x") xTitle = label;
                else yTitle = label;
            }
            fields = fields || ScientificPlots.plumedFields(line);
            thinned = thinned || line.match(/^# (Every \d+\w\w of \d+ samples)$/)?.[1] || "";
            if (line.trim() === "&") throw new Error("Use a single XVG dataset with one column per run.");
            return line.trim() && !/^\s*[@#]/.test(line);
        });
        if (!body.length) throw new Error("Add a time column and at least one trace.");
        const rows = /[,;\t]/.test(body[0]) ? parse(body.join("\n"), { maxRows }) : body.map(line => line.trim().split(/\s+/));
        if (!rows.length) throw new Error("Add a time column and at least one trace.");
        // Data rows start with a time, so a word there makes the row a header, also with names such as 300 and 310.
        const header = /^\p{L}/u.test(rows[0][0]) && !/^(na|nan|n\/a|inf|infinity)$/i.test(rows[0][0]) ||
            rows[0][0] && !Number.isFinite(number(rows[0][0])) && rows[0].slice(1).every(s => !Number.isFinite(number(s))) ? rows.shift() : null;
        if (!rows.length) throw new Error("Add at least two time points.");
        const count = (header || rows[0]).length - 1;
        if (count < 1 || count > colours.length) throw new Error("Use time followed by one to six value columns.");
        if (rows.length < 2) throw new Error("Add at least two time points.");
        const traces = Array.from({ length: count }, (_, j) => ({ name: header?.[j+1] || names[j] || fields?.[j+1] || "Trace " + (j+1), values: [] }));
        const times = [];
        let min = Infinity, max = -Infinity;
        rows.forEach((row, i) => {
            const at = "Row " + (i + (header ? 2 : 1));
            const t = number(row[0]);
            if (!Number.isFinite(t) || (i && t <= times[i-1])) throw new Error(at + " needs a strictly increasing numeric time.");
            if (row.length > count + 1) throw new Error(at + " has extra columns.");
            times.push(t);
            traces.forEach(({values}, j) => {
                const cell = row[j+1];
                if (!cell || /^(na|nan|n\/a)$/i.test(cell)) return values.push(null);
                const v = number(cell);
                if (!Number.isFinite(v)) throw new Error(at + ", column " + (j+2) + " needs a number or a blank.");
                values.push(v);
                min = Math.min(min, v);
                max = Math.max(max, v);
            });
        });
        for (const trace of traces) if (trace.values.every(v => v === null)) throw new Error("No measurements for " + trace.name + ".");
        return { times, traces, min, max, xTitle: header?.[0] || xTitle || fields?.[0] || "Time", yTitle, thinned };
    }

    function rolling(values, window) {
        let sum = 0, start = 0;
        return values.map((v, i) => {
            if (v === null) { sum = 0; start = i + 1; return null; }
            sum += v;
            if (i - start >= window) sum -= values[start++];
            return sum / (i - start + 1);
        });
    }

    function layout(data, ctx) {
        const series = read(data.data, ctx.parseTable);
        const { times, traces, min, max } = series;
        const size = data.fontSize;
        const width = Math.max(ctx.width, 22 * size), height = Math.max(ctx.height, 14 * size);
        const xlabel = data.xLabel || series.xTitle, ylabel = data.yLabel || series.yTitle;
        const axis = (lo, hi, n) => {
            if (Math.max(Math.abs(lo), Math.abs(hi)) > 1e290 || (hi > lo && hi-lo < Math.max(1e-280, Math.abs(lo), Math.abs(hi)) * 1e-10))
                throw new Error("Rescale the values or subtract the initial offset before plotting.");
            return ctx.niceTicks(lo, hi, n);
        };
        const yAxis = axis(min, max, Math.min(7, Math.floor(height / (size*3))));
        const left = (ylabel ? 2.6 : 1.1)*size + Math.max(...yAxis.ticks.map(t => ctx.measureText(fmt(t), {size})));
        const right = width - size * 2.1;
        const xAxis = axis(times[0], times.at(-1), Math.min(9, Math.max(2, Math.floor((right-left)/(size*5)))));
        let row = 0, next = left;
        for (const trace of traces) {
            const span = 3.8*size + ctx.measureText(trace.name, {size, weight: 600});
            if (span > width-left) throw new Error("Shorten trace names or widen the plot.");
            if (next + span > width) { row++; next = left; }
            trace.keyX = next;
            trace.keyY = (1.15 + row*1.55)*size;
            next += span;
        }
        const top = (2.6 + row * 1.55)*size;
        const note = data.window > 1 ? data.window + "-sample mean" : "";
        const labelWidth = ctx.measureText(xlabel, {size,weight:600});
        const stack = note && (right-left-labelWidth)/2 < ctx.measureText(note,{size,italic:true})+size;
        const bottom = height - (stack ? 4.55 : 3.2)*size;
        if (labelWidth > right-left || ctx.measureText(ylabel,{size,weight:600}) > height)
            throw new Error("Shorten the axis labels or enlarge the plot.");
        if (bottom - top < 4*size || right - left < 7*size) throw new Error("Enlarge the plot or reduce the text size.");
        const x = t => left + (right-left) * (t-xAxis.min) / (xAxis.max-xAxis.min);
        const y = v => bottom - (bottom-top) * (v-yAxis.min) / (yAxis.max-yAxis.min);
        return { ...series, width, height, xlabel, ylabel, note, stack, size, top, bottom, left, right, xAxis, yAxis, x, y };
    }

    SlideForgePlugins.register({
        id: "time-series", version: "1", name: "Time Series", icon: "fa-solid fa-chart-line",
        description: "Compare traces over time and inspect the recorded samples.",
        insert: { fill: true, category: "Statistics", label: "Time series", keywords: "simulation trajectory RMSD GROMACS XVG signal time course traces line graph rolling mean" },
        defaultSize: { width: 680, height: 350 }, sizeAware: true, askOnInsert: false,
        defaultData: {
            data: "Time (ns),Run A,Run B\n0,0.12,0.10\n5,0.17,0.19\n10,0.16,0.22\n15,0.21,0.20\n20,0.19,0.27\n25,0.24,0.33\n30,0.20,0.32\n35,0.23,0.36\n40,0.22,0.31\n45,0.19,0.34\n50,0.23,0.38\n55,0.21,0.35\n60,0.22,0.37",
            xLabel: "", yLabel: "", window: 1, points: true, fontSize: 15,
        },
        fields: [
            { key: "data", type: "table", label: "Traces", columns: ["Time", "Values (1–6 columns)"], rows: 7,
                hint: "Paste CSV, spreadsheet cells, a single XVG dataset or a PLUMED COLVAR file. Blank values leave gaps. A loaded file over 60 KB is reduced to every n-th sample.", acceptXvg: true, thin,
                summarize(_rows, text) {
                    const { times, traces, thinned } = read(text, SlideForgePlugins.parseTable);
                    return times.length + " samples · " + traces.length + (traces.length === 1 ? " trace" : " traces") + (thinned ? " · " + thinned.toLowerCase() : "");
                } },
            { key: "xLabel", type: "text", label: "Time axis", placeholder: "From header" },
            { key: "yLabel", type: "text", label: "Value axis", placeholder: "e.g. RMSD (nm)" },
            { key: "window", type: "number", label: "Trailing mean (samples)", min: 1, max: 500, step: 1, hint: "Use 1 for raw values. Larger windows keep the raw trace faintly visible." },
            { key: "points", type: "checkbox", label: "Samples", checkboxLabel: "Mark points on sparse traces" },
            { key: "fontSize", advanced: true, label: "Text size (px)", type: "number", min: 10, max: 28 },
        ],
        normalize(d) {
            return { data: String(d.data), xLabel: String(d.xLabel || "").trim(), yLabel: String(d.yLabel || "").trim(),
                window: Math.min(500, Math.max(1, Math.round(+d.window || 1))), points: d.points !== false,
                fontSize: Math.min(28, Math.max(10, +d.fontSize || 15)) };
        },
        render(data, ctx) {
            const { width, height, times, traces, xAxis, yAxis, x, y, top, bottom, left, right, xlabel, ylabel, note, stack, size } = layout(data, ctx);
            const ink = ctx.textColor;
            const parts = [];
            const text = (a,b,value,anchor = "middle", extra = "") => parts.push(`<text x="${a}" y="${b}" text-anchor="${anchor}" ${extra}>${ctx.escapeXml(String(value))}</text>`);
            for (const v of yAxis.ticks) {
                parts.push(`<path d="M${left} ${y(v)}H${right}" stroke="${ink}" opacity=".16"/>`);
                text(left-size*.6, y(v)+size*.34, fmt(v), "end");
            }
            let previous = -Infinity;
            for (const t of xAxis.ticks) {
                const half = ctx.measureText(fmt(t), {size}) / 2;
                if (x(t) - half < previous || x(t)+half > width) continue;
                text(x(t), bottom+size*1.4, fmt(t));
                previous = x(t) + half + size;
            }
            text((left+right)/2,bottom+size*3,xlabel,"middle",'font-weight="600"');
            if (ylabel) text(0,0,ylabel,"middle",`transform="translate(${size} ${(top+bottom)/2}) rotate(-90)" font-weight="600"`);
            traces.forEach((trace,j) => {
                const colour = colours[j], { keyX:a, keyY:b } = trace;
                const dash = ["", "9 4", "3 3", "12 4 3 4", "6 3 2 3", "14 5"][j];
                parts.push(`<path d="M${a} ${b-size*.32}h${size*2}" stroke="${colour}" stroke-width="3" stroke-dasharray="${dash || "none"}"/>`);
                text(a+size*2.45,b,trace.name,"start",'font-weight="600"');
                const plot = (values, raw) => {
                    const path = [], dots = [];
                    values.forEach((v,i) => {
                        if (v === null) return;
                        const px = x(times[i]).toFixed(2), py = y(v).toFixed(2);
                        const start = values[i-1] == null;
                        path.push((start ? "M" : "L") + px + " " + py);
                        if (!raw && ((data.points && times.length <= (right-left)/8) || (start && values[i+1] == null)))
                            dots.push(`<circle cx="${px}" cy="${py}" r="3.4" fill="${colour}"/>`);
                    });
                    parts.push(`<path d="${path.join("")}" fill="none" stroke="${colour}" stroke-width="${raw ? 1.3 : 2.6}" opacity="${raw ? .32 : 1}" stroke-dasharray="${raw ? "none" : dash || "none"}" stroke-linejoin="round"/>`, ...dots);
                };
                if (data.window > 1) plot(trace.values, true);
                plot(data.window > 1 ? rolling(trace.values, data.window) : trace.values, false);
            });
            if (note) text(stack ? (left+right)/2 : right, height-size*.2, note, stack ? "middle" : "end", 'font-style="italic"');
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="${ink}" font-size="${size}" font-family="Arial, Helvetica, sans-serif">${parts.join("")}</svg>`;
        },
        mount(host, data, ctx) {
            const { width, height, times, traces, xlabel, x, top, bottom } = layout(data,ctx);
            const { signal } = ctx;
            host.style.background = "transparent";
            host.tabIndex = 0;
            host.setAttribute("aria-label", "Inspect samples with the pointer or left and right arrows");
            const cursor = document.createElement("div"), tip = document.createElement("output");
            cursor.style.cssText = "position:absolute;border-left:1px dashed " + ctx.textColor + ";pointer-events:none";
            tip.style.cssText = "position:absolute;padding:7px 10px;background:#0f172a;color:white;border-radius:6px;font:13px/1.5 system-ui;white-space:pre;pointer-events:none";
            host.append(cursor, tip);
            let index = 0;
            function show(i) {
                index = Math.max(0, Math.min(times.length-1, i));
                const scale = Math.min(host.clientWidth/width, host.clientHeight/height);
                const xPos = (host.clientWidth-width*scale)/2 + x(times[index])*scale;
                const yPos = (host.clientHeight-height*scale)/2 + top*scale;
                cursor.hidden = tip.hidden = false;
                cursor.style.left = xPos+"px";
                cursor.style.top = tip.style.top = yPos+"px";
                cursor.style.height = (bottom-top)*scale+"px";
                tip.textContent = [xlabel + "  " + times[index], ...traces.map(t => t.name + "  " + (t.values[index] ?? "—"))].join("\n");
                tip.style.left = Math.max(0, xPos + tip.offsetWidth + 12 > host.clientWidth ? xPos-tip.offsetWidth-8 : xPos+8)+"px";
            }
            function hide() { cursor.hidden = tip.hidden = true; }
            hide();
            host.addEventListener("pointermove", event => {
                const box = host.getBoundingClientRect();
                const scale = Math.min(box.width/width, box.height/height);
                const px = (event.clientX - box.left - (box.width-width*scale)/2)/scale;
                let lo = 0, hi = times.length-1;
                while (lo < hi) {
                    const mid = Math.floor((lo+hi)/2);
                    if ((x(times[mid])+x(times[mid+1]))/2 < px) lo = mid+1;
                    else hi = mid;
                }
                show(lo);
            }, {signal});
            host.addEventListener("pointerleave", hide, {signal});
            host.addEventListener("blur", hide, {signal});
            host.addEventListener("keydown", e => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                show(index + (e.key === "ArrowLeft" ? -1 : 1));
            }, {signal});
        },
    });
})();
