import asyncio
import json
import logging
import re
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from app.compatibility import careers, dashboard
from app.config import get_settings
from app.core import DB, Problem, origin_guard
from app.database import session_factory
from app.modules.identity import access, admin, ats_users
from app.modules.identity import candidate_auth
from app.modules import application_forms
from app.modules import candidate_deletion
from app.modules.inquiries import inbox, intake
from app.modules.cms import api as cms
from app.modules.cms import preview as cms_preview
from app.modules.cms import publication as cms_publication
from app.modules.cms import revision_deletion as cms_revision_deletion
from app.modules.recruitment import manage

log = logging.getLogger(__name__)


def error_response(path, request_id, status, code, headers=None, details=None):
    if path.startswith(("/api/careers/", "/api/contact/")):
        data = {"success": False, "code": code.lower()}
    else:
        error = {"code": code.upper(), "requestId": request_id}
        if details:
            error.update(details)
        data = {"schemaVersion": 1, "error": error}
    return JSONResponse(data, status, headers=headers)


class Boundary:
    def __init__(self, app):
        self.app = app
        config = get_settings()
        self.upload_slots = asyncio.Semaphore(config.careers_upload_slots)
        self.verify_slots = asyncio.Semaphore(config.careers_verify_slots)
        self.contact_slots = asyncio.Semaphore(4)
        self.permit_slots = asyncio.Semaphore(2)
        self.cms_media_slots = asyncio.Semaphore(get_settings().cms_media_upload_slots)
        self.candidate_document_slots = asyncio.Semaphore(2)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        request_id = str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        path, method = scope["path"], scope["method"]
        request = Request(scope, receive)
        is_careers = path.startswith("/api/careers/")
        is_contact = path.startswith("/api/contact/")
        is_upload = path == "/api/careers/apply" and method == "POST"
        is_cms_media_upload = path == "/api/admin/cms/media" and method == "POST"
        is_candidate_document_upload = path == "/api/candidate/application-drafts/current/documents" and method == "POST"
        is_verify = path == "/api/careers/verify" and method == "POST"
        response_started = False

        async def with_headers(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                headers = list(message.get("headers", []))
                headers += [(b"x-request-id", request_id.encode()), (b"x-content-type-options", b"nosniff"),
                            (b"referrer-policy", b"no-referrer"), (b"x-frame-options", b"DENY")]
                if path.startswith("/api") and not any(name.lower() == b"cache-control" for name, _ in headers):
                    headers += [(b"cache-control", b"no-store" if is_careers or is_contact else b"private, no-store")]
                if not get_settings().local:
                    headers += [(b"strict-transport-security", b"max-age=31536000")]
                message["headers"] = headers
            await send(message)

        try:
            if is_cms_media_upload:
                config = get_settings()
                origin_guard(request, config.dashboard_public_origin)
                content_type = request.headers.get("content-type", "").lower()
                if not content_type.startswith("multipart/form-data;") or "boundary=" not in content_type:
                    raise Problem(415, "UNSUPPORTED_MEDIA_TYPE")
                # Each of the optional desktop/mobile originals has its own file-size cap;
                # include bounded multipart framing while keeping total request storage capped.
                limit = min(config.cms_upload_max_bytes * 2 + 2 * 1024 * 1024,
                            config.cms_media_temp_max_bytes)
                self.check_body(request, limit, False)
                if self.cms_media_slots.locked():
                    raise Problem(503, "CMS_MEDIA_BUSY", {"Retry-After": "5"})
                async with self.cms_media_slots:
                    data = await self.read_body(request, limit, False, config.cms_media_processing_seconds + 15)
                    sent = False

                    async def replay():
                        nonlocal sent
                        if not sent:
                            sent = True
                            return {"type": "http.request", "body": data, "more_body": False}
                        return await request.receive()

                    await self.app(scope, replay, with_headers)
            elif is_upload:
                if "/api/admin/cms/previews/" in request.headers.get("referer", ""):
                    raise Problem(403, "PREVIEW_SUBMISSIONS_DISABLED")
                config, ip = careers.intake_origin(request)
                token = request.headers.get("x-careers-permit", "")
                if not re.fullmatch(careers.HEX_DIGEST, token):
                    raise Problem(403, "verification")
                self.check_body(request, careers.MAX_BODY, True)
                if self.permit_slots.locked():
                    raise Problem(503, "unavailable", careers.RETRY_BUSY)
                async with self.permit_slots:
                    def claim():
                        with session_factory()() as db:
                            return careers.claim_upload(db, token, ip, config)

                    permit = await run_in_threadpool(claim)
                if self.upload_slots.locked():
                    raise Problem(503, "unavailable", careers.RETRY_BUSY)
                async with self.upload_slots:
                    data = await self.read_body(request, careers.MAX_BODY, True, config.careers_upload_seconds)
                    request.state.careers_upload = (data, permit)
                    await self.app(scope, receive, with_headers)
            elif is_candidate_document_upload:
                content_type = request.headers.get("content-type", "").lower()
                if not content_type.startswith("multipart/form-data;") or "boundary=" not in content_type:
                    raise Problem(415, "UNSUPPORTED_MEDIA_TYPE")
                self.check_body(request, 12 * 1024 * 1024, False)
                if self.candidate_document_slots.locked():
                    raise Problem(503, "UPLOAD_BUSY", {"Retry-After": "5"})
                async with self.candidate_document_slots:
                    data = await self.read_body(request, 12 * 1024 * 1024, False, 35)
                    sent = False

                    async def replay_candidate_upload():
                        nonlocal sent
                        if not sent:
                            sent = True
                            return {"type": "http.request", "body": data, "more_body": False}
                        return await request.receive()

                    await self.app(scope, replay_candidate_upload, with_headers)
            elif is_verify:
                careers.intake_origin(request)
                if self.verify_slots.locked():
                    raise Problem(503, "verification_unavailable", careers.RETRY_BUSY)
                async with self.verify_slots:
                    await self.json_request(request, scope, with_headers, careers.VERIFY_BODY, True, seconds=4)
            elif is_contact and path == "/api/contact/submit" and method == "POST":
                if "/api/admin/cms/previews/" in request.headers.get("referer", ""):
                    raise Problem(403, "PREVIEW_SUBMISSIONS_DISABLED")
                intake.contact_origin(request)
                if self.contact_slots.locked():
                    raise Problem(503, "unavailable", {"Retry-After": "10"})
                async with self.contact_slots:
                    await self.json_request(request, scope, with_headers, intake.MAX_BODY, True, seconds=5)
            elif method in {"POST", "PUT", "PATCH", "DELETE"} and path.startswith("/api/"):
                await self.json_request(request, scope, with_headers, 2048 if path == "/api/dashboard/session" else 65536, False)
            else:
                await self.app(scope, receive, with_headers)
        except Problem as error:
            if is_upload:
                log.warning("careers_apply_rejected request_id=%s stage=request_boundary reason=%s status=%d",
                            request_id, error.code, error.status)
            if response_started:
                raise
            await error_response(path, request_id, error.status, error.code, error.headers, error.details)(scope, receive, with_headers)
        except Exception as error:
            if response_started:
                raise
            log.error("Request failed request_id=%s category=%s", request_id, type(error).__name__)
            if (is_careers or is_contact) and isinstance(error, SQLAlchemyError):
                await error_response(path, request_id, 503, "unavailable", careers.RETRY_BUSY)(scope, receive, with_headers)
                return
            await error_response(path, request_id, 500, "unavailable" if is_careers or is_contact else "INTERNAL_ERROR")(
                scope, receive, with_headers)

    @staticmethod
    def check_body(request, limit, careers_request):
        try:
            declared = int(request.headers.get("content-length", "0"))
        except ValueError as error:
            raise Problem(400, "INVALID_REQUEST") from error
        if declared < 0:
            raise Problem(400, "INVALID_REQUEST")
        if declared > limit:
            raise Problem(413, "too_large" if careers_request else "REQUEST_TOO_LARGE")
        content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if careers_request and content_type != "application/json":
            raise Problem(415, "content_type")
        return content_type

    @staticmethod
    async def read_body(request, limit, careers_request, seconds):
        data = bytearray()
        try:
            async with asyncio.timeout(seconds):
                async for chunk in request.stream():
                    if len(data) + len(chunk) > limit:
                        raise Problem(413, "too_large" if careers_request else "REQUEST_TOO_LARGE")
                    data.extend(chunk)
        except (TimeoutError, ClientDisconnect) as error:
            raise Problem(408, "INVALID_REQUEST") from error
        return bytes(data)

    async def json_request(self, request, scope, send, limit, careers_request, seconds=25):
        content_type = self.check_body(request, limit, careers_request)
        data = await self.read_body(request, limit, careers_request, seconds)
        if data:
            if content_type != "application/json":
                raise Problem(415, "content_type")
            try:
                json.loads(data.decode("utf-8", errors="strict"))
            except (ValueError, RecursionError) as error:
                raise Problem(400, "INVALID_REQUEST") from error
        sent = False

        async def replay():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": data, "more_body": False}
            return await request.receive()

        await self.app(scope, replay, send)


def create_app():
    config = get_settings()
    api = FastAPI(title=config.app_name, version=config.app_version)
    api.add_middleware(Boundary)

    @api.exception_handler(Problem)
    async def problem(request: Request, error: Problem):
        return error_response(request.url.path, request.state.request_id, error.status, error.code, error.headers, error.details)

    @api.exception_handler(RequestValidationError)
    async def invalid(request: Request, error: RequestValidationError):
        path = request.url.path
        if path == "/api/careers/apply":
            fields = sorted({".".join(str(part) for part in item["loc"][1:]) for item in error.errors()})
            error_types = sorted({item["type"] for item in error.errors()})
            log.warning("careers_apply_rejected request_id=%s stage=request_schema reason=validation_error fields=%s types=%s",
                        request.state.request_id, fields, error_types)
            status, code = 422, "invalid_application"
        elif path == "/api/contact/submit":
            allowed = set(intake.ContactSubmission.model_fields) - {"turnstile_token", "idempotency_key", "notice_version", "language"}
            failures = sorted({error["loc"][1] for error in error.errors()
                               if len(error["loc"]) == 2 and error["loc"][0] == "body" and error["loc"][1] in allowed})
            return JSONResponse({"success": False, "code": "invalid_submission", "fields": failures}, 422)
        elif path.startswith("/api/dashboard/"):
            status, code = 400, "INVALID_REQUEST"
        elif path.startswith("/api/candidate/"):
            fields = sorted({".".join(str(part) for part in item["loc"][1:]) for item in error.errors()})
            error_types = sorted({item["type"] for item in error.errors()})
            log.warning("candidate_auth_rejected request_id=%s stage=request_schema fields=%s types=%s",
                        request.state.request_id, fields, error_types)
            status, code = 422, "INVALID_REQUEST"
        else:
            status, code = 422, "INVALID_REQUEST"
        return error_response(path, request.state.request_id, status, code)

    @api.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, error: StarletteHTTPException):
        codes = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}
        return error_response(request.url.path, request.state.request_id, error.status_code,
                              codes.get(error.status_code, "REQUEST_FAILED"), error.headers)

    @api.get("/", tags=["Health"])
    def root():
        return {"service": config.app_name, "version": config.app_version, "status": "running"}

    @api.get("/health", tags=["Health"])
    def health():
        return {"status": "ok"}

    @api.get("/health/database", tags=["Health"])
    def database_health(db: DB):
        try:
            db.execute(text("SELECT 1"))
        except SQLAlchemyError:
            return JSONResponse({"status": "unavailable", "database": "disconnected"}, status_code=503)
        return {"status": "ok", "database": "connected"}

    from app.modules import candidate_applications, candidate_recruitment
    from app.modules.identity import candidate_accounts_admin

    for router in (careers.router, dashboard.router, access.router, candidate_auth.router, application_forms.router,
                   candidate_applications.router, candidate_recruitment.router, candidate_deletion.router,
                   admin.router, ats_users.router, candidate_accounts_admin.router, manage.router,
                   intake.router, inbox.router, cms.router, cms_preview.router, cms_publication.router,
                   cms_revision_deletion.router):
        api.include_router(router)
    return api


app = create_app()
