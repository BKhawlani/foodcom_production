"""Run focused CMS publication/deletion tests with the local recruitment_test database only."""
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit


compose = ["docker", "compose", "-f", "Backend/docker-compose.yml"]
container_id = subprocess.check_output(compose + ["ps", "-q", "api"], text=True).strip()
if not container_id:
    raise SystemExit("Local API container is not running")
environment = subprocess.check_output(
    ["docker", "inspect", "--format", "{{range .Config.Env}}{{println .}}{{end}}", container_id], text=True
)
line = next((item for item in environment.splitlines() if item.startswith("DATABASE_URL=")), None)
if not line:
    raise SystemExit("Could not read the local database connection configuration")
source = line.removeprefix("DATABASE_URL=")
parsed = urlsplit(source)
if parsed.scheme not in {"postgres", "postgresql", "postgresql+psycopg"}:
    raise SystemExit("Configured database is not PostgreSQL")
isolated = urlunsplit((parsed.scheme, parsed.netloc, "/recruitment_test", parsed.query, parsed.fragment))
if urlsplit(isolated).path != "/recruitment_test":
    raise SystemExit("Could not select the isolated recruitment_test database")
tests = Path(__file__).resolve().parents[1] / "tests"
backend_app = Path(__file__).resolve().parents[1] / "app"
website = Path(__file__).resolve().parents[2] / "Foodcom_website"
selection = sys.argv[1] if len(sys.argv) > 1 else "publication"
if selection == "revision-deletion":
    command = compose + ["exec", "-T", "-e", f"TEST_DATABASE_URL={isolated}", "cms-worker", "python", "-m", "pytest",
                         "-q", "-p", "no:cacheprovider", "tests/test_cms_revision_interface.py",
                         "tests/test_cms_database.py", "tests/test_cms_api.py", "-k",
                         "revision_deletion or cms_revisions_are_database_immutable or authentication_permissions_csrf_and_uninitialized_state"]
elif selection in {"real-build", "real-preview", "permission", "rollback_activates", "release_retention",
                   "astro_build_lock", "release_storage_summary", "dedicated_permission", "preview_cleanup",
                    "interrupted_activation", "failed_build", "source-refresh", "claim-release-id"}:
    expression = {"real-build": "real_publisher_build", "real-preview": "preview_worker_exports_builds",
                  "permission": "existing_release_permission_repair",
                   "source-refresh": "current_published_revision_can_be_rebuilt_after_website_source_fingerprint_changes",
                   "claim-release-id": "publication_claim_assigns_durable_release_id_when_job_has_none"}.get(selection, selection)
    test_file = "test_cms_preview.py" if selection == "real-preview" else "test_cms_publication.py"
    if selection == "preview_cleanup":
        test_file = "test_cms_preview.py"
    command = compose + ["exec", "-T", "-e", f"TEST_DATABASE_URL={isolated}",
                         "-e", "CMS_BUILD_MIN_FREE_MIB=64", "cms-worker",
                         "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                         f"tests/{test_file}", "-k", expression]
    if selection == "source-refresh":
        command = compose + ["run", "--rm", "--no-deps",
                             "--volume", f"{tests}:/srv/Backend/tests:ro",
                             "--volume", f"{backend_app / 'modules' / 'cms' / 'publication.py'}:/srv/Backend/app/modules/cms/publication.py:ro",
                             "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                             "cms-worker", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                             "tests/test_cms_publication.py", "-k", expression]
elif selection == "scheduler":
    command = compose + ["exec", "-T", "-e", f"TEST_DATABASE_URL={isolated}", "cms-worker",
                         "python", "-m", "pytest", "-q", "-p", "no:cacheprovider", "tests/test_cms_worker.py"]
elif selection == "cache-purge":
    command = compose + ["run", "--rm", "--no-deps", "--volume", f"{tests}:/srv/Backend/tests:ro",
                         "--volume", f"{backend_app / 'workers' / 'cms_cache_purge_worker.py'}:/srv/Backend/app/workers/cms_cache_purge_worker.py:ro",
                         "--volume", f"{backend_app / 'workers' / 'cms_publisher_worker.py'}:/srv/Backend/app/workers/cms_publisher_worker.py:ro",
                         "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                         "cms-worker", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                         "tests/test_cms_cache_purge.py"]
elif selection == "initial-release":
    command = compose + ["run", "--rm", "--no-deps", "--volume", f"{tests}:/srv/Backend/tests:ro",
                         "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                         "cms-worker", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                         "tests/test_cms_initial_bootstrap.py"]
elif selection == "preview-recovery":
    command = compose + ["run", "--rm", "--no-deps", "--volume", f"{tests}:/srv/Backend/tests:ro",
                         "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                         "cms-worker", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                         "tests/test_cms_preview.py", "-k", "reclaims_an_expired_build_lease"]
elif selection in {"careers-intake", "contact-intake", "turnstile"}:
    files = {
        "careers-intake": ["tests/test_intake_dashboard.py", "tests/test_frontend_extensions.py"],
        "contact-intake": ["tests/test_inquiries.py"],
        "turnstile": ["tests/test_turnstile_contract.py"],
    }[selection]
    intake_compose = compose + (["-f", "Backend/docker-compose.phase9b-intake-test.yml"]
                                if selection == "careers-intake" else [])
    command = intake_compose + ["run", "--rm", "--no-deps", "--volume", f"{tests}:/srv/backend/tests:ro",
                                "--volume", f"{backend_app}:/srv/backend/app:ro",
                                "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                                "api", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider", *files]
elif selection == "cms-core":
    command = compose + ["run", "--rm", "--no-deps", "--volume", f"{tests}:/srv/backend/tests:ro",
                         "--volume", f"{backend_app}:/srv/backend/app:ro",
                         "--volume", f"{website}:/srv/Foodcom_website:ro",
                         "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                         "api", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                         "tests/test_cms_content.py", "tests/test_cms_exporter.py", "tests/test_cms_api.py",
                         "tests/test_cms_media_api.py", "tests/test_cms_media_processing.py",
                         "tests/test_cms_advanced_media.py", "tests/test_cms_image_collections.py",
                         "tests/test_cms_crop_pixels.py"]
else:
    command = compose + ["run", "--rm", "--no-deps", "--volume", f"{tests}:/srv/backend/tests:ro",
                         "--volume", f"{website}:/srv/Foodcom_website:ro",
                         "-e", f"DATABASE_URL={isolated}", "-e", f"TEST_DATABASE_URL={isolated}",
                         "api", "python", "-m", "pytest", "-q", "-p", "no:cacheprovider",
                         "tests/test_cms_publication.py", "tests/test_cms_preview.py", "-k", selection]
raise SystemExit(subprocess.call(command))
