"""The opt-in browser server must never initialize a database during collection."""
import os
import subprocess
import sys


def test_browser_fixture_import_has_no_database_or_server_side_effects():
    environment = dict(os.environ, DATABASE_URL="not-a-database-url")
    environment.pop("CMS_VERIFY_EMAIL", None)
    environment.pop("CMS_VERIFY_PASSWORD", None)
    result = subprocess.run(
        [sys.executable, "-c", "import tests.serve_cms_editor_test"],
        env=environment, capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout == ""
