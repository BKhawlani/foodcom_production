"""Import approved, offline Sheets JSON and Drive PDF exports."""
import argparse
import json
import re
from collections import Counter
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from secrets import token_hex

from sqlalchemy.exc import IntegrityError
from pydantic import EmailStr, TypeAdapter

from app.core import ID_PATTERN, Problem, advisory, record
from app.database import new_id, now, session_factory
from app.database_schema import (
    ai_jobs, applications, audit_logs, candidates, intake_receipts, interviews, jobs, resume_extractions,
    resumes, settings, users,
)
from app.modules.files.storage import MAX_PDF, filename, pdf_process, save, verified_pdf
from app.modules.resume_ai.extraction import DIGITS, ExtractionError, normalize

TARGETS = {
    "Candidates": ("candidate_id", candidates), "Jobs": ("job_id", jobs),
    "Users": ("user_id", users), "Resumes": ("resume_id", resumes),
    "Applications": ("application_id", applications), "AI_Queue": ("task_id", ai_jobs),
    "Interviews": ("interview_id", interviews), "Activity_Logs": ("log_id", audit_logs),
    "Settings": ("setting_key", settings), "Idempotency": ("idempotency_key", intake_receipts),
}
QUEUE_STATES = {"PENDING": "pending", "PROCESSING": "pending", "RETRY": "retrying",
                "RETRYING": "retrying", "FAILED": "failed", "COMPLETED": "completed"}


class Invalid(ValueError):
    pass


def ident(value):
    if not isinstance(value, str) or not re.fullmatch(ID_PATTERN, value):
        raise Invalid("invalid_id")
    return value


def content(row, key, maximum=120, required=False):
    value = row.get(key)
    if value in (None, "") and not required:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > maximum or "\x00" in value:
        raise Invalid(f"invalid_{key}")
    return value.strip()


def date(value):
    if value in ("", None):
        return None
    if not isinstance(value, str):
        raise Invalid("invalid_timestamp")
    point = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if point.tzinfo is None:
        raise Invalid("timestamp_requires_offset")
    return point.astimezone(UTC)


def number(value, default=0):
    if value in ("", None):
        return default
    if type(value) is int and 0 <= value <= 2_147_483_647:
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,9}", value):
        return int(value)
    raise Invalid("invalid_integer")


def json_data(value, kind):
    if value in (None, ""):
        return None
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, kind):
        raise Invalid("invalid_json_shape")
    return value


def contact(row):
    phone = row.get("phone")
    if type(phone) is int and 0 <= phone <= 9_007_199_254_740_991:
        phone = str(phone)
    if isinstance(phone, str):
        phone = phone.strip().translate(DIGITS)
    return {
        "name": content(row, "full_name", 150, True), "email": content(row, "email", 254),
        "phone": content({"phone": phone}, "phone", 30),
        **{key: content(row, key) for key in ("country", "nationality", "city")},
    }


def load_pdf(files, row):
    drive_id = ident(row.get("drive_file_id"))
    path = files / f"{drive_id}.pdf"
    if path.is_symlink() or path.resolve().parent != files:
        raise Invalid("invalid_file_path")
    with path.open("rb") as stream:
        pdf = stream.read(MAX_PDF + 1)
    expected = row.get("file_hash")
    actual = sha256(pdf).hexdigest()
    if not pdf or len(pdf) > MAX_PDF or (expected and expected.lower() != actual):
        raise Invalid("file_integrity")
    if row.get("file_size") not in (None, "") and number(row["file_size"]) != len(pdf):
        raise Invalid("file_integrity")
    if row.get("mime_type") not in (None, "", "application/pdf"):
        raise Invalid("file_type")
    pages, _ = pdf_process(pdf)
    return drive_id, pdf, actual, pages


