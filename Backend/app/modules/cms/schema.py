"""Strict, presentation-shaped schema for the static Foodcom corporate site."""
from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, model_validator

LOCALES = ("ar", "en", "tr", "id")
Locale = Literal["ar", "en", "tr", "id"]
SECTION_KEYS = (
    "home.hero", "home.about", "home.capabilities", "home.services", "home.why_choose_us", "home.partners",
    "careers.hero", "careers.editorial", "contact.hero", "contact.editorial", "contact.information",
    "footer.editorial", "site.branding",
)


def _unique_values(values: list[Any], field: str) -> None:
    if len(values) != len(set(values)):
        raise ValueError(f"{field} identifiers must be unique")


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=False)


class LocalizedText(StrictModel):
    """Raw per-locale values; missing/blank values resolve through the Arabic fallback."""

    values: dict[Locale, StrictStr]

    @model_validator(mode="after")
    def require_arabic_fallback(self):
        if "ar" not in self.values:
            raise ValueError("localized text must include the Arabic fallback")
        return self

    def resolve(self, locale: Locale) -> str:
        return (self.values.get(locale) or "").strip() or self.values["ar"].strip()


class SrcsetCandidate(StrictModel):
    media_id: StrictStr = Field(pattern=r"^media-[a-f0-9]{64}$")
    src: StrictStr = Field(min_length=1, max_length=1024)
    width: StrictInt = Field(gt=0)


class MediaReference(StrictModel):
    media_id: StrictStr = Field(pattern=r"^media-[a-f0-9]{64}$")
    src: StrictStr = Field(min_length=1, max_length=1024)
    width: StrictInt | None = Field(default=None, gt=0)
    height: StrictInt | None = Field(default=None, gt=0)
    position: StrictStr | None = Field(default=None, max_length=80)
    sizes: StrictStr | None = Field(default=None, max_length=300)
    srcset: list[SrcsetCandidate] = Field(default_factory=list)

    @model_validator(mode="after")
    def local_image_paths_only(self):
        for source in [self.src, *(candidate.src for candidate in self.srcset)]:
            if not source.startswith("/images/") or ".." in source.split("/"):
                raise ValueError("CMS image references must remain under /images/")
        return self


class CmsImage(StrictModel):
    desktop: MediaReference | None = None
    mobile: MediaReference | None = None
    alt: LocalizedText
    decorative: StrictBool = False
    object_position: StrictStr | None = Field(default=None, max_length=80)
    mobile_breakpoint: StrictStr | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def has_an_image_variant(self):
        if self.desktop is None and self.mobile is None:
            raise ValueError("an image needs a desktop or mobile variant")
        return self


class HeroCopy(StrictModel):
    eyebrow: StrictStr
    heading: StrictStr
    description: StrictStr


class HeroSlide(StrictModel):
    id: StrictStr = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,63}$")
    enabled: StrictBool
    surface: Literal["dark", "primary", "secondary"]
    image: CmsImage
    translations: dict[Locale, HeroCopy]

    @model_validator(mode="after")
    def four_locale_copy(self):
        if "ar" not in self.translations:
            raise ValueError("hero slide copy must define Arabic fallback content")
        return self

    def copy_for(self, locale: Locale) -> HeroCopy:
        return self.translations.get(locale, self.translations["ar"])


class HomeHero(StrictModel):
    slides: list[HeroSlide] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_slide_ids(self):
        ids = [slide.id for slide in self.slides]
        if len(ids) != len(set(ids)):
            raise ValueError("hero slide identifiers must be unique")
        return self


class TextEntry(StrictModel):
    id: StrictStr = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    text: LocalizedText


class AboutImage(StrictModel):
    id: StrictStr = Field(pattern=r"^[a-z0-9-]{1,32}$")
    image: CmsImage


class HomeAbout(StrictModel):
    eyebrow: LocalizedText
    heading: LocalizedText
    paragraphs: list[TextEntry] = Field(min_length=1)
    images: list[AboutImage] = Field(min_length=1)

    @model_validator(mode="after")
    def stable_collection_ids(self):
        _unique_values([item.id for item in self.paragraphs], "paragraph")
        _unique_values([item.id for item in self.images], "about image")
        return self


