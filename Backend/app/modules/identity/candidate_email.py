"""Localized candidate authentication and recruitment email rendering and SMTP delivery."""
import logging
import re
import smtplib
import ssl
import time
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr, parseaddr
from html import escape
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.config import Settings

log = logging.getLogger(__name__)

COPY = {
    "en": {
        "brand": "Foodcom Careers", "greeting": "Hello,", "team": "Foodcom Recruitment Team",
        "verify_subject": "Verify your Foodcom Careers email", "verify_title": "Verify your email address",
        "verify_intro": "Use this code to verify your Foodcom Careers account.",
        "verify_expiry": "This code expires in {minutes} minutes. Ignore this message if you did not request it.",
        "reset_subject": "Reset your Foodcom Careers password", "reset_title": "Reset your password",
        "reset_intro": "Use the secure button below to choose a new password.",
        "reset_expiry": "This link expires in {minutes} minutes. Ignore this message if you did not request it.",
        "changed_subject": "Your Foodcom Careers password was changed", "changed_title": "Password changed",
        "changed_body": "Your Foodcom Careers password was changed. If you did not make this change, contact Foodcom to secure your account.",
        "action_reset": "Reset password", "action_track": "View your application",
        "label_code": "Verification code", "label_reference": "Application reference",
        "label_position": "Preferred position", "label_vacancy": "Vacancy", "label_status": "Application status",
        "label_date": "Date", "label_time": "Time", "label_timezone": "Time zone",
        "label_method": "Interview method", "label_location": "Location", "label_phone": "Phone details",
        "label_meeting": "Meeting link", "label_instructions": "Instructions",
        "method_in_person": "In person", "method_online": "Online", "method_telephone": "Telephone",
        "timezones": {"Asia/Riyadh": "Saudi Arabia Time (GMT+3)", "Asia/Aden": "Yemen Time (GMT+3)",
                      "Asia/Dubai": "United Arab Emirates Time (GMT+4)", "Europe/Istanbul": "Türkiye Time (GMT+3)"},
        "status_under_review": "Under Review", "status_interview_requested": "Interview Requested",
        "status_interview_scheduled": "Interview Scheduled", "status_accepted": "Accepted",
        "status_not_selected": "Not Selected", "status_cancelled": "Interview Cancelled",
        "event_application_submitted_subject": "Foodcom received your application",
        "event_application_submitted_title": "Your application has been received",
        "event_application_submitted_body": "Thank you for your interest in joining Foodcom. Your application is under review by our recruitment team.",
        "event_interview_requested_subject": "An interview has been requested",
        "event_interview_requested_title": "We would like to meet you",
        "event_interview_requested_body": "Our recruitment team would like to arrange an interview with you. Review the details below and your application for updates.",
        "event_interview_scheduled_subject": "Your Foodcom interview is scheduled",
        "event_interview_scheduled_title": "Your interview is scheduled",
        "event_interview_scheduled_body": "We look forward to speaking with you. Please review the confirmed appointment details below.",
        "event_interview_rescheduled_subject": "Your Foodcom interview time has changed",
        "event_interview_rescheduled_title": "Your interview has been rescheduled",
        "event_interview_rescheduled_body": "Please use the updated appointment details below.",
        "event_interview_cancelled_subject": "Your Foodcom interview has been cancelled",
        "event_interview_cancelled_title": "Your interview appointment was cancelled",
        "event_interview_cancelled_body": "The appointment below is cancelled and is no longer scheduled. Our recruitment team will contact you if another meeting is arranged.",
        "cancelled_details_title": "Cancelled appointment details", "event_application_accepted_subject": "An update on your Foodcom application",
        "event_application_accepted_title": "Your application has progressed",
        "event_application_accepted_body": "We are pleased to confirm that your application has been accepted for the next recruitment step. This is not an employment offer.",
        "event_application_not_selected_subject": "An update on your Foodcom application",
        "event_application_not_selected_title": "An update on your application",
        "event_application_not_selected_body": "Thank you for your interest in Foodcom. We are unable to progress your application at this stage.",
        "footer": "This message was sent by Foodcom Careers about your recruitment account or application.",
    },
    "ar": {
        "brand": "Foodcom Careers", "greeting": "مرحبًا،", "team": "فريق التوظيف في فودكوم",
        "verify_subject": "تأكيد بريدك الإلكتروني لدى فودكوم", "verify_title": "تأكيد عنوان بريدك الإلكتروني",
        "verify_intro": "استخدم الرمز التالي لتأكيد حسابك في بوابة التوظيف.",
        "verify_expiry": "تنتهي صلاحية هذا الرمز خلال {minutes} دقائق. تجاهل الرسالة إذا لم تطلبه.",
        "reset_subject": "إعادة تعيين كلمة مرور بوابة فودكوم", "reset_title": "إعادة تعيين كلمة المرور",
        "reset_intro": "استخدم الزر الآمن أدناه لاختيار كلمة مرور جديدة.",
        "reset_expiry": "تنتهي صلاحية هذا الرابط خلال {minutes} دقائق. تجاهل الرسالة إذا لم تطلبه.",
        "changed_subject": "تم تغيير كلمة مرور بوابة فودكوم", "changed_title": "تم تغيير كلمة المرور",
        "changed_body": "تم تغيير كلمة مرور حسابك في بوابة التوظيف. إذا لم تقم بهذا التغيير، تواصل مع فودكوم لتأمين حسابك.",
        "action_reset": "إعادة تعيين كلمة المرور", "action_track": "متابعة طلبك",
        "label_code": "رمز التحقق", "label_reference": "رقم الطلب", "label_position": "المسمى المفضل",
        "label_vacancy": "الوظيفة", "label_status": "حالة الطلب", "label_date": "التاريخ", "label_time": "الوقت",
        "label_timezone": "المنطقة الزمنية", "label_method": "طريقة المقابلة", "label_location": "الموقع",
        "label_phone": "تفاصيل الاتصال الهاتفي", "label_meeting": "رابط الاجتماع", "label_instructions": "التعليمات",
        "method_in_person": "حضورية", "method_online": "عن بُعد", "method_telephone": "هاتفية",
        "timezones": {"Asia/Riyadh": "توقيت المملكة العربية السعودية (GMT+3)", "Asia/Aden": "توقيت اليمن (GMT+3)",
                      "Asia/Dubai": "توقيت الإمارات العربية المتحدة (GMT+4)", "Europe/Istanbul": "توقيت تركيا (GMT+3)"},
        "status_under_review": "قيد المراجعة", "status_interview_requested": "طُلبت مقابلة",
        "status_interview_scheduled": "تم تحديد موعد المقابلة", "status_accepted": "تم قبول الطلب",
        "status_not_selected": "لم يتم اختيار الطلب", "status_cancelled": "تم إلغاء المقابلة",
        "event_application_submitted_subject": "تم استلام طلبك لدى فودكوم",
        "event_application_submitted_title": "تم استلام طلب التوظيف",
        "event_application_submitted_body": "نشكرك على اهتمامك بالانضمام إلى فودكوم. طلبك الآن قيد المراجعة من فريق التوظيف.",
        "event_interview_requested_subject": "تم طلب إجراء مقابلة معك",
        "event_interview_requested_title": "يرغب فريقنا في مقابلتك",
        "event_interview_requested_body": "يرغب فريق التوظيف في ترتيب مقابلة معك. راجع التفاصيل أدناه وتابع طلبك للاطلاع على أي تحديثات.",
        "event_interview_scheduled_subject": "تم تحديد موعد مقابلتك لدى فودكوم",
        "event_interview_scheduled_title": "تم تحديد موعد المقابلة",
        "event_interview_scheduled_body": "نتطلع إلى التواصل معك. يرجى مراجعة تفاصيل الموعد المؤكد أدناه.",
        "event_interview_rescheduled_subject": "تم تعديل موعد مقابلتك لدى فودكوم",
        "event_interview_rescheduled_title": "تم تغيير موعد المقابلة",
        "event_interview_rescheduled_body": "يرجى اعتماد تفاصيل الموعد المحدّثة أدناه.",
        "event_interview_cancelled_subject": "تم إلغاء موعد مقابلتك لدى فودكوم",
        "event_interview_cancelled_title": "تم إلغاء موعد المقابلة",
        "event_interview_cancelled_body": "تم إلغاء الموعد المذكور أدناه ولم يعد قائمًا. سيتواصل معك فريق التوظيف إذا تم ترتيب موعد آخر.",
        "cancelled_details_title": "تفاصيل الموعد الملغى", "event_application_accepted_subject": "تحديث بشأن طلبك لدى فودكوم",
        "event_application_accepted_title": "انتقل طلبك إلى الخطوة التالية",
        "event_application_accepted_body": "يسرنا إبلاغك بقبول طلبك للانتقال إلى الخطوة التالية في إجراءات التوظيف. لا يُعد ذلك عرض عمل.",
        "event_application_not_selected_subject": "تحديث بشأن طلبك لدى فودكوم",
        "event_application_not_selected_title": "تحديث بشأن طلب التوظيف",
        "event_application_not_selected_body": "نشكرك على اهتمامك بفودكوم. نعتذر، لن نتمكن من متابعة طلبك في هذه المرحلة.",
        "footer": "أُرسلت هذه الرسالة من بوابة فودكوم للتوظيف بشأن حسابك أو طلب التوظيف.",
    },
}

