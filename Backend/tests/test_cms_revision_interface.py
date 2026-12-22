from types import SimpleNamespace
from uuid import uuid4
from datetime import timedelta

from sqlalchemy import func, select

from app.database import now, session_factory
from app.database_schema import (audit_logs, cms_content, cms_media, cms_preview_jobs,
                                cms_publication_jobs, cms_revision_deletion_jobs,
                                cms_revision_media, cms_revisions)
from tests.test_cms_api import CMS, current_content, make_reader, seed_cms


def test_revision_author_change_metadata_restore_and_stale_conflict(client, admin):
    seed_cms()
    actor_id, headers = admin
    original = current_content(client)
    changed = client.patch(f'{CMS}/sections/home.about/locales/tr', headers=headers,
        json={'lockVersion': original['lockVersion'], 'content': {'heading': 'Revision attribution test'}})
    assert changed.status_code == 200, changed.text
    history = client.get(f'{CMS}/revisions?page=1&pageSize=5').json()['data']
    latest = history['items'][0]
    assert latest['createdBy'] == actor_id
    assert latest['createdByName'] == 'Fixture Administrator'
    assert latest['change'] == {'sectionId': 'home.about', 'locale': 'tr', 'previousRevisionId': original['draft']['id']}
    assert history['items'][1]['createdByName'] is None
    detail = client.get(f"{CMS}/revisions/{latest['id']}").json()['data']
    assert detail['change'] == latest['change']
    stale = client.post(f"{CMS}/revisions/{original['draft']['id']}/restore", headers=headers, json={'lockVersion': original['lockVersion']})
    assert stale.status_code == 409
    restored = client.post(f"{CMS}/revisions/{original['draft']['id']}/restore", headers=headers,
        json={'lockVersion': changed.json()['data']['status']['lockVersion']})
    assert restored.status_code == 200
    fresh = restored.json()['data']
    assert fresh['status']['published']['id'] == original['published']['id']
    assert fresh['revision']['id'] not in {original['draft']['id'], latest['id']}
    restored_detail = client.get(f"{CMS}/revisions/{fresh['revision']['id']}").json()['data']
    assert restored_detail['change']['restoredFromRevisionId'] == original['draft']['id']
    assert restored_detail['snapshot'] == original['draftContent']
    with session_factory()() as db:
        event = db.execute(select(audit_logs.c.details).where(audit_logs.c.action == 'cms.draft.revision_restored')).scalar_one()
    assert event['restoredFromRevisionId'] == original['draft']['id']
    assert 'snapshot' not in event


def test_revision_read_and_restore_permissions_remain_independent(client, admin):
    seed_cms()
    _, headers = admin
    history_reader, read_headers = make_reader(headers, ['cms.revisions.read'])
    history = history_reader.get(f'{CMS}/revisions')
    assert history.status_code == 200
    revision_id = history.json()['data']['items'][0]['id']
    assert history_reader.get(f'{CMS}/revisions/{revision_id}').status_code == 200
    assert history_reader.post(f'{CMS}/revisions/{revision_id}/restore', headers=read_headers, json={'lockVersion': 1}).status_code == 403
    history_reader.close()


def _make_historical_revision(client, headers):
    initial = current_content(client)
    first = client.patch(f'{CMS}/sections/home.about/locales/en', headers=headers,
        json={'lockVersion': initial['lockVersion'], 'content': {'heading': 'Delete workflow intermediate'}})
    assert first.status_code == 200, first.text
    historical = first.json()['data']['revision']
    latest = first.json()['data']['status']
    second = client.patch(f'{CMS}/sections/home.about/locales/en', headers=headers,
        json={'lockVersion': latest['lockVersion'], 'content': {'heading': 'Delete workflow current'}})
    assert second.status_code == 200, second.text
    return historical['id'], historical['revisionNumber']


