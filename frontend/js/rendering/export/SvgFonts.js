// The fonts of an exported SVG, inside the file: opened on its own it has none of the app's fonts, and its text came out
// in the browser's serif face, wider than the boxes it was set for.

const GENERIC = /(?:^|,)\s*(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|math|ui-[a-z-]+)\s*$/i;
const SERIF = /serif|roman|times|garamond|georgia|tinos|caladea|cambria|schola|stix|lora|merriweather|fraunces|newsreader|cinzel|book/i;
const MONO = /mono|code|courier|typewriter/i;

// Every font list ends in a general family, for programs that do not read fonts in an SVG (Inkscape, Illustrator).
export function withGenericFamilies(svg) {
    return svg.replace(/font-family="([^"]*)"/g, (all, list) => {
        if (!list.trim() || GENERIC.test(list)) return all;
        const generic = MONO.test(list) ? "monospace" : SERIF.test(list) && !/sans/i.test(list) ? "serif" : "sans-serif";
        return `font-family="${list}, ${generic}"`;
    });
}

const familiesOf = list => String(list || "").split(",").map(name => name.trim().replace(/^['"]|['"]$/g, "").toLowerCase()).filter(Boolean);
const weightOf = value => (/^bold/i.test(value) ? 700 : Number.parseInt(value, 10) || 400);

function fontFaceRules() {
    const found = [];
    const read = sheet => {
        let rules;
        try {
            rules = sheet?.cssRules;
        } catch (_error) {
            return; // a stylesheet of another site
        }
        for (const rule of rules || []) {
            if (rule instanceof CSSImportRule) read(rule.styleSheet);
            else if (rule instanceof CSSFontFaceRule) {
                const url = /url\(["']?([^"')]+)["']?\)/.exec(rule.style.getPropertyValue("src"))?.[1];
                if (!url) continue;
                const [from, to] = rule.style.getPropertyValue("font-weight").split(/\s+/).filter(Boolean).map(weightOf);
                found.push({
                    family: familiesOf(rule.style.getPropertyValue("font-family"))[0],
                    italic: /italic|oblique/.test(rule.style.getPropertyValue("font-style")),
                    from: from || 400,
                    to: to || from || 400,
                    range: rule.style.getPropertyValue("unicode-range"),
                    url: new URL(url, sheet.href || document.baseURI).href,
                });
            }
        }
    };
    [...document.styleSheets].forEach(read);
    return found;
}

function covers(range, codes) {
    if (!range) return true;
    return range.split(",").some(part => {
        const [low, high] = part.trim().replace(/^U\+/i, "").split("-");
        const from = Number.parseInt(low.replace(/\?/g, "0"), 16);
        const to = Number.parseInt((high || low).replace(/\?/g, "F"), 16);
        for (const code of codes) if (code >= from && code <= to) return true;
        return false;
    });
}

// The faces a browser takes for a weight: the nearest, heavier ones first for bold text and lighter ones first otherwise.
function facesFor(faces, weight, italic) {
    const styled = faces.some(face => face.italic === italic) ? faces.filter(face => face.italic === italic) : faces;
    const away = face => {
        if (weight >= face.from && weight <= face.to) return 0;
        const gap = face.from > weight ? face.from - weight : weight - face.to;
        const heavier = face.from > weight;
        return gap + (heavier === weight > 500 ? 0 : 1000);
    };
    const nearest = Math.min(...styled.map(away));
    return styled.filter(face => away(face) === nearest);
}

async function dataUrl(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`font: ${response.status}`);
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).replace(/^data:[^;,]*/, "data:font/woff2"));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export async function embedSvgFonts(svg) {
    const all = fontFaceRules();
    const parsed = new DOMParser().parseFromString(svg, "text/html");
    const uses = new Map(); // family|weight|italic -> { faces, weight, italic, codes }
    const walker = parsed.createTreeWalker(parsed.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.nodeValue.trim()) continue;
        const own = name => {
            for (let at = node.parentElement; at; at = at.parentElement) {
                const value = at.getAttribute(name) || at.style?.getPropertyValue(name);
                if (value) return value;
            }
            return "";
        };
        const family = familiesOf(own("font-family")).find(name => all.some(face => face.family === name));
        if (!family) continue;
        const weight = weightOf(own("font-weight"));
        const italic = /italic|oblique/.test(own("font-style"));
        const key = `${family}|${weight}|${italic}`;
        if (!uses.has(key)) uses.set(key, { family, weight, italic, codes: new Set() });
        for (const letter of node.nodeValue) uses.get(key).codes.add(letter.codePointAt(0));
    }
    const wanted = new Set();
    uses.forEach(({ family, weight, italic, codes }) =>
        facesFor(all.filter(face => face.family === family), weight, italic)
            .filter(face => covers(face.range, codes))
            .forEach(face => wanted.add(face)),
    );
    const rules = await Promise.all([...wanted].map(async face => {
        try {
            const weight = face.from === face.to ? face.from : `${face.from} ${face.to}`;
            return `@font-face{font-family:"${face.family}";font-style:${face.italic ? "italic" : "normal"};font-weight:${weight};${face.range ? `unicode-range:${face.range};` : ""}src:url(${await dataUrl(face.url)})}`;
        } catch (error) {
            console.warn("Font left out of the SVG:", face.url, error);
            return "";
        }
    }));
    const css = rules.join("");
    return css ? svg.replace(/<svg\b[^>]*>/, tag => `${tag}<defs><style>${css}</style></defs>`) : svg;
}
