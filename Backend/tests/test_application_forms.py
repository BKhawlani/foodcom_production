from copy import deepcopy

import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import DBAPIError

from app.database import session_factory
from app.database_schema import application_form_versions
from app.modules.application_forms import initial_configuration, validate_configuration
from tests.conftest import ORIGIN


def test_initial_configuration_is_localized_and_publishable():
    config = initial_configuration()
    assert validate_configuration(config, publish=True) == []
    preferred = next(field for section in config["sections"] for field in section["fields"]
                     if field.get("mapping") == "application.preferred_field")
    assert preferred["options"] == [] and preferred["required"] is False


def test_preferred_position_options_are_versioned_select_values_not_vacancies():
    config = initial_configuration()
    preferred = next(field for section in config["sections"] for field in section["fields"]
                     if field.get("mapping") == "application.preferred_field")
    preferred["required"] = True
    preferred["options"] = [{"value": "position-finance", "enabled": True,
                             "label": {"ar": "المالية", "en": "Finance"}},
                            {"value": "position-ops", "enabled": False,
                             "label": {"ar": "العمليات", "en": "Operations"}}]
    assert validate_configuration(config, publish=True) == []
    preferred["options"][1]["enabled"] = "yes"
    assert "option_enabled:" + preferred["id"] in validate_configuration(config, publish=True)
    assert {section["id"] for section in config["sections"]} == {"personal", "contact", "professional", "documents"}
    assert all(set(section["title"]) == {"ar", "en", "tr", "id"} for section in config["sections"])


def test_arabic_english_configuration_is_publishable_without_tr_or_id():
    config = initial_configuration()

    def keep_arabic_english(value):
        if isinstance(value, dict):
            if "ar" in value and "en" in value:
                value.pop("tr", None)
                value.pop("id", None)
            for nested in value.values():
                keep_arabic_english(nested)
        elif isinstance(value, list):
            for nested in value:
                keep_arabic_english(nested)

    keep_arabic_english(config)
    assert validate_configuration(config, publish=True) == []


@pytest.mark.parametrize(
    "mutate",
    [
        lambda value: value["sections"].append(deepcopy(value["sections"][0])),
        lambda value: value["sections"][0]["fields"][0].update(type="javascript"),
        lambda value: value["sections"][0]["fields"][0].update(mapping="candidates.password_hash"),
        lambda value: value["sections"][0]["fields"][0].update(enabled=False),
        lambda value: value["sections"][0]["fields"][0].update(label={"ar": "اسم"}),
        lambda value: value["sections"][0]["fields"][0].update(mapping="application.resume_id"),
    ],
)
def test_rejects_unsafe_or_incomplete_configuration(mutate):
    config = initial_configuration()
    mutate(config)
    assert validate_configuration(config, publish=True)


def test_rejects_malformed_json_shapes_without_raising():
    config = initial_configuration()
    config["sections"][0]["fields"][0]["type"] = []
    assert validate_configuration(config)
    config = initial_configuration()
    config["sections"][0]["fields"][0]["mapping"] = []
    assert validate_configuration(config)


