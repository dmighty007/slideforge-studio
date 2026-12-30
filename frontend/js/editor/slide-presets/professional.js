// Slide presets: professional family helpers and builders.

function _professionalPalette(theme) {
    const p = _modernPalette(theme);
    const surface = p.isLight ? "rgba(255,255,255,0.88)" : "rgba(255,255,255,0.078)";
    const raised = p.isLight ? "rgba(255,255,255,0.96)" : "rgba(255,255,255,0.105)";
    const line = p.isLight ? "rgba(15,23,42,0.12)" : "rgba(255,255,255,0.16)";
    const subtle = p.isLight ? "rgba(15,23,42,0.045)" : "rgba(255,255,255,0.055)";
    return {
        ...p,
        surface,
        raised,
        line,
        subtle,
        shadow: p.isLight ? "0 18px 42px rgba(15,23,42,0.075)" : "0 18px 42px rgba(0,0,0,0.26)",
        titleSize: "38px",
    };
}

function _proBase(theme) {
    const p = _professionalPalette(theme);
    return [
        _presetBackgroundBox(p.canvas, p.canvasBackground),
    ];
}

function _proHeader(theme, title, subtitle = "", label = "") {
    const p = _professionalPalette(theme);
    return [
        ..._proBase(theme),
        _bar(64, 48, 64, 5, p.a, undefined, "999px", 1),
        ...(label
            ? [
                  _text(64, 68, 360, label.toUpperCase(), {
                      color: p.aText,
                      fontSize: "14px",
                      fontFamily: p.bf,
                      fontWeight: "800",
                      letterSpacing: "0.14em",
                  }),
              ]
            : []),
        _text(64, label ? 96 : 82, 896, title, {
            color: p.ink,
            fontSize: p.titleSize,
            fontFamily: p.hf,
            fontWeight: "800",
            lineHeight: "1.12",
        }),
        ...(subtitle
            ? [
                  _text(66, label ? 152 : 136, 896, subtitle, {
                      color: p.muted,
                      fontSize: "18px",
                      fontFamily: p.bf,
                      fontWeight: "500",
                      lineHeight: "1.42",
                  }),
              ]
            : []),
    ];
}

function _proCard(theme, x, y, w, h, title, body = "", accentIndex = 0) {
    const p = _professionalPalette(theme);
    const accent = p.accents[accentIndex % p.accents.length] || p.a;
    return [
        _mBox(x, y, w, h, p.raised, `1px solid ${p.line}`, "10px", { boxShadow: p.shadow }),
        _bar(x, y, 4, h, accent, undefined, "10px 0 0 10px", 2),
        _text(x + 24, y + (body ? 20 : (h - 25) / 2), w - 48, title, {
            color: p.ink,
            fontSize: h >= 180 ? "24px" : "21px",
            fontFamily: p.hf,
            fontWeight: "800",
            lineHeight: "1.16",
        }),
        ...(body
            ? [
                  _text(x + 24, y + (h >= 180 ? 70 : 54), w - 48, body, {
                      color: p.muted,
                      fontSize: h >= 180 ? "19px" : "16px",
                      fontFamily: p.bf,
                      lineHeight: "1.45",
                  }),
              ]
            : []),
    ];
}

function _proMetric(theme, x, y, w, h, label, value, note, accentIndex = 0) {
    const p = _professionalPalette(theme);
    const accent = p.accents[accentIndex % p.accents.length] || p.a;
    return [
        _mBox(x, y, w, h, p.raised, `1px solid ${p.line}`, "10px", { boxShadow: p.shadow }),
        _text(x + 22, y + 20, w - 44, label.toUpperCase(), {
            color: p.muted,
            fontSize: "14px",
            fontFamily: p.bf,
            fontWeight: "800",
            letterSpacing: "0.12em",
        }),
        _text(x + 22, y + 46, w - 44, value, {
            color: _readableTextAccent(accent, p.isLight),
            fontSize: "44px",
            fontFamily: p.hf,
            fontWeight: "850",
            lineHeight: "1",
        }),
        _text(x + 22, y + 106, w - 44, note, {
            color: p.ink,
            fontSize: "16px",
            fontFamily: p.bf,
            lineHeight: "1.35",
        }),
    ];
}

