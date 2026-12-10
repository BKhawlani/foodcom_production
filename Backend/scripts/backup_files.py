"""Create and restore a bounded, checksum-verified private object archive."""
import argparse
import io
import json
import tarfile
from hashlib import sha256
from pathlib import Path

from app.modules.files.storage import KEY_PATTERN, MAX_PDF, root, save
from scripts.backup_verify import inventory

MANIFEST = "checksums.json"


def create(archive):
    storage = root()
    data = inventory(storage)
    with tarfile.open(archive, "x:gz") as target:
        metadata = json.dumps(data, separators=(",", ":"), sort_keys=True).encode()
        entry = tarfile.TarInfo(MANIFEST)
        entry.size = len(metadata)
        entry.mode = 0o600
        target.addfile(entry, io.BytesIO(metadata))
        for name in data:
            target.add(storage / name, arcname=name, recursive=False)


def iter_verified(archive):
    with tarfile.open(archive, "r|gz") as source:
        first = source.next()
        if not first or first.name != MANIFEST or not first.isfile() or first.size > 40_000_000:
            raise ValueError("Invalid archive manifest")
        fh = source.extractfile(first)
        manifest = json.load(fh)
        if not isinstance(manifest, dict):
            raise ValueError("Invalid archive manifest")
        seen = set()
        # tarfile.next() already consumed metadata, so continue via next() rather than restarting iteration.
        while (entry := source.next()) is not None:
            name = entry.name
            if (not KEY_PATTERN.fullmatch(name) or name in seen or name not in manifest or not entry.isfile()
                    or not 0 < entry.size <= MAX_PDF):
                raise ValueError("Invalid object archive member")
            data = source.extractfile(entry).read()
            if manifest[name] != {"size": len(data), "sha256": sha256(data).hexdigest()}:
                raise ValueError("Object checksum mismatch")
            seen.add(name)
            yield name, data
        if seen != set(manifest):
            raise ValueError("Archive is missing objects")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["create", "verify", "restore-empty"])
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    if args.action == "create":
        create(args.archive)
        return
    count = sum(1 for _ in iter_verified(args.archive))
    if args.action == "restore-empty":
        if any(root().iterdir()):
            raise SystemExit("Restore requires an empty private volume.")
        for name, data in iter_verified(args.archive):
            save(name, data)
    print({"verified": count, "action": args.action})


if __name__ == "__main__":
    main()
