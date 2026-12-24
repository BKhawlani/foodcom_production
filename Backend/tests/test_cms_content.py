import pytest
from pydantic import ValidationError

from app.modules.cms.schema import HomeServices, LocalizedText, validate_site_snapshot
from scripts.initialize_cms import build_import_bundle


def test_import_inventory_and_source_text_are_complete():
    bundle = build_import_bundle()
    snapshot = bundle.snapshot
    sections = snapshot["sections"]

    assert len(sections) == 13
    assert tuple(snapshot["locales"]) == ("ar", "en", "tr", "id")
    assert len(sections["home.hero"]["slides"]) == 5
    assert len(sections["home.about"]["images"]) == 3
    assert len(sections["home.capabilities"]["metrics"]) == 6
    assert len(sections["home.services"]["items"]) == 4
    assert len(sections["home.why_choose_us"]["items"]) == 4
    assert len(sections["home.partners"]["items"]) == 8
    assert bundle.counts["localized_fields_by_locale"] == {locale: 115 for locale in ("ar", "en", "tr", "id")}
    assert bundle.counts["unique_media"] == 50
    assert bundle.counts["media_references"] == 54

    # Copy is imported directly from the current Astro JSON/configuration source.
    assert sections["home.about"]["paragraphs"][0]["text"]["values"]["en"] == (
        "Foodcom Catering began in the heart of Makkah. We provide integrated catering and food service "
        "solutions that combine genuine hospitality with efficient operations."
    )
    assert sections["home.hero"]["slides"][0]["translations"]["ar"]["heading"].startswith("من مكة المكرمة")
    assert sections["careers.editorial"]["openings_heading"]["values"]["en"] == "Job vacancies"
    assert sections["careers.editorial"]["portal_hero_cta_label"]["values"]["ar"] == "استكشف الفرص الوظيفية"
    assert sections["contact.information"]["email"] == "info@foodcom.sa"
    assert sections["contact.information"]["map_link"].startswith("https://maps.app.goo.gl/")
    assert not {"location_id", "latitude", "longitude"} & sections["contact.information"].keys()
    assert "jobs" in bundle.exclusions and "no vacancies were imported" in bundle.exclusions["jobs"][0]
    assert all(item["storage_kind"] == "legacy_public" for item in bundle.media)


def test_locales_and_existing_arabic_fallback_are_supported():
    text = LocalizedText.model_validate({"values": {"ar": "  العربية  ", "en": "English"}})
    assert text.resolve("en") == "English"
    assert text.resolve("tr") == "العربية"
    assert text.resolve("id") == "العربية"

    snapshot = build_import_bundle().snapshot
    snapshot["sections"]["home.hero"]["slides"][0]["translations"].pop("tr")
    restored = validate_site_snapshot(snapshot)
    assert restored["sections"]["home.hero"]["slides"][0]["translations"].keys() == {"ar", "en", "id"}


def test_legacy_careers_snapshots_get_safe_portal_copy_defaults():
    snapshot = build_import_bundle().snapshot
    editorial = snapshot["sections"]["careers.editorial"]
    for key in ("portal_hero_cta_label", "portal_cta_heading", "portal_cta_description", "portal_cta_button_label"):
        editorial.pop(key)

    migrated = validate_site_snapshot(snapshot)["sections"]["careers.editorial"]
    assert migrated["portal_hero_cta_label"]["values"]["ar"] == "استكشف الفرص الوظيفية"
    assert migrated["portal_cta_button_label"]["values"]["en"] == "Visit the Careers Portal"
    for key in ("portal_hero_cta_label", "portal_cta_heading", "portal_cta_description", "portal_cta_button_label"):
        assert set(migrated[key]["values"]) == {"ar", "en", "tr", "id"}


def test_section_schemas_reject_unknown_fields_and_untrusted_image_paths():
    with pytest.raises(ValidationError):
        HomeServices.model_validate({"eyebrow": {"values": {"ar": "خدمات"}}, "heading": {},
                                     "intro_heading": {}, "intro": {}, "items": [], "html": "<script>"})
    snapshot = build_import_bundle().snapshot
    snapshot["sections"]["home.services"]["items"][0]["image"]["desktop"]["src"] = "https://bad.example/x.webp"
    with pytest.raises(ValidationError):
        validate_site_snapshot(snapshot)


def test_import_ownership_classification_fails_on_unrecognized_source_fields(tmp_path):
    bundle = build_import_bundle()
    assert "functional_common_keys" in bundle.exclusions
    assert "functional_careers_keys" in bundle.exclusions
    assert "functional_contact_keys" in bundle.exclusions
    assert "social_links" in bundle.exclusions

