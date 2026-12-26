"""Versioned shared application form configuration and administrative APIs."""

import json
import math
import re
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Request
from pydantic import Field
from sqlalchemy import func, select, update

from app.core import DB, Problem, advisory, audit, envelope, one, rows
from app.database import new_id, now
from app.database_schema import application_form_versions, application_forms, users
from app.modules.application_field_ids import JOB_SELECTION_FIELD_ID, PREFERRED_FIELD_ID, PREFERRED_FIELD_MAPPING
from app.modules.identity.access import Body, need
from app.modules.identity.candidate_auth import Candidate

router = APIRouter(tags=["Application Form"])
FORM_KEY = "candidate_application"
LOCALES = ("ar", "en")
SUPPORTED_TRANSLATION_KEYS = {"ar", "en", "tr", "id"}
FIELD_TYPES = {
    "short_text",
    "long_text",
    "email",
    "phone",
    "number",
    "date",
    "select",
    "radio",
    "multi_select",
    "checkbox",
    "country",
    "nationality",
    "file",
}
MAPPINGS = {
    "candidate.name",
    "candidate.phone",
    "candidate.nationality",
    "candidate.country",
    "candidate.city",
    "application.job_id",
    PREFERRED_FIELD_MAPPING,
    "application.resume_id",
    "application.consent",
}
PROTECTED = {"full_name", "verified_email", "primary_resume", "consent"}
MAX_SECTIONS, MAX_FIELDS, MAX_OPTIONS, MAX_BYTES = 12, 80, 40, 100_000
MAX_FILE_BYTES, MAX_FILES = 10 * 1024 * 1024, 5


def _localized(en: str, ar: str, tr: str, id_: str) -> dict[str, str]:
    return {"ar": ar, "en": en, "tr": tr, "id": id_}


def initial_configuration() -> dict[str, Any]:
    def field(key, kind, labels, mapping=None, *, required=True, validation=None, options=None):
        return {
            "id": key,
            "key": key,
            "type": kind,
            "label": labels,
            "placeholder": _localized("", "", "", ""),
            "helpText": _localized("", "", "", ""),
            "required": required,
            "enabled": True,
            "order": 0,
            "validation": validation or {},
            "options": options or [],
            "mapping": mapping,
            "protected": key in PROTECTED,
        }

    def section(key, title, fields):
        return {
            "id": key,
            "title": title,
            "description": _localized("", "", "", ""),
            "enabled": True,
            "order": 0,
            "fields": fields,
        }

    return {
        "id": FORM_KEY,
        "title": _localized("Employment application", "طلب التوظيف", "İş başvurusu", "Lamaran kerja"),
        "sections": [
            section(
                "personal",
                _localized("Personal information", "المعلومات الشخصية", "Kişisel bilgiler", "Informasi pribadi"),
                [
                    field(
                        "full_name",
                        "short_text",
                        _localized("Full name", "الاسم الكامل", "Ad soyad", "Nama lengkap"),
                        "candidate.name",
                        validation={"minLength": 3, "maxLength": 150},
                    ),
                    field(
                        "nationality",
                        "nationality",
                        _localized("Nationality", "الجنسية", "Uyruk", "Kewarganegaraan"),
                        "candidate.nationality",
                    ),
                ],
            ),
            section(
                "contact",
                _localized("Contact information", "معلومات التواصل", "İletişim bilgileri", "Informasi kontak"),
                [
                    field(
                        "verified_email",
                        "email",
                        _localized(
                            "Verified email", "البريد الإلكتروني الموثق", "Doğrulanmış e-posta", "Email terverifikasi"
                        ),
                        None,
                    ),
                    field(
                        "phone",
                        "phone",
                        _localized("Phone number", "رقم الهاتف", "Telefon numarası", "Nomor telepon"),
                        "candidate.phone",
                    ),
                    field(
                        "country",
                        "country",
                        _localized("Country of residence", "بلد الإقامة", "İkamet ülkesi", "Negara tempat tinggal"),
                        "candidate.country",
                    ),
                    field(
                        "city",
                        "short_text",
                        _localized("City", "المدينة", "Şehir", "Kota"),
                        "candidate.city",
                        required=False,
                        validation={"maxLength": 120},
                    ),
                ],
            ),
            section(
                "professional",
                _localized(
                    "Professional information", "المعلومات المهنية", "Mesleki bilgiler", "Informasi profesional"
                ),
                [
                    field(
                        JOB_SELECTION_FIELD_ID,
                        "select",
                        _localized("Position", "الوظيفة", "Pozisyon", "Posisi"),
                        "application.job_id",
                        options=[
                            {
                                "value": "",
                                "label": _localized(
                                    "Choose a current vacancy",
                                    "اختر وظيفة شاغرة",
                                    "Açık pozisyon seçin",
                                    "Pilih lowongan aktif",
                                ),
                            }
                        ],
                    ),
                    field(
                        PREFERRED_FIELD_ID,
                        "select",
                        _localized(
                            "Preferred professional field",
                            "المجال المهني المفضل",
                            "Tercih edilen meslek alanı",
                            "Bidang profesional pilihan",
                        ),
                        PREFERRED_FIELD_MAPPING,
                        required=False,
                        options=[],
                    ),
                ],
            ),
            section(
                "documents",
                _localized("Documents", "المستندات", "Belgeler", "Dokumen"),
                [
                    field(
                        "primary_resume",
                        "file",
                        _localized("CV or resume", "السيرة الذاتية", "Özgeçmiş", "CV atau resume"),
                        "application.resume_id",
                        validation={"allowedTypes": ["application/pdf"], "maxBytes": MAX_FILE_BYTES, "maxFiles": 1},
                    ),
                    field(
                        "consent",
                        "checkbox",
                        _localized(
                            "I agree to the privacy notice",
                            "أوافق على إشعار الخصوصية",
                            "Gizlilik bildirimini kabul ediyorum",
                            "Saya menyetujui pemberitahuan privasi",
                        ),
                        "application.consent",
                    ),
                ],
            ),
        ],
    }


