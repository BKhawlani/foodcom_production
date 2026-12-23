"""Runs only inside the isolated Linux PDF subprocess."""
import ctypes
import codecs
import errno
import json
import re
import resource
import sys

import pymupdf

# PyMuPDF serialization can request this codec while removing the in-memory
# C2PA attachment. Load it before seccomp denies later filesystem opens.
codecs.lookup("raw-unicode-escape")

MAX_PDF = 5_000_000
MAX_IMAGE_OUTPUT = 10_000_000
MAX_OUTPUT = 10_001_000
MAX_STREAM = 32 * 1024**2
MAX_STREAMS = 96 * 1024**2
MAX_IMAGE_PIXELS = 20_000_000
MAX_DOCUMENT_PIXELS = 50_000_000
ACTIVE_NAMES = {
    b"JS", b"JavaScript", b"Launch", b"OpenAction", b"AA", b"RichMedia", b"EmbeddedFiles", b"EmbeddedFile",
    b"Filespec", b"EF", b"AF", b"FileAttachment", b"XFA", b"SubmitForm", b"ImportData", b"GoToR", b"GoToE", b"Rendition",
    b"Movie", b"Sound", b"3D",
}
TOKEN = re.compile(rb"%[^\r\n]*|<<|<[0-9a-fA-F\x00\t\n\f\r ]*>|\(|/([^\x00\t\n\f\r ()<>\[\]{}/%]+)")
NAME_ESCAPE = re.compile(rb"#([0-9a-fA-F]{2})")
XREF = re.compile(r"^(\d+)\s+0\s+R$")
JUMBF = b"jumb"
C2PA_STORE_UUID = bytes.fromhex("6332706100110010800000aa00389b71")
C2PA_MANIFEST_UUIDS = {
    bytes.fromhex(value) for value in (
        "63326d6100110010800000aa00389b71", "6332756d00110010800000aa00389b71",
        "6332636d00110010800000aa00389b71", "63326d6400110010800000aa00389b71",
    )
}


def sandbox():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_OUTPUT, MAX_OUTPUT))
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
                 b"ptrace", b"process_vm_readv", b"process_vm_writev", b"open_by_handle_at", b"pidfd_getfd",
                 b"unshare", b"setns", b"bpf"):
        syscall = lib.seccomp_syscall_resolve_name(name)
        if syscall >= 0 and lib.seccomp_rule_add(ctx, deny, syscall, 0) != 0:
            raise RuntimeError("sandbox")
    if lib.seccomp_load(ctx) != 0:
        raise RuntimeError("sandbox")


def inspect_names(source, allow_c2pa_container=False):
    position = 0
    while match := TOKEN.search(source, position):
        position = match.end()
        name = match[1]
        if name is not None:
            name = NAME_ESCAPE.sub(lambda code: bytes([int(code[1], 16)]), name)
            if name in ACTIVE_NAMES and not (allow_c2pa_container and name in {b"AF", b"EmbeddedFiles"}):
                raise ValueError("active PDF")
        elif match[0] == b"(":
            depth = 1
            while depth and position < len(source):
                char = source[position]
                position += 1
                if char == ord("\\"):
                    position += 1
                elif char == ord("("):
                    depth += 1
                elif char == ord(")"):
                    depth -= 1
            if depth:
                raise ValueError("malformed PDF string")


def image_pixels(width, height):
    if not 0 < width <= 10000 or not 0 < height <= 10000 or width * height > MAX_IMAGE_PIXELS:
        raise ValueError("image dimensions")
    return width * height


def is_c2pa_jumbf(payload):
    if len(payload) < 32 or len(payload) > 4 * 1024 * 1024 or payload[4:8] != JUMBF:
        return False
    if int.from_bytes(payload[:4], "big") != len(payload) or payload[12:16] != b"jumd":
        return False
    description_size = int.from_bytes(payload[8:12], "big")
    if description_size < 30 or description_size > len(payload) - 8:
        return False
    if payload[16:32] != C2PA_STORE_UUID:
        return False
    toggles = payload[32]
    label = payload[33:8 + description_size].split(b"\0", 1)[0]
    if toggles & 0x03 != 0x03 or label != b"c2pa":
        return False
    offset, manifest_count = 8 + description_size, 0
    while offset < len(payload):
        if offset + 8 > len(payload):
            return False
        size = int.from_bytes(payload[offset:offset + 4], "big")
        if size < 8 or offset + size > len(payload):
            return False
        if payload[offset + 4:offset + 8] == JUMBF:
            if size < 38 or payload[offset + 12:offset + 16] != b"jumd":
                return False
            description_size = int.from_bytes(payload[offset + 8:offset + 12], "big")
            if description_size < 30 or 8 + description_size > size:
                return False
            if payload[offset + 16:offset + 32] not in C2PA_MANIFEST_UUIDS:
                return False
            toggles = payload[offset + 32]
            label = payload[offset + 33:offset + 8 + description_size].split(b"\0", 1)[0]
            if toggles & 0x03 != 0x03 or not label:
                return False
            manifest_count += 1
        offset += size
    return offset == len(payload) and manifest_count > 0


