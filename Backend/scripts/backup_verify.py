"""Generate or verify a byte-level, non-PII checksum inventory."""
import argparse
import hashlib
import json
from pathlib import Path
import re


def inventory(directory):
    data = {}
    for path in sorted(directory.iterdir()):
        if path.is_symlink():
            raise ValueError("Unexpected symlink in private storage")
        if not re.fullmatch(r"[a-f0-9]{64}", path.name):
            continue
        if not path.is_file():
            raise ValueError("Unexpected object type")
        with path.open("rb") as src:
            data[path.name] = {"sha256": hashlib.file_digest(src, "sha256").hexdigest(),
                               "size": path.stat().st_size}
    return data


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["inventory", "verify"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    data = inventory(args.directory)
    if args.mode == "inventory":
        with args.manifest.open("x", encoding="utf-8") as fh:
            json.dump(data, fh, sort_keys=True, indent=2)
    elif json.loads(args.manifest.read_text(encoding="utf-8")) != data:
        raise SystemExit("Backup inventory mismatch")
    print({"objects": len(data), "mode": args.mode})


if __name__ == "__main__":
    main()
