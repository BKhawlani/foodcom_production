import json
import os
import re
import stat
import subprocess
import sys
from hashlib import sha256
from pathlib import Path

from app.config import get_settings
from app.core import Problem

MAX_PDF = 5_000_000
KEY_PATTERN = re.compile(r"[a-f0-9]{64}")
PROCESS = Path(__file__).with_name("pdf_process.py").resolve()


def pdf_process(pdf, render=False):
    try:
        result = subprocess.run(
            [sys.executable, "-I", str(PROCESS), *(["render"] if render else [])],
            input=pdf, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=15, env={"LANG": "C.UTF-8", "PATH": "/usr/bin:/bin"},
        )
    except (TimeoutError, subprocess.TimeoutExpired) as error:
        raise Problem(422, "DOCUMENT_UNREADABLE") from error
    if result.returncode == 3:
        raise Problem(503, "PDF_VALIDATION_UNAVAILABLE")
    if result.returncode or len(result.stdout) > 10_001_000:
        raise Problem(422, "DOCUMENT_UNREADABLE")
    header, _, payload = result.stdout.partition(b"\n")
    details = json.loads(header)
    count, sizes = details["pages"], details["sizes"]
    if not 1 <= count <= 5 or (render and (len(sizes) != count or sum(sizes) != len(payload))):
        raise Problem(422, "DOCUMENT_UNREADABLE")
    images, cursor = [], 0
    for size in sizes:
        images.append(payload[cursor:cursor+size])
        cursor += size
    return count, images


def filename(value):
    safe = re.sub(r"[\x00-\x1f\x7f/\\]", "_", value).strip()
    return f"{safe[:-4][:196]}.pdf" if safe.lower().endswith(".pdf") else "resume.pdf"


def root():
    path = get_settings().storage_root.absolute()
    if path.resolve() != path:
        raise OSError("Invalid storage root")
    return path


def directory():
    path = root()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)


def save(key, data):
    if not KEY_PATTERN.fullmatch(key):
        raise ValueError("Invalid storage identifier")
    fd = directory()
    stage = key + ".stage"
    try:
        with os.fdopen(os.open(stage, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                               0o600, dir_fd=fd), "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(stage, key, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        os.unlink(stage, dir_fd=fd)
        os.fsync(fd)
    finally:
        os.close(fd)


def open_object(key, expected):
    if not KEY_PATTERN.fullmatch(key):
        raise Problem(404, "PDF_UNAVAILABLE")
    try:
        fd = directory()
        try:
            file = os.open(key, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        finally:
            os.close(fd)
    except OSError as error:
        raise Problem(404, "PDF_UNAVAILABLE") from error
    info = os.fstat(file)
    if not stat.S_ISREG(info.st_mode) or info.st_size != expected:
        os.close(file)
        raise Problem(404, "PDF_UNAVAILABLE")
    return os.fdopen(file, "rb")


def verified_pdf(row):
    with open_object(row["storage_key"], row["size"]) as stream:
        pdf = stream.read(MAX_PDF + 1)
    if len(pdf) != row["size"] or sha256(pdf).hexdigest() != row["sha256"]:
        raise Problem(422, "DOCUMENT_UNREADABLE")
    return pdf


def byte_range(header, size):
    if header is None:
        return None
    match = re.fullmatch(r"bytes=(\d{0,16})-(\d{0,16})", header, re.ASCII)
    error = Problem(416, "INVALID_RANGE", {"Content-Range": f"bytes */{size}"})
    if not match or not any(match.groups()):
        raise error
    start, stop = match.groups()
    if not start:
        suffix = int(stop)
        if suffix <= 0:
            raise error
        return max(0, size - suffix), size - 1
    first, last = int(start), int(stop) if stop else size - 1
    if first >= size or last < first:
        raise error
    return first, min(last, size - 1)
