from __future__ import annotations

import io
from pathlib import Path

import pytest
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from app.modules.cms.image_processing import (
    ImageRejected, process_image, validate_crop_region, validate_focal_point, validate_image,
)
from app.modules.cms.media_profiles import PROFILES
from app.modules.cms.media_storage import MediaStorage, StorageError


def _image(path, *, size=(900, 600), mode="RGB", format="JPEG", color=None, exif=None):
    color = color or ((190, 70, 30, 0) if mode == "RGBA" else (190, 70, 30))
    image = Image.new(mode, size, color)
    options = {"format": format}
    if exif:
        options["exif"] = exif
    image.save(path, **options)
    return path


@pytest.mark.parametrize(("fmt", "mime"), [
    ("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp"),
])
def test_valid_jpeg_png_webp_and_mime_consistency(tmp_path, fmt, mime):
    source = _image(tmp_path / f"input.{fmt.lower()}", format=fmt)
    assert validate_image(source, mime).mime_type == mime
    with pytest.raises(ImageRejected, match="IMAGE_MIME_MISMATCH"):
        validate_image(source, "image/png" if fmt != "PNG" else "image/jpeg")


def test_invalid_signature_corruption_and_unsupported_svg_are_rejected(tmp_path):
    for name, data, error in (
        ("fake.jpg", b"<html>not an image</html>", "INVALID_OR_CORRUPT_IMAGE"),
        ("vector.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>", "UNSUPPORTED_IMAGE_FORMAT"),
    ):
        path = tmp_path / name
        path.write_bytes(data)
        with pytest.raises(ImageRejected, match=error):
            validate_image(path, "image/jpeg")
    png = Image.new("RGB", (4, 4), "white")
    png_path = tmp_path / "raster-text.png"
    info = PngInfo()
    info.add_text("Description", "a raster text chunk mentioning <svg is not an SVG file")
    png.save(png_path, format="PNG", pnginfo=info)
    assert validate_image(png_path).mime_type == "image/png"
    valid = _image(tmp_path / "valid.jpg")
    valid.write_bytes(valid.read_bytes()[:-35])
    with pytest.raises(ImageRejected):
        validate_image(valid)


def test_animated_webp_is_rejected(tmp_path):
    first = Image.new("RGB", (50, 40), "red")
    second = Image.new("RGB", (50, 40), "blue")
    source = tmp_path / "animated.webp"
    first.save(source, format="WEBP", save_all=True, append_images=[second], duration=50, loop=0)
    with pytest.raises(ImageRejected, match="ANIMATED_IMAGE_NOT_SUPPORTED"):
        validate_image(source)


def test_decoded_pixel_and_dimension_limits_are_enforced(tmp_path, monkeypatch):
    from app.config import get_settings
    settings = get_settings()
    source = _image(tmp_path / "small.png", size=(20, 20), format="PNG")
    monkeypatch.setattr(settings, "cms_image_max_pixels", 100)
    with pytest.raises(ImageRejected, match="IMAGE_PIXEL_LIMIT_EXCEEDED"):
        validate_image(source)
    monkeypatch.setattr(settings, "cms_image_max_pixels", 40_000_000)
    monkeypatch.setattr(settings, "cms_image_max_dimension", 16)
    with pytest.raises(ImageRejected, match="IMAGE_DIMENSION_LIMIT_EXCEEDED"):
        validate_image(source)


def test_exif_orientation_is_normalized_and_output_metadata_removed(tmp_path):
    exif = Image.Exif()
    exif[274] = 6
    source = _image(tmp_path / "oriented.jpg", size=(80, 40), exif=exif.tobytes())
    info, variants, _ = process_image(source, PROFILES["branding"])
    assert (info.width, info.height) == (40, 80)
    output = Image.open(io.BytesIO(next(item.data for item in variants if item.variant_type == "desktop")))
    assert output.size == (40, 80)
    assert not output.getexif()
    assert "exif" not in output.info


def test_transparency_and_logo_proportions_are_preserved_without_upscaling(tmp_path):
    source = _image(tmp_path / "logo.png", size=(64, 32), mode="RGBA", format="PNG")
    _, variants, warnings = process_image(source, PROFILES["branding"])
    desktop = next(item for item in variants if item.variant_type == "desktop")
    result = Image.open(io.BytesIO(desktop.data))
    assert result.mode == "RGBA"
    assert result.size == (64, 32)
    assert result.getpixel((0, 0))[3] == 0
    assert "SOURCE_BELOW_RECOMMENDED_RESOLUTION" in warnings


