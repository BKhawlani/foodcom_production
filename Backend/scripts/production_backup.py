"""Secure Compose backup and isolated restore verification for Foodcom.

Use `backup` to quiesce local writers, archive PostgreSQL and persistent public/private
files, then resume only services that were running. `verify` restores into a new database
and temporary directories; it never targets the active database or Docker volumes.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path

VOLUME_KEYS = ("private_files", "cms_media", "website_dist")
WRITERS = ("api", "worker", "cms-worker")
DEFAULT_MIN_FREE_MIB = 4096


def run(args: list[str], *, check=True, stdout=None, stdin=None) -> subprocess.CompletedProcess:
    return subprocess.run(args, check=check, stdout=stdout, stdin=stdin, stderr=subprocess.PIPE)


def compose_base(compose_file: Path, env_file: Path | None) -> list[str]:
    result = ["docker", "compose", "--file", str(compose_file.resolve())]
    if env_file:
        result += ["--env-file", str(env_file.resolve())]
    return result


def compose_config(base: list[str]) -> dict:
    result = run(base + ["config", "--format", "json"], stdout=subprocess.PIPE)
    return json.loads(result.stdout)


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def database_fingerprint(base: list[str], database: str = "$POSTGRES_DB") -> str:
    query = ("select (select version_num from alembic_version) || '|' || "
             "(select count(*) from cms_revisions) || '|' || "
             "(select count(*) from users) || '|' || "
             "(select count(*) from applications) || '|' || "
             "(select count(*) from inquiries) || '|' || "
             "(select count(*) from permissions) || '|' || "
             "(select count(*) from audit_logs) || '|' || "
             "(select draft_revision_id || ':' || published_revision_id from cms_content where content_key='foodcom-site')")
    command = base + ["exec", "-T", "db", "sh", "-c",
                      f'psql -U "$POSTGRES_USER" -d "{database}" -Atc "{query}"']
    return run(command, stdout=subprocess.PIPE).stdout.decode().strip()


def service_running(base: list[str]) -> set[str]:
    result = run(base + ["ps", "--status", "running", "--services"], stdout=subprocess.PIPE)
    return {item.strip() for item in result.stdout.decode().splitlines() if item.strip()}


def ensure_backup_root(path: Path, minimum_free_mib: int) -> Path:
    path = path.expanduser()
    if path.is_symlink():
        raise RuntimeError("BACKUP_DIRECTORY_INVALID")
    path = path.resolve()
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.is_symlink() or not path.is_dir():
        raise RuntimeError("BACKUP_DIRECTORY_INVALID")
    os.chmod(path, 0o700)
    if shutil.disk_usage(path).free < minimum_free_mib * 1024 * 1024:
        raise RuntimeError("BACKUP_DISK_SPACE_LOW")
    return path


def write_stream(command: list[str], destination: Path) -> dict:
    digest = hashlib.sha256()
    total = 0
    with destination.open("xb") as output:
        os.chmod(destination, 0o600)
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert process.stdout is not None
        while chunk := process.stdout.read(1024 * 1024):
            output.write(chunk)
            digest.update(chunk)
            total += len(chunk)
        stderr = process.stderr.read() if process.stderr else b""
        code = process.wait()
        output.flush()
        os.fsync(output.fileno())
    if code:
        destination.unlink(missing_ok=True)
        raise RuntimeError(f"BACKUP_COMMAND_FAILED:{stderr.decode(errors='replace')[-600:]}")
    return {"name": destination.name, "bytes": total, "sha256": digest.hexdigest()}


def copy_config(secret_path: Path | None, root: Path, timestamp: str) -> list[dict]:
    config_root = root / "restricted-config"
    config_root.mkdir(mode=0o700, exist_ok=True)
    os.chmod(config_root, 0o700)
    copied = []
    if secret_path:
        if secret_path.is_symlink():
            raise RuntimeError("CONFIG_SECRET_FILE_INVALID")
        source = secret_path.resolve(strict=True)
        if not source.is_file():
            raise RuntimeError("CONFIG_SECRET_FILE_INVALID")
        target = config_root / f"foodcom_env_{timestamp}.env"
        shutil.copyfile(source, target)
        os.chmod(target, 0o600)
        copied.append({"name": str(target.relative_to(root)), "sha256": file_sha256(target)})
    return copied


def backup(args) -> dict:
    root = ensure_backup_root(args.backup_dir, args.min_free_mib)
    base = compose_base(args.compose_file, args.env_file)
    config = compose_config(base)
    volume_names = {key: config["volumes"][key]["name"] for key in VOLUME_KEYS}
    running = service_running(base)
    active_writers = [name for name in WRITERS if name in running]
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    artifacts = []
    stopped = False
    source_fingerprint = None
    try:
        if active_writers:
            stopped = True
            run(base + ["stop", *active_writers])
        source_fingerprint = database_fingerprint(base)
        database_path = root / f"foodcom_backup_{timestamp}_database.dump"
        db_command = base + ["exec", "-T", "db", "sh", "-c",
                             'exec pg_dump -Fc --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"']
        artifacts.append(write_stream(db_command, database_path))
        for key, volume_name in volume_names.items():
            target = root / f"foodcom_backup_{timestamp}_{key}.tar.gz"
            command = ["docker", "run", "--rm", "--volume", f"{volume_name}:/source:ro",
                       "alpine:3.23", "tar", "-C", "/source", "--numeric-owner", "-czf", "-", "."]
            artifacts.append(write_stream(command, target))
        secrets = copy_config(args.config_secret, root, timestamp)
        manifest = {"created_at": datetime.now(timezone.utc).isoformat(), "compose_file": str(args.compose_file),
                    "volume_names": volume_names, "quiesced_services": active_writers,
                    "database_fingerprint": source_fingerprint,
                    "artifacts": artifacts, "restricted_config": secrets,
                    "preview_artifacts": "omitted; regenerate from immutable CMS revisions"}
        manifest_path = root / f"foodcom_backup_{timestamp}_manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        os.chmod(manifest_path, 0o600)
        checksum_path = root / f"foodcom_backup_{timestamp}.sha256"
        checksum_path.write_text("".join(f"{item['sha256']}  {item['name']}\n" for item in artifacts), encoding="ascii")
        os.chmod(checksum_path, 0o600)
        if args.remote:
            run(["rsync", "-a", "--chmod=Du=rwx,Dgo=,Fu=rw,Fgo=", *[str(root / item["name"]) for item in artifacts],
                 str(manifest_path), str(checksum_path), args.remote])
            if secrets and not args.remote_config:
                raise RuntimeError("REMOTE_CONFIG_DESTINATION_REQUIRED")
            if secrets:
                run(["rsync", "-a", "--chmod=Du=rwx,Dgo=,Fu=rw,Fgo=",
                     *[str(root / item["name"]) for item in secrets], args.remote_config])
        prune(root, args.retention_days)
        return {"manifest": str(manifest_path), "sha256_file": str(checksum_path), "artifacts": artifacts,
                "restricted_config_copies": len(secrets), "quiesced_services": active_writers}
    finally:
        if stopped:
            resume = [name for name in active_writers if name in WRITERS]
            if resume:
                run(base + ["start", *resume], check=False)


def prune(root: Path, retention_days: int) -> None:
    if retention_days <= 0:
        return
    cutoff = datetime.now().timestamp() - retention_days * 86400
    pattern = re.compile(r"^foodcom_backup_\d{8}T\d{6}Z(?:_.*\.(?:dump|tar\.gz|json)|\.sha256)$")
    for candidate in root.iterdir():
        if candidate.is_file() and not candidate.is_symlink() and pattern.fullmatch(candidate.name):
            if candidate.stat().st_mtime < cutoff:
                candidate.unlink()
    config_root = root / "restricted-config"
    if config_root.is_dir() and not config_root.is_symlink():
        for candidate in config_root.glob("foodcom_env_*.env"):
            if candidate.is_file() and not candidate.is_symlink() and candidate.stat().st_mtime < cutoff:
                candidate.unlink()


def verify(args) -> dict:
    if args.manifest.is_symlink():
        raise RuntimeError("BACKUP_MANIFEST_PATH_INVALID")
    manifest_path = args.manifest.resolve(strict=True)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    root = manifest_path.parent
    for item in manifest["artifacts"]:
        if Path(item["name"]).name != item["name"]:
            raise RuntimeError("BACKUP_ARTIFACT_PATH_INVALID")
        candidate = root / item["name"]
        if candidate.is_symlink():
            raise RuntimeError("BACKUP_ARTIFACT_PATH_INVALID")
        path = candidate.resolve(strict=True)
        if path.parent != root:
            raise RuntimeError("BACKUP_ARTIFACT_PATH_INVALID")
        digest = file_sha256(path)
        if digest != item["sha256"]:
            raise RuntimeError(f"BACKUP_CHECKSUM_FAILED:{item['name']}")
    base = compose_base(args.compose_file, args.env_file)
    db_dump = next(root / item["name"] for item in manifest["artifacts"] if item["name"].endswith("_database.dump"))
    isolated_name = "foodcom_restore_verify_" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    create = base + ["exec", "-T", "db", "sh", "-c", f'createdb -U "$POSTGRES_USER" {isolated_name}']
    run(create)
    try:
        restore = base + ["exec", "-T", "db", "sh", "-c",
                          f'pg_restore --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d {isolated_name}']
        with db_dump.open("rb") as stream:
            run(restore, stdin=stream)
        restored_fingerprint = database_fingerprint(base, isolated_name)
        if restored_fingerprint != manifest["database_fingerprint"]:
            raise RuntimeError("RESTORED_DATABASE_CONTENT_MISMATCH")
        revision = restored_fingerprint.split("|", 1)[0]
        restored_storage = {}
        with tempfile.TemporaryDirectory(prefix="foodcom-restore-verify-", dir=root) as temp:
            temp_root = Path(temp)
            os.chmod(temp_root, 0o700)
            for item in manifest["artifacts"]:
                if not item["name"].endswith(("_private_files.tar.gz", "_cms_media.tar.gz", "_website_dist.tar.gz")):
                    continue
                destination = temp_root / item["name"].removesuffix(".tar.gz")
                destination.mkdir(mode=0o700)
                total = 0
                with tarfile.open(root / item["name"], "r:gz") as archive:
                    members = archive.getmembers()
                    total = sum(member.size for member in members if member.isfile())
                    available = shutil.disk_usage(temp_root).free
                    if total + args.min_free_mib * 1024 * 1024 > available:
                        raise RuntimeError("RESTORE_VERIFICATION_SPACE_LOW")
                    for member in members:
                        if member.islnk() or member.isdev() or member.isfifo():
                            raise RuntimeError("BACKUP_ARCHIVE_UNSAFE_ENTRY")
                        if member.issym():
                            if member.linkname.startswith(("/", "\\")) or "\\" in member.linkname:
                                raise RuntimeError("BACKUP_ARCHIVE_UNSAFE_SYMLINK")
                            link_target = posixpath.normpath(posixpath.join(posixpath.dirname(member.name), member.linkname))
                            if link_target == ".." or link_target.startswith("../"):
                                raise RuntimeError("BACKUP_ARCHIVE_UNSAFE_SYMLINK")
                        target = (destination / member.name).resolve()
                        if not target.is_relative_to(destination.resolve()):
                            raise RuntimeError("BACKUP_ARCHIVE_PATH_INVALID")
                    archive.extractall(destination, filter="data")
                restored_storage[item["name"]] = {"bytes": total, "entries": sum(1 for _ in destination.rglob("*"))}
        return {"status": "verified", "restored_alembic_revision": revision,
                "isolated_database": isolated_name, "restored_storage": restored_storage}
    finally:
        run(base + ["exec", "-T", "db", "sh", "-c", f'dropdb --if-exists -U "$POSTGRES_USER" {isolated_name}'], check=False)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for name in ("backup", "verify"):
        item = sub.add_parser(name)
        item.add_argument("--compose-file", type=Path, required=True)
        item.add_argument("--env-file", type=Path)
        item.add_argument("--min-free-mib", type=int, default=DEFAULT_MIN_FREE_MIB)
    create = sub.choices["backup"]
    create.add_argument("--backup-dir", type=Path, required=True)
    create.add_argument("--config-secret", type=Path)
    create.add_argument("--remote", help="optional preconfigured SSH/rsync destination")
    create.add_argument("--remote-config", help="separate restricted destination for secrets, required with --remote and --config-secret")
    create.add_argument("--retention-days", type=int, default=30)
    sub.choices["verify"].add_argument("--manifest", type=Path, required=True)
    args = parser.parse_args()
    result = backup(args) if args.action == "backup" else verify(args)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
