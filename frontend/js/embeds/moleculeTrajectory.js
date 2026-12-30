// Shared by import, the sandboxed NGL frame and offline exports. Index the original
// binary once, then allocate coordinates only for frames actually requested.
async function indexMoleculeTrajectory(input, format, progress = () => {}) {
    const size = input.size ?? input.byteLength;
    const blob = input instanceof Blob ? input : new Blob([input]);
    const page = 1024 * 1024;
    const buffer = input instanceof ArrayBuffer ? input : await blob.slice(0, page).arrayBuffer();
    const view = new DataView(buffer);
    let scan = view, base = 0;
    const int = pos => scan.getInt32(pos - base);
    async function advance(pos, needed) {
        progress(pos / size);
        scan = new DataView(await blob.slice(pos, pos + Math.max(page, needed)).arrayBuffer());
        base = pos;
    }
    function bytes(start, end, fn) {
        if (end <= buffer.byteLength) return fn(new DataView(buffer, start, end - start));
        return blob.slice(start, end).arrayBuffer().then(b => fn(new DataView(b)));
    }
    // For an optional compact Web ZIP, retain the original records, including
    // their timestamps and box vectors. DCD and CDF also need an updated count.
    let headerSize = 0, countOffset = 0, littleCount = false, record;
    async function subset(first, last, stride) {
        requireValid(record && first >= 0 && first <= last && last < count && stride >= 1, "Unsupported trajectory layout for a compact export.");
        const parts = [];
        if (headerSize) {
            const header = await blob.slice(0, headerSize).arrayBuffer();
            new DataView(header).setUint32(countOffset, Math.floor((last - first) / stride) + 1, littleCount);
            parts.push(header);
        }
        if (stride === 1 && (headerSize || format === "xtc")) parts.push(blob.slice(record(first)[0], record(last)[1]));
        else for (let i = first; i <= last; i += stride) parts.push(blob.slice(...record(i)));
        return new Blob(parts, { type: "application/octet-stream" });
    }
    let box = () => null;
    const pad = n => 4 * Math.ceil(n / 4);
    let atoms, count = 0, note = "", read, time = () => undefined;
    function requireValid(ok, problem) {
        if (!ok) throw new Error(problem || "Invalid or incomplete " + format.toUpperCase() + " trajectory.");
    }
    function triples(view, start, bytes, scale) {
        const coords = new Float32Array(atoms * 3);
        for (let i = 0; i < coords.length; i++) {
            const p = start + i * bytes;
            coords[i] = (bytes === 4 ? view.getFloat32(p) : view.getFloat64(p)) * scale;
        }
        return coords;
    }
    function triplesBox(data, width) {
        return Array.from({ length: 9 }, (_, j) => 10 * (width === 4 ? data.getFloat32(4 * j) : data.getFloat64(8 * j)));
    }
    function basis(a, b, c, alpha, beta, gamma) {
        const sin = Math.sqrt(1 - gamma ** 2);
        const y = (alpha - beta * gamma) / sin;
        return [a, 0, 0, b * gamma, b * sin, 0, c * beta, c * y, c * Math.sqrt(1 - beta ** 2 - y ** 2)];
    }
    requireValid(size >= 12);
    if (format === "dcd") {
        const little = view.getInt32(0, true) === 84;
        const word = p => view.getInt32(p, little);
        requireValid(size >= 112 && word(0) === 84 && int(4) === 0x434f5244, "Choose DCD with 32-bit record markers.");
        requireValid(!word(40), "DCD with fixed atoms is unsupported. Export all atoms for every frame.");
        const header = 104 + word(92);
        requireValid(header >= 108 && header + 8 < size);
        atoms = word(header);
        requireValid(atoms > 0);
        const start = header + 8;
        const cell = word(84) && word(48) ? word(start) + 8 : 0;
        const axis = atoms * 4 + 8;
        const stride = cell + axis * (word(84) && word(52) ? 4 : 3);
        requireValid([0, 32, 56].includes(cell) && (size - start) % stride === 0, "Incomplete or unsupported DCD frame.");
        count = (size - start) / stride;
        // The header's own frame count is often stale (a run that was killed or appended to). The size decides.
        headerSize = start;
        countOffset = 8;
        littleCount = little;
        record = i => [start + i * stride, start + (i + 1) * stride];
        if (cell) box = i => bytes(start + stride * i + 4, start + stride * i + cell - 4, data => {
            const get = n => cell === 56 ? data.getFloat64(n * 8, little) : data.getFloat32(n * 4, little);
            const cos = n => Math.abs(n) <= 1 ? n : Math.cos(n * Math.PI / 180);
            return basis(get(0), get(2), get(5), cos(get(4)), cos(get(3)), cos(get(1)));
        });
        read = i => bytes(...record(i), data => {
            const coords = new Float32Array(atoms * 3);
            for (let a = 0; a < 3; a++) {
                const pos = cell + axis * a;
                requireValid(data.getInt32(pos, little) === atoms * 4 && data.getInt32(pos + axis - 4, little) === atoms * 4, "Invalid DCD record in frame " + (i + 1));
                for (let j = 0; j < atoms; j++) coords[3 * j + a] = data.getFloat32(pos + 4 + j * 4, little);
            }
            return coords;
        });
    } else if (format === "xtc") {
        const offsets = [], times = [];
        atoms = int(4);
        requireValid(int(0) === 1995 && atoms > 0, "Invalid XTC header.");
        const compressed = atoms > 9;
        let pos = 0;
        while (pos < size) {
            const header = compressed ? 92 : 56;
            if (pos + header > base + scan.byteLength) await advance(pos, header);
            const available = pos + header <= size;
            const bytes = available && compressed ? int(pos + 88) : atoms * 12;
            const next = pos + header + pad(bytes);
            const complete = available && bytes > 0 && next <= size;
            if (!complete || int(pos) !== 1995 || int(pos + 4) !== atoms || int(pos + 52) !== atoms) {
                const problem = (complete ? "Invalid" : "Incomplete") + " XTC frame " + (count + 1);
                requireValid(count, problem);
                note = problem + (count === 1 ? ". Only the first frame is shown." : ". Only the first " + count + " frames are used.");
                break;
            }
            times.push(scan.getFloat32(pos - base + 12));
            offsets.push(pos);
            count++;
            pos = next;
        }
        offsets.push(pos);
        time = i => times[i];
        record = i => [offsets[i], offsets[i + 1]];
        box = i => bytes(offsets[i] + 16, offsets[i] + 52, data => triplesBox(data, 4));
        // XTC stores small systems as raw nm triples. NGL handles compressed blocks.
        read = (i, decode) => bytes(...record(i), data => compressed
            ? decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
            : triples(data, 56, 4, 10));
    } else if (format === "trr") {
        const offsets = [], times = [];
        const records = [], boxes = [];
        let width;
        for (let pos = 0; pos < size;) {
            const begin = pos;
            if (pos + 128 > base + scan.byteLength) await advance(pos, 128);
            requireValid(pos + 12 <= size && int(pos) === 1993 && int(pos + 8) > 0);
            const header = pos + 12 + pad(int(pos + 8));
            requireValid(header + 60 <= size);
            if (header + 68 > base + scan.byteLength) await advance(header, 68);
            const blocks = Array.from({ length: 10 }, (_, i) => int(header + i * 4));
            const n = int(header + 40);
            const real = blocks[2] / 9 || Math.max(...blocks.slice(7)) / (3 * n) || width || 4;
            atoms ??= n;
            width ??= real;
            requireValid(n > 0 && n === atoms && real === width && [4, 8].includes(width) && blocks.every(x => x >= 0)
                && [0, 3 * n * width].includes(blocks[7]), "TRR needs the same atoms in every frame.");
            const start = header + 52 + 2 * width;
            pos = start + blocks.reduce((sum, value) => sum + value, 0);
            requireValid(pos <= size);
            // GROMACS writes frames with only velocities or forces when nstvout or nstfout is below nstxout.
            if (!blocks[7]) continue;
            records.push([begin, pos]);
            boxes.push(blocks[2] ? start + blocks[0] + blocks[1] : null);
            offsets.push(start + blocks.slice(0, 7).reduce((sum, value) => sum + value, 0));
            times.push(width === 4 ? scan.getFloat32(header - base + 52) : scan.getFloat64(header - base + 52));
        }
        count = offsets.length;
        record = i => records[i];
        box = i => boxes[i] == null ? null : bytes(boxes[i], boxes[i] + 9 * width, data => triplesBox(data, width));
        read = i => bytes(offsets[i], offsets[i] + atoms * 3 * width, data => triples(data, 0, width, 10));
        time = i => times[i];
    } else if (format === "nc") {
        // CDF-1/2 variable headers give the first byte and padded record size.
        // AMBER interleaves coordinates with time and optional cell data.
        requireValid([0x43444601, 0x43444602].includes(int(0)), "Choose classic AMBER NetCDF coordinates (CDF-1 or CDF-2).");
        let pos = 8;
        const next = () => { pos += 4; return view.getUint32(pos - 4); };
        const text = n => {
            requireValid(pos + n <= size);
            const s = new TextDecoder().decode(new Uint8Array(buffer, pos, Math.min(n, 128)));
            pos += pad(n);
            return s;
        };
        function list(tag, item) {
            const type = next(), n = next();
            requireValid((type === tag || (!type && !n)) && n <= (size - pos) / 4);
            for (let i = 0; i < n; i++) item(text(next()));
        }
        const widths = [0, 1, 1, 2, 4, 4, 8];
        function attributes() {
            let units = "";
            list(12, name => {
                const width = widths[next()];
                requireValid(width);
                const value = text(width * next());
                if (name === "units") units = value.toLowerCase();
            });
            return units;
        }
        const dims = [], vars = new Map();
        list(10, () => dims.push(next()));
        attributes();
        let recordBytes = 0;
        list(11, name => {
            const length = next();
            requireValid(length <= 1024);
            const shape = Array.from({ length }, () => dims[next()]);
            const units = attributes(), type = next(), lengthBytes = next();
            const offset = (view.getUint8(3) === 2 ? next() * 4294967296 : 0) + next();
            if (shape[0] === 0) recordBytes += lengthBytes;
            vars.set(name, { shape, units, type, offset, bytes: widths[type] });
        });
        const xyz = vars.get("coordinates"), clock = vars.get("time");
        requireValid(xyz && [5, 6].includes(xyz.type) && xyz.shape.length === 3 && xyz.shape[2] === 3, "Expected AMBER NetCDF coordinates.");
        atoms = xyz.shape[1];
        count = xyz.shape[0] || int(4);
        const stride = xyz.shape[0] ? atoms * 3 * xyz.bytes : recordBytes;
        requireValid(atoms > 0 && stride >= atoms * 3 * xyz.bytes && xyz.offset + (count - 1) * stride + atoms * 3 * xyz.bytes <= size);
        const scale = /^(nm|nanometer)/.test(xyz.units) ? 10 : 1;
        const start = i => xyz.offset + i * stride;
        read = i => bytes(start(i), start(i) + atoms * 3 * xyz.bytes, data => triples(data, 0, xyz.bytes, scale));
        if (!xyz.shape[0]) {
            headerSize = Math.min(...Array.from(vars.values()).filter(v => v.shape[0] === 0).map(v => v.offset));
            countOffset = 4;
            record = i => [headerSize + i * stride, headerSize + (i + 1) * stride];
        }
        const lengths = vars.get("cell_lengths"), angles = vars.get("cell_angles");
        const triple = (v, i) => bytes(v.offset + stride * i, v.offset + stride * i + v.bytes * 3, data =>
            [0, 1, 2].map(k => v.bytes === 4 ? data.getFloat32(4 * k) : data.getFloat64(8 * k)));
        if (lengths) box = async i => {
            const sides = await triple(lengths, i);
            const deg = angles ? await triple(angles, i) : [90, 90, 90];
            return basis(...sides.map(v => v * scale), ...deg.map(v => Math.cos(v * Math.PI / 180)));
        };
        if (clock && [5, 6].includes(clock.type) && /^(ps|picosecond)/.test(clock.units)) {
            const step = clock.shape[0] ? clock.bytes : recordBytes;
            requireValid(clock.offset + (count - 1) * step + clock.bytes <= size);
            const times = new Float64Array(count);
            for (let i = 0; i < count; i++) {
                const offset = clock.offset + i * step;
                if (offset + clock.bytes > base + scan.byteLength) await advance(offset, clock.bytes);
                times[i] = clock.bytes === 4 ? scan.getFloat32(offset - base) : scan.getFloat64(offset - base);
            }
            time = i => times[i];
        }
    }
    requireValid(count > 0, "The trajectory contains no coordinate frames.");
    const hasTime = Number.isFinite(time(0));
    let orderedTimes = hasTime;
    for (let i = 1; orderedTimes && i < count; i++) orderedTimes = Number.isFinite(time(i)) && time(i) >= time(i - 1);
    return { atoms, count, note, read, time, hasTime, orderedTimes, box, subset };
}
