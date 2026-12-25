from django.db import migrations


def remove_notes(_apps, _schema_editor):
    from slideforge.studio import sharing

    sharing.remove_published_notes()


class Migration(migrations.Migration):
    """Once, on upgrade: links published up to 0.8.5 held the speaker notes, which anyone with the link could read."""

    dependencies = [
        ("studio", "0006_asset_audio_type"),
    ]

    operations = [
        migrations.RunPython(remove_notes, migrations.RunPython.noop),
    ]