def test_historical_revision_deletion_cleans_artifacts_preserves_media_and_audits(client, admin, tmp_path):
    from app.workers.cms_revision_deletion_worker import run_once

    seed_cms()
    actor_id, headers = admin
    revision_id, number = _make_historical_revision(client, headers)
    preview_id, publication_id = f'preview-{uuid4().hex}', f'publication-{uuid4().hex}'
    release_id = f'release-{uuid4().hex}'
    preview_root, website_root = tmp_path / 'previews', tmp_path / 'website-dist'
    (preview_root / preview_id / 'site').mkdir(parents=True)
    (preview_root / preview_id / 'site' / 'index.html').write_text('preview')
    release_root = website_root / 'releases'
    (release_root / release_id / 'site').mkdir(parents=True)
    (release_root / release_id / 'site' / 'index.html').write_text('published historical artifact')
    with session_factory()() as db:
        media_before = db.scalar(select(func.count()).select_from(cms_media))
        refs_before = db.scalar(select(func.count()).select_from(cms_revision_media).where(
            cms_revision_media.c.revision_id == revision_id))
        db.execute(cms_preview_jobs.insert().values(id=preview_id, revision_id=revision_id, requested_by=actor_id,
            status='ready', fingerprint=f'fingerprint-{preview_id}', output_key=preview_id, attempts=1,
            created_at=now(), updated_at=now()))
        db.execute(cms_publication_jobs.insert().values(id=publication_id, revision_id=revision_id, requested_by=actor_id,
            status='failed', fingerprint=f'fingerprint-{publication_id}', release_id=release_id, attempts=1,
            created_at=now(), updated_at=now()))
        db.commit()
    history = client.get(f'{CMS}/revisions?page=1&pageSize=100').json()['data']
    item = next(row for row in history['items'] if row['id'] == revision_id)
    assert item['deletable'] is True
    assert item['revisionNumber'] == number
    queued = client.post(f'{CMS}/revisions/{revision_id}/deletion', headers=headers)
    assert queued.status_code == 202, queued.text
    job_id = queued.json()['data']['id']
    assert client.get(f'{CMS}/revisions/{revision_id}').status_code == 200
    # Simulate a worker interruption after the job was claimed; its expired lease is recoverable.
    with session_factory()() as db:
        db.execute(cms_revision_deletion_jobs.update().where(cms_revision_deletion_jobs.c.id == job_id).values(
            status='cleaning', lease_until=now() - timedelta(seconds=1)))
        db.commit()
    assert run_once(session_factory(), SimpleNamespace(cms_preview_root=preview_root, cms_website_dist_root=website_root))
    assert not (preview_root / preview_id).exists()
    assert not (release_root / release_id).exists()
    assert client.get(f'{CMS}/revisions/{revision_id}').status_code == 404
    state = client.get(f'{CMS}/revision-deletions/{job_id}').json()['data']
    assert state['status'] == 'completed'
    assert state['deletedPreviews'] == state['deletedReleases'] == 1
    with session_factory()() as db:
        after = db.scalar(select(cms_content.c.draft_revision_id).where(cms_content.c.content_key == 'foodcom-site'))
        published = db.scalar(select(cms_content.c.published_revision_id).where(cms_content.c.content_key == 'foodcom-site'))
        assert after is not None and published is not None and after != revision_id and published != revision_id
        assert db.scalar(select(func.count()).select_from(cms_preview_jobs).where(cms_preview_jobs.c.id == preview_id)) == 0
        assert db.scalar(select(func.count()).select_from(cms_publication_jobs).where(cms_publication_jobs.c.id == publication_id)) == 0
        assert db.scalar(select(func.count()).select_from(cms_revision_media).where(cms_revision_media.c.revision_id == revision_id)) == 0
        assert db.scalar(select(func.count()).select_from(cms_media)) == media_before
        event = db.execute(select(audit_logs).where(audit_logs.c.action == 'cms.revision.deleted')).mappings().one()
        assert event['actor_id'] == actor_id and event['entity_id'] == revision_id
        assert event['details']['revisionNumber'] == number
        assert event['created_at'] is not None
    current = current_content(client)
    saved = client.patch(f'{CMS}/sections/home.about/locales/en', headers=headers,
        json={'lockVersion': current['lockVersion'], 'content': {'heading': 'Revision numbers are monotonic'}})
    assert saved.status_code == 200, saved.text
    assert saved.json()['data']['revision']['revisionNumber'] > number