function _installProfessionalPresetBuilders() {
    const professional = {
        "title-page": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proBase(theme),
                _bar(72, 156, 92, 6, p.a, undefined, "999px", 1),
                _text(72, 200, 568, "Presentation Title", {
                    color: p.ink,
                    fontSize: "60px",
                    fontFamily: p.hf,
                    fontWeight: "850",
                    lineHeight: "1.04",
                }),
                _text(76, 364, 540, "What the audience will learn and why it matters", {
                    color: p.muted,
                    fontSize: "20px",
                    fontFamily: p.bf,
                    lineHeight: "1.45",
                }),
                // Five editable shapes make a cover motif in the theme's two accents.
                _bar(674, 152, 278, 432, _alpha(p.a, 0.12), undefined, "16px", 1),
                _bar(698, 180, 230, 112, p.a, undefined, "120px 120px 8px 8px", 2),
                _bar(698, 304, 109, 109, p.a2, undefined, "999px", 2),
                _bar(819, 304, 109, 109, p.ink, undefined, "8px 8px 108px 8px", 2),
                _bar(698, 425, 230, 130, _alpha(p.a, 0.58), undefined, "8px 8px 8px 128px", 2),
                _text(76, 566, 560, "Name · Organization · Date", {
                    color: p.ink,
                    fontSize: "15px",
                    fontFamily: p.bf,
                    fontWeight: "700",
                }),
            ];
        },
        "section-divider": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proBase(theme),
                _text(80, 220, 160, "02", {
                    color: p.aText,
                    fontSize: "96px",
                    fontFamily: p.hf,
                    fontWeight: "850",
                    lineHeight: "0.92",
                }),
                _bar(278, 226, 5, 238, p.a, undefined, "999px", 1),
                _text(326, 236, 540, "Section Title", {
                    color: p.ink,
                    fontSize: "56px",
                    fontFamily: p.hf,
                    fontWeight: "850",
                    lineHeight: "1.08",
                }),
                _text(330, 338, 500, "One short sentence that frames the next part of the deck.", {
                    color: p.muted,
                    fontSize: "19px",
                    fontFamily: p.bf,
                    lineHeight: "1.45",
                }),
            ];
        },
        "content-slide": theme => [
            ..._proHeader(theme, "One clear idea", "Use the body area for evidence, context, and a short takeaway.", "Content"),
            ..._proCard(theme, 64, 232, 418, 326, "Key point", "State the claim in one sentence, then support it with two or three lines.", 0),
            _bullets(536, 250, 414, [
                { text: "What did you observe?" },
                { text: "What evidence supports the claim?" },
                { text: "What changes as a result?" },
            ], {
                color: _professionalPalette(theme).ink,
                fontSize: "20px",
                fontFamily: _professionalPalette(theme).bf,
                lineHeight: "1.62",
            }),
        ],
        "two-column": theme => [
            ..._proHeader(theme, "Compare two paths", "Use equal columns when both options deserve equal weight.", "Comparison"),
            ..._proCard(theme, 64, 228, 432, 326, "Option A", "Strengths, constraints, and evidence for the first path.", 0),
            ..._proCard(theme, 528, 228, 432, 326, "Option B", "Strengths, constraints, and evidence for the second path.", 1),
        ],
        "figure-caption": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proHeader(theme, "Visual evidence", "Keep the visual dominant and the interpretation concise.", "Figure"),
                _mBox(70, 220, 600, 330, p.raised, `1px dashed ${p.line}`, "10px", { boxShadow: p.shadow }),
                _text(70, 368, 600, "Figure / chart area", {
                    color: p.muted,
                    fontSize: "16px",
                    fontFamily: p.bf,
                    fontWeight: "700",
                    textAlign: "center",
                }),
                ..._proCard(theme, 710, 220, 240, 238, "Interpretation", "Explain what the audience should notice and why it matters.", 0),
                _text(88, 574, 560, "Figure 1. Caption with source, method, or measurement context.", {
                    color: p.muted,
                    fontSize: "15px",
                    fontFamily: p.bf,
                }),
            ];
        },
        methodology: theme => {
            const p = _professionalPalette(theme);
            const steps = ["Plan", "Collect", "Analyse", "Validate"];
            return [
                ..._proHeader(theme, "Method at a glance", "Show the process as a sequence of accountable steps.", "Method"),
                _bar(176, 364, 672, 3, p.line, undefined, "999px", 1),
                ...steps.flatMap((step, index) => {
                    const x = 153 + index * 224;
                    return [
                        _bar(x, 342, 46, 46, p.accents[index], undefined, "999px", 2),
                        _text(x, 354, 46, String(index + 1), {
                            color: _readableOn(p.accents[index]),
                            fontSize: "16px",
                            fontFamily: p.bf,
                            fontWeight: "850",
                            textAlign: "center",
                        }),
                        _text(x - 67, 420, 180, step, {
                            color: p.ink,
                            fontSize: "20px",
                            fontFamily: p.hf,
                            fontWeight: "800",
                            textAlign: "center",
                        }),
                    ];
                }),
            ];
        },
        "results-data": theme => [
            ..._proHeader(theme, "Results summary", "Put the headline result first, then show the supporting metrics.", "Data"),
            ..._proMetric(theme, 64, 230, 282, 176, "Sample", "1,024", "Records included after quality checks.", 0),
            ..._proMetric(theme, 371, 230, 282, 176, "Lift", "+18%", "Improvement compared with baseline.", 1),
            ..._proMetric(theme, 678, 230, 282, 176, "Confidence", "94%", "Validated on the holdout set.", 2),
            ..._proCard(theme, 64, 438, 896, 126, "Takeaway", "Write the single result interpretation that the audience should remember.", 0),
        ],
        conclusion: theme => [
            ..._proHeader(theme, "Takeaways", "Close with decisions, implications, and next steps.", "Close"),
            ...[
                ["Main finding", "Summarize the result."],
                ["Implication", "Describe its effect."],
                ["Next action", "Name the owner and deadline."],
            ].flatMap(([title, body], i) => _proCard(theme, 64 + i * 307, 242, 282, 252, title, body, i)),
        ],
        bibliography: theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proHeader(theme, "References", "Keep only sources the audience may need to inspect.", "Sources"),
                ...[0, 1, 2, 3].map(index =>
                    _text(84, 224 + index * 82, 820, `[${index + 1}] Author et al. Source title. Journal or publisher, year.`, {
                        color: p.ink,
                        fontSize: "16px",
                        fontFamily: p.bf,
                        lineHeight: "1.42",
                    }),
                ),
            ];
        },
        "blank-titled": theme => _proHeader(theme, "Slide title", "A clean starting point with consistent spacing and footer.", "Blank"),
        "quote-slide": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proBase(theme),
                _mBox(132, 214, 760, 298, p.raised, `1px solid ${p.line}`, "12px", { boxShadow: p.shadow }),
                _text(178, 264, 668, "“A concise quote or principle that deserves space.”", {
                    color: p.ink,
                    fontSize: "40px",
                    fontFamily: p.hf,
                    fontWeight: "750",
                    fontStyle: "italic",
                    lineHeight: "1.2",
                    textAlign: "center",
                }),
                _bar(432, 400, 160, 4, p.a, undefined, "999px", 2),
                _text(230, 432, 564, "SOURCE NAME", {
                    color: p.muted,
                    fontSize: "15px",
                    fontFamily: p.bf,
                    fontWeight: "800",
                    letterSpacing: "0.18em",
                    textAlign: "center",
                }),
            ];
        },
        "timeline-slide": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proHeader(theme, "Roadmap", "A minimal sequence for milestones or phases.", "Timeline"),
                _bar(132, 356, 762, 3, p.line, undefined, "999px", 1),
                ...["Q1", "Q2", "Q3", "Q4"].flatMap((label, index) => {
                    const x = 112 + index * 254;
                    return [
                        _bar(x, 338, 40, 40, p.accents[index], undefined, "999px", 2),
                        _text(x - 42, 410, 124, label, {
                            color: p.ink,
                            fontSize: "21px",
                            fontFamily: p.hf,
                            fontWeight: "800",
                            textAlign: "center",
                        }),
                        _text(x - 52, 446, 144, "Milestone", {
                            color: p.muted,
                            fontSize: "15px",
                            fontFamily: p.bf,
                            textAlign: "center",
                        }),
                    ];
                }),
            ];
        },
        agenda: theme => [
            ..._proHeader(theme, "Agenda", "Set expectations with a simple ordered structure.", "Open"),
            ...["Context", "Approach", "Evidence", "Decision"].flatMap((item, index) =>
                _proCard(theme, 64, 222 + index * 94, 896, 74, `0${index + 1}  ${item}`, "", index),
            ),
        ],
        "big-number": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proHeader(theme, "Headline metric", "Use one number and one interpretation.", "Metric"),
                _text(88, 220, 470, "87%", {
                    color: p.aText,
                    fontSize: "142px",
                    fontFamily: p.hf,
                    fontWeight: "850",
                    lineHeight: "0.92",
                }),
                _text(102, 394, 520, "Reduction in processing time after the workflow change.", {
                    color: p.ink,
                    fontSize: "30px",
                    fontFamily: p.hf,
                    fontWeight: "800",
                    lineHeight: "1.15",
                }),
                ..._proCard(theme, 700, 270, 220, 190, "Context", "Add baseline, period, and caveat.", 1),
            ];
        },
        "cards-grid": theme => [
            ..._proHeader(theme, "Six-part framework", "Use compact cards for parallel concepts.", "Framework"),
            ...[
                ["Discover", "Identify the need."],
                ["Design", "Sketch a solution."],
                ["Build", "Test a small prototype."],
                ["Measure", "Compare with the baseline."],
                ["Learn", "Explain what changed."],
                ["Scale", "Plan the next rollout."],
            ].flatMap(([title, body], i) =>
                _proCard(theme, 64 + (i % 3) * 307, 222 + Math.floor(i / 3) * 184, 282, 156, title, body, i)),
        ],
        "problem-solution": theme => [
            ..._proHeader(theme, "Problem to solution", "Frame the shift from current pain to proposed path.", "Strategy"),
            ..._proCard(theme, 92, 238, 370, 300, "Problem", "Describe the friction, cost, or risk in concrete terms.", 0),
            ..._proCard(theme, 562, 238, 370, 300, "Solution", "Describe the proposed path and why it is credible.", 1),
        ],
        "image-grid": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proHeader(theme, "Image set", "A clean multi-image layout with consistent gaps.", "Gallery"),
                ...[
                    [74, 230, 410, 180],
                    [512, 230, 190, 180],
                    [730, 230, 190, 180],
                    [74, 438, 260, 126],
                    [362, 438, 270, 126],
                    [660, 438, 260, 126],
                ].flatMap((r, index) => [
                    _mBox(r[0], r[1], r[2], r[3], p.raised, `1px dashed ${p.line}`, "10px", { boxShadow: p.softShadow }),
                    _text(r[0], r[1] + r[3] / 2 - 10, r[2], `Image ${index + 1}`, {
                        color: p.muted,
                        fontSize: "14px",
                        fontFamily: p.bf,
                        fontWeight: "700",
                        textAlign: "center",
                    }),
                ]),
            ];
        },
        dashboard: theme => [
            ..._proHeader(theme, "Executive snapshot", "Track delivery, outstanding work and the next decision.", "Dashboard"),
            ..._proMetric(theme, 64, 226, 282, 176, "Velocity", "32", "Completed items this cycle.", 0),
            ..._proMetric(theme, 371, 226, 282, 176, "Open", "18", "Items still requiring action.", 1),
            ..._proMetric(theme, 678, 226, 282, 176, "On track", "86%", "Delivery confidence.", 2),
            ..._proCard(theme, 64, 434, 896, 126, "Management note", "Add the action, owner, and due date that should drive the next meeting.", 0),
        ],
        swot: theme => [
            ..._proHeader(theme, "SWOT analysis", "Compare internal capabilities with external conditions.", "Strategy"),
            ...[
                ["Strengths", "What gives us an advantage?"],
                ["Weaknesses", "Where do we fall short?"],
                ["Opportunities", "Which changes could help us?"],
                ["Threats", "What could put the plan at risk?"],
            ].flatMap(([title, body], i) =>
                _proCard(theme, 64 + (i % 2) * 460, 222 + Math.floor(i / 2) * 184, 436, 156, title, body, i)),
        ],
        "comparison-table": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proHeader(theme, "Option comparison", "Use a table when exact differences matter.", "Decision"),
                _mBox(78, 230, 868, 314, p.raised, `1px solid ${p.line}`, "10px", { boxShadow: p.shadow }),
                _table(100, 258, 824, 244, {
                    rows: 5,
                    cols: 4,
                    headerRow: true,
                    zebra: true,
                    borderColor: p.line,
                    borderWidth: 1,
                    cellPadding: 10,
                    rowHeights: [44, 50, 50, 50, 50],
                    colWidths: [206, 206, 206, 206],
                    headerFill: p.a,
                    bodyFill: p.raised,
                    altFill: p.surface,
                    textColor: p.ink,
                    headerTextColor: _readableOn(p.a),
                    cells: [
                        [{ text: "Criteria" }, { text: "Option A" }, { text: "Option B" }, { text: "Option C" }],
                        [{ text: "Cost" }, { text: "Low" }, { text: "Medium" }, { text: "High" }],
                        [{ text: "Speed" }, { text: "Fast" }, { text: "Medium" }, { text: "Slow" }],
                        [{ text: "Risk" }, { text: "Medium" }, { text: "Low" }, { text: "Low" }],
                        [{ text: "Fit" }, { text: "Strong" }, { text: "Good" }, { text: "Selective" }],
                    ],
                }),
            ];
        },
        "thank-you": theme => {
            const p = _professionalPalette(theme);
            return [
                ..._proBase(theme),
                _mBox(178, 220, 668, 280, p.raised, `1px solid ${p.line}`, "12px", { boxShadow: p.shadow }),
                _text(220, 286, 584, "Thank you", {
                    color: p.ink,
                    fontSize: "76px",
                    fontFamily: p.hf,
                    fontWeight: "850",
                    textAlign: "center",
                }),
                _text(242, 394, 540, "Questions, discussion, and next steps", {
                    color: p.muted,
                    fontSize: "20px",
                    fontFamily: p.bf,
                    textAlign: "center",
                }),
                _text(242, 446, 540, "name@company.com", {
                    color: p.aText,
                    fontSize: "15px",
                    fontFamily: p.bf,
                    fontWeight: "800",
                    textAlign: "center",
                }),
            ];
        },
    };
    // Keep the identifiers of the original science layouts for existing decks.
    const names = {
        "title-page": "Title Page", "content-slide": "Claim and Evidence", "two-column": "Two Columns",
        "figure-caption": "Figure and Caption", "results-data": "Results Summary", "quote-slide": "Quotation",
        "timeline-slide": "Timeline", agenda: "Agenda", "cards-grid": "Six Cards", "problem-solution": "Problem and Solution",
        "image-grid": "Image Gallery", dashboard: "Dashboard", swot: "SWOT Analysis", "comparison-table": "Comparison Table",
    };
    Object.entries(professional).forEach(([id, build]) => {
        const preset = SLIDE_PRESETS[id];
        if (!preset) return;
        if (names[id]) {
            preset.previousName = preset.name;
            preset.name = names[id];
        }
        preset.build = build;
    });
}
