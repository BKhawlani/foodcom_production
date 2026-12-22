from __future__ import annotations

from io import BytesIO

import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError

from app.database import session_factory
from app.database_schema import audit_logs, cms_content, cms_media, cms_media_variants, cms_revisions
from tests.test_cms_api import CMS, current_content, make_reader, seed_cms

ORIGIN = "http://localhost:8000"


def _jpeg(color="red"):
    output = BytesIO()
    Image.new("RGB", (900, 600), color).save(output, format="JPEG", quality=92)
    return output.getvalue()


def _upload(client, headers, data=None, files=None):
    return client.post(f"{CMS}/media", headers=headers,
                       data=data or {"category": "home.about", "profile": "about"},
                       files=files or {"file": ("portrait.jpg", _jpeg(), "image/jpeg")})


def test_media_permissions_profiles_and_authentication(client, admin):
    _, headers = admin
    granted = set(client.get("/api/dashboard/session").json()["data"]["permissions"])
    assert {"cms.media.read", "cms.media.preview", "cms.media.upload",
            "cms.media.variants.generate"} <= granted
    assert client.get(f"{CMS}/media/profiles").status_code == 200
    profiles = client.get(f"{CMS}/media/profiles").json()["data"]
    assert {item["id"] for item in profiles["items"]} >= {
        "home-hero", "about", "services", "why-choose-us", "partners", "careers-hero",
        "contact-hero", "footer", "branding",
    }
    reader, reader_headers = make_reader(headers, ["cms.content.read"])
    assert reader.get(f"{CMS}/media/profiles").status_code == 403
    assert reader.get(f"{CMS}/media").status_code == 403
    assert _upload(reader, reader_headers).status_code == 403
    reader.close()
    assert client.post(f"{CMS}/media", headers={"Origin": ORIGIN},
                       files={"file": ("x.jpg", _jpeg(), "image/jpeg")},
                       data={"category": "home.about", "profile": "about"}).status_code == 403
    assert client.post(f"{CMS}/media", headers=headers | {"Origin": "https://invalid.example"},
                       files={"file": ("x.jpg", _jpeg(), "image/jpeg")},
                       data={"category": "home.about", "profile": "about"}).status_code == 403


def test_upload_optimization_dedup_preview_and_search(client, admin):
    seed_cms()
    _, headers = admin
    response = _upload(client, headers)
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    assert data["media"]["originalFilename"] == "portrait.jpg"
    assert data["media"]["mimeType"] == "image/jpeg"
    assert data["profile"] == "about"
    assert {item["type"] for item in data["variants"]} == {"desktop", "mobile", "thumbnail"}
    assert all(item["src"].startswith("/images/about/cms/") for item in data["variants"])
    assert "storageKey" not in data["media"] and "path" not in data["media"]
    source_id = data["media"]["id"]
    preview = client.get(f"{CMS}/media/{source_id}/preview")
    assert preview.status_code == 200
    assert preview.content == _jpeg()
    assert preview.headers["cache-control"] == "private, no-store"
    media_reader, reader_headers = make_reader(headers, ["cms.media.read"])
    assert media_reader.get(f"{CMS}/media/{source_id}/preview").status_code == 403
    media_reader.close()
    listed = client.get(f"{CMS}/media", params={"search": "portrait", "category": "home.about"})
    assert listed.status_code == 200
    assert listed.json()["data"]["total"] == 1
    duplicate = _upload(client, headers)
    assert duplicate.status_code == 201
    assert duplicate.json()["data"]["deduplicated"] is True
    assert {item["id"] for item in duplicate.json()["data"]["variants"]} == {
        item["id"] for item in data["variants"]
    }
    detail = client.get(f"{CMS}/media/{source_id}").json()["data"]
    assert sum(item["byteSize"] for item in detail["variants"]) > 0
    with session_factory()() as db:
        rows = db.execute(select(cms_media).where(cms_media.c.category == "home.about")).mappings().all()
        assert any(item["asset_role"] == "source" and item["storage_kind"] == "private_source" for item in rows)
        assert any(item["asset_role"] == "variant" and item["storage_kind"] == "public_volume" for item in rows)
        assert db.scalar(select(audit_logs.c.id).where(audit_logs.c.action == "cms.media.uploaded"))
    legacy = client.get(f"{CMS}/media", params={"search": "slide-01", "category": "home.hero"})
    assert legacy.status_code == 200
    assert legacy.json()["data"]["total"] == 2


