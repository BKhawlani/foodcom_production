"""Bounded Pillow validation, color handling, cropping, and responsive derivatives."""
from __future__ import annotations

import io
import hashlib
import math
import warnings
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageCms, ImageOps, UnidentifiedImageError

from app.config import get_settings
from app.modules.cms.media_profiles import Profile, Rendition

ALLOWED = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
EXTENSIONS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}
Image.MAX_IMAGE_PIXELS = get_settings().cms_image_max_pixels


class ImageRejected(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class ProcessedVariant:
    variant_type: str
    target_width: int
    data: bytes
    mime_type: str
    width: int
    height: int
    source_role: str
    focal_x: float
    focal_y: float
    crop_region: dict | None


@dataclass(frozen=True)
class ValidatedImage:
    format: str
    mime_type: str
    width: int
    height: int
    frames: int


def _open_validated(path: Path) -> tuple[Image.Image, ValidatedImage]:
    config = get_settings()
    try:
        with path.open("rb") as source:
            header = source.read(512).lstrip().lower()
        if header.startswith(b"<svg") or (header.startswith(b"<?xml") and b"<svg" in header):
            raise ImageRejected("UNSUPPORTED_IMAGE_FORMAT")
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(path) as probe:
                actual = probe.format
                if actual not in ALLOWED:
                    raise ImageRejected("UNSUPPORTED_IMAGE_FORMAT")
                if getattr(probe, "n_frames", 1) != 1 or getattr(probe, "is_animated", False):
                    raise ImageRejected("ANIMATED_IMAGE_NOT_SUPPORTED")
                width, height = probe.size
                if width < 1 or height < 1:
                    raise ImageRejected("INVALID_IMAGE_DIMENSIONS")
                if width > config.cms_image_max_dimension or height > config.cms_image_max_dimension:
                    raise ImageRejected("IMAGE_DIMENSION_LIMIT_EXCEEDED")
                if width * height > config.cms_image_max_pixels:
                    raise ImageRejected("IMAGE_PIXEL_LIMIT_EXCEEDED")
                probe.verify()
            with Image.open(path) as image:
                image.load()
                image = ImageOps.exif_transpose(image)
                image.load()
                return image.copy(), ValidatedImage(actual, ALLOWED[actual], image.width, image.height, 1)
    except ImageRejected:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise ImageRejected("IMAGE_PIXEL_LIMIT_EXCEEDED") from error
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as error:
        raise ImageRejected("INVALID_OR_CORRUPT_IMAGE") from error


def validate_image(path: Path, declared_mime: str | None = None) -> ValidatedImage:
    image, info = _open_validated(path)
    image.close()
    if declared_mime and declared_mime.lower().split(";")[0].strip() not in {info.mime_type, "application/octet-stream"}:
        raise ImageRejected("IMAGE_MIME_MISMATCH")
    return info


def _srgb(image: Image.Image) -> Image.Image:
    if image.mode == "P" and "transparency" in image.info:
        image = image.convert("RGBA")
    alpha = image.getchannel("A") if "A" in image.getbands() else None
    color = image.convert("RGB") if image.mode not in ("RGB", "CMYK", "L", "LAB") else image
    profile = image.info.get("icc_profile")
    if profile:
        try:
            source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            target = ImageCms.createProfile("sRGB")
            color = ImageCms.profileToProfile(color, source, target, outputMode="RGB")
        except (OSError, ValueError, ImageCms.PyCMSError):
            color = color.convert("RGB")
    else:
        color = color.convert("RGB")
    if alpha is not None:
        color.putalpha(alpha)
    return color


def validate_focal_point(x: float, y: float) -> tuple[float, float]:
    if not (math.isfinite(x) and math.isfinite(y) and 0 <= x <= 1 and 0 <= y <= 1):
        raise ImageRejected("INVALID_CROP_SETTINGS")
    return round(float(x), 4), round(float(y), 4)


def validate_crop_region(region: dict | None) -> dict | None:
    if region is None:
        return None
    if set(region) != {"x", "y", "width", "height"}:
        raise ImageRejected("INVALID_CROP_SETTINGS")
    x, y, width, height = (float(region[key]) for key in ("x", "y", "width", "height"))
    if (any(not math.isfinite(value) or not 0 <= value <= 1 for value in (x, y, width, height))
            or width <= 0 or height <= 0 or x + width > 1 or y + height > 1):
        raise ImageRejected("INVALID_CROP_SETTINGS")
    return {"x": x, "y": y, "width": width, "height": height}


def _crop(image: Image.Image, target_width: int, target_height: int, focal: tuple[float, float], region: dict | None):
    if region:
        left = round(region["x"] * image.width)
        top = round(region["y"] * image.height)
        right = round((region["x"] + region["width"]) * image.width)
        bottom = round((region["y"] + region["height"]) * image.height)
        image = image.crop((left, top, max(left + 1, right), max(top + 1, bottom)))
        # Explicit framing is authoritative. Only center-fit a profile rendition
        # whose ratio differs slightly from the selected manual frame.
        focal = (0.5, 0.5)
    target_ratio, image_ratio = target_width / target_height, image.width / image.height
    if abs(image_ratio - target_ratio) < 0.0001:
        return image
    if image_ratio > target_ratio:
        crop_width, crop_height = round(image.height * target_ratio), image.height
    else:
        crop_width, crop_height = image.width, round(image.width / target_ratio)
    center_x, center_y = focal[0] * image.width, focal[1] * image.height
    left = min(max(round(center_x - crop_width / 2), 0), image.width - crop_width)
    top = min(max(round(center_y - crop_height / 2), 0), image.height - crop_height)
    return image.crop((left, top, left + crop_width, top + crop_height))


def _render(image: Image.Image, rendition: Rendition, profile: Profile,
            focal: tuple[float, float], crop_region: dict | None) -> tuple[bytes, int, int]:
    image = image.copy()
    if rendition.crop and rendition.height:
        image = _crop(image, rendition.width, rendition.height, focal, crop_region)
    else:
        max_width = rendition.width
        max_height = rendition.height or image.height
        ratio = min(max_width / image.width, max_height / image.height, 1.0)
        new_size = (max(1, round(image.width * ratio)), max(1, round(image.height * ratio)))
        if new_size != image.size:
            image = image.resize(new_size, Image.Resampling.LANCZOS, reducing_gap=3.0)
    ratio = min(rendition.width / image.width, (rendition.height or image.height) / image.height, 1.0)
    size = (max(1, round(image.width * ratio)), max(1, round(image.height * ratio)))
    if size != image.size:
        image = image.resize(size, Image.Resampling.LANCZOS, reducing_gap=3.0)
    image = _srgb(image)
    # Recreate the image to ensure EXIF, GPS, comments, and arbitrary source metadata are dropped.
    clean = Image.new(image.mode, image.size)
    clean.paste(image)
    output = io.BytesIO()
    options = {"format": rendition.output, "optimize": True}
    if rendition.output == "WEBP":
        options.update(quality=rendition.quality, method=6, lossless=profile.lossless)
    elif rendition.output == "PNG":
        options.update(compress_level=9)
    elif rendition.output == "JPEG":
        if clean.mode == "RGBA":
            background = Image.new("RGB", clean.size, "white")
            background.paste(clean, mask=clean.getchannel("A"))
            clean = background
        else:
            clean = clean.convert("RGB")
        options.update(quality=rendition.quality, progressive=True, subsampling=0)
    clean.save(output, **options)
    return output.getvalue(), clean.width, clean.height


def process_image(path: Path, profile: Profile, *, focal_x: float = 0.5, focal_y: float = 0.5,
                  crop_region: dict | None = None, mobile_path: Path | None = None,
                  mobile_focal_x: float | None = None, mobile_focal_y: float | None = None,
                  mobile_crop_region: dict | None = None) -> tuple[ValidatedImage, list[ProcessedVariant], list[str]]:
    focal = validate_focal_point(focal_x, focal_y)
    crop_region = validate_crop_region(crop_region)
    mobile_focal = validate_focal_point(mobile_focal_x if mobile_focal_x is not None else focal_x,
                                        mobile_focal_y if mobile_focal_y is not None else focal_y)
    mobile_crop_region = validate_crop_region(mobile_crop_region)
    primary, info = _open_validated(path)
    mobile = None
    mobile_info = None
    if mobile_path:
        mobile, mobile_info = _open_validated(mobile_path)
        if mobile_info.format not in ALLOWED:
            raise ImageRejected("UNSUPPORTED_IMAGE_FORMAT")
    warnings_out = []
    if info.width < profile.min_width or info.height < profile.min_height:
        warnings_out.append("SOURCE_BELOW_RECOMMENDED_RESOLUTION")
    if mobile_info and any(
        mobile_info.width < rendition.width or
        (rendition.height is not None and mobile_info.height < rendition.height)
        for rendition in profile.renditions if rendition.kind == "mobile"
    ):
        warnings_out.append("MOBILE_SOURCE_BELOW_RECOMMENDED_RESOLUTION")
    results = []
    seen = set()
    for rendition in profile.renditions:
        source = mobile if mobile is not None and rendition.kind == "mobile" else primary
        output_focal = mobile_focal if rendition.kind == "mobile" else focal
        output_crop = mobile_crop_region if rendition.kind == "mobile" else crop_region
        image = _srgb(source)
        data, width, height = _render(image, rendition, profile, output_focal, output_crop)
        identity = (rendition.kind, width, height, hashlib.sha256(data).digest())
        if identity in seen:
            continue
        seen.add(identity)
        results.append(ProcessedVariant(rendition.kind, rendition.width, data,
                                        f"image/{rendition.output.lower()}", width, height,
                                        "mobile" if source is mobile else "source", output_focal[0], output_focal[1],
                                        output_crop))
    return info, results, warnings_out
