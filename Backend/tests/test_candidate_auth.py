from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from pydantic import SecretStr
from sqlalchemy import func, select, update

from app.config import Settings
from app.database import now, session_factory
from app.database_schema import applications, candidate_accounts, candidate_email_tokens, candidate_sessions, candidates
from app.core import Problem
from app.modules.identity import candidate_auth
from tests.conftest import ORIGIN


def payload(email="candidate@example.com", password="Candidate Pass 123!"):
    return {"email": email, "password": password, "locale": "en"}


def capture_delivery(monkeypatch, fail=False):
    sent = []

    def send(settings, recipient, kind, locale, value="", minutes=0):
        if fail:
            from app.modules.identity.candidate_email import DeliveryError
            raise DeliveryError("smtp_delivery_failed")
        sent.append((recipient, kind, locale, value, minutes))

    monkeypatch.setattr("app.modules.identity.candidate_auth.candidate_email.send", send)
    return sent


def register(client, headers, data=None):
    return client.post("/api/candidate/accounts", json=data or payload(), headers=headers)


def verify(client, headers, email, code):
    return client.post("/api/candidate/email-verification/confirm",
                       json={"email": email, "code": code}, headers=headers)


def test_registration_normalizes_email_and_never_creates_ats_rows(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    response = register(client, {"Origin": ORIGIN}, payload("Candidate@Example.COM"))
    assert response.status_code == 202, response.text
    assert response.json()["data"] == {"accepted": True}
    assert sent and sent[0][0] == "candidate@example.com" and sent[0][1] == "verification"
    with session_factory()() as db:
        account = db.execute(select(candidate_accounts)).mappings().one()
        assert account["email"] == "candidate@example.com"
        assert account["password_hash"] != payload()["password"]
        assert db.scalar(select(func.count()).select_from(candidates)) == 0
        assert db.scalar(select(func.count()).select_from(applications)) == 0
        token = db.execute(select(candidate_email_tokens)).mappings().one()
        assert sent[0][3] not in token["token_hash"] and len(token["token_hash"]) == 64
    duplicate = register(client, {"Origin": ORIGIN}, payload("candidate@example.com"))
    assert duplicate.status_code == response.status_code and duplicate.json() == response.json()


def test_registration_validation_and_origin(client):
    headers = {"Origin": ORIGIN}
    assert register(client, headers, payload("not-an-email")).status_code == 422
    assert register(client, headers, payload("weak@example.com", "weakpass")).status_code == 422
    assert register(client, {}).status_code == 403


def test_registration_turnstile_rejection_prevents_account_and_email(client, db_settings, monkeypatch):
    db_settings.candidate_turnstile_site_key = "site-key-fixture"
    db_settings.candidate_turnstile_secret_key = SecretStr("secret-key-fixture")
    calls = []

    def reject(token, ip, settings, hostname, *, action, mode):
        calls.append((token, action, mode))
        raise Problem(403, "verification")

    monkeypatch.setattr(candidate_auth, "siteverify", reject)
    response = register(client, {"Origin": ORIGIN}, {**payload("blocked@example.com"), "turnstile_token": "invalid"})
    assert response.status_code == 403
    assert calls == [("invalid", "candidate_register", "off")]
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(candidate_accounts)) == 0
        assert db.scalar(select(func.count()).select_from(candidate_email_tokens)) == 0


def test_registration_turnstile_token_is_verified_before_account_creation(client, db_settings, monkeypatch):
    db_settings.candidate_turnstile_site_key = "site-key-fixture"
    db_settings.candidate_turnstile_secret_key = SecretStr("secret-key-fixture")
    verified = []
    monkeypatch.setattr(candidate_auth, "siteverify",
                        lambda token, ip, settings, hostname, *, action, mode:
                        verified.append((token, action, mode, settings.turnstile_site_key)))
    response = register(client, {"Origin": ORIGIN}, {**payload("verified@example.com"), "turnstile_token": "valid-fixture"})
    assert response.status_code == 202
    assert verified == [("valid-fixture", "candidate_register", "off", "site-key-fixture")]