def convert(tab, row, resolved, files):
    key_attr, _ = TARGETS[tab]
    key = ident(row.get(key_attr))
    if tab == "Idempotency":
        key = key.lower()
    data = {"id": key}

    def parent(key, target, nullable=False):
        val = row.get(key)
        if val in ("", None) and nullable:
            return None
        val = ident(val)
        if val not in resolved[target]:
            raise Invalid("missing_parent")
        return val

    if tab in {"Candidates", "Jobs", "Users", "AI_Queue", "Interviews", "Idempotency", "Settings"}:
        for col in ("created_at", "updated_at"):
            if col not in TARGETS[tab][1].c:
                continue
            if (value := date(row.get(col))) is not None:
                data[col] = value
    binary, extraction = None, None
    if tab == "Candidates":
        data.update(contact(row))
        collections = ("skills_json", "languages_json", "education_json", "experience_json", "certifications_json")
        data["legacy_profile"] = {key: json_data(row.get(key), list) for key in collections}
        data["legacy_profile"].update({key: content(row, key, 3000) for key in (
            "current_job_title", "highest_education", "specialization", "professional_summary",
        )})
        years = row.get("years_of_experience")
        if years not in ("", None):
            value = float(years)
            if not 0 <= value <= 80:
                raise Invalid("invalid_years")
            data["legacy_profile"]["years_of_experience"] = value
    elif tab == "Jobs":
        data.update(title=content(row, "job_title", 200, True),
                    status=content(row, "status", 30) or "CLOSED",
                    **{key: content(row, key, 12000 if key in ("description", "requirements") else 100 if
                                    key == "employment_type" else 150)
                       for key in ("department", "location", "employment_type", "description", "requirements")})
    elif tab == "Users":
        data.update(email=TypeAdapter(EmailStr).validate_python(content(row, "email", 254, True)).casefold(), name=content(row, "full_name", 150, True),
                    active=False, password_hash="import-disabled")
    elif tab == "Resumes":
        drive_id, binary, hash_value, pages = load_pdf(files, row)
        data.update(candidate_id=parent("candidate_id", "Candidates"), legacy_drive_id=drive_id,
                    filename=filename(content(row, "file_name", 255) or "resume.pdf"),
                    mime_type="application/pdf", size=len(binary), sha256=hash_value, pages=pages,
                    storage_key=token_hex(32), uploaded_at=date(row.get("uploaded_at")) or now())
        parse = json_data(row.get("parsed_data_json"), dict)
        if parse:
            normalized, warnings, language = normalize(parse.get("data", parse))
            provider = content({"provider": parse.get("provider") or row.get("ai_provider")}, "provider", 20)
            model = content({"model": parse.get("model") or row.get("ai_model")}, "model", 200)
            if not provider or provider.lower() not in {"gemini", "nvidia"} or not model:
                raise Invalid("missing_extraction_provenance")
            extraction = {"id": new_id(), "resume_id": key, "provider": provider.lower(), "model": model,
                          "prompt_version": "legacy", "schema_version": "1.0", "data": normalized,
                          "warnings": warnings, "language": language,
                          "requires_review": bool(warnings or parse.get("requires_review") is True
                                                  or row.get("parsing_status") == "REVIEW_REQUIRED"),
                          "created_at": date(row.get("parsed_at")) or data["uploaded_at"]}
    elif tab == "Applications":
        candidate = parent("candidate_id", "Candidates")
        resume = parent("resume_id", "Resumes")
        if resolved["Resumes"][resume]["candidate_id"] != candidate:
            raise Invalid("resume_owner_mismatch")
        data.update(candidate_id=candidate, resume_id=resume, job_id=parent("job_id", "Jobs", True),
                    source=content(row, "source", 40) or "LEGACY", status=content(row, "status", 32, True),
                    submitted_at=date(row.get("submitted_at")) or now(),
                    updated_at=date(row.get("updated_at")) or now(), consent_at=date(row.get("consent_at")),
                    **{key: content(row, key, cap) for key, cap in (("privacy_notice_version", 100),
                          ("preferred_field", 120), ("locale", 8), ("notes", 10000))})
        # Legacy rows may already mix submitted and extracted contact data. Unknown provenance stays unknown.
    elif tab == "AI_Queue":
        status = QUEUE_STATES.get(row.get("status"))
        if not status:
            raise Invalid("unknown_queue_status")
        attempts, maximum = number(row.get("attempts")), number(row.get("max_attempts"), 3)
        if not maximum:
            raise Invalid("invalid_attempt_limit")
        data.update(resume_id=parent("resume_id", "Resumes"), status=status, attempts=attempts,
                    max_attempts=maximum, error_code="UNKNOWN_PROCESSING_ISSUE" if row.get("last_error") else None,
                    next_retry_at=date(row.get("next_retry_at")), started_at=date(row.get("started_at")),
                    completed_at=date(row.get("completed_at")))
    elif tab == "Interviews":
        data.update(application_id=parent("application_id", "Applications"),
                    interviewer_id=parent("interviewer_id", "Users", True), scheduled_at=date(row.get("scheduled_at")),
                    **{key: content(row, key, cap) for key, cap in (("interview_type", 80), ("status", 50),
                                                                  ("meeting_link", 1000), ("feedback", 10000))})
    elif tab == "Activity_Logs":
        data.update(actor_id=parent("user_id", "Users", True), action=content(row, "action", 128, True),
                    entity_type=content(row, "entity_type", 40) or "legacy",
                    entity_id=content(row, "entity_id", 128), request_id="legacy-import",
                    created_at=date(row.get("created_at")) or now(), details={"imported": True})
    elif tab == "Settings":
        if key != "operator_note":
            raise Invalid("legacy_setting_requires_review")
        data["value"] = content(row, "setting_value", 1000)
    else:
        hash_value = row.get("request_hash")
        status = row.get("status")
        if not isinstance(hash_value, str) or not re.fullmatch(r"[a-f0-9]{64}", hash_value):
            raise Invalid("invalid_fingerprint")
        if status not in {"PROCESSING", "REVIEW_REQUIRED", "COMPLETED"}:
            raise Invalid("invalid_receipt_state")
        data.update(request_hash=hash_value, status=status,
                    application_id=parent("application_id", "Applications", status != "COMPLETED"))
    return data, binary, extraction


