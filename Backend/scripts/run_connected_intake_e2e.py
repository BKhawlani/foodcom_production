"""Run connected Careers and Contact Playwright tests on a disposable local stack."""
import os
import secrets
import socket
import subprocess
import sys
import time
import json
import argparse
from hashlib import sha256
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[2]
WEBSITE = ROOT / "Foodcom_website"
ATS = ROOT / "ATS_system"
PROJECT = "foodcom-intake-e2e"
COMPOSE_FILE = ROOT / "Backend" / "docker-compose.intake-e2e.yml"
ARTIFACTS = ROOT / "tmp" / "phase9b-connected-intake"
COMPOSE = ["docker", "compose", "-p", PROJECT, "-f", str(COMPOSE_FILE)]


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def wait_http(url, process=None, timeout=60):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        if process is not None and process.poll() is not None:
            raise RuntimeError(f"Admin Portal server exited with status {process.returncode}.")
        try:
            with urlopen(url, timeout=2) as response:
                if response.status < 500:
                    return
        except (URLError, TimeoutError, OSError) as error:
            last_error = error
        time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for {url}: {last_error}")


def get_json(url):
    with urlopen(url, timeout=5) as response:
        if response.status != 200:
            raise RuntimeError(f"Expected HTTP 200 from {url}, received {response.status}.")
        return json.load(response)


