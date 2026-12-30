"""Build steps of the documentation site (mkdocs.yml, "hooks"): the parts of a page that come from data.

A comment on its own line in a page is replaced while the site is built, so the page stays plain Markdown on GitHub:

    <!-- sf:gallery -->                 every plugin, by field, with its drawing (docs/images/figures/figures.json)
    <!-- sf:figures time-series,pca --> those plugins' drawings side by side
    <!-- sf:inputs -->                  the home page's "what goes in, what comes out"
    <!-- sf:themes -->                  every theme (docs/images/current/themes/themes.json)
    <!-- sf:releases -->                the releases, newest first, from docs/releases/vX.Y.Z.md

The release notes also join the navigation here, so a release needs no edit of mkdocs.yml. The pictures and the two
JSON files are made by tools/capture-docs-visuals.cjs.
"""
import json
import re
from html import escape
from pathlib import Path

from mkdocs.utils import get_relative_url

DOCS = Path(__file__).resolve().parent.parent / "docs"
MARKER = re.compile(r"^<!-- sf:([a-z]+)(?: ([^>]*?))? -->$", re.M)
FIELDS = ["Statistics", "Biology", "Chemistry", "Physics & maths", "Figures & references"]

# Home page: what the reader types or opens, the plugin or picture it becomes, and one line about it.
INPUTS = [
    ("A structure file", None, "current/molecule-ribbons.webp", "Ubiquitin, PDB 1UBQ. Turn it while you talk."),
    ("A table", "curve-fit", None, "Two dose-response fits, with EC50 and its 95% interval."),
    ("An equation", "landscape", None, "A double well as a heatmap, contours or a surface."),
    ("A SMILES string", "smiles", None, "Aspirin, drawn from its text."),
    ("A tree in Newick", "phylo-tree", None, "Branch lengths to scale, support values at the nodes."),
    ("A few lines of text", "feynman", None, "Electron and positron to a muon pair."),
]
OWN_INPUT = {"landscape": "(x^2 - 1)^2 + y^2"}


def _load(path):
    return json.loads((DOCS / path).read_text(encoding="utf-8"))


def _version(path):
    return tuple(int(part) for part in path.stem[1:].split("."))


def _inline(text):
    """One line of a release note as HTML: code marks kept, links as their words."""
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    return re.sub(r"`([^`]+)`", r"<code>\1</code>", escape(text, quote=False))


def releases():
    """(path, title, date, first paragraph) of each release's notes, newest first."""
    found = []
    for path in sorted((DOCS / "releases").glob("v*.md"), key=_version, reverse=True):
        text = path.read_text(encoding="utf-8")
        date = re.search(r"^Released (.+?)\.?$", text, re.M)
        body = re.sub(r"^(#.*|Released .*)$", "", text, flags=re.M).strip()
        intro = body.split("\n\n")[0] if not body.startswith(("-", "*")) else ""
        # A bold start that ends in a comma is the beginning of a sentence, not a name.
        points = [p for p in re.findall(r"^[-*] \*\*(.+?)\*\*", text, re.M) if not p.endswith(",")] or re.findall(r"^## (.+)$", text, re.M)
        found.append((path, path.stem[1:], date.group(1) if date else "", " ".join(intro.split()), points))
    return found


def on_config(config):
    for section in config["nav"]:
        if isinstance(section, dict) and "What's new" in section:
            section["What's new"] = ["releases/index.md"] + [{title: f"releases/{path.name}"} for path, title, *_ in releases()]
    return config


