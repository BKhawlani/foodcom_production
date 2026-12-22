from types import SimpleNamespace

from pydantic import ValidationError

from app.compatibility.careers import valid_challenge
from app.config import Settings


def test_normal_siteverify_requires_matching_hostname_and_action():
    config = SimpleNamespace(local=False, careers_mode="live", turnstile_site_key="")
    verified = {"success": True, "hostname": "careers.example", "action": "careers_apply"}
    assert valid_challenge(verified, "token", config, "careers.example")
    assert not valid_challenge(verified, "token", config, "other.example")
    assert not valid_challenge({**verified, "action": "unrelated"}, "token", config, "careers.example")


def test_dummy_response_is_only_valid_for_an_official_local_synthetic_widget():
    config = SimpleNamespace(local=True, careers_mode="synthetic", turnstile_site_key="1x" + "0"*20 + "AA")
    verified = {"success": True, "hostname": "example.com"}
    token = "XXXX.DUMMY.TOKEN.XXXX"
    assert valid_challenge(verified, token, config, "localhost")
    assert not valid_challenge(verified, token, config, "careers.example")
    assert not valid_challenge(verified, "arbitrary", config, "localhost")
    assert not valid_challenge({**verified, "success": False}, token, config, "localhost")
    assert not valid_challenge({**verified, "action": "unrelated"}, token, config, "localhost")
    config.local = False
    assert not valid_challenge(verified, token, config, "localhost")
    config.local, config.careers_mode = True, "live"
    assert not valid_challenge(verified, token, config, "localhost")
    config.careers_mode, config.turnstile_site_key = "synthetic", "unrelated-widget"
    assert not valid_challenge(verified, token, config, "localhost")


def test_staging_and_production_reject_synthetic_intake():
    for environment in ("staging", "production"):
        fields = dict(app_env=environment, database_url="postgresql+psycopg://unused@127.0.0.1/fixture",
                      dashboard_public_origin="https://ats.example", careers_allowed_origin="https://careers.example",
                      turnstile_site_key="1x" + "0" * 20 + "AA", contact_mode="off")
        try:
            Settings(_env_file=None, careers_mode="synthetic", **fields)
        except ValidationError as error:
            assert any("Synthetic intake requires" in item["msg"] for item in error.errors())
        else:
            raise AssertionError(f"{environment} accepted synthetic intake")
        live = Settings(_env_file=None, careers_mode="live", **fields)
        assert not valid_challenge({"success": True, "hostname": "example.com"},
                                   "XXXX.DUMMY.TOKEN.XXXX", live, "careers.example")
