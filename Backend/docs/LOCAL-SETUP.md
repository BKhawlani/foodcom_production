# Local setup

Use Docker Desktop with Linux containers. Run from Backend. Keep your environment file outside version control. If no .env exists, use the initializer or populate .env.example with a generated URL-safe database password. The initializer will not overwrite an existing .env. Keep default CAREERS_MODE=off and AI_MODE=off until the isolated test procedure or other approved setup.

```powershell
cd 'D:/My_works_Ikram/FoodCom_VPS/Backend'
py -3.12 -m scripts.init_local
docker compose config --quiet
docker compose up -d --build
docker compose run --rm migrate alembic upgrade head
docker compose exec api python -m scripts.bootstrap_admin
docker compose ps
curl.exe -fsS http://localhost:8000/health
curl.exe -fsS http://localhost:8000/health/database
docker compose -f docker-compose.yml -f docker-compose.test.yml --profile test run --rm tests
docker compose -f docker-compose.yml -f docker-compose.test.yml --profile test stop test-db
docker compose stop
```

Skip initialization if .env already exists. The API is available at http://localhost:8000/ and Swagger UI at http://localhost:8000/docs when startup succeeds. Use localhost consistently, or configure both origins to your intended loopback name. The disposable test profile uses a dedicated PostgreSQL database, per-test schemas and mocked Turnstile/providers. It does not require live AI keys. Static offline checks use Python 3.12 with no installed application dependencies.

```powershell
python -m unittest tests.verify_offline -v
docker compose run --rm --no-deps api ruff check app scripts tests migrations
```

If a provider or external package registry is restricted, keep synthetic tests offline and resolve the package installation in an approved environment. The Docker project uses the isolated name foodcom-v2-local instead of the older foundation project name.
