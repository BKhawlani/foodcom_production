import asyncio
import importlib.util
import json
import sys
import types
from datetime import timedelta
from threading import Event

import httpx
import pymupdf
import pytest
from sqlalchemy import func, select, update

from app.compatibility import careers
from app.core import Problem
from app.database import now, session_factory
from app.database_schema import ai_attempts, ai_jobs, ai_provider_days, careers_permits, resume_extractions, resumes
from app.main import Boundary
from app.modules.files.storage import MAX_PDF, pdf_process
if sys.platform == "win32" and importlib.util.find_spec("resource") is None:
    sys.modules.setdefault("resource", types.ModuleType("resource"))
from app.modules.files import pdf_process as pdf_worker_process
from app.modules.recruitment import manage
from app.modules.resume_ai import control
from app.modules.resume_ai.providers import analyze
from app.workers import resume_worker
from tests.conftest import ORIGIN
from tests.test_ai_worker import configuration, gemini
from tests.test_intake_dashboard import authorize, submit, upload

APPLY = "/api/careers/apply"
VERIFY = "/api/careers/verify"
HEADERS = {"Origin": ORIGIN, "Content-Type": "application/json"}


def test_unauthorized_upload_does_not_read_the_body(client, monkeypatch):
    def no_body():
        raise AssertionError("Unauthorized request consumed the upload")
        yield b""

    def no_parser(*_):
        pytest.fail("Unauthorized request started PDF processing")

    monkeypatch.setattr(careers, "pdf_process", no_parser)
    for headers in (HEADERS, HEADERS | {"X-Careers-Permit": "a" * 64}):
        assert client.post(APPLY, content=no_body(), headers=headers).status_code == 403


def test_permit_expiry_binding_replay_and_receipt_retry(client, pdf, parallel):
    payload = upload(pdf)
    body, headers = authorize(client, payload)
    with session_factory()() as db:
        db.execute(update(careers_permits).values(expires_at=now() - timedelta(seconds=1)))
        db.commit()
    assert client.post(APPLY, content=body, headers=headers).status_code == 403
    body, headers = authorize(client, payload)
    assert client.post(APPLY, content=body + b" ", headers=headers).status_code == 403
    assert client.post(APPLY, content=body, headers=headers).status_code == 403

    body, headers = authorize(client, payload)
    results = list(parallel.map(lambda _: client.post(APPLY, content=body, headers=headers), range(2)))
    assert sorted(result.status_code for result in results) == [200, 403]
    receipt = next(result.json() for result in results if result.status_code == 200)
    assert submit(client, payload).json() == receipt


def test_verification_rate_limit_rejects_before_siteverify(client, db_settings, monkeypatch):
    monkeypatch.setattr(careers, "get_settings", lambda: db_settings.model_copy(update={"careers_verify_limit": 1}))
    calls = []
    monkeypatch.setattr(careers, "siteverify", lambda *_: calls.append(True))
    check = {"submission_id": "3c187832-8ca5-47b4-936d-06c99066e744", "body_sha256": "a" * 64, "turnstile_token": "fixture"}
    assert client.post(VERIFY, json=check, headers=HEADERS).status_code == 200
    second = client.post(VERIFY, json=check, headers=HEADERS)
    assert second.status_code == 429 and second.headers["Retry-After"] == "60"
    assert calls == [True]
    assert client.post(VERIFY, content=b" " * 4097, headers=HEADERS).status_code == 413


def test_verification_failure_does_not_issue_permit(client, monkeypatch):
    def reject(*_):
        raise Problem(403, "verification")

    monkeypatch.setattr(careers, "siteverify", reject)
    reply = client.post(VERIFY, json={"submission_id": "3c187832-8ca5-47b4-936d-06c99066e744",
                        "body_sha256": "a" * 64, "turnstile_token": "fixture"}, headers=HEADERS)
    assert reply.status_code == 403
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(careers_permits)) == 0