def test_optional_mobile_source_is_persisted_in_variant_set(client, admin):
    seed_cms()
    _, headers = admin
    mobile_bytes = BytesIO()
    Image.new("RGBA", (600, 800), (20, 40, 80, 100)).save(mobile_bytes, format="PNG")
    response = _upload(client, headers,
                       files={"file": ("desktop.jpg", _jpeg(), "image/jpeg"),
                              "mobile_image": ("mobile.png", mobile_bytes.getvalue(), "image/png")})
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    mobile_variant = next(item for item in data["variants"] if item["type"] == "mobile")
    with session_factory()() as db:
        row = db.execute(select(cms_media_variants).where(
            cms_media_variants.c.variant_media_id == mobile_variant["id"])).mappings().one()
        assert row["mobile_source_media_id"]


def test_invalid_uploads_and_profile_category_mismatch(client, admin):
    seed_cms()
    _, headers = admin
    invalid = _upload(client, headers, files={"file": ("file.svg", b"<svg/>", "image/svg+xml")})
    assert invalid.status_code == 422
    spoofed = _upload(client, headers, files={"file": ("file.jpg", _jpeg(), "image/png")})
    assert spoofed.status_code == 422
    wrong_profile = _upload(client, headers, data={"category": "home.about", "profile": "contact-hero"})
    assert wrong_profile.status_code == 422


def test_regeneration_is_immutable_and_content_reference_is_revisioned(client, admin):
    seed_cms()
    actor_id, headers = admin
    uploaded = _upload(client, headers).json()["data"]
    source_id = uploaded["media"]["id"]
    before = current_content(client)
    draft = before["draftContent"]["sections"]["home.about"]
    desktop = next(item for item in uploaded["variants"] if item["type"] == "desktop")
    image = draft["images"][0]["image"]["desktop"]
    image.update(media_id=desktop["id"], src=desktop["src"], width=desktop["width"], height=desktop["height"])
    response = client.put(f"{CMS}/sections/home.about", headers=headers,
                          json={"lockVersion": before["lockVersion"], "content": draft})
    assert response.status_code == 200, response.text
    after = current_content(client)
    assert after["published"]["id"] == before["published"]["id"]
    assert after["draft"]["id"] != before["draft"]["id"]
    usage = client.get(f"{CMS}/media/{desktop['id']}/usage").json()["data"]["items"]
    assert any(item["isDraft"] and not item["isPublished"] for item in usage)

    regenerated = client.post(f"{CMS}/media/{source_id}/variants/regenerate", headers=headers,
                              json={"profile": "about", "focalX": 0.7, "focalY": 0.4})
    assert regenerated.status_code == 200, regenerated.text
    new_variant_ids = {item["id"] for item in regenerated.json()["data"]["variants"]}
    assert new_variant_ids.isdisjoint({item["id"] for item in uploaded["variants"]})
    assert current_content(client)["published"]["id"] == before["published"]["id"]
    new_variant_row_id = regenerated.json()["data"]["variants"][0]["variantId"]
    with pytest.raises(DBAPIError, match="CMS revisions are immutable"):
        with session_factory()() as db, db.begin():
            db.execute(cms_media_variants.update().where(cms_media_variants.c.id == new_variant_row_id)
                       .values(focal_x=0.9))
    with session_factory()() as db:
        upload_event = db.execute(select(audit_logs).where(
            audit_logs.c.action == "cms.media.uploaded")).mappings().first()
        assert upload_event["actor_id"] == actor_id
        assert upload_event["details"]["category"] == "home.about"
        assert db.scalar(select(cms_revisions.c.id).where(
            cms_revisions.c.id == after["draft"]["id"])) is not None
        published = db.scalar(select(cms_content.c.published_revision_id).where(
            cms_content.c.content_key == "foodcom-site"))
        assert published == before["published"]["id"]