def strip_c2pa_manifest(doc):
    """Remove one structurally identified C2PA manifest before normal PDF checks.

    The manifest is treated as opaque metadata, never as trusted provenance or
    an attachment to extract. The original upload remains unchanged in storage.
    """
    if doc.embfile_count() != 1:
        raise ValueError("embedded files")
    catalog = doc.pdf_catalog()
    kind, association = doc.xref_get_key(catalog, "AF")
    refs = re.findall(r"(?<!\d)(\d+)\s+0\s+R", association) if kind == "array" else []
    if len(refs) != 1:
        raise ValueError("associated file")
    associated_xref = int(refs[0])
    specs = [xref for xref in range(1, doc.xref_length())
             if doc.xref_get_key(xref, "Type") == ("name", "/Filespec")]
    if specs != [associated_xref]:
        raise ValueError("filespec")
    if doc.xref_get_key(associated_xref, "AFRelationship") != ("name", "/C2PA_Manifest"):
        raise ValueError("attachment relationship")
    kind, embedded = doc.xref_get_key(associated_xref, "EF/F")
    match = XREF.fullmatch(embedded) if kind == "xref" else None
    if not match:
        raise ValueError("embedded stream")
    stream_xref = int(match[1])
    subtype = doc.xref_get_key(stream_xref, "Subtype")
    if subtype not in (("name", "/application#2Fc2pa"), ("name", "/application/c2pa")):
        raise ValueError("attachment subtype")
    payload = doc.xref_stream(stream_xref)
    # C2PA stores use a JUMBF superbox. Require a bounded, complete top-level
    # box with a C2PA label; MIME and PDF relationship fields alone are not enough.
    if not is_c2pa_jumbf(payload):
        raise ValueError("manifest format")
    names_kind, names_tree = doc.xref_get_key(catalog, "Names/EmbeddedFiles/Names")
    if names_kind != "array" or not re.search(rf"(?<!\d){associated_xref}\s+0\s+R", names_tree):
        raise ValueError("manifest reference")

    # Delete only the verified manifest. PyMuPDF garbage collection rewrites a
    # clean in-memory derivative so the existing dangerous-name scanner still
    # inspects every retained object. The stored upload is never rewritten.
    doc.embfile_del(doc.embfile_names()[0])
    doc.xref_set_key(catalog, "AF", "null")
    return doc.tobytes(garbage=4, deflate=True)


def inspect(pdf, render, sanitized=False):
    if not re.match(rb"%PDF-(?:1\.[0-7]|2\.0)[\r\n]", pdf) or not pdf.rstrip(b"\x00\t\n\f\r ").endswith(b"%%EOF"):
        raise ValueError("signature")
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        if (not doc.is_pdf or doc.needs_pass or doc.is_encrypted or doc.is_repaired or not 1 <= doc.page_count <= 5
                or doc.xref_get_key(-1, "Encrypt")[0] != "null"):
            raise ValueError("structure")
        if doc.xref_length() > 20000:
            raise ValueError("embedded or too complex")
        if doc.embfile_count():
            clean_pdf = strip_c2pa_manifest(doc)
            if len(clean_pdf) > MAX_PDF:
                raise ValueError("normalized input limit")
            return inspect(clean_pdf, render, sanitized=True)
        parsed, unpacked = 0, 0
        for xref in range(1, doc.xref_length()):
            obj = doc.xref_object(xref, compressed=True).encode("utf-8")
            parsed += len(obj)
            if len(obj) > 512 * 1024 or parsed > 12 * 1024**2:
                raise ValueError("object limit")
            inspect_names(obj, allow_c2pa_container=sanitized and xref == doc.pdf_catalog())
            if doc.xref_get_key(xref, "Subtype") == ("name", "/Image"):
                width = doc.xref_get_key(xref, "Width")[1]
                height = doc.xref_get_key(xref, "Height")[1]
                image_pixels(int(width), int(height))
            if doc.xref_is_stream(xref):
                size = len(doc.xref_stream(xref))
                unpacked += size
                if size > MAX_STREAM or unpacked > MAX_STREAMS:
                    raise ValueError("decoded stream limit")
        counts = []
        images = []
        pixels = 0
        for page in doc:
            rect = page.rect
            if rect.width <= 0 or rect.height <= 0 or max(rect.width, rect.height) > 14400:
                raise ValueError("dimensions")
            for image in page.get_image_info():
                pixels += image_pixels(image["width"], image["height"])
                if pixels > MAX_DOCUMENT_PIXELS:
                    raise ValueError("document image limit")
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