class Metric(StrictModel):
    id: StrictStr = Field(pattern=r"^[a-z][a-z0-9-]{0,63}$")
    value: StrictInt | StrictStr
    label: LocalizedText
    unit: LocalizedText | None = None
    spoken_unit: LocalizedText | None = None


class HomeCapabilities(StrictModel):
    eyebrow: LocalizedText
    heading: LocalizedText
    intro: LocalizedText
    metrics: list[Metric] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_metric_ids(self):
        _unique_values([item.id for item in self.metrics], "metric")
        return self


class ServiceItem(StrictModel):
    id: StrictStr = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    title: LocalizedText
    description: LocalizedText
    image: CmsImage


class HomeServices(StrictModel):
    eyebrow: LocalizedText
    heading: LocalizedText
    intro_heading: LocalizedText
    intro: LocalizedText
    items: list[ServiceItem] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_service_ids(self):
        _unique_values([item.id for item in self.items], "service")
        return self


class AdvantageItem(StrictModel):
    id: StrictStr = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    title: LocalizedText
    description: LocalizedText
    image: CmsImage


class HomeWhyChooseUs(StrictModel):
    eyebrow: LocalizedText
    heading: LocalizedText
    items: list[AdvantageItem] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_advantage_ids(self):
        _unique_values([item.id for item in self.items], "advantage")
        return self


class PartnerItem(StrictModel):
    id: StrictStr = Field(pattern=r"^partner-[0-9]{2}$")
    name: StrictStr = Field(min_length=1, max_length=250)
    order: StrictInt = Field(ge=0)
    enabled: StrictBool
    image: CmsImage


class HomePartners(StrictModel):
    eyebrow: LocalizedText
    heading: LocalizedText
    description: LocalizedText
    items: list[PartnerItem] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_partner_ids_and_order(self):
        _unique_values([item.id for item in self.items], "partner")
        _unique_values([item.order for item in self.items], "partner order")
        return self


class CareersEditorial(StrictModel):
    seo_description: LocalizedText
    hero_heading: LocalizedText
    hero_intro: LocalizedText
    workplace_heading: LocalizedText
    workplace_paragraphs: list[LocalizedText] = Field(min_length=1)
    openings_heading: LocalizedText
    openings_intro: LocalizedText
    application_heading: LocalizedText
    application_intro: LocalizedText
    portal_hero_cta_label: LocalizedText = Field(default_factory=lambda: LocalizedText(values={
        "ar": "استكشف الفرص الوظيفية", "en": "Explore career opportunities",
        "tr": "Kariyer fırsatlarını keşfedin", "id": "Jelajahi peluang karier",
    }))
    portal_cta_heading: LocalizedText = Field(default_factory=lambda: LocalizedText(values={
        "ar": "انضم إلى فودكوم", "en": "Build your career with Foodcom",
        "tr": "Foodcom’da kariyerinize yön verin", "id": "Bangun karier Anda bersama Foodcom",
    }))
    portal_cta_description: LocalizedText = Field(default_factory=lambda: LocalizedText(values={
        "ar": "اكتشف الفرص المناسبة لك وانضم إلى فريق يساهم في تطوير قطاع خدمات الطعام.",
        "en": "Explore opportunities that fit your ambitions and join a team advancing food services.",
        "tr": "Hedeflerinize uygun fırsatları keşfedin ve yiyecek hizmetleri sektörünü geliştiren ekibimize katılın.",
        "id": "Temukan peluang yang sesuai dengan tujuan Anda dan bergabunglah dengan tim yang memajukan layanan pangan.",
    }))
    portal_cta_button_label: LocalizedText = Field(default_factory=lambda: LocalizedText(values={
        "ar": "زيارة بوابة الوظائف", "en": "Visit the Careers Portal",
        "tr": "Kariyer Portalını ziyaret edin", "id": "Kunjungi Portal Karier",
    }))


class ContactEditorial(StrictModel):
    title: LocalizedText
    description: LocalizedText
    intro: LocalizedText
    details_heading: LocalizedText
    location_heading: LocalizedText
    form_heading: LocalizedText
    form_intro: LocalizedText