def test_draft_save_publish_history_restore_and_candidate_confidentiality(client, admin, monkeypatch):
    _, headers = admin
    response = client.get("/api/admin/application-form")
    assert response.status_code == 200
    data = response.json()["data"]
    config, lock = data["draft"], data["lockVersion"]
    assert data["published"] is None
    assert client.get("/api/candidate/application-form").status_code == 401
    assert client.get("/api/admin/application-form", headers={"Origin": ORIGIN}).status_code == 200

    changed = deepcopy(config)
    changed["title"]["en"] = "Foodcom application"
    saved = client.put(
        "/api/admin/application-form/draft", headers=headers, json={"lockVersion": lock, "configuration": changed}
    )
    assert saved.status_code == 200 and saved.json()["data"]["lockVersion"] == lock + 1
    assert (
        client.put(
            "/api/admin/application-form/draft", headers=headers, json={"lockVersion": lock, "configuration": config}
        ).status_code
        == 409
    )

    published = client.post("/api/admin/application-form/publish", headers=headers, json={})
    assert published.status_code == 200, published.text
    version_id = published.json()["data"]["id"]
    assert published.json()["data"]["version"] == 1
    candidate = client.get("/api/candidate/application-form")
    assert candidate.status_code == 401
    from app.modules.identity import candidate_email

    delivered = []
    monkeypatch.setattr(
        candidate_email,
        "send",
        lambda settings, recipient, kind, locale, value="", minutes=0: delivered.append(
            (recipient, kind, locale, value)
        ),
    )
    candidate_email_address = "dynamic-form-candidate@example.com"
    assert (
        client.post(
            "/api/candidate/accounts",
            headers={"Origin": ORIGIN},
            json={"email": candidate_email_address, "password": "Candidate password 456!", "locale": "en"},
        ).status_code
        == 202
    )
    assert (
        client.post(
            "/api/candidate/email-verification/confirm",
            headers={"Origin": ORIGIN},
            json={"email": candidate_email_address, "code": delivered[0][3]},
        ).status_code
        == 204
    )
    candidate_login = client.post(
        "/api/candidate/session",
        headers={"Origin": ORIGIN},
        json={"email": candidate_email_address, "password": "Candidate password 456!"},
    )
    assert candidate_login.status_code == 201
    public_form = client.get("/api/candidate/application-form")
    assert public_form.status_code == 200
    assert public_form.json()["data"]["title"]["en"] == "Foodcom application"
    assert "mapping" not in str(public_form.json()["data"]) and "protected" not in str(public_form.json()["data"])
    history = client.get("/api/admin/application-form/versions").json()["data"]["items"]
    assert len(history) == 1 and history[0]["id"] == version_id
    assert history[0]["publishedByName"] == "Fixture Administrator"
    version_detail = client.get(f"/api/admin/application-form/versions/{version_id}").json()["data"]
    assert version_detail["configuration"]["title"]["en"] == "Foodcom application"

    # Published version snapshots have a database immutability trigger.
    with session_factory()() as db:
        with pytest.raises(DBAPIError):
            db.execute(
                update(application_form_versions)
                .where(application_form_versions.c.id == version_id)
                .values(configuration=config)
            )
            db.commit()
        db.rollback()

    updated = deepcopy(changed)
    updated["title"]["en"] = "New draft only"
    assert (
        client.put(
            "/api/admin/application-form/draft",
            headers=headers,
            json={"lockVersion": lock + 1, "configuration": updated},
        ).status_code
        == 200
    )
    assert (
        client.get(f"/api/admin/application-form/versions/{version_id}").json()["data"]["configuration"]["title"]["en"]
        == "Foodcom application"
    )
    restored = client.post(
        f"/api/admin/application-form/versions/{version_id}/restore", headers=headers, json={"lockVersion": lock + 2}
    )
    assert restored.status_code == 200
    assert client.get("/api/admin/application-form").json()["data"]["draft"]["title"]["en"] == "Foodcom application"


def test_permissions_and_audit_events(client, admin):
    from uuid import uuid4
    from app.database import new_id
    from app.database_schema import audit_logs, role_permissions, roles, user_roles, users
    from app.modules.identity.access import hasher

    suffix, user_id, role_id = uuid4().hex, new_id(), new_id()
    _, admin_headers = admin
    current = client.get("/api/admin/application-form").json()["data"]
    assert (
        client.put(
            "/api/admin/application-form/draft",
            headers=admin_headers,
            json={"lockVersion": current["lockVersion"], "configuration": current["draft"]},
        ).status_code
        == 200
    )
    assert client.post("/api/admin/application-form/publish", headers=admin_headers, json={}).status_code == 200
    version = client.get("/api/admin/application-form/versions").json()["data"]["items"][0]
    assert (
        client.post(
            f"/api/admin/application-form/versions/{version['id']}/restore",
            headers=admin_headers,
            json={"lockVersion": current["lockVersion"] + 1},
        ).status_code
        == 200
    )
    password = "Reader password 456"
    with session_factory()() as db:
        db.execute(roles.insert().values(id=role_id, name=f"Form Reader {suffix}"))
        db.execute(
            users.insert().values(
                id=user_id, email=f"{suffix}@example.com", name="Reader", password_hash=hasher.hash(password)
            )
        )
        db.execute(user_roles.insert().values(user_id=user_id, role_id=role_id))
        db.execute(role_permissions.insert().values(role_id=role_id, permission_id="application_form.read"))
        db.commit()
    reader = client.__class__(client.app, base_url=ORIGIN)
    response = reader.post(
        "/api/dashboard/session",
        json={"email": f"{suffix}@example.com", "password": password, "remember": False},
        headers={"Origin": ORIGIN},
    )
    headers = {"Origin": ORIGIN, "X-CSRF-Token": response.json()["data"]["csrfToken"]}
    assert reader.get("/api/admin/application-form").status_code == 200
    assert (
        reader.put(
            "/api/admin/application-form/draft",
            headers=headers,
            json={"lockVersion": 1, "configuration": initial_configuration()},
        ).status_code
        == 403
    )
    assert reader.post("/api/admin/application-form/publish", headers=headers, json={}).status_code == 403
    with session_factory()() as db:
        events = set(db.scalars(select(audit_logs.c.action).where(audit_logs.c.action.startswith("application_form."))))
    assert {
        "application_form.draft_updated",
        "application_form.published",
        "application_form.version_restored_to_draft",
    } <= events
