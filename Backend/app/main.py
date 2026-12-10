import asyncio
import json
import logging
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.compatibility import careers, dashboard
from app.config import get_settings
from app.core import DB, Problem
from app.database import session_factory
from app.modules.identity import access, admin, ats_users
from app.modules.recruitment import manage

log = logging.getLogger(__name__)


def error_response(path, request_id, status, code, headers=None):
    if path.startswith("/api/careers/"):
        data = {"success": False, "code": code.lower()}
    else:
        data = {"schemaVersion": 1, "error": {"code": code.upper(), "requestId": request_id}}
    return JSONResponse(data, status, headers=headers)


class Boundary:
    def __init__(self, app):
        self.app = app
        self.upload_slots = asyncio.Semaphore(4)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        request_id = str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        path, method = scope["path"], scope["method"]
        request = Request(scope, receive)
        is_careers = path.startswith("/api/careers/")
        is_upload = path == "/api/careers/apply" and method == "POST"
        response_started = False

        async def with_headers(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                headers = list(message.get("headers", []))
                headers += [(b"x-request-id", request_id.encode()), (b"x-content-type-options", b"nosniff"),
                            (b"referrer-policy", b"no-referrer"), (b"x-frame-options", b"DENY")]
                if path.startswith("/api"):
                    headers += [(b"cache-control", b"no-store" if is_careers else b"private, no-store")]
                if not get_settings().local:
                    headers += [(b"strict-transport-security", b"max-age=31536000")]
                message["headers"] = headers
            await send(message)

        try:
            if is_upload:
                config = careers.ready(request)
                ip = access.requester(request)
                if request.headers.get("origin") != config.careers_allowed_origin:
                    raise Problem(403, "origin")
                if not ip:
                    raise Problem(403, "client_address")

                def throttle():
                    with session_factory()() as db:
                        permits = access.limit(db, f"careers:{ip}", 60, config.careers_limit)
                        db.commit()
                    if not permits:
                        raise Problem(429, "rate_limit", {"Retry-After": "60"})

                await run_in_threadpool(throttle)
                if self.upload_slots.locked():
                    raise Problem(503, "unavailable")
                async with self.upload_slots:
                    await self.json_request(request, scope, with_headers, careers.MAX_BODY, True)
            elif method in {"POST", "PUT", "PATCH", "DELETE"} and path.startswith("/api/"):
                await self.json_request(request, scope, with_headers, 2048 if path == "/api/dashboard/session" else 65536, False)
            else:
                await self.app(scope, receive, with_headers)
        except Problem as error:
            if response_started:
                raise
            await error_response(path, request_id, error.status, error.code, error.headers)(scope, receive, with_headers)
        except Exception as error:
            if response_started:
                raise
            log.error("Request failed request_id=%s category=%s", request_id, type(error).__name__)
            await error_response(path, request_id, 500, "unavailable" if is_careers else "INTERNAL_ERROR")(
                scope, receive, with_headers)

    async def json_request(self, request, scope, send, limit, careers_request):
        try:
            declared = int(request.headers.get("content-length", "0"))
        except ValueError as error:
            raise Problem(400, "INVALID_REQUEST") from error
        if declared > limit:
            raise Problem(413, "too_large" if careers_request else "REQUEST_TOO_LARGE")
        content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if careers_request and content_type != "application/json":
            raise Problem(415, "content_type")
        data = bytearray()
        try:
            async with asyncio.timeout(25):
                async for chunk in request.stream():
                    if len(data) + len(chunk) > limit:
                        raise Problem(413, "too_large" if careers_request else "REQUEST_TOO_LARGE")
                    data.extend(chunk)
        except TimeoutError as error:
            raise Problem(408, "INVALID_REQUEST") from error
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
                return {"type": "http.request", "body": bytes(data), "more_body": False}
            return await request.receive()

        await self.app(scope, replay, send)


def create_app():
    config = get_settings()
    api = FastAPI(title=config.app_name, version=config.app_version)
    api.add_middleware(Boundary)

    @api.exception_handler(Problem)
    async def problem(request: Request, error: Problem):
        return error_response(request.url.path, request.state.request_id, error.status, error.code, error.headers)

    @api.exception_handler(RequestValidationError)
    async def invalid(request: Request, error: RequestValidationError):
        path = request.url.path
        if path == "/api/careers/apply":
            status, code = 422, "invalid_application"
        elif path.startswith("/api/dashboard/"):
            status, code = 400, "INVALID_REQUEST"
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

    for router in (careers.router, dashboard.router, access.router, admin.router, ats_users.router, manage.router):
        api.include_router(router)
    return api


app = create_app()
