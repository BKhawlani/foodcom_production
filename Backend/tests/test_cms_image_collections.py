import pytest

from app.core import Problem
from app.modules.cms.service import preserve_collection_identities


def test_image_replacement_can_change_responsive_candidates():
    previous = {"images": [{"id": "about-01", "image": {"desktop": {
        "media_id": "old", "src": "/images/old.webp", "srcset": []}}}]}
    replacement = {"images": [{"id": "about-01", "image": {"desktop": {
        "media_id": "new", "src": "/images/new.webp", "srcset": [
            {"media_id": "new", "src": "/images/new.webp", "width": 1200}]}}}]}
    preserve_collection_identities(previous, replacement)
    replacement["images"].append({"id": "added"})
    with pytest.raises(Problem):
        preserve_collection_identities(previous, replacement)
