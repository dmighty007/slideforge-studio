"""Generate small, original PowerPoint and Keynote files for the installed-app smoke test."""
import sys
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Inches

from slideforge.bridge.keynote.tests import Deck, _png


def write_powerpoint(path: Path) -> None:
    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
    for title in ("PowerPoint fixture", "Unreadable fixture slide", "Calibration results"):
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(1), Inches(0.5), Inches(11), Inches(1))
        run = box.text_frame.paragraphs[0].add_run()
        run.text = title
        run.font.name = "SlideForge Fixture Font"
    slide.shapes.add_picture(BytesIO(_png()), Inches(1), Inches(2), Inches(2))
    slide.shapes.add_shape(MSO_SHAPE.ARC, Inches(1), Inches(4), Inches(2), Inches(2))
    chart = CategoryChartData()
    chart.categories = ["Low", "High"]
    chart.add_series("Absorbance", [0.1, 0.6])
    slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(4), Inches(2), Inches(6), Inches(4), chart)
    raw = BytesIO()
    deck.save(raw)
    with ZipFile(raw) as source, ZipFile(path, "w", ZIP_DEFLATED) as result:
        for name in source.namelist():
            payload = source.read(name)
            if name == "ppt/slides/slide2.xml":
                payload = b"<unreadable/>"
            if name == "ppt/media/image1.png":
                payload = b""
            result.writestr(name, payload)


def write_keynote(path: Path) -> None:
    deck = Deck()
    first = deck.text_box(deck.storage("Keynote fixture"), 100, 80, 1000, 100)
    second = deck.text_box(deck.storage("Calibration results"), 100, 80, 1000, 100)
    picture = deck.picture(deck.k.add_data("fixture.png", _png()), 100, 250, 300, 200)
    missing = deck.picture(999_999, 500, 250, 300, 200)
    nodes = [deck.node(deck.slide([first])), deck.node(999_998), deck.node(deck.slide([second, picture, missing]))]
    path.write_bytes(deck.build(nodes))


if __name__ == "__main__":
    output = Path(sys.argv[1])
    output.mkdir(parents=True, exist_ok=True)
    write_powerpoint(output / "Calibration.pptx")
    write_keynote(output / "Calibration.key")
