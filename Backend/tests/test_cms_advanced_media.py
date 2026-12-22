from io import BytesIO

from PIL import Image
from sqlalchemy import select

from app.database import session_factory
from app.database_schema import cms_media_variants
from tests.test_cms_api import CMS, current_content, seed_cms


def image_bytes(size, color):
    data = BytesIO()
    Image.new("RGB", size, color).save(data, format="PNG")
    return data.getvalue()


def test_explicit_mobile_selection_crop_regeneration_and_revision_safety(client, admin):
    seed_cms()
    _, headers = admin
    original = image_bytes((1400, 1000), "navy")
    uploaded = client.post(f"{CMS}/media", headers=headers,
        data={"category": "home.services", "profile": "services"},
        files={"file": ("original.png", original, "image/png"),
               "mobile_image": ("mobile.png", image_bytes((900, 1200), "green"), "image/png")})
    assert uploaded.status_code == 201, uploaded.text
    first = uploaded.json()["data"]
    source = first["media"]["id"]
    before = current_content(client)
    with session_factory()() as db:
        mobile_id = db.scalar(select(cms_media_variants.c.mobile_source_media_id).where(
            cms_media_variants.c.variant_media_id == first["variants"][0]["id"]))
    assert mobile_id
    settings = {"profile": "services", "focalX": 0.7, "focalY": 0.4,
                "crop": {"x": 0.1, "y": 0.1, "width": 0.7, "height": 0.7},
                "mobileFocalX": 0.3, "mobileFocalY": 0.6, "mobileSourceMediaId": mobile_id}
    response = client.post(f"{CMS}/media/{source}/variants/regenerate", headers=headers, json=settings)
    assert response.status_code == 200, response.text
    second = response.json()["data"]
    assert {v["id"] for v in first["variants"]}.isdisjoint({v["id"] for v in second["variants"]})
    removed = client.post(f"{CMS}/media/{source}/variants/regenerate", headers=headers,
        json={**settings, "mobileSourceMediaId": None})
    assert removed.status_code == 200, removed.text
    third = removed.json()["data"]
    with session_factory()() as db:
        assert db.scalar(select(cms_media_variants.c.mobile_source_media_id).where(
            cms_media_variants.c.variant_media_id == third["variants"][0]["id"])) is None
    # An explicit base selects its exact historical mobile association, not a newer set.
    restored = client.post(f"{CMS}/media/{source}/variants/regenerate", headers=headers,
        json={"profile": "services", "baseVariantId": first["variants"][0]["id"]})
    assert restored.status_code == 200, restored.text
    with session_factory()() as db:
        assert db.scalar(select(cms_media_variants.c.mobile_source_media_id).where(
            cms_media_variants.c.variant_media_id == restored.json()["data"]["variants"][0]["id"])) == mobile_id
    detail = client.get(f"{CMS}/media/{source}").json()["data"]
    assert all(v["variantSetId"] for v in detail["variants"])
    for variant in first["variants"]:
        assert client.get(f"{CMS}/media/{source}/variants/{variant['id']}/preview").status_code == 200
    assert client.get(f"{CMS}/media/{source}/preview").content == original
    assert current_content(client) == before
    bad = client.post(f"{CMS}/media/{source}/variants/regenerate", headers=headers,
                     json={**settings, "mobileSourceMediaId": first["variants"][0]["id"]})
    assert bad.status_code == 422
    invalid_crop = client.post(f"{CMS}/media/{source}/variants/regenerate", headers=headers,
                              json={**settings, "crop": {"x": 0.9, "y": 0, "width": 0.5, "height": 1}})
    assert invalid_crop.status_code == 422
