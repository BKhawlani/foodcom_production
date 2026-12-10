from types import SimpleNamespace

from sqlalchemy.dialects import postgresql

from app.compatibility import dashboard


def test_candidate_page_query_uses_candidates_as_the_left_join_source(monkeypatch):
    def compile_page(statement, _db, _page, _size):
        sql = str(statement.compile(dialect=postgresql.dialect()))
        assert "FROM candidates LEFT OUTER JOIN applications AS current_application" in sql
        assert "applications.candidate_id = candidates.id" in sql
        return 0, []

    monkeypatch.setattr(dashboard, "allow", lambda *_: None)
    monkeypatch.setattr(dashboard, "page_query", compile_page)

    response = dashboard.candidate_list(SimpleNamespace(query_params={}), {}, None, q="synthetic")
    assert response["data"]["total"] == 0