def test_admin_available_when_verified_upload_slots_are_busy(client, admin, pdf, parallel, monkeypatch):
    ready, release = Event(), Event()
    entrants = []
    parser = careers.pdf_process

    def bounded_parse(data):
        entrants.append(True)
        if len(entrants) == 2:
            ready.set()
        assert release.wait(10)
        return parser(data)

    payloads = [upload(pdf) for _ in range(3)]
    permits = [authorize(client, payload) for payload in payloads]
    monkeypatch.setattr(careers, "pdf_process", bounded_parse)
    running = [parallel.submit(client.post, APPLY, content=body, headers=headers) for body, headers in permits[:2]]
    try:
        assert ready.wait(10)
        body, headers = permits[2]
        busy = client.post(APPLY, content=body, headers=headers)
        assert busy.status_code == 503 and busy.headers["Retry-After"] == "10"
        assert client.get("/api/admin/users").status_code == 200
        assert len(entrants) == 2
    finally:
        release.set()
    assert all(result.result(15).status_code == 200 for result in running)


def test_reception_deadline_and_size_limit():
    class SlowRequest:
        async def stream(self):
            yield b"chunk"
            await asyncio.Event().wait()

    with pytest.raises(Problem) as slow:
        asyncio.run(Boundary.read_body(SlowRequest(), 1024, True, 0.02))
    assert slow.value.status == 408
    with pytest.raises(Problem) as oversized:
        asyncio.run(Boundary.read_body(SlowRequest(), 4, True, 1))
    assert oversized.value.status == 413


def test_low_storage_refuses_new_files_even_with_valid_permit(client, pdf, monkeypatch):
    monkeypatch.setattr(careers, "free_storage_bytes", lambda: 0)
    assert submit(client, upload(pdf)).status_code == 503
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(resumes)) == 0


@pytest.mark.parametrize("variant", ["header", "encryption", "nested", "embedded", "pages", "dimensions", "size", "decoded-stream"])
def test_pdf_sandbox_rejects_unsafe_or_excessive_documents(pdf, variant):
    if variant == "header":
        data = pdf.replace(b"%PDF-1.7", b"%PDF-8.9", 1)
        if data == pdf:
            data = b"%PDF-8.9" + pdf[8:]
    elif variant == "size":
        data = b"x" * (MAX_PDF + 1)
    else:
        with pymupdf.open(stream=pdf) as doc:
            if variant == "encryption":
                data = doc.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="fixture", user_pw="")
            else:
                if variant == "nested":
                    # Use a harmless value under a disallowed name and keep the dictionary through serialization.
                    doc.xref_set_key(doc.pdf_catalog(), "Fixture", "<< /Dictionary [<< /JS (fixture) >>] >>")
                elif variant == "embedded":
                    doc.embfile_add("fixture.txt", b"synthetic")
                elif variant == "pages":
                    for _ in range(5):
                        doc.new_page()
                elif variant == "dimensions":
                    doc.new_page(width=14401, height=792)
                elif variant == "decoded-stream":
                    doc.update_stream(doc[0].get_contents()[0], b" " * (33 * 1024**2), compress=True)
                data = doc.tobytes()
    with pytest.raises(Problem) as rejected:
        pdf_process(data)
    assert rejected.value.status == 422


def test_pdf_accepts_safe_literals_and_preserves_bytes(client, admin, pdf):
    with pymupdf.open(stream=pdf) as doc:
        doc.xref_set_key(doc.pdf_catalog(), "Fixture", "(/JS is literal text)")
        original = doc.tobytes()
    assert submit(client, upload(original)).status_code == 200
    with session_factory()() as db:
        resume_id = db.scalar(select(resumes.c.id))
    path = f"/api/dashboard/resumes/{resume_id}/content"
    preview = client.get(path, headers={"Range": "bytes=0-4"})
    assert preview.status_code == 206 and preview.content == b"%PDF-"
    assert preview.headers["Content-Disposition"].startswith("inline")
    download = client.get(path + "?disposition=attachment")
    assert download.content == original and download.headers["Content-Disposition"].startswith("attachment")