class ContactInformation(StrictModel):
    email: StrictStr = Field(pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    phone: StrictStr = Field(pattern=r"^\+[0-9]{7,15}$")
    address: LocalizedText
    postal_code: StrictStr = Field(min_length=1, max_length=24)
    map_link: StrictStr = Field(pattern=r"^https://")
    location_name: LocalizedText


class FooterEditorial(StrictModel):
    slogan_first: LocalizedText
    slogan_second: LocalizedText
    cta_message: LocalizedText
    cta_action: LocalizedText
    copyright: LocalizedText
    mina_image: CmsImage


class SiteBranding(StrictModel):
    company_name: LocalizedText
    logo: CmsImage


SECTION_SCHEMAS: dict[str, type[BaseModel]] = {
    "home.hero": HomeHero,
    "home.about": HomeAbout,
    "home.capabilities": HomeCapabilities,
    "home.services": HomeServices,
    "home.why_choose_us": HomeWhyChooseUs,
    "home.partners": HomePartners,
    "careers.hero": CmsImage,
    "careers.editorial": CareersEditorial,
    "contact.hero": CmsImage,
    "contact.editorial": ContactEditorial,
    "contact.information": ContactInformation,
    "footer.editorial": FooterEditorial,
    "site.branding": SiteBranding,
}

MAX_CONTENT_TEXT_LENGTH = 12000
UNSAFE_MARKUP = re.compile(r"<\s*(?:/?\s*[a-z!][^>]*|!--)|\b(?:javascript|vbscript)\s*:|data\s*:\s*text/html", re.I)


class SnapshotHeader(StrictModel):
    schema_version: Literal[1]
    locales: tuple[Locale, Locale, Locale, Locale]
    sections: dict[str, Any]


def validate_site_snapshot(value: dict[str, Any]) -> dict[str, Any]:
    """Validate root, exact section inventory, and every section's explicit field schema."""
    def validate_plain_text(node: Any, path: str = "") -> None:
        if isinstance(node, str):
            if len(node) > MAX_CONTENT_TEXT_LENGTH:
                raise ValueError(f"text exceeds {MAX_CONTENT_TEXT_LENGTH} characters at {path}")
            if "\x00" in node or UNSAFE_MARKUP.search(node):
                raise ValueError(f"markup or executable content is not allowed at {path}")
        elif isinstance(node, dict):
            for key, child in node.items():
                validate_plain_text(child, f"{path}.{key}" if path else str(key))
        elif isinstance(node, list):
            for index, child in enumerate(node):
                validate_plain_text(child, f"{path}.{index}")

    validate_plain_text(value)
    header = SnapshotHeader.model_validate(value)
    if header.locales != LOCALES:
        raise ValueError(f"locales must be ordered as {', '.join(LOCALES)}")
    if set(header.sections) != set(SECTION_KEYS):
        missing = sorted(set(SECTION_KEYS) - set(header.sections))
        extra = sorted(set(header.sections) - set(SECTION_KEYS))
        raise ValueError(f"section inventory mismatch (missing={missing}, extra={extra})")
    sections = {
        key: SECTION_SCHEMAS[key].model_validate(header.sections[key]).model_dump(mode="json")
        for key in SECTION_KEYS
    }
    return {"schema_version": 1, "locales": list(LOCALES), "sections": sections}


def iter_media_references(snapshot: dict[str, Any]):
    """Yield immutable field paths and media IDs for referentially-integrity-backed image links."""
    def walk(value: Any, path: str):
        if isinstance(value, dict):
            if "media_id" in value and "src" in value:
                yield path, value["media_id"], value["src"]
            for key, child in value.items():
                yield from walk(child, f"{path}.{key}" if path else key)
        elif isinstance(value, list):
            for index, child in enumerate(value):
                yield from walk(child, f"{path}.{index}")

    for section, data in snapshot["sections"].items():
        yield from walk(data, section)


def media_id_for_path(path: str) -> str:
    import hashlib

    return "media-" + hashlib.sha256(path.encode("utf-8")).hexdigest()

