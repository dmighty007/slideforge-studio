import json

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.http import HttpResponseBadRequest, JsonResponse
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_http_methods
from django_ratelimit.decorators import ratelimit


User = get_user_model()


def _request_json(request):
    try:
        payload = json.loads(request.body.decode("utf-8") or "{}")
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(str(exc)) from exc
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object")
    return payload


def _session_payload(request):
    accounts_enabled = getattr(settings, "SLIDEFORGE_ACCOUNTS_ENABLED", True)
    if not request.user.is_authenticated:
        return {
            "authenticated": False,
            "user": None,
            "accountsEnabled": accounts_enabled,
        }
    return {
        "authenticated": True,
        "user": {
            "id": request.user.id,
            "username": request.user.get_username(),
        },
        "accountsEnabled": accounts_enabled,
    }


@require_GET
@ensure_csrf_cookie
def auth_session(request):
    return JsonResponse(_session_payload(request))


@require_http_methods(["POST"])
@ratelimit(key="ip", rate="10/h", method="POST")
def auth_register(request):
    try:
        payload = _request_json(request)
    except ValueError as exc:
        return HttpResponseBadRequest(str(exc))

    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "")

    if len(username) < 3:
        return JsonResponse({"error": "Username must be at least 3 characters"}, status=400)
    # create_user() does not run model validation: check characters and length like the admin would.
    try:
        User._meta.get_field(User.USERNAME_FIELD).run_validators(username)
    except ValidationError as exc:
        return JsonResponse({"error": " ".join(exc.messages)}, status=400)
    if len(password) < 8:
        return JsonResponse({"error": "Password must be at least 8 characters"}, status=400)
    # Nor does it apply AUTH_PASSWORD_VALIDATORS: "password" and "12345678" were accepted.
    try:
        validate_password(password, User(username=username))
    except ValidationError as exc:
        return JsonResponse({"error": " ".join(exc.messages)}, status=400)
    if User.objects.filter(username=username).exists():
        return JsonResponse({"error": "Username already exists"}, status=409)

    try:
        with transaction.atomic():
            user = User.objects.create_user(username=username, password=password)
    except IntegrityError:  # registered by someone else since the check above
        return JsonResponse({"error": "Username already exists"}, status=409)
    login(request, user)
    return JsonResponse(_session_payload(request), status=201)


@require_http_methods(["POST"])
@ratelimit(key="ip", rate="10/m", method="POST")
def auth_login(request):
    try:
        payload = _request_json(request)
    except ValueError as exc:
        return HttpResponseBadRequest(str(exc))

    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "")
    user = authenticate(request, username=username, password=password)
    if user is None:
        return JsonResponse({"error": "Invalid username or password"}, status=401)

    login(request, user)
    return JsonResponse(_session_payload(request))


@require_http_methods(["POST"])
def auth_logout(request):
    logout(request)
    return JsonResponse({"authenticated": False, "user": None})
