"""Export one immutable CMS revision into an isolated Astro build-input directory."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

from sqlalchemy import select

from app.config import get_settings
from app.database import session_factory
from app.database_schema import cms_media, cms_revisions
from app.modules.cms.media_storage import MediaStorage
from app.modules.cms.schema import iter_media_references, validate_site_snapshot
from app.modules.cms.service import CONTENT_KEY


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def public_image_relative(source_path: str) -> PurePosixPath:
    if not source_path.startswith("/images/") or "\\" in source_path or "%" in source_path or "?" in source_path or "#" in source_path:
        raise ValueError(f"Unsafe public media URL: {source_path}")
    decoded = unquote(source_path)
    if unquote(decoded) != decoded or "\\" in decoded or "\x00" in decoded or not decoded.startswith("/images/"):
        raise ValueError(f"Unsafe encoded public media URL: {source_path}")
    if any(part in {".", ".."} for part in decoded.split("/")):
        raise ValueError(f"Unsafe public media path: {source_path}")
    relative = PurePosixPath(decoded.removeprefix("/images/"))
    if relative.is_absolute() or not relative.parts:
        raise ValueError(f"Unsafe public media path: {source_path}")
    return relative


def export_revision(revision_id: str, output: Path, website_root: Path | None = None) -> Path:
    output = output.absolute()
    if output.exists():
        raise FileExistsError(f"Output directory already exists: {output}")
    settings = get_settings()
    website_root = (website_root or settings.cms_website_source_root or
                    Path(__file__).resolve().parents[2] / "Foodcom_website" / "public").resolve(strict=True)
    images_root = (website_root / "images").resolve(strict=True)
    storage = MediaStorage(settings.cms_media_root)
    with session_factory()() as db:
        revision = db.execute(select(cms_revisions).where(
            cms_revisions.c.content_key == CONTENT_KEY, cms_revisions.c.id == revision_id
        )).mappings().one_or_none()
        if revision is None:
            raise LookupError(f"CMS revision not found: {revision_id}")
        snapshot = validate_site_snapshot(revision["snapshot"])
        refs = list(iter_media_references(snapshot))
        media_ids = {media_id for _, media_id, _ in refs}
        records = {}
        if media_ids:
            records = {row["id"]: row for row in db.execute(select(cms_media).where(
                cms_media.c.id.in_(media_ids)
            )).mappings()}
        for field_path, media_id, source_path in refs:
            item = records.get(media_id)
            if (item is None or item["source_path"] != source_path or item["availability_status"] != "available"
                    or item["asset_role"] not in {"legacy", "variant"}
                    or item["storage_kind"] not in {"legacy_public", "public_volume"}):
                raise ValueError(f"Invalid or private media reference at {field_path}: {media_id}")
            rel = public_image_relative(source_path)
            source = (images_root / Path(*rel.parts)) if item["storage_kind"] == "legacy_public" else storage.read_key(item["storage_key"])
            resolved = source.resolve(strict=True)
            chain = [source, *source.parents]
            if item["storage_kind"] == "legacy_public" and (images_root not in resolved.parents or
                    any(path.is_symlink() for path in chain if path != images_root)):
                raise ValueError(f"Unsafe legacy media path at {field_path}")
            if item["storage_kind"] == "public_volume" and any(
                    path.is_symlink() for path in chain if path != storage.root):
                raise ValueError(f"CMS storage symlink is not allowed at {field_path}")
            if not resolved.is_file() or sha256(resolved) != item["sha256"]:
                raise ValueError(f"Missing or corrupted media at {field_path}: {source_path}")

        output.parent.mkdir(parents=True, exist_ok=True)
        stage = Path(tempfile.mkdtemp(prefix=f".{output.name}-", dir=output.parent))
        try:
            mappings = {}
            files = {}
            for _, media_id, source_path in refs:
                item = records[media_id]
                if media_id in mappings:
                    continue
                rel = public_image_relative(source_path)
                destination = stage / "public" / "images" / Path(*rel.parts)
                destination.parent.mkdir(parents=True, exist_ok=True)
                source = (images_root / Path(*rel.parts)) if item["storage_kind"] == "legacy_public" else storage.read_key(item["storage_key"])
                shutil.copyfile(source, destination)
                checksum = sha256(destination)
                mappings[media_id] = {"url": source_path, "sha256": checksum, "width": item["width"],
                                      "height": item["height"], "mimeType": item["mime_type"]}
                files[source_path] = checksum
            contract = {"contract_version": 1, "revision_id": revision_id,
                        "revision_number": revision["revision_number"], "schema_version": snapshot["schema_version"],
                        "locales": snapshot["locales"], "sections": snapshot["sections"], "media": mappings}
            contract_bytes = (json.dumps(contract, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()
            (stage / "content.json").write_bytes(contract_bytes)
            manifest = {"contract_version": 1, "revision_id": revision_id,
                        "revision_number": revision["revision_number"], "schema_version": snapshot["schema_version"],
                        "content_sha256": hashlib.sha256(contract_bytes).hexdigest(), "media": files}
            (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
            try:
                os.replace(stage, output)
            except PermissionError:
                # Docker Desktop bind mounts may reject directory renames. Publish
                # the already-complete staged tree with the acceptance manifest last.
                output.mkdir()
                shutil.copytree(stage / "public", output / "public")
                shutil.copyfile(stage / "content.json", output / "content.json")
                shutil.copyfile(stage / "manifest.json", output / "manifest.json")
                shutil.rmtree(stage)
        except BaseException:
            shutil.rmtree(stage, ignore_errors=True)
            shutil.rmtree(output, ignore_errors=True)
            raise
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision-id", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--website-public", type=Path)
    args = parser.parse_args()
    print(export_revision(args.revision_id, args.output, args.website_public))


if __name__ == "__main__":
    main()