def test_registration_challenge_helper_fails_closed_without_token(monkeypatch):
    settings = Settings(database_url="postgresql+psycopg://test:test@localhost/test", app_env="test",
                        candidate_turnstile_site_key="site-key-fixture",
                        candidate_turnstile_secret_key=SecretStr("secret-key-fixture"))
    verified = []
    monkeypatch.setattr(candidate_auth, "siteverify", lambda *args, **kwargs: verified.append(args))
    request = type("RequestStub", (), {"url": type("URLStub", (), {"hostname": "careers-foodcom.engbashar.com"})(),
                                       "client": type("ClientStub", (), {"host": "192.0.2.10"})()})()
    with pytest.raises(Problem):
        candidate_auth._verify_registration_challenge(None, request, settings)
    assert verified == []
    candidate_auth._verify_registration_challenge("valid-fixture", request, settings)
    assert len(verified) == 1
    assert verified[0][0:2] == ("valid-fixture", "192.0.2.10")


def test_production_settings_require_candidate_turnstile():
    with pytest.raises(ValueError, match="Candidate registration Turnstile"):
        Settings(database_url="postgresql+psycopg://test:test@db/test", app_env="production",
                 dashboard_public_origin="https://admin.example.com",
                 careers_allowed_origin="https://www.example.com",
                 candidate_allowed_origin="https://careers.example.com",
                 candidate_portal_url="https://careers.example.com",
                 careers_mode="off", contact_mode="off", ai_mode="off",
                 candidate_token_hmac_key=SecretStr("x" * 64), email_provider="smtp",
                 smtp_username="sender@example.com", smtp_password=SecretStr("smtp-placeholder"),
                 smtp_from_email="sender@example.com", smtp_starttls=True)


