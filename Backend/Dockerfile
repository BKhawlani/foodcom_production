FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv/backend
RUN apt-get update && apt-get install -y --no-install-recommends libseccomp2 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 10001 backend \
    && useradd -u 10001 -g backend --no-create-home backend \
    && install -d -m 0700 -o backend -g backend /data/private /data/cms-media /data/cms-previews
COPY requirements.txt .
RUN python -m pip install --requirement requirements.txt && python -m pip check
COPY app app
COPY migrations migrations
COPY scripts scripts
COPY alembic.ini pyproject.toml ./
RUN chmod -R a+rX /srv/backend/app /srv/backend/migrations /srv/backend/scripts \
    && chmod 644 /srv/backend/alembic.ini /srv/backend/pyproject.toml
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--no-access-log", "--limit-concurrency", "32"]

FROM runtime AS test
COPY tests tests

FROM runtime AS production