class Html:
    def __init__(self, page):
        self.page = page

    def url(self, path):
        return get_relative_url(path, self.page.url)

    def drawing(self, figure, alt=None):
        """A plugin's drawing for the light and the dark page. The theme shows the one whose address ends as its mode."""
        size = f'width="{figure["width"]}" height="{figure["height"]}" loading="lazy"'
        name = escape(alt or f'{figure["name"]}: the example drawn by the plugin')
        light, dark = (self.url(f'images/figures/{figure["id"]}{suffix}.svg') for suffix in ("", "-dark"))
        return f'<img src="{light}#only-light" alt="{name}" {size}><img src="{dark}#only-dark" alt="{name}" {size}>'

    def gallery(self, _):
        figures = _load("images/figures/figures.json")
        fields = FIELDS + sorted({f["category"] for f in figures} - set(FIELDS))
        out = ['<div class="sf-find"><label for="sf-find">Find a figure</label>'
               '<input id="sf-find" type="search" placeholder="survival, protein, XVG…" autocomplete="off">'
               f'<output id="sf-found" for="sf-find">{len(figures)} figures</output></div>']
        for field in fields:
            cards = []
            for figure in (f for f in figures if f["category"] == field):
                words = escape(" ".join([figure["name"], figure["id"], figure["description"], figure.get("keywords", "")]).lower())
                drawing = self.drawing(figure) if "width" in figure else '<span class="sf-plate-none">Type a DOI to see it</span>'
                given = f'<details><summary>Example input</summary><pre><code>{escape(figure["input"])}</code></pre></details>' if figure.get("input") else ""
                cards.append(f'<li class="sf-plate" data-words="{words}"><div class="sf-plate-art">{drawing}</div>'
                             f'<h3 id="{figure["id"]}">{escape(figure["name"])}</h3><p>{escape(figure["description"])}</p>{given}</li>')
            slug = re.sub(r"[^a-z]+", "-", field.lower()).strip("-")
            out.append(f'<section class="sf-field"><h2 id="{slug}">{escape(field)}</h2><ul class="sf-plates">{"".join(cards)}</ul></section>')
        return "".join(out)

    def figures(self, names):
        figures = {f["id"]: f for f in _load("images/figures/figures.json")}
        cards = "".join(f'<li class="sf-plate"><div class="sf-plate-art">{self.drawing(figures[n])}</div>'
                        f'<p><a href="{self.url("figures/")}#{n}">{escape(figures[n]["name"])}</a></p></li>' for n in names.split(","))
        return f'<ul class="sf-plates sf-plates--small">{cards}</ul>'

    def inputs(self, _):
        figures = {f["id"]: f for f in _load("images/figures/figures.json")}
        atoms = [line for line in (DOCS.parent / "tools/showcase/1ubq.pdb").read_text().splitlines() if line.startswith("ATOM")][:7]
        tabs, panels = [], []
        for i, (label, plugin, picture, note) in enumerate(INPUTS):
            text = OWN_INPUT.get(plugin) or (figures[plugin]["input"] if plugin else "\n".join(line[:54] for line in atoms) + "\n…")
            art = self.drawing(figures[plugin], note) if plugin else f'<img src="{self.url("images/" + picture)}" alt="{escape(note)}" width="900" height="725" loading="lazy">'
            on = i == 0
            tabs.append(f'<button type="button" role="tab" id="sf-in-{i}" aria-controls="sf-out-{i}" aria-selected="{str(on).lower()}" tabindex="{0 if on else -1}">{escape(label)}</button>')
            panels.append(f'<div class="sf-io-panel" role="tabpanel" id="sf-out-{i}" aria-labelledby="sf-in-{i}"{"" if on else " hidden"}>'
                          f'<pre class="sf-io-in" tabindex="0"><code>{escape(text)}</code></pre>'
                          f'<figure class="sf-io-out">{art}<figcaption>{escape(note)}</figcaption></figure></div>')
        return f'<div class="sf-io"><div class="sf-io-tabs" role="tablist" aria-label="Kinds of input">{"".join(tabs)}</div>{"".join(panels)}</div>'

    def themes(self, _):
        cards = "".join(f'<figure><img src="{self.url("images/current/themes/" + t["id"] + ".webp")}" alt="A chart slide in the {escape(t["label"])} theme" width="640" height="360" loading="lazy">'
                        f'<figcaption>{escape(t["label"])}</figcaption></figure>' for t in _load("images/current/themes/themes.json"))
        return f'<div class="sf-themes">{cards}</div>'

    def releases(self, _):
        items = []
        for path, version, date, intro, points in releases():
            detail = f"<p>{_inline(intro)}</p>" if intro and not intro.startswith("#") else ""
            if points:
                detail += "<ul>" + "".join(f"<li>{_inline(p.strip(':.'))}</li>" for p in points[:6]) + "</ul>"
            items.append(f'<li><div class="sf-release-when"><a href="{self.url(f"releases/{path.stem}/")}">{version}</a><span>{escape(date)}</span></div><div>{detail}</div></li>')
        return f'<ol class="sf-releases">{"".join(items)}</ol>'


def on_page_markdown(markdown, page, **_):
    html = Html(page)
    return MARKER.sub(lambda m: getattr(html, m.group(1))((m.group(2) or "").strip()), markdown)