def test_verification_attempts_resend_cooldown_expiry_and_single_use(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "verify@example.com"
    register(client, headers, payload(email))
    code = sent[-1][3]
    assert len(code) == 6 and code.isdigit()
    assert client.post("/api/candidate/email-verification/request", json={"email": email}, headers=headers).status_code == 202
    assert len(sent) == 1
    assert verify(client, headers, email, "000000" if code != "000000" else "000001").status_code == 400
    assert verify(client, headers, email, code).status_code == 204
    assert verify(client, headers, email, code).status_code == 400

    exp_email = "expiry@example.com"
    register(client, headers, payload(exp_email))
    with session_factory()() as db:
        db.execute(update(candidate_email_tokens).where(
            candidate_email_tokens.c.account_id == select(candidate_accounts.c.id).where(
                candidate_accounts.c.email == exp_email).scalar_subquery(),
        ).values(created_at=now() - timedelta(minutes=2), expires_at=now() - timedelta(minutes=1)))
        db.commit()
    assert verify(client, headers, exp_email, sent[-1][3]).status_code == 400


def test_verification_resend_replaces_old_code_and_attempt_limit(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "resend@example.com"
    register(client, headers, payload(email))
    old_code = sent[-1][3]
    with session_factory()() as db:
        db.execute(update(candidate_email_tokens).where(
            candidate_email_tokens.c.account_id == select(candidate_accounts.c.id).where(
                candidate_accounts.c.email == email).scalar_subquery(),
        ).values(created_at=now() - timedelta(seconds=120)))
        db.commit()
    client.post("/api/candidate/email-verification/request", json={"email": email}, headers=headers)
    new_code = sent[-1][3]
    assert new_code != old_code
    assert verify(client, headers, email, old_code).status_code == 400
    assert verify(client, headers, email, new_code).status_code == 204

    max_email = "max-attempts@example.com"
    register(client, headers, payload(max_email))
    current_code = sent[-1][3]
    for _ in range(5):
        assert verify(client, headers, max_email, "999999" if current_code != "999999" else "999998").status_code == 400
    assert verify(client, headers, max_email, current_code).status_code == 400
    for _ in range(5):
        verify(client, headers, max_email, "999999" if current_code != "999999" else "999998")
    assert verify(client, headers, max_email, current_code).status_code == 429


def test_login_requires_verified_email_and_candidate_session_is_isolated(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "session@example.com"
    register(client, headers, payload(email))
    assert client.post("/api/candidate/session", json={"email": email, "password": payload()["password"]},
                       headers=headers).status_code == 401
    assert verify(client, headers, email, sent[-1][3]).status_code == 204
    login = client.post("/api/candidate/session", json={"email": email, "password": payload()["password"]},
                        headers=headers)
    assert login.status_code == 201
    assert "candidate_session=" in login.headers["set-cookie"]
    assert "HttpOnly" in login.headers["set-cookie"] and "SameSite=strict" in login.headers["set-cookie"]
    csrf = login.json()["data"]["csrfToken"]
    assert client.get("/api/candidate/session").status_code == 200
    assert client.get("/api/dashboard/session").status_code == 401
    assert client.delete("/api/candidate/session", headers=headers).status_code == 403
    assert client.delete("/api/candidate/session", headers={**headers, "X-CSRF-Token": csrf}).status_code == 204
    assert client.get("/api/candidate/session").status_code == 401


def test_candidate_verification_is_bound_to_its_enrollment(client, monkeypatch):
    from fastapi.testclient import TestClient

    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "enrollment@example.com"
    first_password = "First Synthetic Password!4"
    enrolled_password = "Second Synthetic Password!8"
    with TestClient(client.app, base_url=ORIGIN) as other_browser:
        first = register(client, headers, payload(email, first_password))
        assert first.status_code == 202
        assert "HttpOnly" in first.headers["set-cookie"]
        assert "SameSite=strict" in first.headers["set-cookie"]
        first_code = sent[-1][3]
        repeat = register(other_browser, headers, payload(email, enrolled_password))
        assert repeat.status_code == 202 and repeat.json() == first.json()
        assert len(sent) == 1
        assert verify(other_browser, headers, email, first_code).status_code == 400

        with session_factory()() as db:
            db.execute(update(candidate_email_tokens).where(candidate_email_tokens.c.purpose == "verification")
                       .values(created_at=now() - timedelta(minutes=2)))
            db.commit()
        assert other_browser.post("/api/candidate/email-verification/request", json={"email": email},
                                  headers=headers).status_code == 202
        enrolled_code = sent[-1][3]
        assert enrolled_code != first_code
        assert verify(client, headers, email, enrolled_code).status_code == 400
        assert verify(other_browser, headers, email, enrolled_code).status_code == 204
        assert verify(client, headers, email, first_code).status_code == 400
        assert verify(other_browser, headers, email, enrolled_code).status_code == 400

    with session_factory()() as db:
        account = db.execute(select(candidate_accounts)).mappings().one()
        assert account["email_verified_at"] is not None
        assert candidate_auth.hasher.verify(account["password_hash"], enrolled_password)
    assert client.post("/api/candidate/session", json={"email": email, "password": first_password},
                       headers=headers).status_code == 401
    assert client.post("/api/candidate/session", json={"email": email, "password": enrolled_password},
                       headers=headers).status_code == 201


def test_restart_invalidates_browser_enrollment_and_unbound_codes(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "enrollment-restart@example.com"
    assert register(client, headers, payload(email)).status_code == 202
    code = sent[-1][3]
    assert register(client, headers, payload(email, "New Synthetic Password!6")).status_code == 202
    assert verify(client, headers, email, code).status_code == 400
    assert len(sent) == 1
    with session_factory()() as db:
        token = db.execute(select(candidate_email_tokens)).mappings().one()
        assert token["enrollment_id"] is None
        assert db.execute(select(candidate_accounts.c.email_verified_at)).scalar_one() is None


def test_concurrent_enrollment_confirmation_activates_only_the_winner(client, monkeypatch):
    from fastapi.testclient import TestClient

    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "enrollment-race@example.com"
    passwords = ("First Concurrent Password!7", "Second Concurrent Password!8")
    with TestClient(client.app, base_url=ORIGIN) as other_browser:
        assert register(client, headers, payload(email, passwords[0])).status_code == 202
        with session_factory()() as db:
            db.execute(update(candidate_email_tokens).values(created_at=now() - timedelta(minutes=2)))
            db.commit()
        assert register(other_browser, headers, payload(email, passwords[1])).status_code == 202
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(verify, client, headers, email, sent[0][3])
            second = pool.submit(verify, other_browser, headers, email, sent[1][3])
            statuses = (first.result().status_code, second.result().status_code)

    assert sorted(statuses) == [204, 400]
    with session_factory()() as db:
        account = db.execute(select(candidate_accounts)).mappings().one()
        assert candidate_auth.hasher.verify(account["password_hash"], passwords[statuses.index(204)])


def test_enrollment_migration_preserves_verified_credentials_and_revokes_unbound_codes(db_settings):
    from alembic import command
    from alembic.config import Config

    config = Config("alembic.ini")
    command.downgrade(config, "0019_candidate_deletion")
    prior_hash = candidate_auth.hasher.hash("Synthetic Prior Password!7")
    instant = now()
    with session_factory()() as db:
        db.execute(candidate_accounts.insert(), [
            {"id": "verified-account", "email": "verified@example.com", "password_hash": prior_hash,
             "email_verified_at": instant},
            {"id": "unverified-account", "email": "unverified@example.com", "password_hash": prior_hash,
             "email_verified_at": None},
        ])
        db.execute(candidate_email_tokens.insert().values(
            id="legacy-verification", account_id="unverified-account", purpose="verification",
            token_hash=candidate_auth._mac(db_settings, "verification:123456"),
            expires_at=instant + timedelta(minutes=5),
        ))
        db.commit()
    command.upgrade(config, "head")
    with session_factory()() as db:
        accounts = {account["id"]: account for account in db.execute(select(candidate_accounts)).mappings()}
        assert accounts["verified-account"]["password_hash"] == prior_hash
        assert accounts["verified-account"]["email_verified_at"] == instant
        assert accounts["unverified-account"]["password_hash"] == "!"
        assert accounts["unverified-account"]["email_verified_at"] is None
        token = db.execute(select(candidate_email_tokens)).mappings().one()
        assert token["revoked_at"] is not None and token["enrollment_id"] is None


def test_disabled_account_and_expired_session_are_rejected(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "disabled@example.com"
    register(client, headers, payload(email))
    assert verify(client, headers, email, sent[-1][3]).status_code == 204
    login = client.post("/api/candidate/session", json={"email": email, "password": payload()["password"]},
                        headers=headers)
    assert login.status_code == 201
    with session_factory()() as db:
        db.execute(update(candidate_sessions).where(
            candidate_sessions.c.account_id == select(candidate_accounts.c.id).where(
                candidate_accounts.c.email == email).scalar_subquery(),
        ).values(created_at=now() - timedelta(minutes=2), expires_at=now() - timedelta(minutes=1)))
        db.commit()
    assert client.get("/api/candidate/session").status_code == 401
    with session_factory()() as db:
        db.execute(update(candidate_accounts).where(candidate_accounts.c.email == email).values(active=False))
        db.commit()
    assert client.post("/api/candidate/session", json={"email": email, "password": payload()["password"]},
                       headers=headers).status_code == 401


def test_recovery_resets_password_and_revokes_all_candidate_sessions(client, monkeypatch):
    sent = capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "recovery@example.com"
    register(client, headers, payload(email))
    assert verify(client, headers, email, sent[-1][3]).status_code == 204
    first_login = client.post("/api/candidate/session", json={"email": email, "password": payload()["password"]},
                              headers=headers)
    assert first_login.status_code == 201
    unknown_one = client.post("/api/candidate/password-recovery", json={"email": "missing@example.com"},
                              headers=headers)
    unknown_two = client.post("/api/candidate/password-recovery", json={"email": "missing@example.com"},
                              headers=headers)
    assert unknown_one.status_code == unknown_two.status_code == 202
    assert unknown_one.json() == unknown_two.json() == {"schemaVersion": 1, "data": {"accepted": True}}
    assert client.post("/api/candidate/password-recovery", json={"email": email}, headers=headers).status_code == 202
    assert sent[-1][1] == "recovery"
    token = parse_qs(urlsplit(sent[-1][3]).fragment)["token"][0]
    reset = {"token": token, "password": "Replacement Password 456!"}
    assert client.post("/api/candidate/password-recovery/confirm", json=reset, headers=headers).status_code == 204
    assert client.get("/api/candidate/session").status_code == 401
    assert client.post("/api/candidate/password-recovery/confirm", json=reset, headers=headers).status_code == 400
    assert client.post("/api/candidate/session", json={"email": email, "password": payload()["password"]},
                       headers=headers).status_code == 401
    assert client.post("/api/candidate/session", json={"email": email, "password": reset["password"]},
                       headers=headers).status_code == 201
    assert client.post("/api/candidate/password-recovery", json={"email": email}, headers=headers).status_code == 202
    expired = parse_qs(urlsplit(sent[-1][3]).fragment)["token"][0]
    with session_factory()() as db:
        db.execute(update(candidate_email_tokens).where(candidate_email_tokens.c.token_hash.is_not(None),
                   candidate_email_tokens.c.account_id == select(candidate_accounts.c.id).where(
                       candidate_accounts.c.email == email).scalar_subquery(),
                   candidate_email_tokens.c.purpose == "password_recovery").values(
                       created_at=now() - timedelta(minutes=2), expires_at=now() - timedelta(minutes=1)))
        db.commit()
    assert client.post("/api/candidate/password-recovery/confirm",
                       json={"token": expired, "password": "Another Password 678!"}, headers=headers).status_code == 400


def test_failed_delivery_keeps_account_recoverable_and_limits_rate(client, monkeypatch):
    capture_delivery(monkeypatch, fail=True)
    headers = {"Origin": ORIGIN}
    email = "mail-failure@example.com"
    assert register(client, headers, payload(email)).status_code == 202
    with session_factory()() as db:
        account = db.execute(select(candidate_accounts).where(candidate_accounts.c.email == email)).mappings().one()
        assert account["email_verified_at"] is None
    assert client.post("/api/candidate/email-verification/request", json={"email": email}, headers=headers).status_code == 202
    assert client.post("/api/candidate/email-verification/confirm",
                       json={"email": email, "code": "123456"}, headers=headers).status_code == 400
    sent = capture_delivery(monkeypatch)
    with session_factory()() as db:
        db.execute(update(candidate_email_tokens).where(
            candidate_email_tokens.c.account_id == select(candidate_accounts.c.id).where(
                candidate_accounts.c.email == email).scalar_subquery(),
        ).values(created_at=now() - timedelta(minutes=2)))
        db.commit()
    client.post("/api/candidate/email-verification/request", json={"email": email}, headers=headers)
    assert sent and verify(client, headers, email, sent[-1][3]).status_code == 204


def test_concurrent_duplicate_registration_is_safe(client, monkeypatch):
    capture_delivery(monkeypatch)
    headers = {"Origin": ORIGIN}
    email = "parallel@example.com"
    def submit(_):
        return register(client, headers, payload(email)).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(submit, range(2)))
    assert statuses == [202, 202]
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(candidate_accounts).where(candidate_accounts.c.email == email)) == 1
        assert db.scalar(select(func.count()).select_from(candidate_email_tokens).where(
            candidate_email_tokens.c.account_id == select(candidate_accounts.c.id).where(
                candidate_accounts.c.email == email).scalar_subquery(), candidate_email_tokens.c.purpose == "verification")) == 1


def test_email_templates_are_localized_and_arabic_is_rtl():
    from app.modules.identity.candidate_email import render
    for locale in ("ar", "en", "tr", "id"):
        subject, plain, html = render("verification", locale, "123456", 10)
        assert subject and "123456" in plain and "123456" in html
        assert 'dir="rtl"' in html if locale == "ar" else 'dir="ltr"' in html
        assert "<html" in html and "Foodcom" in plain


def test_smtp_adapter_uses_verified_starttls_and_bounded_retry(monkeypatch, db_settings):
    from app.modules.identity import candidate_email

    settings = db_settings.model_copy(update={
        "email_provider": "smtp", "smtp_username": "synthetic-user",
        "smtp_password": SecretStr("synthetic-password"),
        "smtp_from_email": "careers@example.com", "smtp_from_name": "Foodcom Careers",
        "smtp_host": "smtp.example.test", "smtp_port": 587, "smtp_starttls": True,
        "smtp_timeout_seconds": 3,
    })
    calls = []

    class FakeSMTP:
        def __init__(self, host, port, timeout):
            calls.append(("connect", host, port, timeout))
        def __enter__(self):
            return self
        def __exit__(self, *_):
            return False
        def ehlo(self):
            calls.append(("ehlo",))
        def starttls(self, context):
            assert context.check_hostname and context.verify_mode
            calls.append(("starttls",))
        def login(self, username, password):
            calls.append(("login", username, password))
        def send_message(self, message):
            calls.append(("send", message.get_content_type(), message.get_body(preferencelist=("plain",)).get_content()))

    monkeypatch.setattr(candidate_email.smtplib, "SMTP", FakeSMTP)
    candidate_email.send(settings, "candidate@example.com", "verification", "en", "123456", 10)
    assert calls[0] == ("connect", "smtp.example.test", 587, 3)
    assert ("starttls",) in calls and any(item[0] == "send" for item in calls)

    calls.clear()
    class FailingSMTP(FakeSMTP):
        def send_message(self, message):
            calls.append(("send_failed",))
            raise candidate_email.smtplib.SMTPException("synthetic failure")
    monkeypatch.setattr(candidate_email.smtplib, "SMTP", FailingSMTP)
    monkeypatch.setattr(candidate_email.time, "sleep", lambda *_: None)
    with pytest.raises(candidate_email.DeliveryError):
        candidate_email.send(settings, "candidate@example.com", "verification", "en", "123456", 10)
    assert len([item for item in calls if item[0] == "connect"]) == 2


def test_missing_smtp_configuration_fails_closed_and_production_rejects_mock(db_settings):
    from pydantic import SecretStr, ValidationError
    from app.config import Settings
    from app.modules.identity.candidate_email import DeliveryError, send
    missing = db_settings.model_copy(update={"email_provider": "smtp", "smtp_username": "", "smtp_password": SecretStr("")})
    with pytest.raises(DeliveryError):
        send(missing, "candidate@example.com", "verification", "en", "123456", 10)
    with pytest.raises(ValidationError, match="Mock email delivery is restricted"):
        Settings(database_url=SecretStr("postgresql+psycopg://x:x@localhost/recruitment"), app_env="production",
                 careers_mode="off", contact_mode="off", ai_mode="off",
                 email_provider="mock", dashboard_public_origin="https://admin.example.test",
                 careers_allowed_origin="https://foodcom.example.test",
                 candidate_allowed_origin="https://foodcom.example.test",
                 candidate_portal_url="https://foodcom.example.test",
                 candidate_token_hmac_key=SecretStr("production-test-key-with-more-than-32-bytes"),
                 smtp_username="synthetic-user", smtp_password=SecretStr("synthetic-password"),
                 smtp_from_email="careers@example.com")


def test_candidate_email_uses_english_for_legacy_locale_preferences():
    from app.modules.identity.candidate_email import render
    subject, plain, html = render("verification", "tr", "123456", 10)
    assert subject == "Verify your Foodcom Careers email"
    assert "123456" in plain and 'lang="en" dir="ltr"' in html