EVENTS = ("application_submitted", "interview_requested", "interview_scheduled", "interview_rescheduled",
          "interview_cancelled", "application_accepted", "application_not_selected")
STATUS_FOR_EVENT = {
    "application_submitted": "under_review", "interview_requested": "interview_requested",
    "interview_scheduled": "interview_scheduled", "interview_rescheduled": "interview_scheduled",
    "interview_cancelled": "under_review", "application_accepted": "accepted",
    "application_not_selected": "not_selected",
}


class DeliveryError(Exception):
    """Sanitized email delivery failure."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _locale(value: str) -> str:
    return value if value in {"ar", "en"} else "en"


def _safe_text(value) -> str:
    if value is None or isinstance(value, (dict, list, tuple, bool)):
        return ""
    result = " ".join(str(value).split())
    if result.casefold() in {"null", "none", "undefined", "n/a"}:
        return ""
    return result[:2000]


def _logo(settings: Settings) -> bytes | None:
    root = settings.cms_website_source_root
    if not root:
        return None
    path = root / "images" / "brand" / "foodcom-symbol.png"
    try:
        if path.is_file() and path.stat().st_size <= 256_000:
            return path.read_bytes()
    except OSError:
        return None
    return None


def _layout(locale: str, title: str, greeting: str, intro: str, plain_details: list[str], html_details: str,
            action_label: str | None = None, action_url: str | None = None, expiry: str = "",
            status_label: str | None = None, group_title: str | None = None, has_logo: bool = False) -> tuple[str, str]:
    text = COPY[locale]
    direction = "rtl" if locale == "ar" else "ltr"
    align = "right" if locale == "ar" else "left"
    direction_style = f"direction:{direction};text-align:{align};"
    safe_greeting, safe_title, safe_intro = escape(greeting), escape(title), escape(intro)
    logo = ('<img src="cid:foodcom-symbol" width="40" height="40" alt="Foodcom" '
            'style="display:block;width:40px;height:40px;border:0">' if has_logo else "")
    status = (f'<span dir="{direction}" style="display:inline-block;background:#e5f2ef;color:#125b53;padding:7px 12px;'
              f'direction:{direction};text-align:{align};'
              f'font-weight:bold;border-radius:4px">{escape(status_label)}</span>' if status_label else "")
    detail_section = ""
    if html_details:
        heading = (f'<h2 align="{align}" dir="{direction}" style="font-size:15px;line-height:1.5;margin:24px 0 10px;color:#24504b;{direction_style}">'
                   f'{escape(group_title)}</h2>' if group_title else "")
        detail_section = heading + (f'<table role="presentation" dir="{direction}" width="100%" cellspacing="0" cellpadding="0" '
                                    f'style="border-collapse:collapse;background:#f6f8f7;border:1px solid #e1e9e6;{direction_style}">' +
                                    html_details + '</table>')
    button = ""
    if action_label and action_url:
        button = (f'<table role="presentation" dir="{direction}" align="{align}" cellspacing="0" cellpadding="0" '
                  f'style="margin:24px 0 4px;{direction_style}"><tr><td align="{align}" dir="{direction}" '
                  f'bgcolor="#14736d" style="border-radius:4px;{direction_style}"><a dir="{direction}" href="{escape(action_url, quote=True)}" '
                  f'style="display:inline-block;padding:13px 20px;color:#ffffff;text-decoration:none;font-weight:bold;{direction_style}">'
                  f'{escape(action_label)}</a></td></tr></table>')
    html = (f'<!doctype html><html lang="{locale}" dir="{direction}"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<style>@media(prefers-color-scheme:dark){.email-shell{background:#17211f!important}.email-card{background:#fff!important}'
            '.email-copy{color:#1e2927!important}.email-muted{color:#52615d!important}}</style></head>'
            f'<body dir="{direction}" style="margin:0;padding:0;background:#edf2f0;color:#1e2927;font-family:Arial,Helvetica,sans-serif;{direction_style}">'
            f'<table class="email-shell" role="presentation" dir="{direction}" width="100%" cellspacing="0" cellpadding="0" '
            f'style="background:#edf2f0;{direction_style}"><tr><td align="center" dir="{direction}" style="padding:22px 12px;direction:{direction};">'
            f'<table class="email-card" role="presentation" dir="{direction}" width="100%" cellspacing="0" cellpadding="0" '
            f'style="max-width:600px;background:#ffffff;border:1px solid #dbe5e1;{direction_style}">'
            f'<tr><td align="{align}" dir="{direction}" bgcolor="#12665f" style="padding:18px 24px;background:#12665f;color:#ffffff;{direction_style}">'
            f'<table role="presentation" dir="{direction}" width="100%" cellspacing="0" cellpadding="0" style="{direction_style}"><tr>'
            f'<td width="48" valign="middle" align="{align}" dir="{direction}" style="{direction_style}">{logo}</td>'
            f'<td valign="middle" align="{align}" dir="{direction}" style="font-size:18px;line-height:1.4;font-weight:bold;color:#ffffff;{direction_style}"><bdi dir="ltr">Foodcom Careers</bdi></td>'
            '</tr></table></td></tr>'
            f'<tr><td class="email-copy" align="{align}" dir="{direction}" style="padding:26px 26px 10px;color:#1e2927;{direction_style}">'
            f'<h1 align="{align}" dir="{direction}" style="font-size:23px;line-height:1.5;margin:0 0 20px;color:#174f49;{direction_style}">{safe_title}</h1>'
            f'<p align="{align}" dir="{direction}" style="margin:0 0 12px;font-size:16px;line-height:1.7;{direction_style}">{safe_greeting}</p>'
            f'<p align="{align}" dir="{direction}" style="margin:0;font-size:15px;line-height:1.75;{direction_style}">{safe_intro}</p>'
            f'<div align="{align}" dir="{direction}" style="margin-top:18px;{direction_style}">{status}</div>{detail_section}{button}'
            f'<p class="email-muted" align="{align}" dir="{direction}" style="margin:18px 0 0;color:#52615d;font-size:13px;line-height:1.65;{direction_style}">{escape(expiry)}</p>'
            f'<p align="{align}" dir="{direction}" style="margin:24px 0 2px;font-size:14px;line-height:1.65;{direction_style}">{escape(text["team"])}</p>'
            '</td></tr>'
            f'<tr><td class="email-muted" align="{align}" dir="{direction}" style="padding:14px 26px 20px;border-top:1px solid #e5ebe8;'
            f'font-size:11px;line-height:1.6;color:#65736f;{direction_style}">{escape(text["footer"])}</td></tr>'
            '</table></td></tr></table></body></html>')
    plain = "\n\n".join(part for part in (text["brand"], title, greeting, intro, status_label, group_title,
                                             "\n".join(plain_details), action_label and f"{action_label}: {action_url}",
                                             expiry, text["team"], text["footer"]) if part)
    return plain, html


def _detail_row(label: str, value: str, link: bool = False, locale: str = "en") -> tuple[str, str]:
    direction = "rtl" if locale == "ar" else "ltr"
    align = "right" if locale == "ar" else "left"
    safe_value = escape(value)
    ltr_value = link or bool(re.fullmatch(r"[A-Za-z0-9_@._:/?&=%+#-]+|[+()0-9 .-]+", value))
    if ltr_value:
        safe_value = f'<bdi dir="ltr" style="direction:ltr;text-align:left;unicode-bidi:isolate">{safe_value}</bdi>'
    if link:
        safe_value = f'<a href="{escape(value, quote=True)}" dir="ltr" style="color:#12665f;text-decoration:underline;direction:ltr;unicode-bidi:isolate">{safe_value}</a>'
    html = (f'<tr dir="{direction}"><td width="34%" valign="top" align="{align}" dir="{direction}" '
            f'style="padding:11px 12px;border-bottom:1px solid #e1e9e6;color:#52615d;font-size:13px;line-height:1.55;direction:{direction};text-align:{align}">{escape(label)}</td>'
            f'<td valign="top" align="{align}" dir="{direction}" style="padding:11px 12px;border-bottom:1px solid #e1e9e6;color:#1e2927;'
            f'font-size:14px;line-height:1.55;word-break:break-word;direction:{direction};text-align:{align}">{safe_value}</td></tr>')
    return f"{label}: {value}", html


def render(kind: str, locale: str, value: str = "", minutes: int = 0, has_logo: bool = False):
    locale = _locale(locale)
    direction = "rtl" if locale == "ar" else "ltr"
    text = COPY[locale]
    details: list[str] = []
    rows = ""
    if kind == "verification":
        subject, title, intro = text["verify_subject"], text["verify_title"], text["verify_intro"]
        code = _safe_text(value)
        details.append(f"{text['label_code']}: {code}")
        rows = (f'<tr><td align="center" dir="{direction}" style="padding:16px 12px;border-bottom:1px solid #e1e9e6">'
                f'<span dir="ltr" style="direction:ltr;text-align:center;unicode-bidi:isolate;font-size:28px;font-weight:bold;letter-spacing:7px;color:#174f49">{escape(code)}</span></td></tr>')
        expiry = text["verify_expiry"].format(minutes=max(1, minutes))
        action_label = action_url = None
    elif kind == "recovery":
        subject, title, intro = text["reset_subject"], text["reset_title"], text["reset_intro"]
        if not urlsplit(value).scheme in {"https", "http"} or not urlsplit(value).netloc:
            raise DeliveryError("recovery_url_invalid")
        expiry = text["reset_expiry"].format(minutes=max(1, minutes))
        action_label, action_url = text["action_reset"], value
    elif kind == "changed":
        subject, title, intro = text["changed_subject"], text["changed_title"], text["changed_body"]
        expiry = ""
        action_label = action_url = None
    else:
        raise DeliveryError("email_template_invalid")
    plain, html = _layout(locale, title, text["greeting"], intro, details, rows,
                          action_label, action_url, expiry, has_logo=has_logo)
    return subject, plain, html


def _date_time(instant: str, zone_name: str, locale: str) -> tuple[str, str, str] | None:
    try:
        value = datetime.fromisoformat(instant.replace("Z", "+00:00"))
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        zone = ZoneInfo(zone_name)
        local = value.astimezone(zone)
    except (AttributeError, ValueError, ZoneInfoNotFoundError):
        return None
    if locale == "ar":
        weekdays = ("الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت", "الأحد")
        months = ("يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر")
        date = f"{weekdays[local.weekday()]}، {local.day} {months[local.month - 1]} {local.year}"
        hour = local.hour % 12 or 12
        time_text = f"{hour}:{local.minute:02d} {'مساءً' if local.hour >= 12 else 'صباحًا'}"
    else:
        date = f"{local.strftime('%A')}, {local.day} {local.strftime('%B')} {local.year}"
        time_text = f"{local.hour % 12 or 12}:{local.minute:02d} {'PM' if local.hour >= 12 else 'AM'}"
    labels = COPY[locale]["timezones"]
    timezone_label = labels.get(zone_name)
    if not timezone_label:
        offset = local.utcoffset()
        if offset is None:
            return None
        minutes = int(offset.total_seconds() // 60)
        sign = "+" if minutes >= 0 else "-"
        hours, remainder = divmod(abs(minutes), 60)
        offset_text = f"GMT{sign}{hours:02d}:{remainder:02d}"
        timezone_label = (f"التوقيت المحلي ({offset_text})" if locale == "ar" else f"Local time ({offset_text})")
    return date, time_text, timezone_label


def _method(value, locale: str) -> tuple[str, str] | None:
    raw = _safe_text(value).casefold().replace("-", "_").replace(" ", "_")
    canonical = ("in_person" if raw in {"in_person", "inperson", "onsite", "office"} else
                 "online" if raw in {"online", "virtual", "video", "video_call"} else
                 "telephone" if raw in {"telephone", "phone", "phone_call", "call"} else None)
    if not canonical:
        return None
    labels = {"in_person": "method_in_person", "online": "method_online", "telephone": "method_telephone"}
    return canonical, COPY[locale][labels[canonical]]


def render_application(event_type: str, locale: str, payload: dict, tracking_url: str, has_logo: bool = False):
    locale = _locale(locale)
    if event_type not in EVENTS:
        raise DeliveryError("notification_type_invalid")
    text = COPY[locale]
    title = text[f"event_{event_type}_title"]
    subject = text[f"event_{event_type}_subject"]
    intro = text[f"event_{event_type}_body"]
    name = _safe_text(payload.get("name"))
    greeting = f"{text['greeting']} {name}" if name else text["greeting"]
    status_key = _safe_text(payload.get("status")) or STATUS_FOR_EVENT[event_type]
    if status_key not in {"under_review", "interview_requested", "interview_scheduled", "accepted", "not_selected"}:
        status_key = STATUS_FOR_EVENT[event_type]
    status = text[f"status_{status_key}"]
    rows: list[str] = []
    details: list[str] = []
    reference = _safe_text(payload.get("reference"))
    vacancy = _safe_text(payload.get("vacancy"))
    preferred = _safe_text(payload.get("preferredPosition"))
    if not preferred and not vacancy:
        preferred = _safe_text(payload.get("position"))
    for key, label in ((reference, "label_reference"), (preferred, "label_position"), (vacancy, "label_vacancy")):
        if key:
            plain, html = _detail_row(text[label], key, locale=locale)
            details.append(plain)
            rows.append(html)
    is_interview = event_type in {"interview_requested", "interview_scheduled", "interview_rescheduled", "interview_cancelled"}
    group_title = text["cancelled_details_title"] if event_type == "interview_cancelled" else None
    if is_interview:
        method = _method(payload.get("interviewType"), locale)
        if method:
            plain, html = _detail_row(text["label_method"], method[1], locale=locale)
            details.append(plain)
            rows.append(html)
        appointment = _date_time(_safe_text(payload.get("scheduledAt")), _safe_text(payload.get("timeZone")), locale)
        if appointment:
            for label_key, value in zip(("label_date", "label_time", "label_timezone"), appointment, strict=True):
                plain, html = _detail_row(text[label_key], value, locale=locale)
                details.append(plain)
                rows.append(html)
        if method and method[0] == "in_person":
            location = _safe_text(payload.get("location"))
            if location:
                plain, html = _detail_row(text["label_location"], location, locale=locale)
                details.append(plain)
                rows.append(html)
        elif method and method[0] == "online":
            meeting = _safe_text(payload.get("meetingLink"))
            parts = urlsplit(meeting)
            if parts.scheme == "https" and parts.hostname and not parts.username and not parts.password:
                plain, html = _detail_row(text["label_meeting"], meeting, link=True, locale=locale)
                details.append(plain)
                rows.append(html)
        elif method and method[0] == "telephone":
            phone = _safe_text(payload.get("location"))
            if phone:
                plain, html = _detail_row(text["label_phone"], phone, locale=locale)
                details.append(plain)
                rows.append(html)
        instructions = _safe_text(payload.get("instructions"))
        if instructions:
            plain, html = _detail_row(text["label_instructions"], instructions, locale=locale)
            details.append(plain)
            rows.append(html)

    action_url = tracking_url if urlsplit(tracking_url).scheme in {"https", "http"} and urlsplit(tracking_url).netloc else None
    action_label = text["action_track"] if action_url else None
    plain, html = _layout(locale, title, greeting, intro, details, "".join(rows), action_label, action_url,
                          status_label=status, group_title=group_title, has_logo=has_logo)
    return subject, plain, html


def send(settings: Settings, recipient: str, kind: str, locale: str, value: str = "", minutes: int = 0):
    logo = _logo(settings)
    subject, plain, html = render(kind, locale, value, minutes, bool(logo))
    _send_message(settings, recipient, subject, plain, html, kind, logo)


def send_application_notification(settings: Settings, recipient: str, locale: str, event_type: str,
                                  payload: dict, tracking_url: str):
    logo = _logo(settings)
    subject, plain, html = render_application(event_type, locale, payload, tracking_url, bool(logo))
    _send_message(settings, recipient, subject, plain, html, event_type, logo)


def _send_message(settings: Settings, recipient: str, subject: str, plain: str, html: str, kind: str,
                  logo: bytes | None = None):
    if settings.email_provider == "mock":
        if not settings.local:
            raise DeliveryError("email_provider_invalid")
        log.info("candidate_email_mocked template=%s", kind)
        return
    if (not settings.smtp_starttls or not settings.smtp_host or not settings.smtp_username
            or not settings.smtp_password.get_secret_value() or not settings.smtp_from_email):
        log.error("candidate_email_failed reason=smtp_configuration_missing template=%s", kind)
        raise DeliveryError("smtp_configuration_missing")
    sender = parseaddr(settings.smtp_from_email)[1]
    if (sender != settings.smtp_from_email or "@" not in sender or "\r" in sender or "\n" in sender
            or "\r" in recipient or "\n" in recipient):
        log.error("candidate_email_failed reason=smtp_sender_invalid template=%s", kind)
        raise DeliveryError("smtp_sender_invalid")
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = formataddr((settings.smtp_from_name, settings.smtp_from_email))
    message["To"] = recipient
    message.set_content(plain)
    message.add_alternative(html, subtype="html")
    if logo:
        html_part = message.get_payload()[-1]
        html_part.add_related(logo, maintype="image", subtype="png", cid="<foodcom-symbol>")
    last_error = "smtp_unavailable"
    for attempt in range(2):
        try:
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=settings.smtp_timeout_seconds) as client:
                client.ehlo()
                client.starttls(context=ssl.create_default_context())
                client.ehlo()
                client.login(settings.smtp_username, settings.smtp_password.get_secret_value())
                client.send_message(message)
            return
        except (OSError, smtplib.SMTPException) as error:
            last_error = type(error).__name__
            if attempt == 0:
                time.sleep(0.2)
    log.error("candidate_email_failed reason=%s template=%s", last_error, kind)
    raise DeliveryError("smtp_delivery_failed")
