from types import SimpleNamespace

import pytest

from app.config import Settings
from app.core import Problem, origin_guard


def test_local_intake_accepts_only_the_explicit_published_and_dev_proxy_origins():
    settings = Settings(_env_file=None, app_env="development",
                        database_url="postgresql+psycopg://unused@127.0.0.1/fixture",
                        dashboard_public_origin="http://localhost:8000",
                        careers_allowed_origin="http://localhost:4340,http://localhost:8000")
    assert settings.careers_origins == ("http://localhost:4340", "http://localhost:8000")
    assert settings.careers_origin_allowed("http://localhost:4340")
    assert settings.careers_origin_allowed("http://localhost:8000")
    assert not settings.careers_origin_allowed("http://evil.example")


@pytest.mark.parametrize("origin", ["http://localhost:4340", "http://localhost:8000"])
def test_origin_guard_accepts_configured_local_origin(origin):
    request = SimpleNamespace(headers={"origin": origin, "sec-fetch-site": "same-origin"})
    origin_guard(request, ("http://localhost:4340", "http://localhost:8000"))


def test_origin_guard_rejects_unconfigured_origin_and_cross_site():
    allowed = ("http://localhost:4340", "http://localhost:8000")
    with pytest.raises(Problem):
        origin_guard(SimpleNamespace(headers={"origin": "http://localhost:4321"}), allowed)
    with pytest.raises(Problem):
        origin_guard(SimpleNamespace(headers={"origin": allowed[0], "sec-fetch-site": "cross-site"}), allowed)
