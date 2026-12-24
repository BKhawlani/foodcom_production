import json
import os
import re
import stat
import subprocess
import sys
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryFile

from app.config import get_settings
from app.core import Problem

MAX_PDF = 5_000_000
KEY_PATTERN = re.compile(r"[a-f0-9]{64}")
PROCESS = Path(__file__).with_name("pdf_process.py").resolve()
MAX_OUTPUT = 10_001_000


def pdf_process(pdf, render=False):
    if len(pdf) > MAX_PDF:
        raise Problem(422, "DOCUMENT_UNREADABLE")
    try:
        with TemporaryFile() as output:
            result = subprocess.run(
                [sys.executable, "-I", str(PROCESS), *(["render"] if render else [])],
                input=pdf, stdout=output, stderr=subprocess.DEVNULL,
                timeout=15, env={"LANG": "C.UTF-8", "PATH": "/usr/bin:/bin"},
            )
            if result.returncode == 3:
                raise Problem(503, "PDF_VALIDATION_UNAVAILABLE")
            if result.returncode or output.tell() > MAX_OUTPUT:
                raise Problem(422, "DOCUMENT_UNREADABLE")
            output.seek(0)
            header = output.readline(1024)
            payload = output.read(MAX_OUTPUT + 1)
    except (TimeoutError, subprocess.TimeoutExpired) as error:
        raise Problem(422, "DOCUMENT_UNREADABLE") from error
    try:
        details = json.loads(header)
        count, sizes = details["pages"], details["sizes"]
    except (ValueError, KeyError, TypeError) as error:
        raise Problem(422, "DOCUMENT_UNREADABLE") from error
    if (not header.endswith(b"\n") or type(count) is not int or not 1 <= count <= 5
            or not isinstance(sizes, list) or len(sizes) != (count if render else 0)
            or any(type(size) is not int or size <= 0 for size in sizes) or sum(sizes) != len(payload)):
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


def free_storage_bytes():
    fd = directory()
    try:
        info = os.fstatvfs(fd)
        return info.f_bavail * info.f_frsize
    finally:
        os.close(fd)


def save(key, data):
    if not KEY_PATTERN.fullmatch(key):
        raise ValueError("Invalid storage identifier")
    fd = directory()
    stage = key + ".stage"
    stage_created = False
    try:
        descriptor = os.open(stage, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        stage_created = True
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(stage, key, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        os.unlink(stage, dir_fd=fd)
        os.fsync(fd)
    finally:
        if stage_created:
            try:
                os.unlink(stage, dir_fd=fd)
            except FileNotFoundError:
                pass
        os.close(fd)


def remove_private_key(key):
    if not KEY_PATTERN.fullmatch(key):
        raise ValueError("Invalid storage identifier")
    fd = directory()
    try:
        for name in (key, key + ".stage"):
            try:
                os.unlink(name, dir_fd=fd)
            except FileNotFoundError:
                pass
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