def test_cmyk_upload_is_normalized_to_srgb_output(tmp_path):
    source = tmp_path / "cmyk.jpg"
    Image.new("CMYK", (300, 200), (20, 100, 150, 0)).save(source, format="JPEG")
    _, variants, _ = process_image(source, PROFILES["about"])
    output = Image.open(io.BytesIO(next(item.data for item in variants if item.variant_type == "desktop")))
    assert output.mode == "RGB"


def test_responsive_targets_use_cover_crop_and_preserve_aspect_without_upscaling(tmp_path):
    source = _image(tmp_path / "wide.jpg", size=(1200, 600))
    _, variants, _ = process_image(source, PROFILES["careers-hero"], focal_x=0.8, focal_y=0.2)
    mobile = next(item for item in variants if item.variant_type == "mobile")
    desktop = next(item for item in variants if item.variant_type == "desktop")
    assert mobile.width <= 752 and mobile.height <= 940
    assert abs(mobile.width / mobile.height - 752 / 940) < 0.005
    assert desktop.width <= 1672 and desktop.height <= 941
    assert abs(desktop.width / desktop.height - 1672 / 941) < 0.005


def test_optional_mobile_source_is_used_for_mobile_variant(tmp_path):
    desktop = _image(tmp_path / "desktop.jpg", size=(1200, 800), color=(255, 0, 0))
    mobile = _image(tmp_path / "mobile.jpg", size=(600, 900), color=(0, 0, 255))
    _, variants, _ = process_image(desktop, PROFILES["contact-hero"], mobile_path=mobile)
    output = Image.open(io.BytesIO(next(item.data for item in variants if item.variant_type == "mobile")))
    assert output.width <= 800 and output.height <= 1000
    assert output.getpixel((output.width // 2, output.height // 2))[2] > 200


def test_current_careers_hero_source_produces_slot_sized_webp_renditions():
    source = (Path(__file__).resolve().parents[2] / "Foodcom_website" / "public" / "images"
              / "careers" / "careers-hero-source.png")
    _, variants, warnings = process_image(source, PROFILES["careers-hero"])
    by_size = {(item.variant_type, item.target_width): item for item in variants}
    assert (by_size[("desktop", 1672)].width, by_size[("desktop", 1672)].height) == (1672, 941)
    assert (by_size[("mobile", 560)].width, by_size[("mobile", 560)].height) == (560, 700)
    assert (by_size[("mobile", 752)].width, by_size[("mobile", 752)].height) == (752, 940)
    assert all(item.mime_type == "image/webp" for item in variants)
    assert len(by_size[("desktop", 1672)].data) < source.stat().st_size / 10
    assert not warnings


@pytest.mark.parametrize("point", [(-0.1, 0.5), (1.1, 0.5), (0.5, float("nan"))])
def test_focal_point_boundaries(point):
    with pytest.raises(ImageRejected, match="INVALID_CROP_SETTINGS"):
        validate_focal_point(*point)


@pytest.mark.parametrize("region", [
    {"x": -0.1, "y": 0, "width": 0.5, "height": 0.5},
    {"x": 0.8, "y": 0.8, "width": 0.4, "height": 0.4},
    {"x": 0, "y": 0, "width": 0, "height": 0.5},
    {"x": 0, "y": 0, "width": float("nan"), "height": 0.5},
])
def test_crop_boundaries(region):
    with pytest.raises(ImageRejected, match="INVALID_CROP_SETTINGS"):
        validate_crop_region(region)


def test_media_storage_is_immutable_and_rejects_traversal_and_symlink_escape(tmp_path):
    root = tmp_path / "cms"
    storage = MediaStorage(root)
    storage.write_immutable("sources/one.png", b"first")
    assert storage.read_key("sources/one.png").read_bytes() == b"first"
    with pytest.raises(StorageError):
        storage.write_immutable("sources/one.png", b"replace")
    with pytest.raises(StorageError):
        storage.resolve_key("sources/../private.txt")
    external = tmp_path / "elsewhere"
    external.mkdir()
    try:
        (root / "variants" / "escape").symlink_to(external, target_is_directory=True)
    except OSError:
        pytest.skip("Symlink creation is unavailable on this host")
    with pytest.raises(StorageError):
        storage.resolve_key("variants/escape/file.png")


def test_temp_file_is_removed_after_size_rejection(tmp_path):
    storage = MediaStorage(tmp_path / "cms")
    with pytest.raises(ValueError, match="UPLOAD_TOO_LARGE"):
        storage.write_temp((b"123", b"456"), max_bytes=5)
    assert list((tmp_path / "cms" / "tmp").iterdir()) == []
