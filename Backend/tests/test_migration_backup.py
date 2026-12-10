from hashlib import sha256
import json

from sqlalchemy import select

from app.database import session_factory
from app.database_schema import applications, resumes
from scripts.backup_verify import inventory
from scripts.import_legacy import run_import


def example(pdf, tmp_path):
    (tmp_path / "legacy-drive.pdf").write_bytes(pdf)
    return {
        "Candidates": [{"candidate_id": "legacy-person", "full_name": "Synthetic",
                        "phone": 1234567, "skills_json": json.dumps(["Test"])}],
        "Resumes": [{"resume_id": "legacy-resume", "candidate_id": "legacy-person",
                     "drive_file_id": "legacy-drive", "file_hash": sha256(pdf).hexdigest()}],
        "Applications": [{"application_id": "legacy-application", "candidate_id": "legacy-person",
                          "resume_id": "legacy-resume", "status": "NEW",
                          "submitted_at": "2025-01-01T03:00:00+03:00"}],
    }


def test_import_dry_run_and_quarantine(pdf, tmp_path):
    bundle = example(pdf, tmp_path)
    result = run_import(bundle, tmp_path)
    assert result == {"counts": {"valid": 3}, "quarantine": []}
    bundle["Candidates"].append(bundle["Candidates"][0])
    cleaned = run_import(bundle, tmp_path)
    assert len(cleaned["quarantine"]) == 4 and not cleaned["counts"]


def test_import_idempotent_and_private_hash_inventory(db_settings, pdf, tmp_path):
    source = tmp_path / "fixture"
    source.mkdir()
    bundle = example(pdf, source)
    with session_factory()() as db:
        assert run_import(bundle, source, db)["counts"] == {"inserted": 3}
        assert run_import(bundle, source, db)["counts"] == {"existing": 3}
        assert db.scalar(select(applications.c.id)) == "legacy-application"
        key = db.scalar(select(resumes.c.storage_key))
    assert inventory(db_settings.storage_root)[key] == {"size": len(pdf), "sha256": sha256(pdf).hexdigest()}
