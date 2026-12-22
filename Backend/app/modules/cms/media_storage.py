"""Private, immutable filesystem storage isolated from ATS resume storage."""
from __future__ import annotations

import hashlib
import os
import re
import uuid
from pathlib import Path

from app.config import get_settings

KEY_RE = re.compile(r"^(sources|variants|thumbnails|tmp)/[A-Za-z0-9._/-]{1,480}$")


class StorageError(Exception):
    pass


class MediaStorage:
    def __init__(self, root: Path | None = None):
        self.root = (root or get_settings().cms_media_root).absolute()
        self.root.mkdir(mode=0o750, parents=True, exist_ok=True)
        self.root = self.root.resolve(strict=True)
        private = get_settings().storage_root.resolve()
        if private == self.root or private in self.root.parents or self.root in private.parents:
            raise StorageError("CMS media storage overlaps private ATS storage")
        for name in ("sources", "variants", "thumbnails", "tmp"):
            self._directory(name)

    def _directory(self, relative: str) -> Path:
        if not relative or relative.startswith(("/", "\\")) or ".." in Path(relative).parts:
            raise StorageError("Invalid media directory")
        directory = self.root.joinpath(*Path(relative).parts)
        directory.mkdir(mode=0o750, parents=True, exist_ok=True)
        resolved = directory.resolve(strict=True)
        if resolved != self.root and self.root not in resolved.parents:
            raise StorageError("Media path escapes storage root")
        return resolved

    def resolve_key(self, key: str) -> Path:
        if not KEY_RE.fullmatch(key) or ".." in Path(key).parts:
            raise StorageError("Invalid media storage key")
        path = self.root.joinpath(*Path(key).parts)
        resolved_parent = path.parent.resolve(strict=True)
        if resolved_parent != self.root and self.root not in resolved_parent.parents:
            raise StorageError("Media path escapes storage root")
        if path.exists() and path.is_symlink():
            raise StorageError("Symbolic links are not valid media assets")
        return path

    def write_temp(self, chunks, *, max_bytes: int) -> tuple[str, int, str]:
        name = f"tmp/{uuid.uuid4().hex}.upload"
        path = self.resolve_key(name)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        if hasattr(os, "O_NOFOLLOW"):
            flags |= os.O_NOFOLLOW
        descriptor = os.open(path, flags, 0o600)
        size = 0
        checksum = hashlib.sha256()
        try:
            with os.fdopen(descriptor, "wb") as stream:
                for chunk in chunks:
                    size += len(chunk)
                    if size > max_bytes:
                        raise ValueError("UPLOAD_TOO_LARGE")
                    checksum.update(chunk)
                    stream.write(chunk)
                stream.flush()
                os.fsync(stream.fileno())
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return name, size, checksum.hexdigest()

    def promote_temp(self, temp_key: str, final_key: str) -> None:
        source = self.resolve_key(temp_key)
        destination = self.resolve_key(final_key)
        try:
            # Hard-link creation is atomic and fails if an immutable key already exists.
            os.link(source, destination, follow_symlinks=False)
        except FileExistsError:
            raise StorageError("Immutable media key already exists") from None
        except OSError as error:
            raise StorageError("Unable to promote media asset") from error
        finally:
            source.unlink(missing_ok=True)

    def write_immutable(self, key: str, data: bytes) -> None:
        self._directory(Path(key).parent.as_posix())
        temp_key, _, _ = self.write_temp((data,), max_bytes=max(len(data), 1))
        try:
            self.promote_temp(temp_key, key)
        finally:
            self.remove_key(temp_key)

    def remove_key(self, key: str) -> None:
        try:
            self.resolve_key(key).unlink(missing_ok=True)
        except FileNotFoundError:
            return

    def read_key(self, key: str) -> Path:
        path = self.resolve_key(key)
        if not path.is_file():
            raise FileNotFoundError(key)
        return path

    def checksum(self, key: str) -> str:
        digest = hashlib.sha256()
        with self.read_key(key).open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
