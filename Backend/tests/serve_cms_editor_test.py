"""Opt-in local browser fixture server; never uses the working CMS database.

Run in a one-off API container with read-only Backend and website mounts. Requires
CMS_VERIFY_EMAIL and CMS_VERIFY_PASSWORD. Stop the container, then run --cleanup
to remove only the named fixture schema. Files live in the container's /tmp.
"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, '/srv/backend')
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

def main():
    base = make_url(os.environ['DATABASE_URL']).set(database='recruitment_test')
    if base.host not in {'db', 'localhost', '127.0.0.1'}:
        raise SystemExit('Only the local PostgreSQL test service is supported')
    schema = 'phase4d_live_verify'
    root = Path(tempfile.mkdtemp(prefix='phase4d-'))
    engine = create_engine(base, hide_parameters=True)
    if '--cleanup' in sys.argv:
        with engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        engine.dispose()
        shutil.rmtree(root)
        print('Isolated Phase 4D verification schema cleaned')
        raise SystemExit(0)
    with engine.begin() as connection:
        assert not connection.scalar(text('SELECT 1 FROM information_schema.schemata WHERE schema_name=:name'), {'name': schema})
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    scoped = base.update_query_dict({'options': f'-c search_path={schema} -c timezone=UTC'}).render_as_string(hide_password=False)
    os.environ.update(DATABASE_URL=scoped, MIGRATION_DATABASE_URL=scoped, CMS_MEDIA_ROOT=str(root / 'cms'),
        STORAGE_ROOT=str(root / 'private'), CMS_WEBSITE_SOURCE_ROOT='/srv/Foodcom_website/public', APP_ENV='test',
        DASHBOARD_PUBLIC_ORIGIN='http://127.0.0.1:8014', CAREERS_ALLOWED_ORIGIN='http://127.0.0.1:8014', CAREERS_MODE='off', CONTACT_MODE='off')
    try:
        subprocess.run([sys.executable, '-m', 'alembic', 'upgrade', 'head'], check=True, timeout=90)
        from app.database import session_factory
        from scripts.bootstrap_admin import bootstrap
        from scripts.initialize_cms import build_import_bundle, seed_database
        scoped_engine = create_engine(scoped, hide_parameters=True)
        with scoped_engine.begin() as connection:
            seed_database(connection, build_import_bundle(Path('/srv/Foodcom_website')))
        with session_factory()() as db:
            bootstrap(db, os.environ['CMS_VERIFY_EMAIL'], os.environ['CMS_VERIFY_PASSWORD'], 'Isolated Phase 4D verification')
        print('Isolated Phase 4D API ready; database=recruitment_test schema=' + schema, flush=True)
        import uvicorn
        uvicorn.run('app.main:app', host='0.0.0.0', port=8000, access_log=False)
    finally:
        with engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        engine.dispose()
        shutil.rmtree(root)
        print('Isolated Phase 4D schema and temporary storage cleaned', flush=True)


if __name__ == "__main__":
    main()
