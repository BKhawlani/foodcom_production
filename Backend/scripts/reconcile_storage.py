import argparse
import os
import time

from sqlalchemy import select

from app.core import advisory
from app.database import session_factory
from app.database_schema import resumes
from app.modules.files.storage import KEY_PATTERN, directory


def reconcile(factory, apply=False, grace_seconds=86400):
    if grace_seconds < 3600:
        raise ValueError("Minimum grace period is one hour.")
    cutoff = time.time() - grace_seconds
    count = 0
    fd = directory()
    try:
        for filename in os.listdir(fd):
            key = filename.removesuffix(".stage")
            if not KEY_PATTERN.fullmatch(key):
                continue
            with factory.begin() as db:
                advisory(db, f"object:{key}")
                try:
                    info = os.stat(filename, dir_fd=fd, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if info.st_mtime >= cutoff:
                    continue
                if filename == key and db.scalar(select(resumes.c.id).where(resumes.c.storage_key == key)):
                    continue
                if apply:
                    os.unlink(filename, dir_fd=fd)
                count += 1
        if apply:
            os.fsync(fd)
    finally:
        os.close(fd)
    return count


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    print({"objects": reconcile(session_factory(), args.apply), "removed": args.apply})
