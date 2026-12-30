// Each row is a matched observation. Summaries use the within-row differences.
(() => {
    const numeric = text => text?.trim() ? Number(text.replace(",", ".")) : NaN;
    const fmt = v => String(+v.toPrecision(6));
    function pairs(data, parse) {
        const rows = parse(data.data);
        const first = rows[0] || [];
        const header = first.length === 3 && first.every(Boolean) && first.slice(1).every(cell => !Number.isFinite(numeric(cell))) ? rows.shift() : null;
        if (!rows.length || rows.length > 250) throw new Error("Use 1–250 rows with an ID and two measurements per row.");
        const seen = new Set();
        const items = rows.map(([id,a,b,...rest], i) => {
            const row = i + (header ? 2 : 1);
            const start = numeric(a), end = numeric(b), delta = end-start;
            if (!id || rest.length || !Number.isFinite(delta)) throw new Error(`Row ${row} needs an ID and two finite numbers.`);
            if (seen.has(id)) throw new Error(`ID “${id}” occurs twice. Give each pair a unique ID.`);
            seen.add(id);
            return {id,start,end,delta};
        });
        return { items, before: data.before || header?.[1] || "Before", after: data.after || header?.[2] || "After" };
    }

    function summarize(items, key, median) {
        const values = items.map(p => p[key]);
        if (!median) return values.reduce((sum,v) => sum + v / values.length, 0);
        values.sort((a,b) => a-b);
        const mid = Math.floor(values.length / 2);
        return values.length % 2 ? values[mid] : values[mid-1]/2 + values[mid]/2;
    }

    SlideForgePlugins.register({
        id: "paired-change", version: "1", name: "Paired Change", icon: "fa-solid fa-right-left",
        description: "Draw matched before and after values with a mean or median paired change.",
        insert: { fill: true, category: "Statistics", label: "Paired change", keywords: "before after matched samples slopegraph repeated measures paired dot plot dumbbell difference" },
        defaultSize: {width: 560, height: 360}, sizeAware: true, askOnInsert: false,
        defaultData: {
            data: "ID,Baseline,Follow-up\nA,42,67\nB,48,53\nC,56,76\nD,68,61\nE,34,58\nF,61,70\nG,52,46\nH,38,64",
            before: "", after: "", unit: "", summary: "median", labels: false, fontSize: 15, up: "#0072b2", down: "#d55e00",
        },
        fields: [
            {key: "data", type: "table", label: "Matched measurements", columns: ["ID","Before","After"], rows: 7, hint: "One row per pair. An optional header names the conditions."},
            {key: "unit", type: "text", label: "Value axis", placeholder: "e.g. Score (%)"},
            {key: "summary", type: "select", label: "Summary", options: [{value:"median",label:"Median"},{value:"mean",label:"Mean"},{value:"none",label:"Individual pairs only"}]},
            {key: "labels", type: "checkbox", label: "IDs", checkboxLabel: "Label each pair on the left"},
            {key: "before", type: "text", label: "Left condition", placeholder: "From header", advanced: true},
            {key: "after", type: "text", label: "Right condition", placeholder: "From header", advanced: true},
            {key: "up", type: "color", label: "Increase", advanced: true},
            {key: "down", type: "color", label: "Decrease", advanced: true},
            {key: "fontSize", type: "number", label: "Text size (px)", min:10, max:28, advanced:true},
        ],
        normalize(d) {
            const colour = (value, fallback) => /^#[a-f\d]{6}$/i.test(value) ? value : fallback;
            return {data: String(d.data), before: String(d.before || "").trim(), after: String(d.after || "").trim(), unit: String(d.unit || "").trim(),
                summary: ["mean","none"].includes(d.summary) ? d.summary : "median", labels: d.labels === true,
                up: colour(d.up,"#0072b2"), down: colour(d.down,"#d55e00"), fontSize: Math.min(28, Math.max(10, +d.fontSize || 15))};
        },
        render(data, ctx) {
            const { items, before, after } = pairs(data,ctx.parseTable);
            const size = data.fontSize, ink = ctx.textColor;
            const measure = value => ctx.measureText(value,{size,weight:600});
            const results = data.summary !== "none";
            const median = data.summary === "median";
            const difference = summarize(items, "delta", median);
            const change = (median ? "Median" : "Mean") + " paired change  " + (difference > 0 ? "+" : "") + fmt(difference);
            const n = "n = " + items.length;
            const w = Math.max(ctx.width, size*24, measure(change)+measure(n)+4*size, 2*Math.max(measure(before), measure(after))+size*5);
            const h = Math.max(ctx.height, size*14, data.unit ? measure(data.unit)+size*6 : 0);
            const top = size*2.8, bottom = h - size*2.15;
            const values = items.flatMap(p => [p.start,p.end]);
            const lo = Math.min(...values), hi = Math.max(...values);
            if (Math.max(Math.abs(lo), Math.abs(hi)) > 1e290 || (hi > lo && hi-lo < Math.max(1e-280, Math.abs(lo), Math.abs(hi))*1e-10))
                throw new Error("Subtract the baseline offset or rescale the measurements before plotting.");
            const axis = ctx.niceTicks(lo,hi,Math.min(7, Math.floor((bottom-top)/(2.5*size))));
            const y = v => bottom - (bottom-top)*(v-axis.min)/(axis.max-axis.min);
            const ids = data.labels ? Math.max(...items.map(p => measure(p.id))) + 2*size : 0;
            const left = (data.unit ? 2.4 : .7)*size + Math.max(...axis.ticks.map(t => measure(fmt(t))));
            const x1 = Math.max(left + size + ids, w*.27, measure(before)/2+size);
            const x2 = Math.min(w*.78, w - Math.max(measure(after)/2, results ? measure(fmt(summarize(items,"end",median))) + size : 0) - size);
            if (x2-x1 < Math.max(5*size, (measure(before)+measure(after))/2+size)) throw new Error("Widen the plot or shorten the labels.");
            const svg = [];
            function text(x,y,value,anchor="middle",attrs="") {
                svg.push(`<text x="${x}" y="${y}" text-anchor="${anchor}" ${attrs}>${ctx.escapeXml(String(value))}</text>`);
            }
            text(size*.4, size*1.15, results ? change : "Individual pairs", "start", 'font-weight="700"');
            text(w-size*.4, size*1.15, n, "end", 'font-weight="600"');
            if (data.unit) text(0,0,data.unit,"middle",`transform="translate(${size} ${(bottom+top)/2}) rotate(-90)"`);
            for (const t of axis.ticks) {
                svg.push(`<path d="M${left} ${y(t)}H${w}" stroke="${ink}" opacity=".13"/>`);
                text(left-size*.5,y(t)+size*.34,String(t),"end");
            }
            text(x1,h-size*.35,before,"middle",'font-weight="600"');
            text(x2,h-size*.35,after,"middle",'font-weight="600"');
            const alpha = Math.max(.1, Math.min(.78, 10/items.length));
            const radius = Math.max(2,Math.min(size*.32, 25/Math.sqrt(items.length)));
            for (const item of items) {
                const colour = item.delta > 0 ? data.up : item.delta < 0 ? data.down : ink;
                const a = y(item.start), b = y(item.end);
                svg.push(`<g fill="${colour}"><title>${ctx.escapeXml(item.id)} · ${item.start} → ${item.end}</title>
                    <path d="M${x1} ${a}L${x2} ${b}" stroke="${colour}" stroke-width="2" opacity="${alpha}"/>
                    <circle cx="${x1}" cy="${a}" r="${radius}"/><circle cx="${x2}" cy="${b}" r="${radius}"/></g>`);
            }
            if (data.labels) {
                const sorted = items.slice().sort((a,b) => b.start-a.start);
                const spacing = size*1.15;
                if ((sorted.length-1)*spacing > bottom-top) throw new Error("Make the plot taller or turn off pair labels.");
                let last = top-spacing;
                sorted.forEach((p,i) => {
                    const at = Math.min(bottom-spacing*(sorted.length-1-i), Math.max(last+spacing,y(p.start)));
                    const labelX = x1-size*1.8;
                    text(labelX,at+size*.33,p.id,"end");
                    svg.push(`<path d="M${labelX+size*.25} ${at}L${x1-radius-2} ${y(p.start)}" stroke="${ink}" opacity=".45"/>`);
                    last = at;
                });
            }
            if (results) {
                // Independent ticks show each condition's summary. A joining line would imply
                // the median of differences is always the difference of medians.
                for (const [x,key] of [[x1,"start"],[x2,"end"]]) {
                    const v = summarize(items,key,median), at = y(v);
                    svg.push(`<path d="M${x-size*.8} ${at}h${size*1.6}" stroke="${ink}" stroke-linecap="round" stroke-width="4"/>`);
                    if (key === "end" || !data.labels) text(x+(key === "end" ? size*1.2 : -size*1.2),at+size*.34,fmt(v),key === "end" ? "start" : "end",'font-weight="700"');
                }
            }
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" fill="${ink}">${svg.join("")}</svg>`;
        },
    });
})();
