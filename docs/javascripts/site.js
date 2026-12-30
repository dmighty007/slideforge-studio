/* Small behaviours of the documentation pages. Everything works without them: the figures are all listed, the first
   example is shown, and pictures open in their own page. Runs again after each instant navigation. */
document$.subscribe(() => {
  // Home: what goes in, what comes out. Arrow keys move between the inputs, as in any tab list.
  document.querySelectorAll(".sf-io").forEach(root => {
    const tabs = [...root.querySelectorAll("[role=tab]")];
    const show = (tab, focus) => {
      tabs.forEach(t => {
        const on = t === tab;
        t.setAttribute("aria-selected", on);
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => show(tab));
      tab.addEventListener("keydown", event => {
        const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        show(tabs[(to + tabs.length) % tabs.length], true);
      });
    });
  });

  // Figure gallery: every word typed has to occur in a card's name, description or keywords.
  const find = document.getElementById("sf-find");
  if (find) {
    const cards = [...document.querySelectorAll(".sf-plate[data-words]")], found = document.getElementById("sf-found");
    const filter = () => {
      const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
      let count = 0;
      cards.forEach(card => {
        card.hidden = !words.every(word => card.dataset.words.includes(word));
        if (!card.hidden) count++;
      });
      document.querySelectorAll(".sf-field").forEach(field => { field.hidden = !field.querySelector(".sf-plate:not([hidden])"); });
      found.textContent = count === 1 ? "1 figure" : count ? count + " figures" : "No figure matches. Try a field or a file type.";
    };
    find.addEventListener("input", filter);
    filter();
  }

  // Films: still for readers who asked for less motion, and a button to stop them for everyone.
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll(".sf-film").forEach(film => {
    const video = film.querySelector("video"), button = film.querySelector("button");
    const label = () => { button.textContent = video.paused ? "Play" : "Pause"; };
    button.hidden = false;
    button.addEventListener("click", () => (video.paused ? video.play() : video.pause()));
    video.addEventListener("play", label);
    video.addEventListener("pause", label);
    if (still) video.pause();
    else video.play().catch(() => {});
    label();
  });

  // Screenshots open at full size over the page.
  document.querySelectorAll("a.sf-zoom").forEach(link => {
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || !window.HTMLDialogElement) return;
      event.preventDefault();
      event.stopPropagation();
      const shown = [...link.querySelectorAll("img")].find(img => img.offsetParent) || link.querySelector("img");
      const dialog = document.createElement("dialog"), picture = document.createElement("img");
      dialog.className = "sf-lightbox";
      dialog.setAttribute("aria-label", shown.alt);
      picture.src = shown.src;
      picture.alt = shown.alt;
      dialog.append(picture);
      dialog.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => { dialog.remove(); link.focus(); });
      document.body.append(dialog);
      dialog.showModal();
    });
  });
});