def run_import(bundled, files, db=None):
    counts, quarantine = Counter(), []
    resolved = {tab: {} for tab in TARGETS}
    files = files.resolve()
    if not isinstance(bundled, dict) or set(bundled) - set(TARGETS):
        raise Invalid("unknown_table")
    if db:
        advisory(db, "legacy-import")
    for tab, (id_key, target) in TARGETS.items():
        source = bundled.get(tab, [])
        if not isinstance(source, list):
            raise Invalid("expected_table_array")
        seen = Counter(str(raw.get(id_key)).lower() if tab == "Idempotency" else str(raw.get(id_key))
                       for raw in source if isinstance(raw, dict))
        for index, row in enumerate(source, 2):
            try:
                if not isinstance(row, dict):
                    raise Invalid("expected_row_object")
                key = str(row.get(id_key))
                if seen[key.lower() if tab == "Idempotency" else key] > 1:
                    raise Invalid("duplicate_id")
                data, pdf, extraction = convert(tab, row, resolved, files)
                if data.get("status") in {"pending", "retrying"} and tab == "AI_Queue":
                    if any(item["resume_id"] == data["resume_id"] and item["status"] in {"pending", "retrying"}
                           for item in resolved[tab].values()):
                        raise Invalid("duplicate_active_job")
                previous = record(db, target, data["id"]) if db else None
                if previous:
                    invariants = {
                        "Resumes": ("candidate_id", "sha256", "size"), "Applications": ("candidate_id", "resume_id", "job_id"),
                        "AI_Queue": ("resume_id",), "Idempotency": ("request_hash", "application_id"),
                    }.get(tab, ())
                    if any(previous[key] != data[key] for key in invariants):
                        raise Invalid("existing_identity_mismatch")
                    if tab == "Resumes":
                        verified_pdf(previous)
                    counts["existing"] += 1
                elif db:
                    with db.begin_nested():
                        if pdf:
                            advisory(db, f"object:{data['storage_key']}")
                            save(data["storage_key"], pdf)
                        db.execute(target.insert().values(**data))
                        if extraction:
                            db.execute(resume_extractions.insert().values(**extraction))
                    counts["inserted"] += 1
                else:
                    counts["valid"] += 1
                resolved[tab][data["id"]] = data
            except Invalid as error:
                quarantine.append({"table": tab, "row": index, "reason": str(error)})
            except (ValueError, TypeError, OSError, IntegrityError, Problem, ExtractionError):
                quarantine.append({"table": tab, "row": index, "reason": "record_or_file_validation_failed"})
    if db:
        db.commit()
    return {"counts": dict(counts), "quarantine": quarantine}


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("bundle", type=Path)
    cli.add_argument("files", type=Path)
    cli.add_argument("--apply", action="store_true")
    cli.add_argument("--report", type=Path)
    args = cli.parse_args()
    data = json.loads(args.bundle.read_text(encoding="utf-8"))
    if args.apply:
        with session_factory()() as db:
            result = run_import(data, args.files, db)
    else:
        result = run_import(data, args.files)
    if args.report:
        with args.report.open("x", encoding="utf-8") as out:
            json.dump(result, out, indent=2)
    print(json.dumps({"counts": result["counts"], "quarantined": len(result["quarantine"])}))
    raise SystemExit(2 if result["quarantine"] else 0)


if __name__ == "__main__":
    main()
