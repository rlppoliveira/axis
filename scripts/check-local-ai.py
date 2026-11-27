"""Explicit live Ollama check using isolated, fictional Jira data only."""

import argparse
import os
import sys
import tempfile
import time
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="store_true", help="Call the local model now")
    args = parser.parse_args()
    if not args.run:
        parser.error("Pass --run to explicitly request local model inference.")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.stdout.reconfigure(encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix="axis-local-ai-") as directory:
        root = Path(directory)
        os.environ.update(
            JIRA_DEMO_MODE="1",
            TRACKER_DB_PATH=str(root / "tracker.db"),
            JIRA_DEMO_DB_PATH=str(root / "jira.db"),
        )
        import app

        client = app.app.test_client()
        config = client.get("/api/config").json
        headers = {"X-CSRF-Token": config["csrfToken"]}
        for action in ("Smart Summary", "Draft Jira Comment", "Status change"):
            started = time.monotonic()
            response = client.post(
                "/api/issues/ORBIT-102/ai-proposal",
                headers=headers,
                json={
                    "action": action,
                    "sources": ["description"],
                    "instructions": "Be concise. Separate requirements from verified progress. Mark unknown facts clearly.",
                },
            )
            print(
                f"{action}: HTTP {response.status_code}, {time.monotonic() - started:.1f}s",
                flush=True,
            )
            if response.status_code != 200:
                print(response.json["error"], flush=True)
                return 1
            record = response.json["record"]
            assert record["state"] == "draft" and response.json["published"] is False
            print(record["body"], flush=True)
            print(
                f"Validated excerpts: {len(record['evidence'])}; no publication.",
                flush=True,
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
