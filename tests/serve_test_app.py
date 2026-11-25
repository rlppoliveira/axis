"""Isolated loopback server for frontend integration tests; never uses user data."""

import os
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
    )
    import app
    from werkzeug.serving import make_server
    from unittest.mock import patch

    with patch("requests.sessions.Session.request", side_effect=AssertionError("External network disabled")):
        server = make_server("127.0.0.1", 0, app.app)
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()
