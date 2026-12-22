"""Versioned renditions grounded in the current Astro image slots and breakpoints."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Rendition:
    kind: str
    width: int
    height: int | None = None
    crop: bool = False
    output: str = "WEBP"
    quality: int = 84


@dataclass(frozen=True)
class Profile:
    key: str
    categories: tuple[str, ...]
    renditions: tuple[Rendition, ...]
    min_width: int
    min_height: int
    lossless: bool = False
    allow_transparency: bool = True
    crop: bool = False
    version: int = 1
    slot_id: str | None = None


# The breakpoints mirror the current `<source>` rules: 47.99rem heroes,
# 32rem About image 02, 36rem Services, and 63.99rem Why Choose Us.
PROFILES = {
    "home-hero": Profile("home-hero", ("home.hero",), (
        Rendition("desktop", 1200), Rendition("desktop", 1920),
        Rendition("mobile", 560), Rendition("mobile", 950),
        Rendition("thumbnail", 320),), 1200, 800),
    "about": Profile("about", ("home.about",), (
        Rendition("desktop", 1200), Rendition("mobile", 480), Rendition("thumbnail", 320),), 480, 480),
    "services": Profile("services", ("home.services",), (
        Rendition("desktop", 1080, 720, crop=True), Rendition("tablet", 720, 480, crop=True),
        Rendition("mobile", 540, 360, crop=True), Rendition("thumbnail", 320, 213, crop=True),), 540, 360, crop=True),
    "why-choose-us": Profile("why-choose-us", ("home.why_choose_us",), (
        Rendition("desktop", 720), Rendition("mobile", 320, 213, crop=True),
        Rendition("thumbnail", 320, 213, crop=True),), 720, 480, crop=True),
    "partners": Profile("partners", ("home.partners",), (
        Rendition("desktop", 419, 281, output="WEBP", quality=100),
        Rendition("thumbnail", 192, 96, output="WEBP", quality=100),), 192, 96, True),
    "careers-hero": Profile("careers-hero", ("careers.hero",), (
        Rendition("tablet", 1200, 675, crop=True), Rendition("desktop", 1672, 941, crop=True),
        Rendition("mobile", 560, 700, crop=True), Rendition("mobile", 752, 940, crop=True),
        Rendition("thumbnail", 320, 180, crop=True),), 1200, 675, crop=True),
    "contact-hero": Profile("contact-hero", ("contact.hero",), (
        Rendition("tablet", 1200, 800, crop=True), Rendition("desktop", 1920, 1280, crop=True),
        Rendition("mobile", 560, 700, crop=True), Rendition("mobile", 800, 1000, crop=True),
        Rendition("thumbnail", 320, 213, crop=True),), 1200, 800, crop=True),
    "footer": Profile("footer", ("footer.editorial",), (
        Rendition("desktop", 960), Rendition("thumbnail", 320),), 960, 631, crop=False),
    "branding": Profile("branding", ("site.branding",), (
        Rendition("desktop", 432, 159, output="WEBP", quality=100),
        Rendition("thumbnail", 320, 118, output="WEBP", quality=100),), 432, 159, True),
}

# The carousel has art-directed mobile frames with deliberately different ratios. These
# slot profiles preserve each existing slide's desktop/mobile target rather than imposing
# one universal hero crop.
for slide_id, desktop_size, mobile_size in (
    ("slide-01", (1280, 854), (680, 850)),
    ("slide-02", (1200, 1200), (720, 1200)),
    ("slide-03", (1920, 1280), (720, 1200)),
    ("slide-04", (1254, 1254), (950, 1050)),
    ("slide-05", (1920, 1440), (760, 950)),
):
    key = f"home-hero-{slide_id}"
    PROFILES[key] = Profile(
        key, ("home.hero",),
        (Rendition("desktop", *desktop_size, crop=True),
         Rendition("mobile", *mobile_size, crop=True),
         Rendition("thumbnail", 320, 180, crop=True)),
        desktop_size[0], desktop_size[1], crop=True, slot_id=f"home.hero.slides.{slide_id}",
    )

for image_id, desktop_size, mobile_size in (
    ("01", (564, 564), (480, 480)),
    ("02", (1199, 672), (480, 269)),
    ("03", (1200, 1626), (1200, 1626)),
):
    key = f"about-{image_id}"
    PROFILES[key] = Profile(
        key, ("home.about",),
        (Rendition("desktop", *desktop_size, crop=True), Rendition("mobile", *mobile_size, crop=True),
         Rendition("thumbnail", 320)),
        desktop_size[0], desktop_size[1], slot_id=f"home.about.images.{image_id}",
    )

for image_id, desktop_height, mobile_height in (
    ("quality", 480, 213), ("global-cuisines", 540, 240),
    ("modern-equipment", 471, 209), ("seasonal-operations", 480, 213),
):
    key = f"why-{image_id}"
    PROFILES[key] = Profile(
        key, ("home.why_choose_us",),
        (Rendition("desktop", 720, desktop_height, crop=True),
         Rendition("mobile", 320, mobile_height, crop=True),
         Rendition("thumbnail", 320, mobile_height)),
        720, desktop_height, crop=True, slot_id=f"home.why_choose_us.items.{image_id}",
    )


def get_profile(key: str) -> Profile:
    try:
        return PROFILES[key]
    except KeyError as error:
        raise ValueError("Unsupported CMS media processing profile") from error


def category_for_profile(key: str) -> str:
    return get_profile(key).categories[0]
