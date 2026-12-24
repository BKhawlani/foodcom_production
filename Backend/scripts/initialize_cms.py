"""Validate and idempotently seed the first published corporate-site CMS snapshot."""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import insert, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.engine import Connection

from app.database_schema import cms_content, cms_media, cms_revision_media, cms_revisions
from app.modules.cms.schema import LOCALES, iter_media_references, media_id_for_path, validate_site_snapshot
from app.database import new_id

WORKSPACE = Path(__file__).resolve().parents[2]
DEFAULT_WEBSITE = WORKSPACE / "Foodcom_website"
CONTENT_DIRS = {locale: Path("content") / locale for locale in LOCALES}
MEDIA_CATEGORIES = (
    ("/images/home/hero/", "home.hero"), ("/images/about/", "home.about"),
    ("/images/services/", "home.services"), ("/images/why-ikram/", "home.why_choose_us"),
    ("/images/partners/", "home.partners"), ("/images/careers/", "careers.hero"),
    ("/images/contact/", "contact.hero"), ("/images/footer/", "footer.editorial"),
    ("/images/brand/", "site.branding"),
)

# Every common.json key must be assigned to active editorial copy, functional UI, or explicitly
# inactive historical copy. Unknown additions stop import until their ownership is decided.
COMMON_EDITORIAL = {
    "companyName", "footerMinaAlt", "footerCtaMessage", "footerCtaAction", "footerAddress",
    "footerSloganFirst", "footerSloganSecond", "footerCopyright", "careersPreviewDescription",
    "aboutEyebrow", "aboutHeading", "aboutIntroduction", "aboutCommitment", "aboutAmbition",
    "aboutImageAlt", "aboutPlatingAlt", "aboutSpicesAlt", "capabilitiesLabel", "capabilitiesHeading",
    "capabilitiesIntro", "metricDailyMeals", "metricAnnualMeals", "metricPilgrims", "metricKitchenArea",
    "metricStorageArea", "metricContinuity", "metricAreaUnit", "metricAreaUnitSpoken", "servicesLabel",
    "servicesEyebrow", "servicesHeading", "servicesIntro", "serviceHajjTitle", "serviceHajjDescription",
    "serviceHajjAlt", "serviceHotelTitle", "serviceHotelDescription", "serviceHotelAlt", "serviceKitchensTitle",
    "serviceKitchensDescription", "serviceKitchensAlt", "serviceMealsTitle", "serviceMealsDescription",
    "serviceMealsAlt", "whyHeading", "whyEyebrow", "whyQualityTitle", "whyQualityDescription", "whyQualityAlt",
    "whyCuisinesTitle", "whyCuisinesDescription", "whyCuisinesAlt", "whyEquipmentTitle",
    "whyEquipmentDescription", "whyEquipmentAlt", "whySeasonsTitle", "whySeasonsDescription", "whySeasonsAlt",
    "partnersHeading", "partnersEyebrow", "partnersDescription", "footerSloganFirst", "footerSloganSecond",
}
COMMON_FUNCTIONAL = {
    "footerAbout", "footerPrivacy", "comingSoon", "returnHome", "languageNavigationLabel", "mainNavigation",
    "menu", "skipToContent", "navAbout", "navCareers", "navContact", "partnersPause", "partnersResume",
    "servicesNext",
}
COMMON_INACTIVE = {
    "careersPreviewHeading", "contactPreviewHeading", "contactPreviewDescription", "contactPreviewEmailIntro",
    "heroEyebrow", "heroHeading", "heroDescription",
}
CAREERS_EDITORIAL = {
    "hero", "intro", "life", "lifeFirst", "lifeSecond", "openings", "openingsIntro", "application", "applicationIntro",
    "portalHeroCta", "portalCtaHeading", "portalCtaDescription", "portalCtaButton",
}
CAREERS_FUNCTIONAL = {
    "empty", "emptyCopy", "jobsLoading", "jobsUnavailable", "general", "name", "email", "phone",
    "checkingAvailability", "phoneHelp", "preferred", "nationality", "country", "city", "currentResidence",
    "regionSearch", "residenceSearch", "noRegions", "invalidRegion", "resume", "drop", "choose", "replace",
    "remove", "consent", "submit", "unavailable", "required", "invalidEmail", "invalidPhone", "oneFile",
    "invalidType", "invalidSize", "invalidPdf", "tooManyPages", "pageImagesTooLarge", "preparing", "verifying",
    "invalidRequest", "serviceUnavailable", "verificationFailed", "conflict", "requestTooLarge",
    "invalidApplication", "rateLimited", "syntheticNotice", "maxPages", "submitting", "success",
    "successMessage", "successClosing", "applicationReference", "offline", "errorHeading", "failed", "retry",
    "jobId", "department", "location", "employment", "viewDetails", "closeDetails", "apply", "invalidConsent",
    "maxSize",
}
CONTACT_EDITORIAL = {"title", "description", "intro", "details", "location", "form", "formIntro"}
CONTACT_FUNCTIONAL = {
    "email", "phone", "address", "directions", "fullName", "company", "emailField", "phoneField", "phoneHint",
    "category", "choose", "message", "submit", "sending", "successTitle", "success", "errorTitle", "invalid",
    "rateLimit", "verification", "unavailable", "conflict", "noScript", "categories", "errors", "mapTitle", "mapUi",
}


