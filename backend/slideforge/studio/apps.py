from django.apps import AppConfig


class StudioConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "slideforge.studio"
    label = "studio"  # keeps existing table names and migration history

    def ready(self):
        from django.db.models.signals import post_delete

        from . import sharing
        from .models import ShareLink

        # However the link goes: sharing stopped, or its presentation or owner deleted (a cascade, which deleted the row
        # only and left the shared copy on the disk).
        post_delete.connect(
            lambda instance, **_kwargs: sharing.delete_bundle(instance.token),
            sender=ShareLink, weak=False, dispatch_uid="delete-share-bundle",
        )
