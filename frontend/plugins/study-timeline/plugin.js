// Numeric units are continuous. Calendar boundaries are UTC days, independent
// of the presenter's time zone. An empty end or a zero duration is a milestone.
(() => {
    const day = 86400000;
    const fmt = v => String(+v.toPrecision(6));
    const date = value => {
        if (!/^\d{4}-\d\d-\d\d$/.test(value)) return NaN;
        const time = Date.parse(value+"T00:00:00Z");
        return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value ? time / day : NaN;
    };
    const numeric = value => value ? Number(value.replace(",", ".")) : NaN;
    const hex = value => /^#[\da-f]{6}$/i.test(value);
    function read(data, parse) {
        const rows = parse(data.data);
        const heading = /^(start|begin|from)$/i.test(rows[0]?.[1] || "");
        if (heading) rows.shift();
        if (!rows.length || rows.length > 60) throw new Error("Enter between 1 and 60 phases or milestones.");
        const calendar = /^\d{4}-/.test(rows[0][1]);
        const convert = calendar ? date : numeric;
        const format = calendar ? "YYYY-MM-DD dates" : "numeric times";
        const items = rows.map(([name,start,end,progress,colour,...rest],i) => {
            const row = "Row " + (i + (heading ? 2 : 1));
            if (!name || rest.length) throw new Error(row + " needs a phase name and up to four more columns.");
            const a = convert(start), b = end ? convert(end) : a;
            if (![a,b].every(Number.isFinite)) throw new Error(row + " needs " + format + " throughout.");
            if (a > b) throw new Error(row + " ends before it starts.");
            const pct = progress ? numeric(progress.replace(/%$/,"")) : null;
            if (pct !== null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) throw new Error(row + " needs progress between 0 and 100.");
            if (colour && !hex(colour)) throw new Error(row + " needs a colour such as #0072b2.");
            return {name,a,b,pct,colour: colour || data.colour};
        });
        const marker = data.marker ? convert(data.marker) : null;
        if (marker !== null && !Number.isFinite(marker)) throw new Error("Use " + format + " for the reference line.");
        if (data.sort) items.sort((a,b) => a.a-b.a);
        return {items,calendar,marker};
    }

    SlideForgePlugins.register({
        id: "study-timeline", version:"1", name:"Study Timeline", icon:"fa-solid fa-calendar-days",
        description: "Schedule project phases and milestones on a shared numeric or calendar axis.",
        insert: {fill:true, category:"Figures & references", label:"Study timeline", keywords:"Gantt chart schedule phases milestones progress dates weeks roadmap project plan"},
        defaultSize:{width:720,height:330}, sizeAware:true, askOnInsert:false,
        defaultData: {
            data: "Phase,Start,End,Progress,Colour\nDesign,0,3,100\nData collection,2,8,75\nInterim review,6,,,#d55e00\nAnalysis,6,10,30\nManuscript,9,13,0\nSubmission,13,,,#009e73",
            axis:"", marker:"", markerLabel:"", colour:"#0072b2", sort:false, showProgress:true, fontSize:15,
        },
        fields: [
            {key:"data",type:"table",label:"Schedule", columns:["Phase","Start","End","%","Colour"], rows:7, hint:"Use numbers or YYYY-MM-DD dates. Leave End blank for a milestone. Progress and hex colour are optional."},
            {key:"axis",type:"text",label:"Axis title",placeholder:"e.g. Week from start"},
            {key:"marker",type:"text",label:"Reference line",placeholder:"Number or YYYY-MM-DD"},
            {key:"markerLabel",type:"text",label:"Reference label",placeholder:"e.g. Today"},
            {key:"sort",type:"checkbox",label:"Order",checkboxLabel:"Sort by start time"},
            {key:"showProgress",type:"checkbox",label:"Progress",checkboxLabel:"Show completion percentages"},
            {key:"colour",type:"color",label:"Default colour",advanced:true},
            {key:"fontSize",type:"number",label:"Text size (px)",min:10,max:28,advanced:true},
        ],
        normalize(d) {
            return {data:String(d.data), axis:String(d.axis || "").trim(), marker:String(d.marker ?? "").trim(), markerLabel:String(d.markerLabel || "").trim(),
                sort:d.sort === true, showProgress:d.showProgress !== false, colour:hex(d.colour) ? d.colour : "#0072b2",
                fontSize:Math.max(10,Math.min(28,+d.fontSize || 15))};
        },
        render(data,ctx) {
            const {items,calendar,marker} = read(data,ctx.parseTable);
            const ink = ctx.textColor, size = data.fontSize, measure = s => ctx.measureText(s,{size,weight:600});
            const progress = data.showProgress && items.some(p => p.pct !== null);
            const left = Math.max(...items.map(p => measure(p.name))) + 1.6*size;
            const w = Math.max(ctx.width, left + 19*size);
            const right = w - (progress ? measure("100%")+1.4*size : size);
            const top = marker !== null ? 2.1*size : .4*size;
            const foot = (data.axis ? 3.5 : 2.1)*size;
            const step = Math.max(size*1.9,(ctx.height-top-foot)/items.length);
            const bottom = top + items.length*step, h = bottom+foot;
            const bounds = items.flatMap(p => [p.a,p.b]);
            if (marker !== null) bounds.push(marker);
            let min = Math.min(...bounds), max = Math.max(...bounds);
            if (min === max) { min -= 1; max += 1; }
            const range = max-min;
            if (range > 1e290 || range <= Math.max(1e-280,Math.abs(min),Math.abs(max))*1e-10) throw new Error("Rescale the time axis.");
            const x = v => left + (right-left)*((v-min)/(max-min));
            const parts = [];
            const text = (a,b,value,anchor="middle",extra="") => parts.push(`<text x="${a}" y="${b}" text-anchor="${anchor}" ${extra}>${ctx.escapeXml(String(value))}</text>`);
            const tickCount = Math.max(2,Math.min(10,Math.floor((right-left)/(size*(calendar ? 7.5 : 4)))));
            let ticks;
            if (calendar) {
                const count = Math.min(range,tickCount);
                ticks = Array.from({length:count+1}, (_,i) => min+Math.round(range*i/count));
            } else {
                const nice = ctx.niceTicks(min,max,tickCount);
                min = nice.min;
                max = nice.max;
                ticks = nice.ticks;
            }
            const label = v => calendar ? new Date(v*day).toISOString().slice(0,10) : String(v);
            let prev = -Infinity;
            for (const tick of ticks) {
                const title = label(tick), half = measure(title)/2;
                const pos = Math.min(w-half-size*.2,x(tick));
                if (pos-half < prev) continue;
                parts.push(`<path d="M${x(tick)} ${top}V${bottom}" stroke="${ink}" opacity=".16" stroke-dasharray="3 4"/>`);
                text(pos,bottom+size*1.4,title);
                prev = pos+half+size*.4;
            }
            items.forEach(({name,a,b,pct,colour},i) => {
                const y = top + (i+.5)*step, r = Math.min(.5*size,step*.23);
                if (i%2 === 0) parts.push(`<rect x="0" y="${y-step/2}" width="${w}" height="${step}" rx="4" fill="${ink}" opacity=".04"/>`);
                text(left-size,y+size*.34,name,"end",'font-weight="600"');
                if (a === b) {
                    parts.push(`<path d="M${x(a)} ${y-r}l${r} ${r}l-${r} ${r}l-${r} -${r}Z" fill="${colour}"/>`);
                } else {
                    const bar = (fraction,alpha) => parts.push(`<rect x="${x(a)}" y="${y-r}" width="${(x(b)-x(a))*fraction}" height="${2*r}" rx="${r*.5}" fill="${colour}" opacity="${alpha}"/>`);
                    if (progress && pct !== null) {
                        bar(1,.22);
                        if (pct > 0) bar(pct/100,1);
                    } else bar(1,1);
                }
                if (progress && pct !== null) text(w-size*.35,y+size*.34,fmt(pct)+"%","end");
            });
            if (marker !== null) {
                const title = data.markerLabel || label(marker);
                if (measure(title) > w-size) throw new Error("Shorten the reference label.");
                const edge = measure(title)/2 + size*.3;
                parts.push(`<path d="M${x(marker)} ${top-.4*size}V${bottom}" stroke="${ink}" stroke-width="2" stroke-dasharray="5 3"/>`);
                text(Math.max(edge,Math.min(w-edge,x(marker))),size*1.15,title,"middle",'font-weight="700"');
            }
            if (data.axis) text((left+right)/2,h-size*.2,data.axis,"middle",'font-weight="600"');
            return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" fill="${ink}">${parts.join("")}</svg>`;
        },
    });
})();
