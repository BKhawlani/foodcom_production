from pathlib import PurePosixPath

import pytest

from scripts.export_cms_revision import public_image_relative


def test_export_paths_stay_inside_public_images():
    assert public_image_relative("/images/services/meal-mobile.webp") == PurePosixPath("services/meal-mobile.webp")
    for value in (
        "/images/../private/resume.pdf",
        "/images/%2e%2e/private/resume.pdf",
        "/images/%252e%252e/private/resume.pdf",
        "/images/%2Fprivate/resume.pdf",
        "/images/meal.webp?download=1",
        "/private/meal.webp",
    ):
        with pytest.raises(ValueError):
            public_image_relative(value)
