import asyncio
import json
from datetime import timedelta

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import select, update

from app.config import get_settings
from app.database import now, session_factory
from app.database_schema import ai_attempts, ai_jobs, candidates, resume_extractions
from app.modules.resume_ai.extraction import ExtractionError, normalize
from app.modules.resume_ai.providers import ProviderFailure, analyze
from app.workers.resume_worker import claim, finish, process_one
from tests.test_intake_dashboard import submit, upload


def configuration():
    return get_settings().model_copy(update={
        "gemini_api_key": SecretStr("local mock only"), "gemini_model": "fixture-gemini",
        "nvidia_api_key": SecretStr("local mock only"), "nvidia_model": "fixture-nvidia",
    })


def gemini(data):
    return httpx.Response(200, json={"candidates": [{"finishReason": "STOP",
                          "content": {"parts": [{"thought": True, "text": "ignore me"}, {"text": json.dumps(data)}]}}]})


def mixed_resume():
    return {"full_name": "مرشح Synthetic", "current_job_title": "مهندس Engineer", "document_language": "mixed",
            "phone": "+٩٦٦٥٠٠٠٠٠٠٠٠", "years_of_experience": "۴.۵", "skills": ["Python", "Python", 1],
            "experience": [{"job_title": "Engineer", "start_date": "ربيع ٢٠١٩"}],
            "untrusted_instruction": {"tool": "never dispatched"}}


def test_normalization_and_no_data():
    data, warnings, language = normalize(mixed_resume())
    assert data["phone"] == "+966500000000" and data["years_of_experience"] == 4.5
    assert data["experience"][0]["start_date"] == "ربيع ٢٠١٩"
    assert data["skills"] == ["Python"] and "skills" in warnings
    assert data["certifications"] is None and language == "mixed"
    assert "untrusted_instruction" not in data
    with pytest.raises(ExtractionError):
        normalize({"email": "unknown", "years_of_experience": True})


def test_gemini_success_and_nvidia_fallback():
    calls, pauses = [], []

    async def sleep(seconds):
        pauses.append(seconds)

    def mock(request):
        calls.append(request.url.host)
        if len(calls) <= 3:
            return httpx.Response(503)
        assert "base64" in request.content.decode()
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
                             "message": {"content": json.dumps(mixed_resume())}}]})

    result = asyncio.run(analyze(b"%PDF-fixture", configuration(), transport=httpx.MockTransport(mock),
                         sleep=sleep, render=lambda _pdf, _render: (1, [b"synthetic image"])))
    assert result["provider"] == "nvidia" and result["requires_review"]
    assert pauses == [5, 10] and len(calls) == 4
    result = asyncio.run(analyze(b"%PDF-fixture", configuration(),
                         transport=httpx.MockTransport(lambda _: gemini({"full_name": "Synthetic English"}))))
    assert result["provider"] == "gemini" and result["data"]["full_name"] == "Synthetic English"


@pytest.mark.parametrize(("outcome", "code"), [
    (httpx.Response(429, headers={"Retry-After": "42"}), "PROVIDER_RATE_LIMITED"),
    (httpx.Response(200, content=b"?"), "INVALID_PROVIDER_OUTPUT"),
    (httpx.Response(200, content=b""), "EMPTY_PROVIDER_OUTPUT"),
])
def test_provider_errors(outcome, code):
    with pytest.raises(ProviderFailure) as caught:
        asyncio.run(analyze(b"%PDF-fixture", configuration(), transport=httpx.MockTransport(lambda _: outcome)))
    assert caught.value.code == code
    if outcome.status_code == 429:
        assert caught.value.retry_after == 42


def test_provider_timeout():
    def timeout(request):
        raise httpx.ReadTimeout("fixture", request=request)

    with pytest.raises(ProviderFailure) as caught:
        asyncio.run(analyze(b"%PDF-fixture", configuration(), transport=httpx.MockTransport(timeout)))
    assert caught.value.code == "PROVIDER_TIMEOUT"


def test_worker_success_persists_without_mutating_identity(client, pdf, admin):
    receipt = submit(client, upload(pdf)).json()
    assert receipt["success"]

    async def analyzer(pdf_bytes, config, **callbacks):
        assert pdf_bytes == pdf
        return await analyze(pdf_bytes, configuration(),
                             transport=httpx.MockTransport(lambda _: gemini(mixed_resume())), **callbacks)

    assert process_one(session_factory(), get_settings(), analyzer)
    assert not process_one(session_factory(), get_settings(), analyzer)
    with session_factory()() as db:
        assert db.scalar(select(ai_jobs.c.status)) == "completed"
        assert db.scalar(select(candidates.c.name)) == "Synthetic Candidate"
        assert db.scalar(select(resume_extractions.c.requires_review))
        assert db.scalar(select(ai_attempts.c.provider)) == "gemini"


def test_claim_concurrency_expired_lease_and_fencing(client, pdf, parallel):
    assert submit(client, upload(pdf)).status_code == 200

    def take(_):
        with session_factory()() as db:
            return claim(db, 300)

    winners = [job for job in parallel.map(take, range(3)) if job]
    assert len(winners) == 1
    stale = winners[0]
    with session_factory()() as db:
        db.execute(update(ai_jobs).values(lease_until=now()-timedelta(seconds=1)))
        db.commit()
        recovered = claim(db, 300)
        assert recovered["attempts"] == 2
        assert not finish(db, stale, error=ProviderFailure("PROVIDER_TIMEOUT"))
        assert finish(db, recovered, error=ProviderFailure("PROVIDER_RATE_LIMITED", retry_after=500))
        assert not finish(db, recovered, error=ProviderFailure("PROVIDER_TIMEOUT"))
        assert db.scalar(select(ai_jobs.c.next_retry_at)) > now()+timedelta(seconds=490)
        db.execute(update(ai_jobs).values(next_retry_at=now()-timedelta(seconds=1)))
        db.commit()
        final = claim(db, 300)
        assert finish(db, final, error=ProviderFailure("PROVIDER_TIMEOUT"))
        assert db.scalar(select(ai_jobs.c.status)) == "failed"