def ensure_form(db):
    advisory(db, "application-form:initialize")
    form = one(db, select(application_forms).where(application_forms.c.form_key == FORM_KEY).with_for_update())
    if not form:
        form_id = new_id()
        db.execute(
            application_forms.insert().values(
                id=form_id, form_key=FORM_KEY, draft_configuration=initial_configuration(), lock_version=1
            )
        )
        db.commit()
        form = one(db, select(application_forms).where(application_forms.c.id == form_id))
    return form


class DraftWrite(Body):
    lockVersion: int = Field(ge=1)
    configuration: dict[str, Any]


class ValidateWrite(Body):
    configuration: dict[str, Any]


class RestoreWrite(Body):
    lockVersion: int = Field(ge=1)


def _fail(path: str, message: str):
    raise Problem(422, "INVALID_APPLICATION_FORM")


def validate_configuration(config: Any, *, publish=False) -> list[str]:
    errors: list[str] = []
    if not isinstance(config, dict):
        return ["payload"]
    try:
        if len(json.dumps(config, ensure_ascii=False, allow_nan=False).encode()) > MAX_BYTES:
            return ["payload"]
    except (TypeError, ValueError, RecursionError):
        return ["payload"]
    if set(config) != {"id", "title", "sections"}:
        return ["configuration_keys"]
    if config.get("id") != FORM_KEY or not isinstance(config.get("sections"), list):
        return ["structure"]
    if len(config["sections"]) < 1 or len(config["sections"]) > MAX_SECTIONS:
        errors.append("section_limit")
    if not _translations(config.get("title"), publish):
        errors.append("form_title_translations")
    section_ids, field_ids, field_keys, mappings = set(), set(), set(), set()
    total_fields = 0
    protected_seen: set[str] = set()
    for section in config["sections"]:
        if not isinstance(section, dict):
            errors.append("section_shape")
            continue
        if set(section) != {"id", "title", "description", "enabled", "order", "fields"}:
            errors.append("section_keys")
        sid = section.get("id")
        if not isinstance(sid, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", sid) or sid in section_ids:
            errors.append("section_id")
        else:
            section_ids.add(sid)
        if not isinstance(section.get("enabled"), bool) or not isinstance(section.get("order"), int):
            errors.append("section_state")
        if not _translations(section.get("title"), publish):
            errors.append(f"section_title:{sid}")
        if not _translations(section.get("description"), False):
            errors.append(f"section_description:{sid}")
        if not isinstance(section.get("fields"), list):
            errors.append(f"section_fields:{sid}")
            continue
        total_fields += len(section["fields"])
        for field in section["fields"]:
            if not isinstance(field, dict):
                errors.append("field_shape")
                continue
            if set(field) != {
                "id",
                "key",
                "type",
                "label",
                "placeholder",
                "helpText",
                "required",
                "enabled",
                "order",
                "validation",
                "options",
                "mapping",
                "protected",
            }:
                errors.append("field_keys")
            fid, key, kind = field.get("id"), field.get("key"), field.get("type")
            if not isinstance(fid, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", fid) or fid in field_ids:
                errors.append("field_id")
            if not isinstance(key, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", key) or key in field_keys:
                errors.append("field_key")
            if isinstance(fid, str):
                field_ids.add(fid)
            if isinstance(key, str):
                field_keys.add(key)
            if not isinstance(kind, str) or kind not in FIELD_TYPES:
                errors.append(f"field_type:{fid}")
                kind = "invalid"
            if not _translations(field.get("label"), publish):
                errors.append(f"field_label:{fid}")
            for translation_key in ("placeholder", "helpText"):
                if not _translations(field.get(translation_key), False):
                    errors.append(f"field_translation:{fid}")
            if (
                not isinstance(field.get("required"), bool)
                or not isinstance(field.get("enabled"), bool)
                or not isinstance(field.get("protected"), bool)
                or not isinstance(field.get("order"), int)
            ):
                errors.append(f"field_state:{fid}")
            mapping = field.get("mapping")
            if mapping is not None:
                if not isinstance(mapping, str) or mapping not in MAPPINGS or mapping in mappings:
                    errors.append(f"mapping:{fid}")
                else:
                    mappings.add(mapping)
            protected = field.get("protected") is True
            if protected and isinstance(key, str):
                protected_seen.add(key)
            if isinstance(key, str) and key in PROTECTED and (not protected or field.get("enabled") is not True):
                errors.append(f"protected:{key}")
            options = field.get("options", [])
            if kind in {"select", "radio", "multi_select"}:
                if (not isinstance(options, list) or len(options) > MAX_OPTIONS or
                        (field.get("required") is True and len(options) < 1)):
                    errors.append(f"options:{fid}")
                else:
                    option_values = set()
                    for option in options:
                        if not isinstance(option, dict) or not isinstance(option.get("value"), str):
                            errors.append(f"option_shape:{fid}")
                            continue
                        if option["value"] in option_values:
                            errors.append(f"option_duplicate:{fid}")
                        option_values.add(option["value"])
                        if "enabled" in option and not isinstance(option["enabled"], bool):
                            errors.append(f"option_enabled:{fid}")
                        if not _translations(option.get("label"), publish):
                            errors.append(f"option_translation:{fid}")
            elif options != []:
                errors.append(f"unexpected_options:{fid}")
            validation = field.get("validation", {})
            allowed_validation = {
                "minLength",
                "maxLength",
                "min",
                "max",
                "minDate",
                "maxDate",
                "allowedTypes",
                "maxBytes",
                "maxFiles",
                "minFiles",
            }
            if not isinstance(validation, dict) or set(validation) - allowed_validation:
                errors.append(f"validation:{fid}")
                validation = {}
            validations_for_type = {
                "short_text": {"minLength", "maxLength"},
                "long_text": {"minLength", "maxLength"},
                "email": {"minLength", "maxLength"},
                "phone": {"minLength", "maxLength"},
                "number": {"min", "max"},
                "date": {"minDate", "maxDate"},
                "file": {"allowedTypes", "maxBytes", "maxFiles", "minFiles"},
            }
            if set(validation) - validations_for_type.get(kind, set()):
                errors.append(f"validation_type:{fid}")
            for name, cap in (
                ("minLength", 10000),
                ("maxLength", 10000),
                ("minFiles", MAX_FILES),
                ("maxFiles", MAX_FILES),
            ):
                value = validation.get(name)
                if value is not None and (
                    not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > cap
                ):
                    errors.append(f"validation_limit:{fid}")
            for name in ("min", "max", "maxBytes"):
                value = validation.get(name)
                cap = MAX_FILE_BYTES if name == "maxBytes" else 10**12
                if value is not None and (
                    not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0 or value > cap
                ):
                    errors.append(f"validation_limit:{fid}")
                elif isinstance(value, float) and not math.isfinite(value):
                    errors.append(f"validation_limit:{fid}")
            if validation.get("minLength", 0) > validation.get("maxLength", 10000):
                errors.append(f"validation_range:{fid}")
            if validation.get("min", 0) > validation.get("max", 10**12):
                errors.append(f"validation_range:{fid}")
            for name in ("minDate", "maxDate"):
                value = validation.get(name)
                if value is not None:
                    try:
                        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
                            errors.append(f"validation_date:{fid}")
                    except ValueError:
                        errors.append(f"validation_date:{fid}")
            if (
                isinstance(validation.get("minDate"), str)
                and isinstance(validation.get("maxDate"), str)
                and validation["minDate"] > validation["maxDate"]
            ):
                errors.append(f"validation_range:{fid}")
            if kind == "file":
                allowed = validation.get("allowedTypes", [])
                safe_types = {"application/pdf", "image/jpeg", "image/png"}
                if (
                    not isinstance(allowed, list)
                    or not allowed
                    or not all(isinstance(value, str) for value in allowed)
                    or not set(allowed) <= safe_types
                ):
                    errors.append(f"file_types:{fid}")
                max_bytes, max_files = validation.get("maxBytes"), validation.get("maxFiles")
                min_files = validation.get("minFiles", 0)
                if (
                    not isinstance(max_bytes, (int, float))
                    or isinstance(max_bytes, bool)
                    or not 0 < max_bytes <= MAX_FILE_BYTES
                    or not isinstance(max_files, int)
                    or isinstance(max_files, bool)
                    or not 1 <= max_files <= MAX_FILES
                    or not isinstance(min_files, int)
                    or isinstance(min_files, bool)
                    or not 0 <= min_files <= max_files
                ):
                    errors.append(f"file_limit:{fid}")
                if key == "primary_resume" and (
                    kind != "file"
                    or field.get("required") is not True
                    or validation.get("allowedTypes") != ["application/pdf"]
                    or validation.get("maxFiles") != 1
                ):
                    errors.append("primary_resume_policy")
            if key == "verified_email" and (
                kind != "email" or field.get("required") is not True or mapping is not None
            ):
                errors.append("verified_email_policy")
            if key == "full_name" and (
                kind != "short_text" or mapping != "candidate.name" or field.get("required") is not True
            ):
                errors.append("full_name_policy")
            if key == "consent" and (
                kind != "checkbox" or mapping != "application.consent" or field.get("required") is not True
            ):
                errors.append("consent_policy")
            if (
                publish
                and field.get("enabled")
                and field.get("required")
                and not _translations(field.get("label"), True)
            ):
                errors.append(f"required_translation:{fid}")
    if total_fields > MAX_FIELDS:
        errors.append("field_limit")
    required = {"full_name", "verified_email", "primary_resume", "consent"}
    if publish and not required <= protected_seen:
        errors.append("required_system_fields")
    mapping_required = {"candidate.name", "application.resume_id", "application.consent"}
    if publish and not mapping_required <= mappings:
        errors.append("required_ats_mappings")
    return errors


def _translations(value, required):
    if not isinstance(value, dict) or set(value) - SUPPORTED_TRANSLATION_KEYS:
        return False
    if not all(isinstance(text, str) and len(text) <= 500 for text in value.values()):
        return False
    if not all(isinstance(value.get(locale), str) for locale in LOCALES):
        return False
    return not required or all(isinstance(value.get(locale), str) and bool(value[locale].strip()) for locale in LOCALES)


def _version_summary(row):
    return {
        "id": row["id"],
        "version": row["version_number"],
        "publishedAt": row["published_at"],
        "publishedBy": row["published_by"],
        "publishedByName": row.get("published_by_name", ""),
    }


@router.get("/api/admin/application-form")
def read_form(db: DB, actor: Annotated[dict, Depends(need("application_form.read"))]):
    form = ensure_form(db)
    published = (
        one(
            db,
            select(application_form_versions, users.c.name.label("published_by_name"))
            .join(users, users.c.id == application_form_versions.c.published_by)
            .where(application_form_versions.c.id == form["published_version_id"]),
        )
        if form["published_version_id"]
        else None
    )
    return envelope(
        {
            "id": form["id"],
            "formKey": form["form_key"],
            "draft": form["draft_configuration"],
            "lockVersion": form["lock_version"],
            "updatedAt": form["updated_at"],
            "updatedBy": form["updated_by"],
            "published": _version_summary(published) if published else None,
        }
    )


@router.put("/api/admin/application-form/draft")
def save_draft(
    body: DraftWrite, request: Request, db: DB, actor: Annotated[dict, Depends(need("application_form.edit"))]
):
    errors = validate_configuration(body.configuration)
    if errors:
        return envelope({"valid": False, "errors": errors})
    form = ensure_form(db)
    result = db.execute(
        update(application_forms)
        .where(application_forms.c.id == form["id"], application_forms.c.lock_version == body.lockVersion)
        .values(
            draft_configuration=body.configuration,
            lock_version=body.lockVersion + 1,
            updated_by=actor["id"],
            updated_at=now(),
        )
        .returning(application_forms.c.lock_version)
    )
    updated = result.scalar_one_or_none()
    if updated is None:
        db.rollback()
        raise Problem(409, "APPLICATION_FORM_CONFLICT")
    audit(
        db, request, "application_form.draft_updated", "application_form", form["id"], actor["id"], lockVersion=updated
    )
    db.commit()
    return envelope({"lockVersion": updated, "saved": True})


@router.post("/api/admin/application-form/validate")
def validate_form(body: ValidateWrite, actor: Annotated[dict, Depends(need("application_form.edit"))]):
    errors = validate_configuration(body.configuration, publish=True)
    return envelope({"valid": not errors, "errors": errors})


@router.post("/api/admin/application-form/publish")
def publish_form(request: Request, db: DB, actor: Annotated[dict, Depends(need("application_form.publish"))]):
    advisory(db, "application-form:publish")
    form = ensure_form(db)
    form = one(db, select(application_forms).where(application_forms.c.id == form["id"]).with_for_update())
    errors = validate_configuration(form["draft_configuration"], publish=True)
    if errors:
        raise Problem(422, "APPLICATION_FORM_INVALID")
    number = (
        db.scalar(
            select(func.max(application_form_versions.c.version_number)).where(
                application_form_versions.c.form_id == form["id"]
            )
        )
        or 0
    ) + 1
    version_id = new_id()
    db.execute(
        application_form_versions.insert().values(
            id=version_id,
            form_id=form["id"],
            version_number=number,
            configuration=form["draft_configuration"],
            published_by=actor["id"],
        )
    )
    db.execute(
        update(application_forms)
        .where(application_forms.c.id == form["id"])
        .values(published_version_id=version_id, updated_at=now())
    )
    audit(
        db, request, "application_form.published", "application_form_version", version_id, actor["id"], version=number
    )
    db.commit()
    return envelope({"id": version_id, "version": number})


@router.get("/api/admin/application-form/versions")
def list_versions(db: DB, actor: Annotated[dict, Depends(need("application_form.read"))]):
    form = ensure_form(db)
    items = rows(
        db,
        select(application_form_versions, users.c.name.label("published_by_name"))
        .join(users, users.c.id == application_form_versions.c.published_by)
        .where(application_form_versions.c.form_id == form["id"])
        .order_by(application_form_versions.c.version_number.desc()),
    )
    return envelope({"items": [_version_summary(item) for item in items]})


@router.get("/api/admin/application-form/versions/{version_id}")
def version_detail(
    version_id: Annotated[str, Path(min_length=1, max_length=128)],
    db: DB,
    actor: Annotated[dict, Depends(need("application_form.read"))],
):
    item = one(
        db,
        select(application_form_versions, users.c.name.label("published_by_name"))
        .join(users, users.c.id == application_form_versions.c.published_by)
        .where(application_form_versions.c.id == version_id),
    )
    if not item:
        raise Problem(404, "NOT_FOUND")
    return envelope({**_version_summary(item), "configuration": item["configuration"]})


@router.post("/api/admin/application-form/versions/{version_id}/restore")
def restore_version(
    version_id: Annotated[str, Path(min_length=1, max_length=128)],
    body: RestoreWrite,
    request: Request,
    db: DB,
    actor: Annotated[dict, Depends(need("application_form.edit"))],
):
    form = ensure_form(db)
    item = one(
        db,
        select(application_form_versions).where(
            application_form_versions.c.id == version_id, application_form_versions.c.form_id == form["id"]
        ),
    )
    if not item:
        raise Problem(404, "NOT_FOUND")
    result = db.execute(
        update(application_forms)
        .where(application_forms.c.id == form["id"], application_forms.c.lock_version == body.lockVersion)
        .values(
            draft_configuration=item["configuration"],
            lock_version=body.lockVersion + 1,
            updated_by=actor["id"],
            updated_at=now(),
        )
        .returning(application_forms.c.lock_version)
    )
    lock_version = result.scalar_one_or_none()
    if lock_version is None:
        db.rollback()
        raise Problem(409, "APPLICATION_FORM_CONFLICT")
    audit(
        db,
        request,
        "application_form.version_restored_to_draft",
        "application_form",
        form["id"],
        actor["id"],
        sourceVersion=item["version_number"],
        lockVersion=lock_version,
    )
    db.commit()
    return envelope({"lockVersion": lock_version, "restoredVersion": item["version_number"]})


@router.get("/api/candidate/application-form")
def candidate_form(db: DB, account: Candidate):
    form = one(db, select(application_forms.c.published_version_id).where(application_forms.c.form_key == FORM_KEY))
    if not form or not form["published_version_id"]:
        raise Problem(404, "APPLICATION_FORM_UNAVAILABLE")
    version = one(
        db,
        select(application_form_versions.c.version_number, application_form_versions.c.configuration).where(
            application_form_versions.c.id == form["published_version_id"]
        ),
    )
    config = version["configuration"]
    public_sections = [
        {
            "id": section["id"],
            "title": section["title"],
            "description": section.get("description", {}),
            "order": section["order"],
            "fields": [
                {
                    key: field.get(key)
                    for key in (
                        "id",
                        "key",
                        "type",
                        "label",
                        "placeholder",
                        "helpText",
                        "required",
                        "order",
                        "validation",
                        "options",
                    )
                }
                for field in section["fields"]
                if field.get("enabled")
            ],
        }
        for section in config["sections"]
        if section.get("enabled")
    ]
    return envelope({"version": version["version_number"], "title": config["title"], "sections": public_sections})