def c2pa_pdf(pdf, payload=None, extra_attachment=False, dangerous=False):
    if payload is None:
        manifest_content = (12).to_bytes(4, "big") + b"cbor" + b"\xa0\0\0\0"
        manifest_label = b"c2pa.manifest\0"
        manifest_desc = (25 + len(manifest_label)).to_bytes(4, "big") + b"jumd" + bytes.fromhex(
            "63326d6100110010800000aa00389b71") + b"\x03" + manifest_label
        manifest = (8 + len(manifest_desc) + len(manifest_content)).to_bytes(4, "big") + b"jumb" + manifest_desc + manifest_content
        store_label = b"c2pa\0"
        store_desc = (25 + len(store_label)).to_bytes(4, "big") + b"jumd" + bytes.fromhex(
            "6332706100110010800000aa00389b71") + b"\x03" + store_label
        payload = (8 + len(store_desc) + len(manifest)).to_bytes(4, "big") + b"jumb" + store_desc + manifest
    with pymupdf.open(stream=pdf) as doc:
        catalog = doc.pdf_catalog()
        stream = doc.get_new_xref()
        filespec = doc.get_new_xref()
        doc.update_object(stream, "<< /Type /EmbeddedFile /Subtype /application#2Fc2pa >>")
        doc.update_stream(stream, payload)
        doc.update_object(filespec, f"<< /Type /Filespec /F (credential.c2pa) /UF (credential.c2pa) "
                          f"/AFRelationship /C2PA_Manifest /EF << /F {stream} 0 R >> >>")
        doc.xref_set_key(catalog, "AF", f"[{filespec} 0 R]")
        doc.xref_set_key(catalog, "Names/EmbeddedFiles/Names", f"[(credential.c2pa) {filespec} 0 R]")
        if extra_attachment:
            doc.embfile_add("payload.exe", b"synthetic executable")
        if dangerous:
            doc.xref_set_key(catalog, "OpenAction", "<< /S /JavaScript /JS (app.alert(1)) >>")
        return doc.tobytes()


def test_c2pa_manifest_is_removed_before_page_render(pdf):
    original = c2pa_pdf(pdf)
    pages, sizes, images = pdf_worker_process.inspect(original, render=True)
    assert pages == 1 and len(images) == 1 and images[0].startswith(b"\x89PNG")
    assert sizes == [len(images[0])]


def test_c2pa_pdf_process_sandbox_renders_pages(pdf):
    if sys.platform != "linux":
        pytest.skip("The production PDF sandbox requires Linux")
    pages, images = pdf_process(c2pa_pdf(pdf), render=True)
    assert pages == 1 and len(images) == 1 and images[0].startswith(b"\x89PNG")


def test_c2pa_original_is_preserved_on_intake(client, admin, pdf):
    original = c2pa_pdf(pdf)
    assert submit(client, upload(original)).status_code == 200
    with session_factory()() as db:
        resume_id = db.scalar(select(resumes.c.id))
        stored = db.execute(select(resumes.c.size, resumes.c.sha256).where(resumes.c.id == resume_id)).one()
    downloaded = client.get(f"/api/dashboard/resumes/{resume_id}/content").content
    assert downloaded == original
    assert stored.size == len(original)


@pytest.mark.parametrize("case", ["spoofed_payload", "second_attachment", "dangerous_action"])
def test_c2pa_labels_do_not_allow_arbitrary_or_dangerous_pdf_content(pdf, case):
    if case == "spoofed_payload":
        data = c2pa_pdf(pdf, payload=b"MZ executable disguised as a C2PA manifest")
    elif case == "second_attachment":
        data = c2pa_pdf(pdf, extra_attachment=True)
    else:
        data = c2pa_pdf(pdf, dangerous=True)
    with pytest.raises(ValueError) as rejected:
        pdf_worker_process.inspect(data, render=True)
    assert str(rejected.value)


@pytest.mark.parametrize("case", ["spoofed_payload", "second_attachment", "dangerous_action"])
def test_sandbox_rejects_malicious_c2pa_disguises(pdf, case):
    if sys.platform != "linux":
        pytest.skip("The production PDF sandbox requires Linux")
    if case == "spoofed_payload":
        data = c2pa_pdf(pdf, payload=b"MZ executable disguised as a C2PA manifest")
    elif case == "second_attachment":
        data = c2pa_pdf(pdf, extra_attachment=True)
    else:
        data = c2pa_pdf(pdf, dangerous=True)
    with pytest.raises(Problem) as rejected:
        pdf_process(data, render=True)
    assert rejected.value.status == 422


def mocked_analyzer(mock):
    async def analyzer(pdf, config, **callbacks):
        async def skip_sleep(_):
            return None

        return await analyze(pdf, config, transport=httpx.MockTransport(mock), sleep=skip_sleep, **callbacks)
    return analyzer


def set_next_day(monkeypatch):
    tomorrow = now() + timedelta(days=1, minutes=1)
    monkeypatch.setattr(control, "now", lambda: tomorrow)
    monkeypatch.setattr(resume_worker, "now", lambda: tomorrow)


