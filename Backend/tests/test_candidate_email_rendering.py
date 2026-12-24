from app.modules.identity.candidate_email import render, render_application


def test_authentication_templates_share_localized_rtl_layout_and_plain_text():
    for locale in ("ar", "en"):
        for kind in ("verification", "recovery", "changed"):
            value = "https://careers-foodcom.engbashar.com/en/reset-password#token=synthetic" if kind == "recovery" else "123456"
            subject, plain, html = render(kind, locale, value, 10)
            assert subject and "Foodcom Careers" in html
            assert f'lang="{locale}"' in html
            assert ('dir="rtl"' in html) is (locale == "ar")
            assert "<table" in html and plain
            if kind == "verification":
                assert value in plain and value in html


def test_interview_time_is_converted_and_localized_before_rendering():
    payload = {"name": "Applicant", "reference": "FC-2026-ABC123", "preferredPosition": "Finance",
               "status": "interview_scheduled", "scheduledAt": "2026-12-25T18:00:00+00:00",
               "timeZone": "Asia/Riyadh", "interviewType": "in_person", "location": "Riyadh"}
    subject, plain, html = render_application("interview_scheduled", "ar", payload,
                                               "https://careers-foodcom.engbashar.com/ar/my-application/")
    for value in ("الجمعة، 25 ديسمبر 2026", "9:00 مساءً", "توقيت المملكة العربية السعودية (GMT+3)", "حضورية"):
        assert value in plain and value in html
    assert "FC-2026-ABC123" in plain and "المالية" not in plain
    assert "Asia/Riyadh" not in plain and "INTERVIEW_SCHEDULED" not in plain
    assert subject == "تم تحديد موعد مقابلتك لدى فودكوم"


def test_interview_methods_only_render_relevant_details_and_escape_values():
    base = {"reference": "FC-2026-ABC123", "status": "interview_scheduled",
            "scheduledAt": "2026-12-25T18:00:00Z", "timeZone": "Asia/Riyadh"}
    _, _, online = render_application("interview_scheduled", "en", {
        **base, "interviewType": "online", "meetingLink": "https://meet.example.test/room", "location": "DO NOT SHOW",
    }, "https://careers-foodcom.engbashar.com/en/my-application/")
    assert "Online" in online and "meet.example.test/room" in online and "DO NOT SHOW" not in online
    _, _, phone = render_application("interview_scheduled", "en", {
        **base, "interviewType": "telephone", "location": "+966 555 000 000", "instructions": "Call the candidate.",
    }, "https://careers-foodcom.engbashar.com/en/my-application/")
    assert "+966 555 000 000" in phone and "Call the candidate." in phone
    _, _, in_person = render_application("interview_scheduled", "en", {
        **base, "interviewType": "in_person", "location": "<Riyadh office>", "meetingLink": "https://meet.example.test/ignored",
    }, "https://careers-foodcom.engbashar.com/en/my-application/")
    assert "&lt;Riyadh office&gt;" in in_person and "ignored" not in in_person


def test_cancelled_interview_is_never_presented_as_an_active_appointment():
    payload = {"reference": "FC-2026-ABC123", "status": "under_review", "scheduledAt": "2026-12-25T18:00:00Z",
               "timeZone": "Asia/Riyadh", "interviewType": "online", "meetingLink": "https://meet.example.test/room"}
    subject, plain, html = render_application("interview_cancelled", "en", payload,
                                               "https://careers-foodcom.engbashar.com/en/my-application/")
    assert "cancelled" in subject.casefold() and "cancelled" in plain.casefold()
    assert "Cancelled appointment details" in plain and "Cancelled appointment details" in html
    assert "Your interview is scheduled" not in html
    assert "Under Review" in plain and "INTERVIEW_CANCELLED" not in plain


def test_all_recruitment_events_render_in_both_supported_locales_without_null_values():
    events = ("application_submitted", "interview_requested", "interview_scheduled", "interview_rescheduled",
              "interview_cancelled", "application_accepted", "application_not_selected")
    for locale in ("ar", "en"):
        for event in events:
            subject, plain, html = render_application(event, locale, {"name": "Applicant", "reference": "FC-2026-ABC123"},
                                                       f"https://careers-foodcom.engbashar.com/{locale}/my-application/")
            assert subject and plain and f'lang="{locale}"' in html
            assert "None" not in plain and "undefined" not in plain and "null" not in plain
