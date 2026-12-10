"""Runs only inside the isolated Linux PDF subprocess."""
import ctypes
import errno
import json
import resource
import sys

import pymupdf

MAX_IMAGE_OUTPUT = 10_000_000


def sandbox():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    lib = ctypes.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    ctx = lib.seccomp_init(0x7FFF0000)
    if not ctx:
        raise RuntimeError("sandbox")
    deny = 0x00050000 | errno.EPERM
    for name in (b"socket", b"socketpair", b"io_uring_setup", b"execve", b"execveat",
                 b"open", b"openat", b"openat2", b"creat", b"fork", b"vfork", b"clone", b"clone3",
                 b"ptrace", b"process_vm_readv", b"process_vm_writev"):
        syscall = lib.seccomp_syscall_resolve_name(name)
        if syscall >= 0 and lib.seccomp_rule_add(ctx, deny, syscall, 0) != 0:
            raise RuntimeError("sandbox")
    if lib.seccomp_load(ctx) != 0:
        raise RuntimeError("sandbox")


def inspect(pdf, render):
    if not pdf.startswith(b"%PDF-") or b"%%EOF" not in pdf[-4096:]:
        raise ValueError("signature")
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        if not doc.is_pdf or doc.needs_pass or doc.is_repaired or not 1 <= doc.page_count <= 5:
            raise ValueError("structure")
        if doc.xref_length() > 20000 or doc.embfile_count():
            raise ValueError("embedded or too complex")
        active_keys = {"JS", "JavaScript", "Launch", "OpenAction", "AA", "RichMedia", "EmbeddedFiles", "XFA"}
        for xref in range(1, doc.xref_length()):
            if active_keys.intersection(doc.xref_get_keys(xref)):
                raise ValueError("active PDF")
        counts = []
        images = []
        for page in doc:
            rect = page.rect
            if rect.width <= 0 or rect.height <= 0 or max(rect.width, rect.height) > 14400:
                raise ValueError("dimensions")
            if render:
                scale = min(150 / 72, 2600 / max(rect.width, rect.height),
                            (4_000_000 / (rect.width * rect.height)) ** 0.5)
                pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, annots=False)
                image = pixmap.tobytes("png")
                images.append(image)
                counts.append(len(image))
                if sum(counts) > MAX_IMAGE_OUTPUT:
                    raise ValueError("image limit")
        return doc.page_count, counts, images


def main():
    try:
        sandbox()
    except Exception:
        return 3
    try:
        pdf = sys.stdin.buffer.read(5_000_001)
        if len(pdf) > 5_000_000:
            raise ValueError("input limit")
        count, sizes, images = inspect(pdf, sys.argv[1:] == ["render"])
        sys.stdout.buffer.write(json.dumps({"pages": count, "sizes": sizes}).encode() + b"\n")
        for image in images:
            sys.stdout.buffer.write(image)
        return 0
    except Exception:
        return 2


if __name__ == "__main__":
    sys.exit(main())