def test_revision_deletion_protects_current_and_published_and_requires_permission(client, admin):
    seed_cms()
    _, headers = admin
    content = current_content(client)
    for revision_id in {content['draft']['id'], content['published']['id']}:
        result = client.post(f'{CMS}/revisions/{revision_id}/deletion', headers=headers)
        assert result.status_code == 409
        assert result.json()['error']['code'] == 'CMS_REVISION_PROTECTED'
    reader, reader_headers = make_reader(headers, ['cms.revisions.read'])
    response = reader.post(f"{CMS}/revisions/{content['draft']['id']}/deletion", headers=reader_headers)
    assert response.status_code == 403
    reader.close()


def test_revision_deletion_rejects_active_jobs_and_is_idempotent_under_concurrency(client, admin, parallel):
    seed_cms()
    actor_id, headers = admin
    revision_id, _ = _make_historical_revision(client, headers)
    preview_id = f'active-preview-{uuid4().hex}'
    with session_factory()() as db:
        instant = now()
        db.execute(cms_preview_jobs.insert().values(id=preview_id, revision_id=revision_id, requested_by=actor_id,
            status='building', fingerprint=f'fingerprint-{preview_id}', output_key=preview_id,
            created_at=instant, updated_at=instant))
        db.commit()
    blocked = client.post(f'{CMS}/revisions/{revision_id}/deletion', headers=headers)
    assert blocked.status_code == 409 and blocked.json()['error']['code'] == 'CMS_REVISION_BUSY'
    with session_factory()() as db:
        db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == preview_id).values(status='failed'))
        db.execute(cms_publication_jobs.insert().values(id=f'active-publication-{uuid4().hex}', revision_id=revision_id,
            requested_by=actor_id, status='validating', fingerprint=f'active-publication-{uuid4().hex}',
            release_id=f'active-release-{uuid4().hex}', created_at=now(), updated_at=now()))
        db.commit()
    blocked_publication = client.post(f'{CMS}/revisions/{revision_id}/deletion', headers=headers)
    assert blocked_publication.status_code == 409 and blocked_publication.json()['error']['code'] == 'CMS_REVISION_BUSY'
    with session_factory()() as db:
        db.execute(cms_publication_jobs.delete().where(cms_publication_jobs.c.revision_id == revision_id))
        db.commit()
    results = list(parallel.map(lambda _: client.post(f'{CMS}/revisions/{revision_id}/deletion', headers=headers), range(2)))
    assert all(response.status_code == 202 for response in results)
    assert len({response.json()['data']['id'] for response in results}) == 1
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(cms_revision_deletion_jobs).where(
            cms_revision_deletion_jobs.c.revision_id == revision_id,
            cms_revision_deletion_jobs.c.status == 'queued')) == 1


def test_revision_deletion_worker_rejects_traversal_symlinks_and_active_release(tmp_path):
    import pytest
    from app.workers.cms_revision_deletion_worker import UnsafeArtifactPath, _clean_artifacts, remove_child

    root, outside = tmp_path / 'previews', tmp_path / 'outside'
    root.mkdir(); outside.mkdir()
    protected = outside / 'keep.txt'
    protected.write_text('preserve')
    (root / 'linked').symlink_to(outside, target_is_directory=True)
    with pytest.raises(UnsafeArtifactPath):
        remove_child(root, '../outside')
    with pytest.raises(UnsafeArtifactPath):
        remove_child(root, 'linked')
    assert protected.read_text() == 'preserve'

    website = tmp_path / 'website-dist'
    releases = website / 'releases'
    (releases / 'active-release' / 'site').mkdir(parents=True)
    (website / 'current').symlink_to('releases/active-release')
    config = SimpleNamespace(cms_preview_root=root, cms_website_dist_root=website)
    with pytest.raises(UnsafeArtifactPath, match='ACTIVE_RELEASE_PROTECTED'):
        _clean_artifacts(config, [], [{'release_id': 'active-release'}])
    assert (releases / 'active-release' / 'site').is_dir()
