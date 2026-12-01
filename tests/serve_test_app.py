"""Isolated loopback server for frontend integration tests; never uses user data."""

import os
import json
import io
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

with tempfile.TemporaryDirectory(prefix="tracker-frontend-") as directory:
    root = Path(directory)
    os.environ.update(
        JIRA_DEMO_MODE="1",
        TRACKER_DB_PATH=str(root / "tracker.db"),
        JIRA_DEMO_DB_PATH=str(root / "jira.db"),
        DOCUMENTATION_DRAFTS_PATH=str(root / "drafts"),
        FRONTEND_DIST=str(root / "no-build"),
        AXIS_DOCUMENTATION_BATCH_LIMIT="1",
    )
    import app
    from ai_router import OLLAMA_CHAT, Router
    from werkzeug.serving import make_server
    from unittest.mock import patch
    from docx import Document
    from flask import send_file

    @app.app.get("/__test/guide.docx")
    def fixture_guide():
        guide = Document()
        issue = app.jira_api_get("issue/ORBIT-103", {"fields": "summary"})
        guide.add_heading(issue["fields"]["summary"], 1)
        guide.add_paragraph("Consulte os pedidos recentes.")
        buffer = io.BytesIO()
        guide.save(buffer)
        buffer.seek(0)
        return send_file(buffer, download_name="guide.docx")

    def local_model_fixture(url, **kwargs):
        assert url == OLLAMA_CHAT
        payload = kwargs["json"]
        assert isinstance(payload.get("format"), dict)
        context = json.loads(payload["messages"][1]["content"].split("\n\n", 1)[-1])
        sources = context["sources"]
        result = {
            "proposal": "Review the ticket scope with the team.",
            "reason": "Suggested next step for human review.",
            "evidence": [
                {"sourceId": sources[0]["id"], "quote": sources[0]["text"][:80]}
            ]
            if sources and sources[0]["text"]
            else [],
        }
        if context["action"] == "Status change":
            transitions = json.loads(
                next(
                    source["text"]
                    for source in sources
                    if source["id"] == "jira-transitions"
                )
            )["transitions"]
            result["transitionId"] = transitions[0]["id"]
        response = app.requests.Response()
        response.status_code = 200
        response._content = json.dumps(
            {"message": {"content": json.dumps(result)}}
        ).encode()
        return response

    jira_get = app.jira_api_get

    def paged_workspace_jira(path, params=None):
        if path == "search/jql" and "duedate" in (params or {}).get("fields", ""):
            return jira_get(path, {**params, "maxResults": 2})
        return jira_get(path, params)

    with (
        patch(
            "requests.sessions.Session.request",
            side_effect=AssertionError("External network disabled"),
        ),
        patch.object(app.requests, "post", side_effect=local_model_fixture),
        patch.object(app, "jira_api_get", side_effect=paged_workspace_jira),
        patch.object(Router, "installed", return_value={"qwen3:4b": "fixture"}),
    ):
        server = make_server("127.0.0.1", 0, app.app)
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()
