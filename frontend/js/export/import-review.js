function syncOfficeImportReviewButton() {
    const button = document.getElementById("import-review-button");
    if (button) button.hidden = !Array.isArray(state.officeImportReview?.entries);
}

function notifyOfficeImportReview(message, tone = "info") {
    const report = state.officeImportReview;
    if (message || report.entries.length) {
        showNotification(message || "Some content changed during import.", tone, {
            action: {
                label: "Review import",
                run: () => {
                    if (state.officeImportReview === report) void showOfficeImportReview();
                },
            },
        });
    } else {
        window.sfOfferMissingFonts?.({ auto: true });
    }
}

async function showOfficeImportReview() {
    const deck = state;
    const report = deck.officeImportReview;
    if (!Array.isArray(report?.entries)) return;
    const missing = new Set(await sfMissingFonts(deck.slides));
    if (deck !== state || report !== state.officeImportReview) return;
    const bySlide = new Map();
    const deckChanges = [];
    for (const entry of report.entries) {
        const { slideId, sourceNumber, changes } = entry || {};
        if (!Array.isArray(changes)) continue;
        if (sourceNumber) bySlide.set(slideId || -sourceNumber, { slideId, sourceNumber, changes: [...changes] });
        else deckChanges.push(...changes);
    }
    for (const slide of deck.slides) {
        const fonts = sfDeckFontFamilies([slide]).filter(family => missing.has(family));
        if (!fonts.length) continue;
        if (!bySlide.has(slide.id)) {
            // No source number: a slide added after the import.
            bySlide.set(slide.id, { slideId: slide.id, sourceNumber: report.sourceNumbers?.[slide.id], changes: [] });
        }
        bySlide.get(slide.id).changes.push(`Substituted ${fonts.length === 1 ? "font" : "fonts"} · ${fonts.join(", ")}`);
    }
    if (document.querySelector(".sf-import-review[open]")) return;

    const dialog = document.createElement("dialog");
    dialog.className = "sf-import-review";
    dialog.setAttribute("aria-labelledby", "sf-import-review-title");
    const title = document.createElement("h2");
    title.id = "sf-import-review-title";
    title.textContent = `Review ${report.format} import`;
    const body = document.createElement("div");
    body.className = "sf-import-review__body";
    const addRow = (label, changes, slideId) => {
        const row = document.createElement("section");
        const heading = document.createElement(slideId ? "button" : "h3");
        heading.textContent = label;
        if (slideId) {
            heading.type = "button";
            heading.addEventListener("click", () => {
                const index = state === deck ? deck.slides.findIndex(slide => slide.id === slideId) : -1;
                dialog.close();
                if (index >= 0) {
                    setCurrentSlideIndex(index);
                    Reveal.slide(index);
                }
            });
        }
        const list = document.createElement("ul");
        for (const change of changes) {
            const item = document.createElement("li");
            item.textContent = change;
            list.append(item);
        }
        row.append(heading, list);
        body.append(row);
    };
    if (deckChanges.length) addRow("Presentation", deckChanges);
    const order = entry => entry.sourceNumber || Number.MAX_SAFE_INTEGER;
    for (const { slideId, sourceNumber, changes } of [...bySlide.values()].sort((a, b) => order(a) - order(b))) {
        const index = deck.slides.findIndex(slide => slide.id === slideId);
        addRow(`${sourceNumber ? `Source slide ${sourceNumber}` : "Added slide"}${index >= 0 ? ` · Go to slide ${index + 1}` : ""}`, changes, index >= 0 ? slideId : null);
    }
    if (!body.childElementCount) body.textContent = "No conversion changes detected.";

    const footer = document.createElement("footer");
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Done";
    close.autofocus = true;
    close.addEventListener("click", () => dialog.close());
    if (missing.size) {
        const fonts = document.createElement("button");
        fonts.type = "button";
        fonts.textContent = "Find fonts…";
        fonts.addEventListener("click", () => {
            dialog.close();
            window.sfOfferMissingFonts();
        });
        footer.append(fonts);
    }
    footer.append(close);
    dialog.append(title, body, footer);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
}
