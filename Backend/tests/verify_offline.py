"""Run checks that require only the local Python 3.12 standard library."""
import ast
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest

from scripts.backup_verify import inventory

ROOT = Path(__file__).resolve().parents[1]


class OfflineChecks(unittest.TestCase):
    def test_python_sources_compile(self):
        for directory in ("app", "scripts", "migrations", "tests"):
            for path in (ROOT / directory).rglob("*.py"):
                with self.subTest(file=path.relative_to(ROOT)):
                    compile(path.read_text(encoding="utf-8"), str(path), "exec")

    def test_frozen_initial_schema_matches_current_tables(self):
        models = (ROOT / "app/database_schema.py").read_text(encoding="utf-8")
        migration = (ROOT / "migrations/schema_0001.py").read_text(encoding="utf-8")
        current = ast.parse(models)
        frozen = ast.parse(migration)
        self.assertEqual(
            [ast.dump(node) for node in current.body if not (
                isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                and node.targets[0].id == "module_access_revocations"
            )],
            [ast.dump(node) for node in frozen.body],
        )

    def test_backup_inventory_reports_actual_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            obj = Path(folder) / ("a" * 64)
            obj.write_bytes(b"synthetic artifact")
            result = inventory(Path(folder))
            self.assertEqual(result, {obj.name: {"size": 18, "sha256": sha256(obj.read_bytes()).hexdigest()}})
            obj.write_bytes(b"tampered")
            self.assertNotEqual(result, inventory(Path(folder)))

    def test_all_referenced_modules_are_present(self):
        modules = ["app/main.py", "app/compatibility/careers.py", "app/compatibility/dashboard.py",
                   "app/workers/resume_worker.py", "migrations/versions/0001_initial.py"]
        for module in modules:
            with self.subTest(module=module):
                self.assertTrue((ROOT / module).is_file())


if __name__ == "__main__":
    unittest.main()