def test_overflow_intake_survives_budget_exhaustion_and_drains_after_restart(client, pdf, monkeypatch):
    config = configuration().model_copy(update={"gemini_daily_requests": 1, "ai_active_queue_limit": 1})
    monkeypatch.setattr(careers, "get_settings", lambda: config)
    calls = []

    def provider(request):
        calls.append(request.url.host)
        return gemini({"full_name": "Synthetic Applicant"})

    for _ in range(2):
        assert submit(client, upload(pdf)).status_code == 200
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(ai_jobs)) == 1
        assert db.scalar(select(func.count()).select_from(resumes).where(resumes.c.ai_waiting_at.is_not(None))) == 1

    assert resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    assert resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    assert len(calls) == 1
    assert submit(client, upload(pdf)).status_code == 200
    with session_factory()() as db:
        assert db.scalar(select(ai_provider_days.c.requests)) == 1
        assert db.scalar(select(ai_jobs.c.error_code).where(ai_jobs.c.status == "retrying")) == "PROVIDER_BUDGET_EXHAUSTED"
        assert db.scalar(select(func.count()).select_from(ai_attempts)) == 1
        assert db.scalar(select(func.count()).select_from(resumes)) == 3

    set_next_day(monkeypatch)
    assert resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    assert len(calls) == 2
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(resume_extractions)) == 2
        assert db.scalars(select(ai_provider_days.c.requests).order_by(ai_provider_days.c.day)).all() == [1, 1]


def test_fallback_retries_are_counted_and_resume_at_nvidia(client, pdf, monkeypatch):
    config = configuration().model_copy(update={"gemini_daily_requests": 3, "nvidia_daily_requests": 0})
    assert submit(client, upload(pdf)).status_code == 200
    calls = []

    def provider(request):
        calls.append(request.url.host)
        if request.url.host.startswith("generativelanguage"):
            return httpx.Response(503)
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {
            "content": json.dumps({"full_name": "Synthetic Fallback"}),
        }}]})

    assert resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    assert calls == ["generativelanguage.googleapis.com"] * 3
    with session_factory()() as db:
        assert db.scalar(select(ai_jobs.c.gemini_503s)) == 3
        assert db.scalar(select(resumes.c.ai_requests)) == 3

    set_next_day(monkeypatch)
    config = config.model_copy(update={"nvidia_daily_requests": 1})
    assert resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    assert calls[-1] == "integrate.api.nvidia.com" and len(calls) == 4
    assert not resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    with session_factory()() as db:
        assert db.scalar(select(resume_extractions.c.provider)) == "nvidia"


@pytest.mark.parametrize("setting", ["ai_max_runs_per_resume", "ai_max_requests_per_resume"])
def test_manual_retry_cannot_reset_resume_limits(client, admin, pdf, monkeypatch, setting):
    _, headers = admin
    config = configuration().model_copy(update={setting: 2})
    monkeypatch.setattr(manage, "get_settings", lambda: config)
    assert submit(client, upload(pdf)).status_code == 200
    provider = mocked_analyzer(lambda _: httpx.Response(200, content=b"invalid output"))
    for index in range(2):
        with session_factory()() as db:
            job_id = db.scalar(select(ai_jobs.c.id).where(ai_jobs.c.status == "pending"))
            db.execute(update(ai_jobs).where(ai_jobs.c.id == job_id).values(max_attempts=1))
            db.commit()
        assert resume_worker.process_one(session_factory(), config, provider)
        result = client.post(f"/api/v1/ai-tasks/{job_id}/retry", headers=headers)
        assert result.status_code == (201 if index == 0 else 409)


def test_provider_retry_after_is_shared_across_jobs(client, pdf):
    config = configuration()
    for _ in range(2):
        assert submit(client, upload(pdf)).status_code == 200
    calls = []

    def provider(_):
        calls.append(True)
        return httpx.Response(429, headers={"Retry-After": "90"})

    for _ in range(2):
        assert resume_worker.process_one(session_factory(), config, mocked_analyzer(provider))
    assert calls == [True]
    with session_factory()() as db:
        jobs = db.execute(select(ai_jobs.c.status, ai_jobs.c.next_retry_at)).all()
        assert all(status == "retrying" and retry_at >= now() + timedelta(seconds=87) for status, retry_at in jobs)
