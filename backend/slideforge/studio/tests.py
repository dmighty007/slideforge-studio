import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

import pymupdf as fitz
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from PIL import Image
from pptx import Presentation as PptxPresentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

from slideforge.bridge.pdf_bridge import PDF2PPTxBridge
from slideforge.bridge.processors import LocalVisionPDFProcessor
from slideforge.bridge.text_utils import OutlineEntry
from slideforge.bridge.pptx_exporter import PPTXExporter
from slideforge.studio.models import Asset, Presentation, PresentationRevision

BACKEND_DIR = Path(__file__).resolve().parents[2]
PROJECT_ROOT = BACKEND_DIR.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"


def read_frontend_scripts(prefix):
    """Concatenate the scripts index.html loads from js/<prefix>, in load order."""
    index_html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
    paths = re.findall(rf'<script src="(js/{re.escape(prefix)}[^"?]*)', index_html)
    assert paths, f"index.html loads no scripts under js/{prefix}"
    return "\n".join((FRONTEND_DIR / path).read_text(encoding="utf-8") for path in paths)


class PresentationApiRegressionTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.user = get_user_model().objects.create_user(username="tester", password="strong-password-123")
        self.client.force_login(self.user)

    def test_pptx_export_empty_deck_returns_pptx_response(self):
        response = self.client.post(
            "/api/presentations/export/pptx/",
            data=json.dumps({"state": {"pageSetup": "standard-4-3", "slides": []}, "filename": "test deck.pptx"}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response["Content-Type"],
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )
        self.assertIn('filename="test_deck.pptx"', response["Content-Disposition"])

    def test_presentation_create_malformed_json_returns_400(self):
        response = self.client.post(
            "/api/presentations/",
            data="{bad json",
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)

    def test_presentation_create_rejects_duplicate_slide_ids(self):
        response = self.client.post(
            "/api/presentations/",
            data=json.dumps(
                {
                    "title": "Broken deck",
                    "state": {
                        "slides": [
                            {"id": "slide-1", "elements": []},
                            {"id": "slide-1", "elements": []},
                        ]
                    },
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Duplicate slide id: slide-1"})

    def test_presentation_create_rejects_newer_schema_versions(self):
        response = self.client.post(
            "/api/presentations/",
            data=json.dumps(
                {
                    "title": "Future deck",
                    "state": {"schemaVersion": 2, "slides": []},
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("newer than the supported version", response.json()["error"])

    def test_presentation_update_rejects_duplicate_element_ids(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": [{"id": "slide-1", "elements": []}]},
            autosave_version=3,
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps(
                {
                    "state": {
                        "slides": [
                            {
                                "id": "slide-1",
                                "elements": [
                                    {"id": "text-1", "type": "text", "content": "A"},
                                    {"id": "text-1", "type": "text", "content": "B"},
                                ],
                            }
                        ]
                    }
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Duplicate element id: text-1"})
        presentation.refresh_from_db()
        self.assertEqual(presentation.autosave_version, 3)

    def test_presentation_update_rejects_duplicate_element_ids_across_slides(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": [{"id": "slide-1", "elements": []}]},
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps(
                {
                    "state": {
                        "slides": [
                            {"id": "slide-1", "elements": [{"id": "shared", "type": "text"}]},
                            {"id": "slide-2", "elements": [{"id": "shared", "type": "shape"}]},
                        ]
                    }
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Duplicate element id: shared"})

    def test_presentation_update_increments_version_and_revision_atomically(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": []},
            autosave_version=3,
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps({"title": "Updated", "state": {"slides": [{"id": "s1"}]}, "saveRevision": True}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        presentation.refresh_from_db()
        self.assertEqual(presentation.autosave_version, 4)
        self.assertEqual(presentation.title, "Updated")
        revision = PresentationRevision.objects.get(presentation=presentation)
        self.assertEqual(revision.version, 4)
        self.assertEqual(revision.state_json, {"slides": [{"id": "s1"}]})

    def test_presentation_update_keeps_the_deck_it_replaces_when_asked(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": [{"id": "theirs"}]},
            autosave_version=3,
        )
        url = f"/api/presentations/{presentation.id}/"

        response = self.client.patch(
            url,
            data=json.dumps({"state": {"slides": [{"id": "mine"}]}, "autosaveVersion": 3, "keepReplaced": True}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        presentation.refresh_from_db()
        self.assertEqual(presentation.state_json, {"slides": [{"id": "mine"}]})
        revision = PresentationRevision.objects.get(presentation=presentation)
        self.assertEqual((revision.version, revision.state_json), (3, {"slides": [{"id": "theirs"}]}))

        # An ordinary save keeps nothing, and a refused one keeps nothing either.
        self.client.patch(url, data=json.dumps({"state": {"slides": []}, "autosaveVersion": 4}), content_type="application/json")
        stale = self.client.patch(
            url,
            data=json.dumps({"state": {"slides": []}, "autosaveVersion": 3, "keepReplaced": True}),
            content_type="application/json",
        )
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(PresentationRevision.objects.filter(presentation=presentation).count(), 1)

    def test_presentation_update_rejects_stale_autosave_version(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": []},
            autosave_version=5,
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps(
                {
                    "title": "Stale update",
                    "state": {"slides": [{"id": "stale"}]},
                    "autosaveVersion": 4,
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(
            response.json(),
            {"error": "Presentation version conflict", "autosaveVersion": 5},
        )
        presentation.refresh_from_db()
        self.assertEqual(presentation.title, "Draft")
        self.assertEqual(presentation.state_json, {"slides": []})
        self.assertEqual(presentation.autosave_version, 5)

    def test_presentation_update_accepts_matching_autosave_version(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": []},
            autosave_version=5,
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps(
                {
                    "title": "Fresh update",
                    "state": {"slides": [{"id": "fresh"}]},
                    "autosaveVersion": 5,
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["autosaveVersion"], 6)
        presentation.refresh_from_db()
        self.assertEqual(presentation.title, "Fresh update")
        self.assertEqual(presentation.state_json, {"slides": [{"id": "fresh"}]})
        self.assertEqual(presentation.autosave_version, 6)

    def test_presentation_update_rejects_invalid_autosave_version(self):
        presentation = Presentation.objects.create(
            owner=self.user,
            title="Draft",
            state_json={"slides": []},
            autosave_version=5,
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps({"autosaveVersion": "not-a-number"}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Invalid autosave version"})
        presentation.refresh_from_db()
        self.assertEqual(presentation.autosave_version, 5)

    def test_presentation_detail_is_scoped_to_owner(self):
        other_user = get_user_model().objects.create_user(username="other", password="strong-password-123")
        presentation = Presentation.objects.create(
            owner=other_user,
            title="Private",
            state_json={"slides": [{"id": "secret", "elements": []}]},
        )

        response = self.client.get(f"/api/presentations/{presentation.id}/")

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"error": "Presentation not found"})

    def test_presentation_update_is_scoped_to_owner(self):
        other_user = get_user_model().objects.create_user(username="other-update", password="strong-password-123")
        presentation = Presentation.objects.create(
            owner=other_user,
            title="Private",
            state_json={"slides": [{"id": "secret", "elements": []}]},
        )

        response = self.client.patch(
            f"/api/presentations/{presentation.id}/",
            data=json.dumps({"title": "Stolen"}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 404)
        presentation.refresh_from_db()
        self.assertEqual(presentation.title, "Private")

    def test_presentation_delete_is_scoped_to_owner_and_deletes_owned_decks(self):
        other_user = get_user_model().objects.create_user(username="other-delete", password="strong-password-123")
        other_presentation = Presentation.objects.create(
            owner=other_user,
            title="Private",
            state_json={"slides": [{"id": "secret", "elements": []}]},
        )
        owned_presentation = Presentation.objects.create(
            owner=self.user,
            title="Mine",
            state_json={"slides": [{"id": "mine", "elements": []}]},
        )

        denied = self.client.delete(f"/api/presentations/{other_presentation.id}/")
        allowed = self.client.delete(f"/api/presentations/{owned_presentation.id}/")

        self.assertEqual(denied.status_code, 404)
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.json(), {"deleted": True})
        self.assertTrue(Presentation.objects.filter(id=other_presentation.id).exists())
        self.assertFalse(Presentation.objects.filter(id=owned_presentation.id).exists())

    def test_pptx_export_rejects_invalid_state_before_export(self):
        response = self.client.post(
            "/api/presentations/export/pptx/",
            data=json.dumps({"state": {"slides": [{"id": "slide-1", "elements": [{"id": "bad"}]}]}}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Element bad type is required"})

    @mock.patch("slideforge.studio.views.build_task_provider")
    @mock.patch("slideforge.studio.views._generate_structured_json")
    @override_settings(PPTMAKER_ENABLE_AI_CLEANUP=True)
    def test_slide_cleanup_uses_llm_and_sanitizes_updates(self, generate_json, build_provider):
        build_provider.return_value = object()
        generate_json.return_value = {
            "summary": "Balanced headline and body.",
            "elements": [
                {
                    "id": "title",
                    "x": 48,
                    "y": 42,
                    "width": 820,
                    "height": 90,
                    "content": "Sharper title",
                    "styles": {"fontSize": "48px", "position": "fixed"},
                },
                {"id": "missing", "x": 0, "y": 0, "width": 10, "height": 10},
            ],
        }

        response = self.client.post(
            "/api/slides/cleanup/",
            data=json.dumps(
                {
                    "pageSetup": {"width": 1024, "height": 768},
                    "theme": "editorial",
                    "slide": {
                        "id": "slide-1",
                        "notes": "Make this crisp.",
                        "elements": [
                            {
                                "id": "title",
                                "type": "text",
                                "x": 100,
                                "y": 100,
                                "width": "500px",
                                "height": "80px",
                                "content": "Old title",
                                "styles": {"fontSize": "40px"},
                            }
                        ],
                    },
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["summary"], "Balanced headline and body.")
        self.assertEqual(len(payload["elements"]), 1)
        self.assertEqual(payload["elements"][0]["id"], "title")
        self.assertEqual(payload["elements"][0]["content"], "Sharper title")
        self.assertEqual(payload["elements"][0]["styles"], {"fontSize": "48px"})
        build_provider.assert_called_once_with(task="creative", allow_remote=True)
        generate_json.assert_called_once()

    def test_slide_cleanup_uses_local_cleanup_by_default(self):
        response = self.client.post(
            "/api/slides/cleanup/",
            data=json.dumps(
                {
                    "pageSetup": {"width": 1024, "height": 768},
                    "slide": {
                        "elements": [
                            {
                                "id": "title",
                                "type": "text",
                                "x": 103,
                                "y": 101,
                                "width": "500px",
                                "height": "80px",
                                "content": "Old title",
                            }
                        ],
                    },
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["fallback"], "local")
        self.assertEqual(payload["summary"], "Local cleanup applied")
        self.assertEqual(payload["elements"][0]["x"], 100)
        self.assertEqual(payload["elements"][0]["y"], 100)

    @mock.patch("slideforge.studio.views.logger.warning")
    @mock.patch("slideforge.studio.views.build_task_provider")
    @mock.patch("slideforge.studio.views._generate_structured_json")
    @override_settings(PPTMAKER_ENABLE_AI_CLEANUP=True)
    def test_slide_cleanup_failure_uses_local_fallback(self, generate_json, build_provider, logger_warning):
        build_provider.return_value = object()
        generate_json.side_effect = RuntimeError("All LLM providers failed: secret provider detail")

        response = self.client.post(
            "/api/slides/cleanup/",
            data=json.dumps(
                {
                    "pageSetup": {"width": 1024, "height": 768},
                    "slide": {
                        "elements": [
                            {
                                "id": "title",
                                "type": "text",
                                "x": 100,
                                "y": 100,
                                "width": "500px",
                                "height": "80px",
                                "content": "Old title",
                            }
                        ],
                    },
                }
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["fallback"], "ai_failed_local")
        self.assertEqual(payload["summary"], "Local cleanup applied because the AI cleanup failed")
        self.assertEqual(payload["elements"], [])
        self.assertNotIn("secret provider detail", response.content.decode("utf-8"))
        build_provider.assert_called_once_with(task="creative", allow_remote=True)
        logger_warning.assert_called_once()

    @mock.patch("slideforge.studio.views.logger.exception")
    def test_pptx_export_failure_returns_generic_error(self, logger_exception):
        with mock.patch("slideforge.studio.views.PPTXExporter.export", side_effect=RuntimeError("internal detail")):
            response = self.client.post(
                "/api/presentations/export/pptx/",
                data=json.dumps({"state": {"pageSetup": "standard-4-3", "slides": []}}),
                content_type="application/json",
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {"error": "PPTX export failed"})
        logger_exception.assert_called_once_with("PPTX export failed")


class PPTXExporterRegressionTests(TestCase):
    def test_image_stream_uses_configurable_project_root(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            project_root = Path(tmpdir)
            media_dir = project_root / "media" / "assets"
            media_dir.mkdir(parents=True)
            image_path = media_dir / "sample.png"
            Image.new("RGB", (1, 1), color=(255, 0, 0)).save(image_path)

            exporter = PPTXExporter({"slides": []}, project_root=project_root)
            stream = exporter._get_image_stream("/media/assets/sample.png")

            self.assertIsNotNone(stream)
            self.assertGreater(len(stream.getvalue()), 0)

    def test_image_stream_rejects_paths_outside_safe_asset_roots(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            project_root = Path(tmpdir) / "project"
            project_root.mkdir()
            outside_dir = Path(tmpdir) / "outside"
            outside_dir.mkdir()
            image_path = outside_dir / "sample.png"
            Image.new("RGB", (1, 1), color=(255, 0, 0)).save(image_path)

            exporter = PPTXExporter({"slides": []}, project_root=project_root)
            self.assertIsNone(exporter._get_image_stream(str(image_path)))

    def test_css_font_weight_keywords_are_supported(self):
        exporter = PPTXExporter({"slides": []})

        self.assertEqual(exporter._parse_font_weight("normal"), 400)
        self.assertEqual(exporter._parse_font_weight("bold"), 700)
        self.assertEqual(exporter._parse_font_weight("600"), 600)

    def test_image_crop_transform_maps_to_pptx_crop_fractions(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            project_root = Path(tmpdir)
            media_dir = project_root / "media" / "assets"
            media_dir.mkdir(parents=True)
            image_path = media_dir / "wide.png"
            Image.new("RGB", (400, 200), color=(255, 0, 0)).save(image_path)

            state = {
                "slides": [
                    {
                        "elements": [
                            {
                                "type": "image",
                                "x": 0,
                                "y": 0,
                                "width": "400px",
                                "height": "200px",
                                "content": "/media/assets/wide.png",
                                "cropTransform": {
                                    "leftPercent": -50,
                                    "topPercent": -25,
                                    "widthPercent": 200,
                                    "heightPercent": 150,
                                },
                                "styles": {},
                            }
                        ]
                    }
                ]
            }

            prs = PptxPresentation(PPTXExporter(state, project_root=project_root).export())
            picture = next(shape for shape in prs.slides[0].shapes if shape.shape_type == MSO_SHAPE_TYPE.PICTURE)

        self.assertAlmostEqual(picture.crop_left, 0.25, places=4)
        self.assertAlmostEqual(picture.crop_right, 0.25, places=4)
        self.assertAlmostEqual(picture.crop_top, 1 / 6, places=4)
        self.assertAlmostEqual(picture.crop_bottom, 1 / 6, places=4)

    def test_native_pptx_exports_tables_connectors_notes_and_placeholders(self):
        state = {
            "pageSetup": "widescreen-16-9",
            "slides": [
                {
                    "notes": "Speaker note",
                    "elements": [
                        {
                            "id": "title",
                            "type": "text",
                            "x": 40,
                            "y": 30,
                            "width": "420px",
                            "height": "100px",
                            "content": "Title <strong>bold</strong><br><em>italic</em>",
                            "styles": {"fontSize": "28px", "color": "#123456", "zIndex": 1},
                        },
                        {
                            "id": "tbl",
                            "type": "table",
                            "x": 60,
                            "y": 160,
                            "width": "520px",
                            "height": "180px",
                            "styles": {"zIndex": 2},
                            "tableData": {
                                "rows": 2,
                                "cols": 2,
                                "headerRow": True,
                                "cells": [[{"text": "Metric"}, {"text": "Value"}], [{"text": "Accuracy"}, {"text": "98%"}]],
                                "colWidths": [180, 140],
                                "rowHeights": [44, 52],
                            },
                        },
                        {
                            "id": "line",
                            "type": "connector",
                            "x": 650,
                            "y": 120,
                            "width": "160px",
                            "height": "80px",
                            "styles": {"color": "#ff0000", "strokeWidth": 3, "zIndex": 3},
                        },
                        {
                            "id": "html",
                            "type": "html",
                            "x": 720,
                            "y": 250,
                            "width": "220px",
                            "height": "120px",
                            "content": "<h1>Widget</h1>",
                            "styles": {"zIndex": 4},
                        },
                        {
                            "id": "future-widget",
                            "type": "futureWidget",
                            "x": 720,
                            "y": 390,
                            "width": "220px",
                            "height": "100px",
                            "styles": {"zIndex": 5},
                        },
                    ],
                }
            ],
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        slide = prs.slides[0]

        self.assertEqual(slide.notes_slide.notes_text_frame.text, "Speaker note")
        self.assertTrue(any(shape.has_table for shape in slide.shapes))
        self.assertTrue(any(shape.shape_type == MSO_SHAPE_TYPE.LINE for shape in slide.shapes))
        all_text = "\n".join(shape.text for shape in slide.shapes if getattr(shape, "has_text_frame", False))
        self.assertIn("Title bold", all_text)
        self.assertIn("italic", all_text)
        self.assertIn("HTML embed placeholder", all_text)
        self.assertIn("Unsupported content placeholder", all_text)

        table = next(shape.table for shape in slide.shapes if shape.has_table)
        self.assertEqual(table.cell(0, 0).text, "Metric")
        self.assertEqual(table.cell(1, 1).text, "98%")

    def test_native_pptx_applies_theme_background_and_rgba_panel_colors(self):
        state = {
            "presentationTheme": "horizon",
            "slides": [
                {
                    "elements": [
                        {
                            "id": "panel-text",
                            "type": "text",
                            "x": 24,
                            "y": 32,
                            "width": "420px",
                            "height": "120px",
                            "content": [{"text": "Point one", "level": 0}],
                            "styles": {
                                "fontSize": "22px",
                                "color": "#eef4ff",
                                "backgroundColor": "rgba(255,255,255,0.07)",
                                "border": "1px solid rgba(125,211,252,0.40)",
                            },
                        }
                    ]
                }
            ],
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        slide = prs.slides[0]
        text_shape = next(shape for shape in slide.shapes if getattr(shape, "has_text_frame", False) and "Point one" in shape.text)

        self.assertEqual(str(slide.background.fill.fore_color.rgb), "0B2442")
        self.assertEqual(str(text_shape.fill.fore_color.rgb), "FFFFFF")
        self.assertIn('<a:alpha val="7000"/>', text_shape.element.xml)
        self.assertIn('buChar char="•"', text_shape.element.xml)

    def test_native_pptx_keeps_transparent_shapes_unfilled(self):
        state = {
            "presentationTheme": "editorial",
            "slides": [
                {
                    "elements": [
                        {
                            "id": "clear-box",
                            "type": "shape",
                            "shapeType": "rectangle",
                            "x": 20,
                            "y": 20,
                            "width": "200px",
                            "height": "100px",
                            "styles": {"backgroundColor": "transparent", "border": "2px solid #3B82F6"},
                        }
                    ]
                }
            ],
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        shape = prs.slides[0].shapes[0]

        self.assertIn("<a:noFill/>", shape.element.xml)
        self.assertIn('val="3B82F6"', shape.element.xml)

    def test_native_pptx_exports_theme_aware_master_slide_elements(self):
        state = {
            "presentationTheme": "horizon",
            "masterSlides": {
                "content": {
                    "footerText": "Shared footer",
                    "logoText": "Lab Deck",
                    "showSlideNumber": True,
                }
            },
            "slides": [
                {
                    "masterId": "content",
                    "elements": [
                        {
                            "id": "body",
                            "type": "text",
                            "x": 80,
                            "y": 120,
                            "width": "500px",
                            "height": "80px",
                            "content": "Body text",
                            "styles": {"fontSize": "24px", "color": "#eef4ff"},
                        }
                    ],
                }
            ],
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        slide_text = "\n".join(shape.text for shape in prs.slides[0].shapes if getattr(shape, "has_text_frame", False))

        self.assertIn("Shared footer", slide_text)
        self.assertIn("Lab Deck", slide_text)
        self.assertIn("01", slide_text)

    def test_native_pptx_preserves_inline_text_font_styles(self):
        state = {
            "slides": [
                {
                    "elements": [
                        {
                            "id": "styled-text",
                            "type": "text",
                            "x": 20,
                            "y": 20,
                            "width": "640px",
                            "height": "120px",
                            "content": (
                                'Normal <span style="font-size: 34px; font-family: Georgia, serif; '
                                'color: #ff0000; font-weight: 700; font-style: italic;">Styled</span>'
                            ),
                            "styles": {
                                "fontSize": "18px",
                                "fontFamily": "Arial, sans-serif",
                                "color": "#111111",
                            },
                        }
                    ]
                }
            ]
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        text_shape = next(shape for shape in prs.slides[0].shapes if getattr(shape, "has_text_frame", False) and "Styled" in shape.text)
        runs = [run for paragraph in text_shape.text_frame.paragraphs for run in paragraph.runs]
        styled_run = next(run for run in runs if run.text == "Styled")

        self.assertEqual(styled_run.font.size.pt, 25.5)  # 34 px on the 96 px/in canvas
        self.assertEqual(styled_run.font.name, "Georgia")
        self.assertEqual(str(styled_run.font.color.rgb), "FF0000")
        self.assertTrue(styled_run.font.bold)
        self.assertTrue(styled_run.font.italic)

    def test_native_pptx_preserves_block_text_font_styles(self):
        state = {
            "slides": [
                {
                    "elements": [
                        {
                            "id": "styled-block-text",
                            "type": "text",
                            "x": 20,
                            "y": 20,
                            "width": "640px",
                            "height": "120px",
                            "content": (
                                '<p style="font-size: 30px; font-family: Georgia, serif; '
                                'color: #336699; font-style: italic;">Block styled</p>'
                            ),
                            "styles": {
                                "fontSize": "18px",
                                "fontFamily": "Arial, sans-serif",
                                "color": "#111111",
                            },
                        }
                    ]
                }
            ]
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        text_shape = next(shape for shape in prs.slides[0].shapes if getattr(shape, "has_text_frame", False) and "Block styled" in shape.text)
        run = next(run for paragraph in text_shape.text_frame.paragraphs for run in paragraph.runs if run.text == "Block styled")

        self.assertEqual(run.font.size.pt, 22.5)  # 30 px
        self.assertEqual(run.font.name, "Georgia")
        self.assertEqual(str(run.font.color.rgb), "336699")
        self.assertTrue(run.font.italic)

    def test_native_pptx_keeps_all_caps_as_a_display_setting(self):
        state = {
            "slides": [
                {
                    "elements": [
                        {
                            "type": "text", "x": 20, "y": 20, "width": "300px", "height": "40px", "content": "Brand caps",
                            "styles": {"fontSize": "16px", "textTransform": "uppercase"},
                        }
                    ]
                }
            ]
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        shape = next(shape for shape in prs.slides[0].shapes if getattr(shape, "has_text_frame", False) and shape.text == "Brand caps")
        run = shape.text_frame.paragraphs[0].runs[0]

        self.assertEqual(run.font._element.get("cap"), "all")
        self.assertEqual(run.font.size.pt, 12)  # 16 px on the 96 px/in canvas

    def test_native_pptx_preserves_table_cell_font_styles(self):
        state = {
            "slides": [
                {
                    "elements": [
                        {
                            "id": "styled-table",
                            "type": "table",
                            "x": 20,
                            "y": 20,
                            "width": "420px",
                            "height": "120px",
                            "tableData": {
                                "rows": 1,
                                "cols": 1,
                                "headerRow": False,
                                "fontSize": "12px",
                                "fontFamily": "Arial, sans-serif",
                                "textColor": "#111111",
                                "cells": [
                                    [
                                        {
                                            "text": "Cell",
                                            "styles": {
                                                "fontSize": "28px",
                                                "fontFamily": "Georgia, serif",
                                                "fontWeight": "700",
                                                "fontStyle": "italic",
                                                "color": "#00aa00",
                                            },
                                        }
                                    ]
                                ],
                            },
                        }
                    ]
                }
            ]
        }

        prs = PptxPresentation(PPTXExporter(state).export())
        table = next(shape.table for shape in prs.slides[0].shapes if shape.has_table)
        run = table.cell(0, 0).text_frame.paragraphs[0].runs[0]

        self.assertEqual(run.font.size.pt, 21)  # 28 px
        self.assertEqual(run.font.name, "Georgia")
        self.assertEqual(str(run.font.color.rgb), "00AA00")
        self.assertTrue(run.font.bold)
        self.assertTrue(run.font.italic)


class FrontendExportRegressionTests(TestCase):
    def setUp(self):
        self.export_js = (FRONTEND_DIR / "js" / "export" / "export.js").read_text(encoding="utf-8")
        self.editor_export_block = "\n".join(self.export_js.splitlines()[:350])

    def test_pdf_and_png_exports_use_page_setup_dimensions_not_hardcoded_4_3(self):
        self.assertIn("getPresentationPageSetupConfig", self.export_js)
        self.assertNotIn("format: [1024, 768]", self.editor_export_block)
        self.assertNotIn("width: 1024,", self.editor_export_block)
        self.assertNotIn("height: 768", self.editor_export_block)
        self.assertNotIn("pdf.addPage([1024, 768]", self.editor_export_block)
        self.assertNotIn('pdf.addImage(imgData, "JPEG", 0, 0, 1024, 768)', self.editor_export_block)

    def test_pdf_and_png_capture_active_slide_with_finally_restore(self):
        self.assertIn("getActiveExportSlideElement", self.export_js)
        self.assertIn("try {", self.export_js)
        self.assertIn("finally {", self.export_js)
        self.assertNotIn('document.getElementById("slides-container")', self.export_js)

    def test_zip_viewer_preserves_table_dimensions_and_wraps_html_embeds(self):
        self.assertIn("rawRowHeights", self.export_js)
        self.assertIn("rawColWidths", self.export_js)
        self.assertIn("document.createElement('colgroup')", self.export_js)
        self.assertIn("buildViewerHtmlEmbedSrcdoc", self.export_js)
        self.assertIn("iframe.setAttribute('sandbox'", self.export_js)

    def test_cropped_images_render_consistently_in_previews_editor_and_zip_viewer(self):
        render_js = read_frontend_scripts("editor/render/")
        crop_js = (FRONTEND_DIR / "js" / "editor" / "crop.js").read_text(encoding="utf-8")

        self.assertIn("function _createImageContentNode", render_js)
        self.assertIn("_createImageContentNode(elData, { interactive: false })", render_js)
        self.assertIn("_createImageContentNode(elData, { interactive: true })", render_js)
        self.assertIn("img.style.setProperty(\"margin\", \"0\", \"important\")", render_js)
        self.assertIn("img.style.setProperty(\"margin\", \"0\", \"important\")", crop_js)
        self.assertIn("function normalizeImageCropTransform(crop)", self.export_js)
        self.assertIn("const crop = normalizeImageCropTransform(elData.cropTransform);", self.export_js)
        self.assertIn("margin:0!important", self.export_js)
        self.assertIn("max-height:none; object-fit:fill", self.export_js)

    def test_html_embeds_are_sandboxed_without_same_origin(self):
        html_embed_js = (FRONTEND_DIR / "js" / "embeds" / "htmlEmbed.js").read_text(encoding="utf-8")
        render_js = read_frontend_scripts("editor/render/")
        properties_js = read_frontend_scripts("properties/")

        self.assertIn("function applyHtmlEmbedSandbox", html_embed_js)
        self.assertIn('HTML_EMBED_SANDBOX = "allow-scripts allow-forms allow-popups allow-downloads"', html_embed_js)
        # The only same-origin frame is the export capture copy, which is sandboxed without scripts.
        self.assertIn('HTML_EMBED_CAPTURE_SANDBOX = "allow-same-origin"', html_embed_js)
        self.assertEqual(html_embed_js.count("allow-same-origin"), 1)
        self.assertNotIn("allow-scripts allow-same-origin", html_embed_js)
        self.assertNotIn("allow-same-origin allow-scripts", html_embed_js)
        self.assertIn("applyHtmlEmbedSandbox(frame)", render_js)
        self.assertIn("applyHtmlEmbedSandbox(iframe)", render_js)
        self.assertIn("applyHtmlEmbedSandbox(frame)", properties_js)
        self.assertIn("getViewerHtmlEmbedSandbox", self.export_js)
        self.assertIn("iframe.setAttribute('referrerpolicy', 'no-referrer')", self.export_js)
        self.assertNotIn("allow-same-origin", self.export_js)

    def test_floating_text_toolbar_has_size_but_not_font_family(self):
        # Font family stays in the properties panel; size is in both, so selected words can be resized in place.
        index_html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        text_panel_js = (FRONTEND_DIR / "js" / "properties" / "panels" / "text.js").read_text(encoding="utf-8")

        toolbar_start = index_html.index('id="floating-text-toolbar"')
        toolbar_end = index_html.index("<!-- Floating Shape Toolbar -->", toolbar_start)
        toolbar_html = index_html[toolbar_start:toolbar_end]

        self.assertNotIn('id="floating-text-font"', toolbar_html)
        self.assertIn('id="floating-text-size"', toolbar_html)
        self.assertIn('id="prop-font"', text_panel_js)
        self.assertIn('id="prop-fs"', text_panel_js)

    def test_properties_panel_uses_tabular_grouped_layout(self):
        properties_js = read_frontend_scripts("properties/")
        properties_css = (FRONTEND_DIR / "css" / "properties.css").read_text(encoding="utf-8")

        self.assertIn("PROPERTY_PANEL_TABS", properties_js)
        self.assertIn("function organizePropertiesPanelTabs(panel)", properties_js)
        self.assertIn("properties-tabbar", properties_js)
        self.assertIn("properties-tabpane", properties_css)
        self.assertIn("grid-template-columns: minmax(68px, 0.42fr) minmax(0, 1fr)", properties_css)

    def test_properties_side_panel_has_refined_inspector_navigation(self):
        index_html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        properties_js = read_frontend_scripts("properties/")
        properties_css = (FRONTEND_DIR / "css" / "properties.css").read_text(encoding="utf-8")
        layout_css = (FRONTEND_DIR / "css" / "layout.css").read_text(encoding="utf-8")
        dark_css = (FRONTEND_DIR / "css" / "dark-mode.css").read_text(encoding="utf-8")

        self.assertIn('id="properties-panel" class="w-80', index_html)
        self.assertIn("properties-inspector", index_html)
        self.assertIn("organizePropertiesPanelTabs(panel);", properties_js)
        self.assertNotIn("<b>${tab.groups.length}</b>", properties_js)
        self.assertIn("grid-template-columns: 14px minmax(0, 1fr) auto", properties_css)
        self.assertIn("flex: 0 0 360px", properties_css)
        self.assertIn("width: 360px !important", layout_css)
        self.assertIn("Inspector side panel refinement", properties_css)
        self.assertIn("#properties-content .properties-tab[aria-selected=\"true\"]", dark_css)

    def test_frontend_autosave_sends_expected_version_and_handles_conflict(self):
        state_js = (FRONTEND_DIR / "js" / "core" / "persistence.js").read_text(encoding="utf-8")

        self.assertIn("autosaveVersion: currentPresentationAutosaveVersion", state_js)
        self.assertIn("err?.status === 409", state_js)
        # A conflict says what happened and both ways out (reload, or Ctrl+S to keep this version).
        self.assertIn("Changed in another window. Reload to get that version, or press Ctrl+S to keep yours.", state_js)


class StaticHardeningSourceTests(TestCase):
    def test_backend_source_routes_are_not_publicly_served(self):
        urls_py = (BACKEND_DIR / "pptmaker_backend" / "urls.py").read_text(encoding="utf-8")
        self.assertNotIn('r"^bridge/', urls_py)
        self.assertNotIn('r"^extracted_figures/', urls_py)
        self.assertIn("if settings.DEBUG:", urls_py)

    def test_frontend_cleanup_todos_are_applied(self):
        index_html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        main_js = (FRONTEND_DIR / "js" / "core" / "main.js").read_text(encoding="utf-8")
        state_js = (FRONTEND_DIR / "js" / "core" / "state.js").read_text(encoding="utf-8")

        self.assertEqual(index_html.count("vendor/katex/katex.min.css"), 1)
        self.assertNotIn("katex@0.16.9/dist/katex.min.css", index_html)
        self.assertIn('for="present-chalk-color-chip"', index_html)
        self.assertNotIn("console.log(`Grouped", main_js)
        self.assertNotIn("console.log(`Ungrouped", main_js)
        self.assertIn("if (modal) {", state_js)

    def test_imported_state_and_text_rendering_are_sanitized(self):
        state_js = (FRONTEND_DIR / "js" / "core" / "state.js").read_text(encoding="utf-8")
        text_content_js = (FRONTEND_DIR / "js" / "text" / "textContent.js").read_text(encoding="utf-8")

        self.assertIn("function sanitizeTextHtml", state_js)
        self.assertIn("SAFE_TEXT_TAGS", state_js)
        self.assertIn("SAFE_ELEMENT_TYPES", state_js)
        self.assertIn("sanitizeElementStyles", state_js)
        self.assertIn("sanitizeElementContent", state_js)
        self.assertIn("MAX_PRESENTATION_SLIDES", state_js)
        self.assertIn("normalizeStateIds();", state_js)
        self.assertIn("sanitizeTextHtml(elData.content", text_content_js)
        self.assertIn("sanitizeTextHtml(html)", text_content_js)


class ContentSecurityPolicyTests(TestCase):
    @override_settings(CSP_REPORT_ONLY=False)
    def test_csp_header_is_enforced(self):
        response = self.client.get("/")

        policy = response["Content-Security-Policy"]
        self.assertIn("default-src 'self'", policy)
        self.assertIn("object-src 'none'", policy)
        self.assertNotIn("Content-Security-Policy-Report-Only", response)

    @override_settings(CSP_REPORT_ONLY=True)
    def test_csp_header_can_be_report_only(self):
        response = self.client.get("/")

        self.assertIn("default-src 'self'", response["Content-Security-Policy-Report-Only"])
        self.assertNotIn("Content-Security-Policy", response)


class AssetUploadHardeningTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.user = get_user_model().objects.create_user(username="asset-user", password="strong-password-123")

    def _png_upload(self, name="sample.png"):
        image_bytes = BytesIO()
        Image.new("RGB", (2, 2), color=(0, 128, 255)).save(image_bytes, format="PNG")
        return SimpleUploadedFile(name, image_bytes.getvalue(), content_type="image/png")

    def _pdf_upload(self, pages=2):
        document = fitz.open()
        for index in range(pages):
            page = document.new_page(width=300, height=400)
            page.insert_text((40, 60), f"Page {index + 1}")
        return SimpleUploadedFile("paper.pdf", document.tobytes(), content_type="application/pdf")

    def test_pdf_page_is_rendered_for_its_owner_only(self):
        self.assertEqual(self.client.get("/api/assets/pdf-page/?url=/media/assets/x.pdf").status_code, 401)
        self.client.force_login(self.user)
        url = self.client.post("/api/assets/upload/", {"file": self._pdf_upload()}).json()["url"]

        response = self.client.get("/api/assets/pdf-page/", {"url": url, "page": 2, "width": 600})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertEqual(response["X-PDF-Page-Count"], "2")
        image = Image.open(BytesIO(response.content))
        self.assertEqual(image.size, (600, 800))
        # A page past the end gives the last page; other files and other users get nothing.
        self.assertEqual(self.client.get("/api/assets/pdf-page/", {"url": url, "page": 99}).status_code, 200)
        self.assertEqual(self.client.get("/api/assets/pdf-page/", {"url": "/media/assets/../../db.sqlite3"}).status_code, 400)
        self.assertEqual(self.client.get("/api/assets/pdf-page/", {"url": "/media/assets/missing.pdf"}).status_code, 404)
        other = Client()
        other.force_login(get_user_model().objects.create_user(username="pdf-other", password="strong-password-123"))
        self.assertEqual(other.get("/api/assets/pdf-page/", {"url": url}).status_code, 404)

    def _linked_pdf_upload(self):
        """Three 4:3 pages; the first links to the third and to a web page, the second to a local file."""
        document = fitz.open()
        for index in range(3):
            page = document.new_page(width=400, height=300)
            page.insert_text((40, 60), f"Slide {index + 1}")
        document[0].insert_link({"kind": fitz.LINK_GOTO, "from": fitz.Rect(10, 20, 110, 50), "page": 2})
        document[0].insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(10, 200, 210, 230), "uri": "https://example.org/paper"})
        document[1].insert_link({"kind": fitz.LINK_LAUNCH, "from": fitz.Rect(10, 20, 110, 50), "file": "secret.txt"})
        document.set_metadata({"title": "My Talk"})
        return SimpleUploadedFile("talk.pdf", document.tobytes(), content_type="application/pdf")

    def test_pdf_opens_as_one_picture_per_page_with_its_links(self):
        self.assertEqual(self.client.post("/api/presentations/import/pdf/", {"file": self._linked_pdf_upload()}).status_code, 401)
        self.client.force_login(self.user)
        presentation = Presentation.objects.create(owner=self.user, title="Imported")

        response = self.client.post("/api/presentations/import/pdf/", {"file": self._linked_pdf_upload(), "presentationId": str(presentation.id)})
        self.assertEqual(response.status_code, 200, response.content)
        result = response.json()
        self.assertEqual(result["title"], "My Talk")
        self.assertEqual(len(result["pages"]), 3)
        first = result["pages"][0]
        self.assertEqual((first["width"], first["height"]), (400, 300))
        self.assertTrue(first["src"].startswith("/media/assets/"))
        pictures = Asset.objects.filter(owner=self.user, presentation=presentation, asset_type="image")
        self.assertEqual(pictures.count(), 3)
        with pictures.first().file.open("rb") as fh:
            self.assertEqual(max(Image.open(fh).size), 2560)
        self.assertEqual(
            first["links"],
            [
                {"x": 10, "y": 20, "width": 100, "height": 30, "page": 3},
                {"x": 10, "y": 200, "width": 200, "height": 30, "href": "https://example.org/paper"},
            ],
        )
        # A link that opens a file is left out.
        self.assertEqual(result["pages"][1]["links"], [])

    def test_pdf_import_refuses_files_that_are_not_pdfs_and_cleans_up_on_quota(self):
        self.client.force_login(self.user)
        not_pdf = SimpleUploadedFile("talk.pdf", b"hello", content_type="application/pdf")
        self.assertEqual(self.client.post("/api/presentations/import/pdf/", {"file": not_pdf}).status_code, 422)
        with override_settings(PPTMAKER_MAX_USER_ASSET_STORAGE_BYTES=1):
            response = self.client.post("/api/presentations/import/pdf/", {"file": self._linked_pdf_upload()})
        self.assertEqual(response.status_code, 413)
        self.assertFalse(Asset.objects.filter(owner=self.user).exists())

    def test_asset_upload_requires_authentication(self):
        response = self.client.post("/api/assets/upload/", {"file": self._png_upload()})

        self.assertEqual(response.status_code, 401)
        self.assertFalse(Asset.objects.exists())

    @override_settings(PPTMAKER_MAX_ASSET_UPLOAD_BYTES=4)
    def test_asset_upload_rejects_oversized_file(self):
        self.client.force_login(self.user)
        response = self.client.post("/api/assets/upload/", {"file": self._png_upload()})

        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), {"error": "File is too large"})

    def test_asset_upload_rejects_invalid_image_content(self):
        self.client.force_login(self.user)
        upload = SimpleUploadedFile("sample.png", b"not an image", content_type="image/png")

        response = self.client.post("/api/assets/upload/", {"file": upload})

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"error": "Uploaded image is not a valid image file"})

    def test_asset_upload_accepts_valid_image_for_authenticated_user(self):
        self.client.force_login(self.user)

        response = self.client.post("/api/assets/upload/", {"file": self._png_upload()})

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["assetType"], "image")
        self.assertEqual(Asset.objects.get().owner, self.user)

    def test_asset_upload_accepts_sounds_and_refuses_files_that_are_not(self):
        self.client.force_login(self.user)
        mp3 = b"ID3\x03\x00\x00\x00\x00\x00\x00" + bytes(64)
        m4a = b"\x00\x00\x00\x20ftypM4A " + bytes(64)
        for name, data, mime in (("song.mp3", mp3, "audio/mpeg"), ("voice.m4a", m4a, "audio/x-m4a"), ("voice2.m4a", m4a, "video/mp4")):
            with self.subTest(name=name):
                response = self.client.post("/api/assets/upload/", {"file": SimpleUploadedFile(name, data, content_type=mime)})
                self.assertEqual(response.status_code, 201, response.content)
                self.assertEqual(response.json()["assetType"], "audio")
        fake = SimpleUploadedFile("evil.mp3", b"<html><script>alert(1)</script>", content_type="audio/mpeg")
        response = self.client.post("/api/assets/upload/", {"file": fake})
        self.assertEqual(response.status_code, 400)

    def test_asset_upload_accepts_binary_trajectories_and_checks_their_format(self):
        import struct

        self.client.force_login(self.user)
        dcd = struct.pack("<i", 84) + b"CORD" + bytes(80) + struct.pack("<i", 84)
        xtc = struct.pack(">i", 1995) + bytes(40)
        for name, data in (("run.dcd", dcd), ("run.xtc", xtc), ("run.nc", b"CDF\x02" + bytes(20))):
            response = self.client.post("/api/assets/upload/", {"file": SimpleUploadedFile(name, data, content_type="application/octet-stream")})
            self.assertEqual(response.status_code, 201, name)
            self.assertTrue(response.json()["url"].endswith("." + name.rsplit(".", 1)[1]), name)
        bad = self.client.post("/api/assets/upload/", {"file": SimpleUploadedFile("run.xtc", dcd, content_type="application/octet-stream")})
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(bad.json(), {"error": "Uploaded file is not a XTC trajectory"})
        for name, data in (("hdf.nc", b"\x89HDF" + bytes(20)), ("wide.dcd", bytes(8) + b"CORD" + bytes(80)),
                           ("fixed.dcd", dcd[:40] + struct.pack("<i", 1) + dcd[44:])):
            with self.subTest(name=name):
                result = self.client.post("/api/assets/upload/", {"file": SimpleUploadedFile(name, data)})
                self.assertEqual(result.status_code, 400)

    def test_asset_upload_rejects_foreign_presentation_id(self):
        self.client.force_login(self.user)
        other_user = get_user_model().objects.create_user(username="asset-other", password="strong-password-123")
        presentation = Presentation.objects.create(
            owner=other_user,
            title="Private",
            state_json={"slides": [{"id": "secret", "elements": []}]},
        )

        response = self.client.post(
            "/api/assets/upload/",
            {"file": self._png_upload(), "presentationId": str(presentation.id)},
        )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"error": "Presentation not found"})
        self.assertFalse(Asset.objects.exists())



class MoleculeMovieTests(TestCase):
    def render(self, data, fmt="mp4"):
        return self.client.post("/api/assets/molecule-movie/", {
            "frames": SimpleUploadedFile("frames.bin", data), "fps": "10", "format": fmt,
        })

    @mock.patch("slideforge.studio.views.shutil.which", return_value="ffmpeg")
    @mock.patch("slideforge.studio.views.subprocess.run")
    def test_reject_incomplete_or_invalid_frames_before_encoding(self, run, _which):
        for data in (b"x", b"\x00\x00\x00\x05xyz", b"\x00\x00\x00\x03xyz"):
            self.assertEqual(self.render(data).status_code, 400)
        run.assert_not_called()

    @mock.patch("slideforge.studio.views.shutil.which", return_value="ffmpeg")
    def test_a_deck_with_many_movies_is_not_refused(self, _which):
        # 400 is the answer to these frames. A rate limit would say 403.
        self.assertEqual({self.render(b"x").status_code for _ in range(12)}, {400})

    @unittest.skipUnless(shutil.which("ffmpeg"), "Needs a local FFmpeg encoder")
    def test_odd_sizes_movie_and_animated_gif(self):
        frames = bytearray()
        for color in ("red", "blue"):
            buf = BytesIO()
            Image.new("RGB", (33, 21), color).save(buf, "PNG")
            frames.extend(buf.tell().to_bytes(4, "big") + buf.getvalue())
        gif = self.render(bytes(frames), "gif")
        self.assertEqual(gif.status_code, 200)
        self.assertEqual(Image.open(BytesIO(gif.content)).n_frames, 2)
        movie = self.render(bytes(frames))
        self.assertEqual(movie.status_code, 200)
        self.assertEqual(movie.content[4:8], b"ftyp")


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is needed to make and convert videos")
class VideoWebmCopyTests(TestCase):
    """The desktop app's Qt WebEngine has no H.264 decoder: uploads get a WebM copy, and older ones are converted."""

    def setUp(self):
        self.media = tempfile.TemporaryDirectory()
        override = override_settings(MEDIA_ROOT=self.media.name)
        override.enable()
        self.addCleanup(override.disable)
        self.addCleanup(self.media.cleanup)
        self.client = Client()
        self.user = get_user_model().objects.create_user(username="video-user", password="strong-password-123")
        self.client.force_login(self.user)

    def _mp4_upload(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "clip.mp4")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-t", "1",
                            "-pix_fmt", "yuv420p", "-c:v", "libx264", out], check=True)
            with open(out, "rb") as fh:
                return SimpleUploadedFile("clip.mp4", fh.read(), content_type="video/mp4")

    def _codec(self, path):
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path],
                               capture_output=True, text=True)
        return probe.stdout.strip()

    @override_settings(SLIDEFORGE_VIDEO_WEBM_COPY=True)
    def test_desktop_upload_gets_a_vp9_copy_beside_the_mp4(self):
        response = self.client.post("/api/assets/upload/", {"file": self._mp4_upload()})
        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertTrue(payload["url"].endswith(".mp4"))
        self.assertEqual(payload["webmUrl"], payload["url"][:-4] + ".webm")
        copy = os.path.join(self.media.name, "assets", os.path.basename(payload["webmUrl"]))
        self.assertEqual(self._codec(copy), "vp9")

    def test_web_upload_has_no_copy_and_an_mp4_is_converted_on_request(self):
        payload = self.client.post("/api/assets/upload/", {"file": self._mp4_upload()}).json()
        self.assertNotIn("webmUrl", payload)
        response = self.client.post("/api/assets/video-webm/", data=json.dumps({"url": payload["url"]}), content_type="application/json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self._codec(os.path.join(self.media.name, "assets", os.path.basename(response.json()["webmUrl"]))), "vp9")
        # Only the owner's videos.
        other = Client()
        other.force_login(get_user_model().objects.create_user(username="video-other", password="strong-password-123"))
        refused = other.post("/api/assets/video-webm/", data=json.dumps({"url": payload["url"]}), content_type="application/json")
        self.assertEqual(refused.status_code, 404)

    def test_cleanup_keeps_a_copy_while_its_mp4_is_used(self):
        from datetime import timedelta
        from .asset_cleanup import collect_unused_assets

        payload = self.client.post("/api/assets/upload/", {"file": self._mp4_upload()}).json()
        webm = self.client.post("/api/assets/video-webm/", data=json.dumps({"url": payload["url"]}), content_type="application/json").json()["webmUrl"]
        Presentation.objects.create(owner=self.user, title="Uses it", state_json={"slides": [{"elements": [{"type": "video", "content": payload["url"]}]}]})
        collect_unused_assets(grace=timedelta(seconds=-60))
        self.assertTrue(os.path.exists(os.path.join(self.media.name, "assets", os.path.basename(webm))))


class DocumentProcessingRegressionTests(TestCase):
    def test_embedded_pdf_visual_fallback_extracts_image_with_caption(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            image_path = tmp_path / "figure.png"
            Image.new("RGB", (180, 90), color=(32, 96, 160)).save(image_path)

            pdf_path = tmp_path / "source.pdf"
            doc = fitz.open()
            page = doc.new_page(width=420, height=320)
            page.insert_image(fitz.Rect(72, 60, 252, 150), filename=str(image_path))
            page.insert_textbox(
                fitz.Rect(72, 160, 360, 220),
                "Figure 1. Test caption describes the embedded result.",
                fontsize=11,
            )
            doc.save(pdf_path)
            doc.close()

            processor = LocalVisionPDFProcessor(str(pdf_path))
            processor.figures_dir = str(tmp_path / "extracted_figures")

            visuals = processor._extract_visuals_embedded()
            processor._sync_visual_context(visuals)

            self.assertEqual(len(visuals), 1)
            self.assertTrue(Path(visuals[0]["path"]).exists())
            self.assertIn("Figure 1", visuals[0]["caption"])
            self.assertIn("Test caption", processor.mineru_context["captions"][0])

    def test_storyboard_json_failure_uses_deterministic_fallback_with_debug(self):
        class BrokenLLM:
            trace = [{"provider": "test-provider", "error": "bad json"}]
            last_provider = "test-provider"

            def generate(self, *args, **kwargs):
                return '{"title": "Broken", "slides": [{"title": "unterminated}'

        bridge = PDF2PPTxBridge(BrokenLLM())
        events = []
        paper_brief = {
            "central_thesis": "String methods estimate transition pathways from swarms of trajectories.",
            "problem": "Free-energy calculations need tractable transition pathway estimates.",
            "method_mechanism": ["Initialize images along a trial path", "Evolve swarms from each image"],
            "key_findings": ["The method updates images toward average swarm drift"],
            "takeaway": "The workflow turns trajectory ensembles into interpretable pathways.",
            "evidence_items": [
                {
                    "id": "E1",
                    "claim": "Trial paths are represented by images.",
                    "support": "The source describes initializing images along the path.",
                    "section": "Method",
                    "figure_ids": ["F1"],
                },
                {
                    "id": "E2",
                    "claim": "Swarms estimate local drift.",
                    "support": "Short trajectories are launched from each image.",
                    "section": "Method",
                },
            ],
        }

        storyboard = bridge._plan_storyboard(
            BrokenLLM(),
            {"title": "String Method Tutorial"},
            [{"id": "F1", "caption": "String method schematic"}],
            lambda event, message, data=None: events.append((event, message, data or {})),
            document_outline=[
                OutlineEntry("Introduction", "Introduction", 1, "Transition pathways motivate the method.", 0, 10)
            ],
            coarse_context=[{"heading": "Introduction", "level": 1, "preview": "Transition pathways motivate the method."}],
            paper_brief=paper_brief,
        )

        self.assertGreaterEqual(len(storyboard["slides"]), 3)
        self.assertTrue(storyboard["_debug"]["storyboard"]["fallback"])
        self.assertIn("Failed to parse scientific storyboarding JSON", storyboard["_debug"]["storyboard"]["reason"])
        self.assertTrue(any(item[2].get("fallback") for item in events))

    def test_local_slide_generation_defaults_to_fast_source_writer(self):
        class LocalProvider:
            def provider_label(self):
                return "ollama:qwen2.5:7b"

        class LocalLLM:
            providers = [LocalProvider()]

            def generate(self, *args, **kwargs):
                raise AssertionError("fast local slide writing should not call the LLM")

        bridge = PDF2PPTxBridge(LocalLLM())
        storyboard = {
            "title": "String Method Tutorial",
            "slides": [
                {
                    "section": "Method",
                    "title": "Swarms estimate local drift",
                    "goal": "Short trajectories estimate drift around each image.",
                    "evidence_ids": ["E1"],
                    "layout_hint": "mechanism",
                    "context_keywords": ["swarms", "trajectories", "drift"],
                }
            ],
        }
        paper_brief = {
            "evidence_items": [
                {
                    "id": "E1",
                    "claim": "Short trajectories are launched from each image.",
                    "support": "The swarm average estimates local drift for path updates.",
                    "section": "Method",
                }
            ]
        }
        full_text = (
            "Methods. Short trajectories are launched from each image. "
            "The swarm average estimates local drift for path updates. "
            "The images move toward the average endpoint of the local trajectories."
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            output_path = Path(tmpdir) / "presentation.json"
            result = bridge._generate_slides(
                storyboard,
                [],
                full_text,
                {},
                LocalLLM(),
                output_path,
                None,
                0,
                0,
                lambda *args, **kwargs: None,
                {},
                {},
                paper_brief=paper_brief,
                llm_trace={"slide_writing": LocalLLM()},
            )

        self.assertEqual(result["generation"]["slide_writing_mode"], "fast")
        content_slides = [slide for slide in result["slides"] if slide.get("type") == "content"]
        self.assertEqual(len(content_slides), 1)
        self.assertEqual(content_slides[0]["review"]["status"], "fast_source_writer")


def _viewer_bundle(files=None):
    import zipfile

    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in (files or {"index.html": "<!doctype html><title>Deck</title>", "css/viewer.css": "body{}"}).items():
            archive.writestr(name, content)
    return buffer.getvalue()


class ShareLinkTests(TestCase):
    def setUp(self):
        self.share_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.share_dir.cleanup)
        override = override_settings(SLIDEFORGE_SHARE_DIR=self.share_dir.name)
        override.enable()
        self.addCleanup(override.disable)
        self.client = Client()
        self.user = get_user_model().objects.create_user(username="sharer", password="strong-password-123")
        self.client.force_login(self.user)
        self.presentation = Presentation.objects.create(owner=self.user, title="Deck", state_json={"slides": []})
        self.url = f"/api/presentations/{self.presentation.id}/share/"

    def share(self, data=None):
        upload = SimpleUploadedFile("viewer.zip", data or _viewer_bundle(), content_type="application/zip")
        return self.client.post(self.url, {"bundle": upload})

    def test_notes_are_taken_out_of_pages_published_earlier(self):
        from slideforge.studio import sharing

        def page(deck):
            text = json.dumps(deck, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
            return f'<!doctype html><script id="presentation-data" type="application/json">{text}</script><body>é</body>'

        text = 'a <b>&amp;</b> "notes":"x" \\ é 水 </script>'
        slides = [{"id": "s1", "notes": "SECRET", "elements": [{"content": text, "x": 1.5}]}, {"id": "s2", "notes": ""}]
        path = self.share(_viewer_bundle({"index.html": page({"slides": slides, "notes": "a title"})})).json()["path"]
        others = {"a" * 24: "<p>no deck</p>", "b" * 24: page([1]), "c" * 24: page({"slides": None}).replace("null", "{oops")}
        for name, html in others.items():
            (Path(self.share_dir.name) / name).mkdir()
            (Path(self.share_dir.name) / name / "index.html").write_text(html, encoding="utf-8")

        with self.assertLogs("slideforge.studio.sharing", "ERROR") as log:
            self.assertEqual(sharing.remove_published_notes(), 1)
        self.assertEqual(len(log.records), 1)  # the damaged one, which stops nothing
        html = b"".join(Client().get(path).streaming_content).decode()
        self.assertNotIn("SECRET", html)
        self.assertTrue(html.endswith("</script><body>é</body>"))
        deck = json.loads(html.split('json">')[1].split("</script>")[0])
        self.assertEqual(deck, {"slides": [{"id": "s1", "elements": slides[0]["elements"]}, {"id": "s2"}], "notes": "a title"})
        self.assertEqual(sharing.remove_published_notes(), 0)
        for name, html in others.items():
            self.assertEqual((Path(self.share_dir.name) / name / "index.html").read_text(encoding="utf-8"), html)

    def test_cleanup_removes_only_old_copies_without_a_link(self):
        from slideforge.studio.asset_cleanup import collect_unused_assets

        shared = Path(self.share_dir.name) / self.share().json()["path"].strip("/").split("/")[-1]
        old, recent, other = (Path(self.share_dir.name) / name for name in ("o" * 24, "r" * 24, "my-folder"))
        for folder in (old, recent, other):
            folder.mkdir()
            (folder / "index.html").write_text("x")
        for folder in (shared, old, other):
            os.utime(folder, (1, 1))
        with tempfile.TemporaryDirectory() as media, override_settings(MEDIA_ROOT=media):
            self.assertEqual(collect_unused_assets(dry_run=True)["shared_copies"], 1)
            self.assertTrue(old.exists())
            self.assertEqual(collect_unused_assets()["shared_copies"], 1)
        self.assertEqual([folder.exists() for folder in (shared, old, recent, other)], [True, False, True, True])

    def test_link_serves_the_viewer_to_anyone_without_sign_in(self):
        self.assertEqual(self.client.get(self.url).json(), {"active": False})
        created = self.share()
        self.assertEqual(created.status_code, 201, created.content)
        path = created.json()["path"]

        stranger = Client()
        page = stranger.get(path)
        self.assertEqual(page.status_code, 200)
        self.assertIn(b"<title>Deck</title>", b"".join(page.streaming_content))
        self.assertIn("noindex", page["X-Robots-Tag"])
        self.assertEqual(page["Cache-Control"], "no-cache")
        self.assertIn("form-action 'none'", page["Content-Security-Policy"])
        css = stranger.get(path + "css/viewer.css")
        self.assertEqual(css.status_code, 200)
        css.close()
        # The viewer's fonts come from the app; nothing else from the app is reachable through the link.
        font = stranger.get(path + "vendor/fonts/fonts.css")
        self.assertEqual(font.status_code, 200)
        font.close()
        for blocked in ("vendor/dompurify/purify.min.js", "../", "..%2F..%2Fdb.sqlite3", "vendor/../../index.html"):
            self.assertEqual(stranger.get(path + blocked).status_code, 404, blocked)
        self.assertEqual(stranger.get(self.url).status_code, 401)

    def test_shared_files_are_sandboxed_away_from_the_app(self):
        svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'
        path = self.share(_viewer_bundle({"index.html": "x", "assets/a.svg": svg})).json()["path"]
        for name in ("", "assets/a.svg", "vendor/fonts/fonts.css", "missing.html"):
            response = Client().get(path + name)
            policy = response["Content-Security-Policy"]
            self.assertIn("sandbox allow-scripts", policy, name)
            self.assertNotIn("allow-same-origin", policy, name)
            self.assertEqual(response["Access-Control-Allow-Origin"], "*", name)
            response.close()
        # A visitor cannot switch it off with a header.
        page = Client().get(path, headers={"slideforge.share_only": "1", "Slideforge-Share-Only": "1"})
        self.assertIn("sandbox", page["Content-Security-Policy"])
        page.close()

    def test_publishing_again_replaces_the_shared_copy_and_keeps_the_link(self):
        first = self.share().json()
        second = self.share(_viewer_bundle({"index.html": "version two"}))
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["path"], first["path"])
        page = Client().get(first["path"])
        self.assertEqual(b"".join(page.streaming_content), b"version two")
        self.assertEqual(Client().get(first["path"] + "css/viewer.css").status_code, 404)

    def test_stop_sharing_breaks_the_link(self):
        path = self.share().json()["path"]
        self.assertEqual(self.client.delete(self.url).json(), {"active": False})
        self.assertEqual(Client().get(path).status_code, 404)
        self.assertFalse(any(Path(self.share_dir.name).iterdir()))

    def test_unsafe_bundles_are_refused(self):
        for files in (
            {"index.html": "x", "../evil.txt": "x"},
            {"index.html": "x", "/abs.txt": "x"},
            {"index.html": "x", "api/evil.js": "x"},
            {"css/viewer.css": "no index"},
        ):
            response = self.share(_viewer_bundle(files))
            self.assertEqual(response.status_code, 400, files)
        self.assertEqual(self.share(b"not a zip").status_code, 400)
        damaged = bytearray(_viewer_bundle({"index.html": "x"}))
        damaged[damaged.find(b"index.html") + 10] ^= 0xFF
        self.assertEqual(self.share(bytes(damaged)).status_code, 400)
        self.assertEqual(self.share(_viewer_bundle({"index.html": "x", "css/a": "1", "css/a/b": "2"})).status_code, 400)
        self.assertEqual(list(Path(self.share_dir.name).iterdir()), [])
        self.assertEqual(self.client.get(self.url).json(), {"active": False})

    def test_only_the_owner_can_share(self):
        other = get_user_model().objects.create_user(username="not-owner", password="strong-password-123")
        client = Client()
        client.force_login(other)
        upload = SimpleUploadedFile("viewer.zip", _viewer_bundle(), content_type="application/zip")
        self.assertEqual(client.post(self.url, {"bundle": upload}).status_code, 404)
        self.assertEqual(client.delete(self.url).status_code, 404)

    def test_deleting_the_presentation_ends_the_link(self):
        path = self.share().json()["path"]
        self.assertTrue(any(Path(self.share_dir.name).iterdir()))
        self.assertEqual(self.client.delete(f"/api/presentations/{self.presentation.id}/").status_code, 200)
        self.assertEqual(Client().get(path).status_code, 404)
        self.assertFalse(any(Path(self.share_dir.name).iterdir()), "the shared copy is still on the disk")


class BugReviewRegressionTests(TestCase):
    """Fixes from the October 2026 bug review."""

    def setUp(self):
        from django.core.cache import cache

        cache.clear()  # rate-limit counters
        self.client = Client()

    def export(self, **extra):
        body = {"state": {"pageSetup": "standard-4-3", "slides": []}, **extra}
        return self.client.post("/api/presentations/export/pptx/", data=json.dumps(body), content_type="application/json")

    def test_exported_text_keeps_literal_entities(self):
        from slideforge.bridge.pptx_exporter import html_to_text_runs

        runs = html_to_text_runs("Tom &amp;amp; Jerry &amp;lt;b&amp;gt; &lt;i&gt;")
        self.assertEqual("".join(run["text"] for run in runs), "Tom &amp; Jerry &lt;b&gt; <i>")

    def test_export_filename_is_sanitized(self):
        response = self.export(filename="deck\r\nX-Injected: 1")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("X-Injected", response)
        self.assertIn('filename="deckX-Injected_1.pptx"', response["Content-Disposition"])

    def test_export_bad_or_empty_filename_falls_back(self):
        for name in (123, None, "", "???", ["a"]):
            response = self.export(filename=name)
            self.assertEqual(response.status_code, 200, name)
            self.assertIn('filename="presentation.pptx"', response["Content-Disposition"])

    def test_export_non_ascii_filename_uses_rfc6266(self):
        response = self.export(filename="Présentation")
        self.assertEqual(response.status_code, 200)
        self.assertIn("filename*=utf-8''Pr%C3%A9sentation.pptx", response["Content-Disposition"])

    def test_auth_rejects_non_object_and_non_utf8_bodies(self):
        for url in ("/api/auth/login/", "/api/auth/register/"):
            for body in ("[]", '"x"', "null"):
                self.assertEqual(self.client.post(url, data=body, content_type="application/json").status_code, 400)
            self.assertEqual(self.client.post(url, data=b"\xff\xfe", content_type="application/json").status_code, 400)

    def test_malformed_requests_are_refused_not_a_server_error(self):
        from io import BytesIO
        from unittest import mock

        self.client.force_login(get_user_model().objects.create_user(username="uploader", password="strong-password-123"))
        picture = BytesIO()
        Image.new("RGB", (40, 40)).save(picture, "PNG")

        def upload(name, data, **fields):
            kind = "image/png" if name.endswith(".png") else "audio/mpeg"
            return self.client.post("/api/assets/upload/", {"file": SimpleUploadedFile(name, data, content_type=kind), **fields})

        self.assertEqual(upload("a.png", picture.getvalue(), presentationId="not-an-id").status_code, 404)
        self.assertEqual(upload("a.mp3", b"\xff").status_code, 400)
        with mock.patch.object(Image, "MAX_IMAGE_PIXELS", 100):  # 1600 pixels are then over twice the limit
            response = upload("a.png", picture.getvalue())
        self.assertEqual(response.status_code, 400)
        self.assertIn("too large", response.json()["error"])
        for elements in (None, "x", 5):
            response = self.client.post("/api/slides/cleanup/", json.dumps({"slide": {"elements": elements}}), content_type="application/json")
            self.assertEqual(response.status_code, 200, elements)

    @override_settings(AUTH_PASSWORD_VALIDATORS=[
        {"NAME": f"django.contrib.auth.password_validation.{name}"}
        for name in ("UserAttributeSimilarityValidator", "CommonPasswordValidator", "NumericPasswordValidator")
    ])
    def test_register_refuses_weak_passwords(self):
        def register(password):
            body = json.dumps({"username": "marie-curie", "password": password})
            return self.client.post("/api/auth/register/", body, content_type="application/json")

        for password in ("password", "5839201746", "marie-curie"):
            self.assertEqual(register(password).status_code, 400, password)
        self.assertEqual(register("radium-and-polonium").status_code, 201)

    def test_addresses_behind_a_proxy(self):
        from django.test import RequestFactory

        from slideforge.studio.middleware import proxied_address

        for forwarded, address in (("6.6.6.6, 203.0.113.7", "203.0.113.7"), ("junk", "127.0.0.1"), ("", "127.0.0.1")):
            request = RequestFactory().get("/", headers={"X-Forwarded-For": forwarded})
            self.assertEqual(proxied_address(request), address)

    def test_register_validates_username(self):
        for username in ("bad name", "<script>", "x" * 151):
            response = self.client.post(
                "/api/auth/register/",
                data=json.dumps({"username": username, "password": "strong-password-123"}),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, 400, username)
        self.assertFalse(get_user_model().objects.exists())

    def test_login_is_rate_limited(self):
        from unittest.mock import patch

        body = json.dumps({"username": "nobody", "password": "wrong-password"})
        with patch("time.time", return_value=1700000000.0):
            statuses = [
                self.client.post("/api/auth/login/", data=body, content_type="application/json").status_code
                for _ in range(11)
            ]
        self.assertEqual(statuses[:10], [401] * 10)
        self.assertEqual(statuses[10], 403)

    def test_export_master_slide_numbers_increment_after_normalization(self):
        from pptx import Presentation

        from slideforge.bridge.pptx_exporter import PPTXExporter

        # Slides with non-dict background or missing element styles trigger _normalized_slides() mutations,
        # and identical slide dicts previously resolved to index 0 via list.index().
        state = {
            "pageSetup": "standard-4-3",
            "presentationTheme": "editorial-light",
            "slides": [
                {"id": "s1", "background": "none", "elements": [{"id": "e1", "type": "text", "content": "One"}]},
                {"id": "s2", "background": "none", "elements": [{"id": "e2", "type": "text", "content": "Two"}]},
                {"id": "s2", "background": "none", "elements": [{"id": "e2", "type": "text", "content": "Two"}]},
            ],
        }
        stream = PPTXExporter(state).export()
        prs = Presentation(stream)
        self.assertEqual(len(prs.slides), 3)
        slide_texts = [
            [shape.text_frame.text.strip() for shape in slide.shapes if shape.has_text_frame]
            for slide in prs.slides
        ]
        self.assertIn("01", slide_texts[0])
        self.assertIn("02", slide_texts[1])
        self.assertIn("03", slide_texts[2])

    def test_svg_sanitizer_and_converter_block_external_and_local_urls(self):
        from unittest import mock

        from slideforge.bridge.pptx_exporter import PPTXExporter

        exporter = PPTXExporter({"slides": []})
        raw_svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="30">'
            '<image href="http://169.254.169.254/latest/meta-data/" />'
            '<image xlink:href="file:///etc/passwd" />'
            '<rect fill="url(https://evil.example/x.svg#p)" />'
            '<use href="#local-node" />'
            "</svg>"
        )
        cleaned = exporter._sanitize_svg(raw_svg)
        self.assertIn('xmlns="http://www.w3.org/2000/svg"', cleaned)
        self.assertNotIn("169.254.169.254", cleaned)
        self.assertNotIn("/etc/passwd", cleaned)
        self.assertNotIn("evil.example", cleaned)
        self.assertIn('href="#local-node"', cleaned)
        # Even an SVG that skipped the sanitizer is converted without opening any outside or local URL.
        with mock.patch("cairosvg.url.urlopen", side_effect=AssertionError("CairoSVG fetched a URL")) as urlopen:
            stream = exporter._svg_to_png_stream(raw_svg, 40, 30)
        urlopen.assert_not_called()
        self.assertIsNotNone(stream)
        self.assertTrue(stream.getvalue().startswith(b"\x89PNG"))

    def test_svg_converts_without_cairo(self):
        """macOS and Windows usually have no Cairo library: PyMuPDF converts the SVG instead of dropping it."""
        import builtins
        import io
        from unittest import mock

        from PIL import Image

        from slideforge.bridge.pptx_exporter import PPTXExporter

        real_import = builtins.__import__

        def no_cairo(name, *args, **kwargs):
            if name.startswith("cairo"):
                raise OSError("no library called cairo was found")
            return real_import(name, *args, **kwargs)

        svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><rect width="40" height="30" fill="#ff0000"/></svg>'
        with mock.patch("builtins.__import__", side_effect=no_cairo):
            stream = PPTXExporter({"slides": []})._svg_to_png_stream(svg, 80, 60)
        self.assertIsNotNone(stream)
        with Image.open(io.BytesIO(stream.getvalue())) as image:
            self.assertEqual(image.size, (80, 60))
            self.assertEqual(image.convert("RGBA").getpixel((40, 30)), (255, 0, 0, 255))

    def test_svg_slide_background_exports_as_picture(self):
        import base64

        from pptx import Presentation

        from slideforge.bridge.pptx_exporter import PPTXExporter

        svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#2050a0"/></svg>'
        content = "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()
        state = {"slides": [{"background": {"type": "image", "content": content}, "elements": []}]}
        prs = Presentation(PPTXExporter(state).export())
        pictures = [shape for shape in prs.slides[0].shapes if shape.shape_type == 13]  # MSO_SHAPE_TYPE.PICTURE
        self.assertEqual(len(pictures), 1)
        self.assertEqual(pictures[0].image.content_type, "image/png")

    def test_export_handles_scientific_notation_and_malformed_dimensions(self):
        from pptx import Presentation

        from slideforge.bridge.pptx_exporter import PPTXExporter

        state = {
            "pageSetup": "standard-4-3",
            "slides": [
                {
                    "id": "s1",
                    "elements": [
                        {
                            "id": "e1",
                            "type": "text",
                            "x": 10,
                            "y": 10,
                            "width": "1e-5",
                            "height": "100..5px",
                            "content": "Survived",
                        }
                    ],
                }
            ],
        }
        prs = Presentation(PPTXExporter(state).export())
        texts = [shape.text_frame.text.strip() for shape in prs.slides[0].shapes if shape.has_text_frame]
        self.assertIn("Survived", texts)


class SpaIndexMarksTests(TestCase):
    """The page's body classes: accounts-disabled hides sign-in; desktop-app turns on the update check (updates.js)."""

    def _body(self):
        from django.test import RequestFactory

        from slideforge.studio.views import spa_index

        response = spa_index(RequestFactory().get("/"))
        html = b"".join(response.streaming_content if response.streaming else [response.content]).decode()
        return re.search(r'<body class="([^"]*)"', html).group(1).split()

    def test_web_server_without_accounts_does_not_look_for_updates(self):
        with override_settings(SLIDEFORGE_ACCOUNTS_ENABLED=False, SLIDEFORGE_DESKTOP_APP=False):
            classes = self._body()
        self.assertIn("accounts-disabled", classes)
        self.assertNotIn("desktop-app", classes)

    def test_desktop_app_is_marked(self):
        with override_settings(SLIDEFORGE_ACCOUNTS_ENABLED=False, SLIDEFORGE_DESKTOP_APP=True):
            classes = self._body()
        self.assertIn("accounts-disabled", classes)
        self.assertIn("desktop-app", classes)

    def test_web_app_with_accounts_has_neither(self):
        with override_settings(SLIDEFORGE_ACCOUNTS_ENABLED=True, SLIDEFORGE_DESKTOP_APP=False):
            classes = self._body()
        self.assertNotIn("accounts-disabled", classes)
        self.assertNotIn("desktop-app", classes)


class GoogleFontsTests(TestCase):
    """Downloading fonts from Google Fonts for imported decks (google_fonts.py); Google's answers are made up here."""

    def setUp(self):
        import tempfile

        self.client = Client()
        self.user = get_user_model().objects.create_user(username="font-user", password="strong-password-123")
        self.media = tempfile.mkdtemp()
        self.override = override_settings(MEDIA_ROOT=self.media, MEDIA_URL="/media/")
        self.override.enable()

    def tearDown(self):
        import shutil

        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def _post(self, families):
        return self.client.post("/api/fonts/", data=json.dumps({"families": families}), content_type="application/json")

    def test_a_family_google_has_is_stored_with_a_stylesheet_pointing_at_the_files(self):
        import urllib.error
        from pathlib import Path
        from unittest import mock

        from slideforge.studio import google_fonts

        css = "@font-face { font-family: 'Roboto Slab'; src: url(https://fonts.gstatic.com/s/robotoslab/v1/a.woff2) format('woff2'); }\n"
        answers = {"fonts.gstatic.com": b"wOF2-font-bytes"}

        def fake_get(url, limit=0):
            if "fonts.googleapis.com" in url:
                if "Unknown+Font" in url:
                    raise urllib.error.HTTPError(url, 400, "Bad Request", {}, None)
                return css.encode()
            return answers["fonts.gstatic.com"]

        self.client.force_login(self.user)
        with mock.patch.object(google_fonts, "_get", side_effect=fake_get):
            reply = self._post(["Roboto Slab", "Unknown Font"]).json()
        statuses = {r["family"]: r["status"] for r in reply["results"]}
        self.assertEqual(statuses, {"Roboto Slab": "installed", "Unknown Font": "not-found"})
        self.assertEqual(reply["fonts"]["Roboto Slab"]["css"], "/media/fonts/roboto-slab/font.css")
        folder = Path(self.media) / "fonts" / "roboto-slab"
        self.assertEqual((folder / "roboto-slab-0.woff2").read_bytes(), b"wOF2-font-bytes")
        self.assertIn("url(roboto-slab-0.woff2)", (folder / "font.css").read_text())
        self.assertIn("Roboto Slab", self.client.get("/api/fonts/").json()["fonts"])
        with mock.patch.object(google_fonts, "_get") as again:
            self.assertEqual(self._post(["Roboto Slab"]).json()["results"][0]["status"], "already")
            again.assert_not_called()

    def test_names_files_and_hosts_are_checked(self):
        from unittest import mock

        from slideforge.studio import google_fonts

        self.assertEqual(self.client.get("/api/fonts/").json(), {"fonts": {}})
        self.assertEqual(self._post(["Roboto"]).status_code, 401)
        self.client.force_login(self.user)
        self.assertEqual(self._post(["../../etc"]).status_code, 400)
        self.assertEqual(self._post([]).status_code, 400)
        self.assertEqual(self._post([f"Font {n}" for n in range(13)]).status_code, 400)
        evil = "@font-face { src: url(https://example.com/x.woff2); }"
        with mock.patch.object(google_fonts, "_get", return_value=evil.encode()):
            result = self._post(["Some Font"]).json()["results"][0]
        self.assertEqual(result["status"], "failed")
        self.assertNotIn("Some Font", self.client.get("/api/fonts/").json()["fonts"])


class FontFilesTests(TestCase):
    """Fonts added from files and fonts a PowerPoint file carries (font_files.py): kept per user, served only to them."""

    FONT = settings.FRONTEND_DIR / "vendor" / "fonts" / "dejavu" / "DejaVuSans.ttf"

    def setUp(self):
        import tempfile

        self.client = Client()
        self.user = get_user_model().objects.create_user(username="font-owner", password="strong-password-123")
        self.media = tempfile.mkdtemp()
        self.override = override_settings(MEDIA_ROOT=self.media, MEDIA_URL="/media/")
        self.override.enable()
        self.client.force_login(self.user)

    def tearDown(self):
        import shutil

        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def test_damaged_fonts_are_refused_not_a_server_error(self):
        import io
        import struct
        import zipfile

        def sfnt(name_table):
            directory = struct.pack(">4sHHHH", b"\0\1\0\0", 2, 0, 0, 0)
            directory += struct.pack(">4sIII", b"glyf", 0, 44, 4) + struct.pack(">4sIII", b"name", 0, 48, len(name_table))
            return directory + b"1234" + name_table

        cut_name_table = sfnt(struct.pack(">HHH", 0, 50, 6))
        damaged = {
            "a.ttf": cut_name_table,
            "a.ttc": b"ttcf\0\1\0\0" + struct.pack(">I", 5) + b"\0" * 4,
            "a.woff": b"wOFF\0\1\0\0" + struct.pack(">IH", 0, 5) + b"\0" * 40,
        }
        for name, data in damaged.items():
            self.assertEqual(self._upload(data, name).status_code, 422, name)
        # One bad font in a .zip does not stop the good ones.
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("a.ttf", cut_name_table)
            archive.write(self.FONT, "good.ttf")
        self.assertEqual(self._upload(buffer.getvalue(), "fonts.zip").status_code, 200)

    def test_a_woff_is_not_unpacked_past_the_size_it_states(self):
        import struct
        import tracemalloc
        import zlib

        from slideforge.studio import font_files

        bomb = zlib.compress(b"\0" * 60_000_000, 9)
        header = b"wOFF\0\1\0\0" + struct.pack(">IH", 0, 1) + b"\0" * 30
        woff = header + struct.pack(">4sIIII", b"glyf", 64, len(bomb), len(bomb) + 1, 0) + bomb
        tracemalloc.start()
        try:
            with self.assertRaises(font_files.FontFileError):
                font_files.read_faces(woff)
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        self.assertLess(peak, 5_000_000)

    def _upload(self, data, name="font.ttf", **fields):
        return self.client.post("/api/fonts/files/", data={"file": SimpleUploadedFile(name, data), **fields})

    @staticmethod
    def _woff(sfnt):
        import struct
        import zlib

        count = struct.unpack_from(">H", sfnt, 4)[0]
        entries = [struct.unpack_from(">4sIII", sfnt, 12 + 16 * i) for i in range(count)]
        header_size = 44 + 20 * count
        directory, body, offset = [], b"", header_size
        for tag, checksum, table_offset, length in entries:
            packed = zlib.compress(sfnt[table_offset : table_offset + length])
            stored = packed if len(packed) < length else sfnt[table_offset : table_offset + length]
            directory.append(struct.pack(">4sIIII", tag, offset, len(stored), length, checksum))
            body += stored + b"\0" * (-len(stored) % 4)
            offset += len(stored) + (-len(stored) % 4)
        header = struct.pack(">4s4sIHHI", b"wOFF", sfnt[:4], header_size + len(body), count, 0, len(sfnt)) + b"\0" * 24
        return header + b"".join(directory) + body

    @staticmethod
    def _eot(sfnt, xor=False):
        import struct

        payload = bytes(b ^ 0x50 for b in sfnt) if xor else sfnt
        names = b"".join(struct.pack("<HH", 0, 0) for _ in range(4))  # padding + empty family/style/version/full names
        header = struct.pack("<IIII", 0, len(payload), 0x00020001, 0x10000000 if xor else 0) + bytes(10) + bytes([1, 0])
        header += struct.pack("<IHH", 400, 0, 0x504C) + bytes(16 + 8 + 4 + 16) + names + struct.pack("<HH", 0, 0)
        total = len(header) + len(payload)
        return struct.pack("<I", total) + header[4:] + payload

    def test_a_truetype_file_is_kept_for_its_owner_under_its_names_and_served_only_to_them(self):
        data = self.FONT.read_bytes()
        reply = self._upload(data)
        self.assertEqual(reply.status_code, 200, reply.content)
        faces = reply.json()["faces"]
        self.assertEqual(faces[0]["family"], "DejaVu Sans")
        fonts = self.client.get("/api/fonts/").json()["fonts"]
        self.assertEqual(fonts["DejaVu Sans"]["source"], "file")
        css_url = fonts["DejaVu Sans"]["css"]
        self.assertTrue(css_url.startswith("/api/fonts/own/fonts.css?v="))
        css = b"".join(self.client.get(css_url.split("?")[0]).streaming_content).decode()
        self.assertIn('font-family: "DejaVu Sans"', css)
        file_name = re.search(r'url\("files/([0-9a-f]{24}\.ttf)"\)', css).group(1)
        served = self.client.get(f"/api/fonts/own/files/{file_name}")
        self.assertEqual(served.status_code, 200)
        self.assertEqual(b"".join(served.streaming_content), data)
        self.assertEqual(served["Content-Type"], "font/ttf")
        # Another user sees neither the font nor the file; signed out, nothing.
        other = Client()
        other.force_login(get_user_model().objects.create_user(username="someone-else", password="strong-password-123"))
        self.assertNotIn("DejaVu Sans", other.get("/api/fonts/").json()["fonts"])
        self.assertEqual(other.get(f"/api/fonts/own/files/{file_name}").status_code, 404)
        self.assertEqual(Client().get(f"/api/fonts/own/files/{file_name}").status_code, 401)
        for bad in ("../index.json", "files/../index.json", "index.json", "files/x.ttf"):
            self.assertEqual(self.client.get(f"/api/fonts/own/{bad}").status_code, 404, bad)

    def test_woff_collections_and_embedded_fonts_from_powerpoint_are_read(self):
        import struct

        from slideforge.studio import font_files

        sfnt = self.FONT.read_bytes()
        self.assertEqual(font_files.read_faces(self._woff(sfnt))[0]["data"][:4], sfnt[:4])
        self.assertEqual(font_files.read_faces(self._woff(sfnt))[0]["family"], "DejaVu Sans")
        # A collection of two copies: both come out as fonts of their own.
        collection = struct.pack(">4sHHI", b"ttcf", 1, 0, 2) + struct.pack(">II", 20, 20) + b""
        tables = font_files._sfnt_tables(sfnt)
        shifted = bytearray(sfnt[:12 + 16 * len(tables)])
        for index in range(len(tables)):
            tag, checksum, offset, length = struct.unpack_from(">4sIII", sfnt, 12 + 16 * index)
            struct.pack_into(">4sIII", shifted, 12 + 16 * index, tag, checksum, offset + 20, length)
        collection += bytes(shifted) + sfnt[12 + 16 * len(tables):]
        faces = font_files.read_faces(collection)
        self.assertEqual([face["family"] for face in faces], ["DejaVu Sans", "DejaVu Sans"])
        self.assertEqual(font_files._sfnt_tables(faces[0]["data"]).keys(), tables.keys())
        # PowerPoint's .fntdata (EOT), scrambled: stored under the name the deck gives it, in its slot.
        reply = self._upload(self._eot(sfnt, xor=True), name="font1.fntdata", family="Deck Sans", style="bold")
        self.assertEqual(reply.status_code, 200, reply.content)
        fonts = reply.json()["fonts"]
        self.assertIn("Deck Sans", fonts)
        css = (Path(self.media) / "fonts" / "users" / str(self.user.pk) / "fonts.css").read_text()
        self.assertIn('font-family: "Deck Sans"; font-style: normal; font-weight: 700', css)

    def test_files_that_are_not_fonts_are_refused(self):
        for data, name in ((b"%PDF-1.4 not a font", "a.ttf"), (b"wOF2" + bytes(60), "a.woff2"), (bytes(8), "a.otf")):
            reply = self._upload(data, name=name)
            self.assertEqual(reply.status_code, 422, name)
            self.assertIn("error", reply.json())
        self.assertEqual(Client().post("/api/fonts/files/", data={"file": SimpleUploadedFile("a.ttf", b"x")}).status_code, 401)

    def test_damaged_compressed_embedded_fonts_are_refused_cleanly(self):
        """MicroType Express (font_mtx.py), PowerPoint's compressed form: damaged data is an error, never a hang."""
        import random
        import struct

        from slideforge.studio import font_files
        from slideforge.studio.font_mtx import MtxError, decompress_mtx

        for payload in (b"", b"\x03", bytes(10), b"\x03" + bytes(3) + b"\x00\x00\x0a\x00\x00\x0a", b"\x02" + bytes(20)):
            with self.assertRaises(MtxError):
                decompress_mtx(payload)
        noise = random.Random(7)
        for size in (64, 4096):
            data = b"\x03\x00\x10\x00" + struct.pack(">I", 10 + size // 3)[1:] + struct.pack(">I", 10 + 2 * size // 3)[1:] + bytes(noise.randrange(256) for _ in range(size))
            with self.assertRaises(MtxError):
                decompress_mtx(data)
        # In an EOT (flag 0x4) the same damage is a font-file error the user is shown.
        payload = b"\x03" + bytes(30)
        header = struct.pack("<IIII", 0, len(payload), 0x00020002, 0x4) + bytes(10) + bytes([1, 0]) + struct.pack("<IHH", 400, 0, 0x504C) + bytes(80)
        eot = struct.pack("<I", len(header) + len(payload)) + header[4:] + payload
        with self.assertRaises(font_files.FontFileError):
            font_files.read_faces(eot)

    def test_a_zip_of_fonts_adds_every_font_in_it_and_skips_other_files(self):
        import io
        import zipfile

        from slideforge.studio import font_files

        sfnt = self.FONT.read_bytes()
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("Some Font/readme.html", "<p>About this font</p>")
            archive.writestr("Some Font/DejaVuSans.ttf", sfnt)
            archive.writestr("__MACOSX/Some Font/._DejaVuSans.ttf", b"resource fork")
            archive.writestr("Some Font/broken.otf", b"not really a font")
        reply = self._upload(buffer.getvalue(), name="some-font.zip")
        self.assertEqual(reply.status_code, 200, reply.content)
        self.assertEqual([face["family"] for face in reply.json()["faces"]], ["DejaVu Sans"])
        self.assertIn("DejaVu Sans", reply.json()["fonts"])
        # A zip with no fonts, and one whose font would unpack beyond the limit, are refused before unpacking.
        empty = io.BytesIO()
        with zipfile.ZipFile(empty, "w") as archive:
            archive.writestr("readme.txt", "no fonts here")
        self.assertEqual(self._upload(empty.getvalue(), name="empty.zip").status_code, 422)
        bomb = io.BytesIO()
        with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("huge.ttf", bytes(font_files.MAX_FILE_BYTES + 1))
        reply = self._upload(bomb.getvalue(), name="bomb.zip")
        self.assertEqual(reply.status_code, 422)
        self.assertIn("too large", reply.json()["error"])