def migration_source_fingerprint():
    digest = sha256()
    migration_dir = ROOT / "Backend" / "migrations" / "versions"
    for path in sorted(migration_dir.glob("*.py")):
        digest.update(path.name.encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()


def run(args, env, timeout=90, capture=False):
    result = subprocess.run(
        args,
        cwd=ROOT,
        env=env,
        text=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
        timeout=timeout,
        check=False,
    )
    if capture and result.stdout:
        print(result.stdout, end="")
    if result.returncode:
        raise RuntimeError(f"Command exited {result.returncode}: {' '.join(args)}")
    return result.stdout or ""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fresh", action="store_true", help="discard only this isolated stack and start clean")
    args = parser.parse_args()
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    nginx_port, admin_port, api_port = 4341, 4318, 8001
    public_origin = f"http://127.0.0.1:{nginx_port}"
    admin_origin = f"http://127.0.0.1:{admin_port}"
    api_origin = f"http://127.0.0.1:{api_port}"
    website_origin = public_origin
    password_path = ARTIFACTS / ".test-db-password"
    if password_path.exists():
        test_password = password_path.read_text(encoding="utf-8").strip()
    else:
        test_password = secrets.token_urlsafe(28)
        password_path.write_text(test_password, encoding="utf-8")
        os.chmod(password_path, 0o600)
    env = os.environ.copy()
    env.update(
        {
            "INTAKE_TEST_DB_PASSWORD": test_password,
            "INTAKE_PUBLIC_ORIGIN": public_origin,
            "INTAKE_CAREERS_ORIGINS": f"{public_origin},{api_origin}",
            "INTAKE_ADMIN_ORIGIN": api_origin,
            "INTAKE_API_PORT": str(api_port),
            "INTAKE_NGINX_PORT": str(nginx_port),
        }
    )
    db_running = bool(run(COMPOSE + ["ps", "--status", "running", "-q", "db"], env,
                         timeout=15, capture=True).strip())
    for port in ((4318,) if db_running else (4341, 4318, 8001)):
        with socket.socket() as listener:
            try:
                listener.bind(("127.0.0.1", port))
            except OSError as error:
                raise SystemExit(f"Required local test port {port} is occupied: {error}")

    admin_log_path = ARTIFACTS / "admin-server.log"
    admin_log = admin_log_path.open("w", encoding="utf-8")
    admin_process = None
    try:
        fingerprint = migration_source_fingerprint()
        marker_path = ARTIFACTS / ".migration-source-fingerprint"
        if args.fresh:
            run(COMPOSE + ["down", "--timeout", "10"], env, timeout=30)
            db_running = False
        run(COMPOSE + ["up", "-d", "--wait", "--wait-timeout", "75", "db"], env, timeout=90)
        if not db_running or not marker_path.exists() or marker_path.read_text(encoding="utf-8").strip() != fingerprint:
            run(COMPOSE + ["up", "--no-deps", "--exit-code-from", "migrate", "migrate"], env, timeout=90)
            marker_path.write_text(fingerprint, encoding="utf-8")
            os.chmod(marker_path, 0o600)
        run(COMPOSE + ["up", "-d", "--wait", "--wait-timeout", "75", "--no-deps", "api", "nginx"],
            env, timeout=90)
        run(COMPOSE + ["exec", "-T", "api", "python", "/tmp/connected_intake_fixture.py", "seed"], env, timeout=30)

        public = public_origin
        admin_env = {
            **env,
            "NODE_ENV": "test",
            "PORT": str(admin_port),
            "BACKEND_ORIGIN": api_origin,
        }
        admin_process = subprocess.Popen(
            ["node", "dist-server/index.js", "--port", str(admin_port)],
            cwd=ATS,
            env=admin_env,
            stdout=admin_log,
            stderr=subprocess.STDOUT,
        )
        wait_http(admin_origin + "/login", admin_process)
        for locale in ("ar", "en", "tr", "id"):
            for path in ("contact", "careers"):
                with urlopen(f"{public}/{locale}/{path}/", timeout=5) as response:
                    if response.status != 200:
                        raise RuntimeError(f"{locale} {path} page returned HTTP {response.status}.")
        careers_config = get_json(public + "/api/careers/config")
        contact_config = get_json(public + "/api/contact/config")
        expected_sitekey = "1x00000000000000000000AA"
        if careers_config.get("siteKey") != expected_sitekey or careers_config.get("mode") != "synthetic":
            raise RuntimeError("The isolated Careers test configuration is not using the official passing test widget.")
        if contact_config.get("siteKey") != expected_sitekey:
            raise RuntimeError("The isolated Contact test configuration is not using the official passing test widget.")
        with urlopen(public + "/_careers/pdfjs/pdf.mjs", timeout=5) as response:
            if response.status != 200 or not response.headers.get_content_type().endswith("javascript"):
                raise RuntimeError("Nginx did not serve the PDF.js ES module with a JavaScript MIME type.")

        playwright_env = {
            **admin_env,
            "FOODCOM_CONTACT_WEB_ORIGIN": website_origin,
            "FOODCOM_CONTACT_ADMIN_ORIGIN": admin_origin,
        }
        playwright_command = [
            "node", "node_modules/@playwright/test/cli.js", "test", "--config",
            "playwright.contact.config.ts", "--workers=1", "--reporter=line",
        ]
        if grep := os.getenv("FOODCOM_CONNECTED_TEST_GREP"):
            playwright_command.extend(["--grep", grep])
        result = subprocess.run(
            playwright_command,
            cwd=WEBSITE,
            env=playwright_env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=360,
            check=False,
        )
        print(result.stdout, end="")
        if result.returncode:
            raise RuntimeError(f"Connected Playwright suite failed with status {result.returncode}.")

        grep = os.getenv("FOODCOM_CONNECTED_TEST_GREP", "")
        scope = ("all" if "Careers persists" in grep and "official Turnstile submission" in grep else
                 "careers" if "Careers persists" in grep else
                 "contact" if "official Turnstile submission" in grep else None)
        if scope:
            proof = run(
                COMPOSE + ["exec", "-T", "api", "python", "/tmp/connected_intake_fixture.py", "verify", scope],
                env,
                timeout=30,
                capture=True,
            )
            print(proof, end="" if proof.endswith("\n") else "\n")
    finally:
        if admin_process is not None and admin_process.poll() is None:
            admin_process.terminate()
            try:
                admin_process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                admin_process.kill()
                admin_process.wait(timeout=5)
        admin_log.close()


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"Connected intake verification incomplete: {error}", file=sys.stderr)
        raise SystemExit(1) from None