@dataclass
class ImportBundle:
    snapshot: dict[str, Any]
    media: list[dict[str, Any]]
    exclusions: dict[str, list[str]]
    counts: dict[str, Any]


class SourceError(ValueError):
    pass


def read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise SourceError(f"Could not read valid UTF-8 JSON: {path}") from error


def require_exact_keys(value: Any, expected: set[str], source: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise SourceError(f"{source} must contain a JSON object")
    actual = set(value)
    if actual != expected:
        raise SourceError(f"{source} key mismatch; missing={sorted(expected-actual)}, unsupported={sorted(actual-expected)}")
    return value


def localized(common: dict[str, dict[str, Any]], key: str) -> dict[str, Any]:
    values = {locale: common[locale][key] for locale in LOCALES if key in common[locale]}
    if "ar" not in values or any(not isinstance(value, str) for value in values.values()):
        raise SourceError(f"Invalid localized source field: {key}")
    return {"values": values}


def localize_field(locales: dict[str, dict[str, Any]], key: str) -> dict[str, Any]:
    return {"values": {locale: locales[locale][key] for locale in LOCALES}}


def extract_ts_array(source: str, declaration: str, ending: str) -> str:
    start = source.find(declaration)
    if start < 0:
        raise SourceError(f"Unsupported TypeScript source: missing {declaration.strip()}")
    start += len(declaration)
    stop = source.find(ending, start)
    if stop < 0:
        raise SourceError(f"Unsupported TypeScript source: missing array ending {ending.strip()}")
    return source[start:stop]


def ensure_list_rows(segment: str, rows: list[re.Match[str]], source: str) -> None:
    cursor = 0
    for row in rows:
        if segment[cursor:row.start()].strip(" \t\r\n,"):
            raise SourceError(f"Unrecognized configuration in {source}: {segment[cursor:row.start()].strip()}")
        cursor = row.end()
    if segment[cursor:].strip(" \t\r\n,"):
        raise SourceError(f"Unrecognized configuration in {source}: {segment[cursor:].strip()}")


def parse_config_image(source: str, variable: str, base: str = "") -> dict[str, Any]:
    match = re.search(rf"export const {re.escape(variable)}\s*=\s*\{{", source)
    if not match:
        raise SourceError(f"Unsupported image configuration: {variable}")
    open_brace = source.find("{", match.start())
    depth, close_brace = 0, -1
    for index in range(open_brace, len(source)):
        if source[index] == "{": depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                close_brace = index
                break
    if close_brace < 0:
        raise SourceError(f"Unclosed image configuration: {variable}")
    block = source[open_brace + 1:close_brace]
    result: dict[str, Any] = {}
    for variant in ("desktop", "mobile"):
        child = re.search(rf"{variant}:\s*\{{([^{{}}]*)\}}", block, re.S)
        if not child:
            raise SourceError(f"Missing {variant} image configuration: {variable}")
        props = child.group(1)
        values: dict[str, Any] = {}
        for key in ("src", "srcset", "sizes"):
            prop = re.search(rf"{key}:\s*([\"'`])(.+?)\1\s*,?\s*(?://[^\n]*)?", props)
            if prop:
                values[key] = prop.group(2).replace("${base}", base)
        for key in ("width", "height"):
            prop = re.search(rf"{key}:\s*(\d+)", props)
            if prop: values[key] = int(prop.group(1))
        consumed = set()
        for key in ("src", "srcset", "sizes", "width", "height"):
            consumed.update(m.start() for m in re.finditer(rf"{key}:\s*", props))
        recognized = re.sub(r"//[^\n]*", "", props)
        recognized = re.sub(r"\b(?:src|srcset|sizes):\s*[\"'`].*?[\"'`]", "", recognized, flags=re.S)
        recognized = re.sub(r"\b(?:width|height):\s*\d+", "", recognized)
        if recognized.strip(" \t\r\n,"):
            raise SourceError(f"Unsupported image configuration fields in {variable}.{variant}: {recognized.strip()}")
        result[variant] = values
    return result


def parse_srcset(value: str) -> list[tuple[str, int]]:
    candidates = []
    for entry in filter(None, (part.strip() for part in value.split(","))):
        match = re.fullmatch(r"(/images/[A-Za-z0-9_./-]+)\s+(\d+)w", entry)
        if not match:
            raise SourceError(f"Unsupported image srcset item: {entry}")
        candidates.append((match.group(1), int(match.group(2))))
    return candidates


def build_import_bundle(website_root: Path = DEFAULT_WEBSITE) -> ImportBundle:
    website_root = website_root.resolve()
    source_root = website_root / "src"
    public_root = website_root / "public"
    common = {locale: read_json(source_root / CONTENT_DIRS[locale] / "common.json") for locale in LOCALES}
    for locale in LOCALES:
        keys = set(common[locale])
        classified = COMMON_EDITORIAL | COMMON_FUNCTIONAL | COMMON_INACTIVE
        if keys != classified:
            raise SourceError(f"common.json {locale} ownership mismatch; unclassified={sorted(keys-classified)}, missing={sorted(classified-keys)}")
    common_keys = set(common["ar"])
    if any(set(common[locale]) != common_keys for locale in LOCALES):
        raise SourceError("common.json locale keys differ; import will not silently lose locale fields")

    career_copy = {locale: read_json(source_root / CONTENT_DIRS[locale] / "careers.json") for locale in LOCALES}
    for locale in LOCALES:
        keys = set(career_copy[locale])
        if keys != CAREERS_EDITORIAL | CAREERS_FUNCTIONAL:
            raise SourceError(f"careers.json {locale} key ownership mismatch; unclassified={sorted(keys-(CAREERS_EDITORIAL|CAREERS_FUNCTIONAL))}")
    if any(set(career_copy[locale]) != set(career_copy["ar"]) for locale in LOCALES):
        raise SourceError("careers.json locale keys differ")

    contact_copy = {locale: read_json(source_root / CONTENT_DIRS[locale] / "contact.json") for locale in LOCALES}
    for locale in LOCALES:
        keys = set(contact_copy[locale])
        if keys != CONTACT_EDITORIAL | CONTACT_FUNCTIONAL:
            raise SourceError(f"contact.json {locale} key ownership mismatch; unclassified={sorted(keys-(CONTACT_EDITORIAL|CONTACT_FUNCTIONAL))}")
    if any(set(contact_copy[locale]) != set(contact_copy["ar"]) for locale in LOCALES):
        raise SourceError("contact.json locale keys differ")

    hero_copy: dict[str, dict[str, Any]] = {}
    hero_labels_excluded = None
    for locale in LOCALES:
        source = require_exact_keys(read_json(source_root / CONTENT_DIRS[locale] / "hero.json"), {"labels", "slides"}, f"hero.json {locale}")
        labels = require_exact_keys(source["labels"], {"carousel", "previous", "next", "pause", "play"}, f"hero labels {locale}")
        if hero_labels_excluded is None: hero_labels_excluded = set(labels)
        elif set(labels) != hero_labels_excluded: raise SourceError("Hero functional labels differ across locales")
        hero_copy[locale] = source["slides"]

    media: dict[str, dict[str, Any]] = {}
    def asset(src: str, width: int | None = None, height: int | None = None, *, position: str | None = None,
              sizes: str | None = None, srcset: str | None = None) -> dict[str, Any]:
        if not src.startswith("/images/") or ".." in src.split("/"):
            raise SourceError(f"Image path must remain local under /images/: {src}")
        category = next((value for prefix, value in MEDIA_CATEGORIES if src.startswith(prefix)), None)
        if category is None:
            raise SourceError(f"Image path has no supported CMS media category: {src}")
        physical = (public_root / src.lstrip("/")).resolve()
        if not physical.is_relative_to(public_root.resolve()) or not physical.is_file():
            raise SourceError(f"Referenced image is missing or outside public/: {src}")
        identity = media_id_for_path(src)
        info = media.get(src)
        stat_result = physical.stat()
        if info is None:
            digest = hashlib.sha256(physical.read_bytes()).hexdigest()
            content_type = {".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                            ".png": "image/png", ".gif": "image/gif", ".svg": "image/svg+xml"}.get(
                                physical.suffix.lower(), mimetypes.guess_type(src)[0] or "application/octet-stream")
            media[src] = {
                "id": identity, "source_path": src, "storage_kind": "legacy_public",
                "original_filename": src.rsplit("/", 1)[-1], "category": category,
                "mime_type": content_type,
                "byte_size": stat_result.st_size, "sha256": digest, "width": width, "height": height,
            }
        else:
            if info["category"] != category:
                raise SourceError(f"Conflicting media category for {src}")
            if width and info["width"] and width != info["width"]: raise SourceError(f"Conflicting width metadata for {src}")
            if height and info["height"] and height != info["height"]: raise SourceError(f"Conflicting height metadata for {src}")
            if info["width"] is None: info["width"] = width
            if info["height"] is None: info["height"] = height
        candidates = []
        for candidate_path, candidate_width in parse_srcset(srcset or ""):
            candidate = asset(candidate_path, candidate_width)
            candidates.append({"media_id": candidate["media_id"], "src": candidate["src"], "width": candidate_width})
        result: dict[str, Any] = {"media_id": identity, "src": src}
        if width: result["width"] = width
        if height: result["height"] = height
        if position: result["position"] = position
        if sizes: result["sizes"] = sizes
        if candidates: result["srcset"] = candidates
        return result

    def image(desktop: dict[str, Any] | None, mobile: dict[str, Any] | None, alt: dict[str, Any], *, decorative: bool = False,
              object_position: str | None = None, mobile_breakpoint: str | None = None) -> dict[str, Any]:
        return {"desktop": desktop, "mobile": mobile, "alt": alt, "decorative": decorative,
                "object_position": object_position, "mobile_breakpoint": mobile_breakpoint}

    def common_text(key: str) -> dict[str, Any]: return localized(common, key)
    def locale_text(source: dict[str, dict[str, Any]], key: str) -> dict[str, Any]: return localize_field(source, key)

    sections: dict[str, Any] = {}

    # Homepage hero manifest order and per-locale hero copy are preserved.
    manifest = read_json(source_root / "content" / "hero-slides.json")
    if not isinstance(manifest, list): raise SourceError("hero-slides.json must be an ordered array")
    slides = []
    for item in manifest:
        item = require_exact_keys(item, {"id", "enabled", "surface", "image"}, "hero slide configuration")
        images = require_exact_keys(item["image"], {"desktop", "mobile"}, f"hero image {item['id']}")
        variants = {}
        for variant in ("desktop", "mobile"):
            config = require_exact_keys(images[variant], {"file", "position"}, f"hero {item['id']} {variant}")
            variants[variant] = asset(f"/images/home/hero/{config['file']}", position=config["position"])
        copy_by_locale = {}
        for locale in LOCALES:
            locale_slide = hero_copy[locale].get(item["id"])
            if locale_slide is None: raise SourceError(f"Missing {locale} hero copy for {item['id']}")
            require_exact_keys(locale_slide, {"eyebrow", "heading", "description"}, f"hero copy {locale}/{item['id']}")
            copy_by_locale[locale] = locale_slide
        slides.append({"id": item["id"], "enabled": item["enabled"], "surface": item["surface"],
                       "image": image(variants["desktop"], variants["mobile"], {"values": {locale: "" for locale in LOCALES}}, decorative=True),
                       "translations": copy_by_locale})
    manifest_ids = {slide["id"] for slide in slides}
    if any(set(hero_copy[locale]) != manifest_ids for locale in LOCALES):
        raise SourceError("Hero copy and hero slide configuration IDs do not match")
    sections["home.hero"] = {"slides": slides}

    # About photo geometry/order and service/advantage image configuration are read strictly from Astro source.
    about_source = (source_root / "components/sections/About.astro").read_text(encoding="utf-8")
    about_segment = extract_ts_array(about_source, "const photos = [", "] as const;")
    about_pattern = re.compile(r'\{\s*id:\s*"([0-9]+)",\s*alt:\s*"([A-Za-z0-9]+)",\s*desktop:\s*\[(\d+),\s*(\d+)\],\s*mobile:\s*\[(\d+),\s*(\d+)\]\s*\}')
    about_rows = list(about_pattern.finditer(about_segment)); ensure_list_rows(about_segment, about_rows, "About.astro photos")
    about_images = []
    for row in about_rows:
        image_id, alt_key, dw, dh, mw, mh = row.groups()
        base = f"/images/about/about-{image_id}"
        bp = "32rem" if image_id == "02" else "47.99rem"
        about_images.append({"id": image_id, "image": image(asset(base+"-"+"desktop.webp", int(dw), int(dh)),
            asset(base+"-"+"mobile.webp", int(mw), int(mh)), common_text(alt_key),
            object_position="center 56%" if image_id == "02" else None, mobile_breakpoint=bp)})
    sections["home.about"] = {
        "eyebrow": common_text("aboutEyebrow"), "heading": common_text("aboutHeading"),
        "paragraphs": [{"id": key.removeprefix("about").lower(), "text": common_text(key)} for key in
                       ("aboutIntroduction", "aboutCommitment", "aboutAmbition")],
        "images": about_images,
    }

    metrics = read_json(source_root / "content/operational-metrics.json")
    if not isinstance(metrics, list): raise SourceError("operational-metrics.json must be an ordered array")
    metric_items = []
    for item in metrics:
        require_exact_keys(item, {"id", "value", "label", "unit", "spokenUnit"} if "unit" in item else {"id", "value", "label"}, f"metric {item.get('id')}")
        metric = {"id": item["id"], "value": item["value"], "label": common_text(item["label"])}
        if "unit" in item:
            metric["unit"] = common_text(item["unit"])
            metric["spoken_unit"] = common_text(item["spokenUnit"])
        metric_items.append(metric)
    sections["home.capabilities"] = {"eyebrow": common_text("capabilitiesLabel"), "heading": common_text("capabilitiesHeading"),
        "intro": common_text("capabilitiesIntro"), "metrics": metric_items}

    service_source = (source_root / "config/services.ts").read_text(encoding="utf-8")
    service_segment = extract_ts_array(service_source, "export const serviceCatalog = [", "] as const;")
    service_pattern = re.compile(r'\{\s*id:\s*"([a-z0-9-]+)",\s*title:\s*"([A-Za-z0-9]+)",\s*description:\s*"([A-Za-z0-9]+)",\s*alt:\s*"([A-Za-z0-9]+)",\s*width:\s*(\d+)\s*\}')
    service_rows = list(service_pattern.finditer(service_segment)); ensure_list_rows(service_segment, service_rows, "services.ts serviceCatalog")
    service_items = []
    for row in service_rows:
        service_id, title_key, description_key, alt_key, width = row.groups(); width = int(width); height = width * 2 // 3
        service_items.append({"id": service_id, "title": common_text(title_key), "description": common_text(description_key),
            "image": image(asset(f"/images/services/{service_id}-desktop.webp", width, height),
                           asset(f"/images/services/{service_id}-mobile.webp", 540, 360), common_text(alt_key), mobile_breakpoint="36rem")})
    sections["home.services"] = {"eyebrow": common_text("servicesEyebrow"), "heading": common_text("servicesLabel"),
        "intro_heading": common_text("servicesHeading"), "intro": common_text("servicesIntro"), "items": service_items}

    why_source = (source_root / "components/sections/WhyChooseUs.astro").read_text(encoding="utf-8")
    why_segment = extract_ts_array(why_source, "const advantages = [", "] as const;")
    why_pattern = re.compile(r'\{\s*image:\s*"([a-z-]+)",\s*key:\s*"(why[A-Za-z]+)",\s*height:\s*(\d+),\s*mobileHeight:\s*(\d+),\s*focalPoint:\s*"([0-9% ]+)"\s*\}')
    why_rows = list(why_pattern.finditer(why_segment)); ensure_list_rows(why_segment, why_rows, "WhyChooseUs.astro advantages")
    why_items = []
    for row in why_rows:
        image_id, key, height, mobile_height, focal = row.groups()
        key_base = key
        for suffix in ("Title", "Description", "Alt"):
            key_base = key_base.removesuffix(suffix)
        why_items.append({"id": image_id, "title": common_text(key+"Title"), "description": common_text(key+"Description"),
            "image": image(asset(f"/images/why-ikram/{image_id}-desktop.webp", 720, int(height), position=focal),
                           asset(f"/images/why-ikram/{image_id}-mobile.webp", 320, int(mobile_height), position=focal),
                           common_text(key+"Alt"))})
    sections["home.why_choose_us"] = {"eyebrow": common_text("whyEyebrow"), "heading": common_text("whyHeading"), "items": why_items}

    partner_config = read_json(source_root / "content/partners.json")
    if not isinstance(partner_config, list): raise SourceError("partners.json must be an ordered array")
    partner_items = []
    for item in partner_config:
        require_exact_keys(item, {"name", "logo", "order", "enabled"}, "partner configuration")
        match = re.search(r"partner-([0-9]{2})\.[a-z0-9]+$", item["logo"])
        if not match: raise SourceError(f"Unsupported partner image identifier: {item['logo']}")
        alt = {"values": {locale: item["name"] for locale in LOCALES}}
        partner_items.append({"id": f"partner-{match.group(1)}", "name": item["name"], "order": item["order"], "enabled": item["enabled"],
            "image": image(asset(item["logo"]), None, alt)})
    partner_items.sort(key=lambda item: item["order"])
    sections["home.partners"] = {"eyebrow": common_text("partnersEyebrow"), "heading": common_text("partnersHeading"),
        "description": common_text("partnersDescription"), "items": partner_items}

    # Careers page copy is editorial only; vacancy records remain exclusively in ATS.
    careers_hero_cfg = parse_config_image((source_root / "config/careers.ts").read_text(encoding="utf-8"), "careerHero")
    sections["careers.hero"] = image(
        asset(careers_hero_cfg["desktop"]["src"], careers_hero_cfg["desktop"]["width"], careers_hero_cfg["desktop"]["height"],
              sizes=careers_hero_cfg["desktop"]["sizes"], srcset=careers_hero_cfg["desktop"]["srcset"]),
        asset(parse_srcset(careers_hero_cfg["mobile"]["srcset"])[-1][0], careers_hero_cfg["mobile"]["width"], careers_hero_cfg["mobile"]["height"],
              sizes=careers_hero_cfg["mobile"]["sizes"], srcset=careers_hero_cfg["mobile"]["srcset"]),
        {"values": {locale: "" for locale in LOCALES}}, decorative=True)
    sections["careers.editorial"] = {
        "seo_description": common_text("careersPreviewDescription"), "hero_heading": locale_text(career_copy, "hero"),
        "hero_intro": locale_text(career_copy, "intro"), "workplace_heading": locale_text(career_copy, "life"),
        "workplace_paragraphs": [locale_text(career_copy, key) for key in ("lifeFirst", "lifeSecond")],
        "openings_heading": locale_text(career_copy, "openings"), "openings_intro": locale_text(career_copy, "openingsIntro"),
        "application_heading": locale_text(career_copy, "application"), "application_intro": locale_text(career_copy, "applicationIntro"),
        "portal_hero_cta_label": locale_text(career_copy, "portalHeroCta"),
        "portal_cta_heading": locale_text(career_copy, "portalCtaHeading"),
        "portal_cta_description": locale_text(career_copy, "portalCtaDescription"),
        "portal_cta_button_label": locale_text(career_copy, "portalCtaButton"),
    }

    contact_config_source = (source_root / "config/contact.ts").read_text(encoding="utf-8").replace("${base}", "/images/contact")
    contact_hero_cfg = parse_config_image(contact_config_source, "contactHero")
    sections["contact.hero"] = image(
        asset(contact_hero_cfg["desktop"]["src"], contact_hero_cfg["desktop"]["width"], contact_hero_cfg["desktop"]["height"],
              sizes=contact_hero_cfg["desktop"]["sizes"], srcset=contact_hero_cfg["desktop"]["srcset"]),
        asset(parse_srcset(contact_hero_cfg["mobile"]["srcset"])[-1][0], contact_hero_cfg["mobile"]["width"], contact_hero_cfg["mobile"]["height"],
              sizes=contact_hero_cfg["mobile"]["sizes"], srcset=contact_hero_cfg["mobile"]["srcset"]),
        {"values": {locale: "" for locale in LOCALES}}, decorative=True)
    sections["contact.editorial"] = {
        "title": locale_text(contact_copy, "title"), "description": locale_text(contact_copy, "description"),
        "intro": locale_text(contact_copy, "intro"), "details_heading": locale_text(contact_copy, "details"),
        "location_heading": locale_text(contact_copy, "location"), "form_heading": locale_text(contact_copy, "form"),
        "form_intro": locale_text(contact_copy, "formIntro"),
    }

    company_source = (source_root / "config/company.ts").read_text(encoding="utf-8")
    def company_match(pattern: str, label: str) -> str:
        found = re.search(pattern, company_source)
        if not found: raise SourceError(f"Unsupported company configuration: {label}")
        return found.group(1)
    contact_phone = company_match(r'const mainPhone = "(\+[0-9]+)"', "phone")
    email = company_match(r'email:\s*"([^\"]+)"', "email")
    postal_code = company_match(r'postalCode:\s*"([^\"]+)"', "postal code")
    directions = company_match(r'directionsUrl:\s*"(https://[^\"]+)"', "directions URL")
    address_template = common_text("footerAddress")
    location_name = common_text("companyName")
    sections["contact.information"] = {"email": email, "phone": contact_phone, "address": address_template,
        "postal_code": postal_code, "map_link": directions, "location_name": location_name}

    footer_source = (source_root / "components/layout/Footer.astro").read_text(encoding="utf-8")
    footer_image = re.search(r'<source media="\(min-width: 48rem\)" srcset="(/images/[A-Za-z0-9_./-]+)"', footer_source)
    if not footer_image: raise SourceError("Footer photo reference was not found")
    sections["footer.editorial"] = {
        "slogan_first": common_text("footerSloganFirst"), "slogan_second": common_text("footerSloganSecond"),
        "cta_message": common_text("footerCtaMessage"), "cta_action": common_text("footerCtaAction"),
        "copyright": common_text("footerCopyright"),
        "mina_image": image(asset(footer_image.group(1), 960, 631), None, common_text("footerMinaAlt")),
    }

    logo = re.search(r'logo:\s*\{\s*src:\s*"(/images/[A-Za-z0-9_./-]+)",\s*width:\s*(\d+),\s*height:\s*(\d+)\s*\}', company_source)
    if not logo: raise SourceError("Company logo reference was not found")
    arabic_logo = company_match(r'logoLabel:\s*\{\s*ar:\s*"([^\"]+)"', "Arabic logo alt")
    latin_logo = company_match(r'latin:\s*"([^\"]+)"\s*\}', "Latin logo alt")
    sections["site.branding"] = {"company_name": common_text("companyName"), "logo": image(
        asset(logo.group(1), int(logo.group(2)), int(logo.group(3))), None,
        {"values": {locale: arabic_logo if locale == "ar" else latin_logo for locale in LOCALES}})}

    snapshot = validate_site_snapshot({"schema_version": 1, "locales": list(LOCALES), "sections": sections})
    refs = list(iter_media_references(snapshot))
    missing_assets = sorted({src for _, _, src in refs} - set(media))
    if missing_assets: raise SourceError(f"Snapshot references media without metadata rows: {missing_assets}")
    active_strings = _count_localized(snapshot)
    per_section = {key: _count_localized({"sections": {key: value}}) for key, value in snapshot["sections"].items()}
    exclusions = {
        "functional_common_keys": sorted(COMMON_FUNCTIONAL),
        "inactive_common_editorial_keys": sorted(COMMON_INACTIVE),
        "functional_careers_keys": sorted(CAREERS_FUNCTIONAL),
        "functional_contact_keys": sorted(CONTACT_FUNCTIONAL),
        "hero_functional_label_keys": sorted(hero_labels_excluded or set()),
        "jobs": ["careers API job openings remain ATS-managed; no vacancies were imported"],
        "contact_map_configuration": ["location IDs and map coordinates remain functional company.ts configuration"],
        "social_links": ["company.social is not configured in company.ts"],
    }
    ordered_count_key = {"home.hero": "slides", "home.about": "images", "home.capabilities": "metrics",
                        "home.services": "items", "home.why_choose_us": "items", "home.partners": "items"}
    counts = {"section_count": len(snapshot["sections"]), "localized_fields_by_locale": active_strings,
        "sections": per_section, "unique_media": len(media), "media_references": len(refs),
        "ordered_items": {key: len(snapshot["sections"][key][field]) for key, field in ordered_count_key.items()}}
    return ImportBundle(snapshot, sorted(media.values(), key=lambda value: value["source_path"]), exclusions, counts)


def _count_localized(value: Any) -> dict[str, int]:
    counts = {locale: 0 for locale in LOCALES}
    def walk(item: Any):
        if isinstance(item, dict):
            if set(item) == {"values"} and isinstance(item["values"], dict):
                for locale in item["values"]: counts[locale] += 1
            elif "ar" in item and set(item) <= set(LOCALES) and all(isinstance(child, dict) for child in item.values()):
                for locale, child in item.items():
                    counts[locale] += _text_leaf_count(child)
            else:
                for child in item.values(): walk(child)
        elif isinstance(item, list):
            for child in item: walk(child)
    walk(value)
    return counts


def _text_leaf_count(value: Any) -> int:
    if isinstance(value, str): return 1
    if isinstance(value, dict): return sum(_text_leaf_count(child) for child in value.values())
    if isinstance(value, list): return sum(_text_leaf_count(child) for child in value)
    return 0


def seed_database(connection: Connection, bundle: ImportBundle) -> dict[str, Any]:
    """Insert initial snapshot once. Existing CMS content is never updated by this routine."""
    connection.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('foodcom-cms-initial-import', 0))"))
    existing = connection.execute(select(cms_content.c.content_key).where(cms_content.c.content_key == "foodcom-site")).first()
    if existing:
        return {"status": "already-initialized", "content_key": "foodcom-site", "overwritten": False}

    revision_id = new_id()
    connection.execute(insert(cms_content).values(content_key="foodcom-site", schema_version=1,
        draft_revision_id=None, published_revision_id=None, lock_version=1, created_by=None, updated_by=None))
    connection.execute(insert(cms_revisions).values(id=revision_id, content_key="foodcom-site", revision_number=1,
        snapshot=bundle.snapshot, source="initial-import", created_by=None))
    connection.execute(update(cms_content).where(cms_content.c.content_key == "foodcom-site").values(
        draft_revision_id=revision_id, published_revision_id=revision_id))
    for item in bundle.media:
        connection.execute(pg_insert(cms_media).values(**item).on_conflict_do_nothing(index_elements=[cms_media.c.source_path]))
    ref_rows = [{"content_key": "foodcom-site", "revision_id": revision_id, "field_path": field_path, "media_id": media_id}
                for field_path, media_id, _ in iter_media_references(bundle.snapshot)]
    connection.execute(insert(cms_revision_media), ref_rows)
    return {"status": "initialized", "content_key": "foodcom-site", "revision_id": revision_id,
            "revision_number": 1, "published": True, "overwritten": False,
            "media_count": len(bundle.media), "media_reference_count": len(ref_rows)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="validate and report only (default)")
    mode.add_argument("--apply", action="store_true", help="insert the initial snapshot if CMS content does not exist")
    parser.add_argument("--confirm-production", action="store_true",
                        help="allow the one-time seed against APP_ENV=production after verifying the deployed baseline")
    parser.add_argument("--website-root", type=Path, default=DEFAULT_WEBSITE)
    args = parser.parse_args()

    bundle = build_import_bundle(args.website_root)
    report: dict[str, Any] = {"mode": "apply" if args.apply else "dry-run", "counts": bundle.counts,
        "media_source_paths": [item["source_path"] for item in bundle.media],
        "classified_exclusions": bundle.exclusions, "overwritten": False}
    if args.apply:
        from sqlalchemy import create_engine
        from app.config import get_settings

        settings = get_settings()
        from sqlalchemy.engine import make_url

        database = make_url(settings.database_url.get_secret_value()).database
        if database != "recruitment_test" and not (settings.app_env == "production" and args.confirm_production):
            parser.error("--apply requires recruitment_test or APP_ENV=production with --confirm-production")
        if args.confirm_production and settings.app_env != "production":
            parser.error("--confirm-production is accepted only with APP_ENV=production")
        engine = create_engine(settings.database_url.get_secret_value(), pool_pre_ping=True, hide_parameters=True)
        try:
            with engine.begin() as connection:
                report["database"] = seed_database(connection, bundle)
        finally:
            engine.dispose()
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
