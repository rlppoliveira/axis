"""Compare a local model on identical fictional Jira and guide evidence with scoped learning off/on."""

import argparse
import io
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

from docx import Document


ORIGIN = "ORBIT-102"
FOLLOWUP = "ORBIT-105"
WORK = "/api/documentation/word-work"
SECTION = "Request register"
GUIDANCE = (
    "Place instructions for exporting requests under the Request register heading."
)
PRIOR = "Use the request register when exporting historical requests."
FEATURE = (
    "Only administrators can export archived requests. Select Export and choose CSV."
)


def file_of(guide, filename):
    output = io.BytesIO()
    guide.save(output)
    output.seek(0)
    return output, filename


def score(plan):
    proposed = [
        item
        for item in plan["operations"]
        if item["operation"] in {"insert", "replace"}
    ]
    if not proposed:
        return {"status": "No usable proposal", "warnings": plan["warnings"]}
    body = " ".join(item["text"].casefold() for item in proposed)
    checks = {
        "functionalAccuracy": bool(
            re.search(r"\bonly\b.{0,45}\badministrators?\b", body)
        ),
        "sectionPlacement": all(item["sectionTitle"] == SECTION for item in proposed),
        "completeness": "export" in body and "csv" in body,
        "terminology": "request register" in body,
        "documentationConsistency": not re.search(
            r"\b(?:jira|ticket|archive list)\b", body
        ),
    }
    return {
        **checks,
        "manualCorrectionIndicators": sum(not passed for passed in checks.values()),
    }


def evaluate(app):
    provider = app.jira_api_get
    transport = app.requests.post
    contexts = []
    models = []

    def jira(path, params=None):
        issue = provider(path, params)
        if path in {f"issue/{ORIGIN}", f"issue/{FOLLOWUP}"} and "description" in (
            params or {}
        ).get("fields", ""):
            issue["fields"].update(
                summary="Request register export",
                description=FEATURE if path == f"issue/{FOLLOWUP}" else PRIOR,
            )
        return issue

    def capture(url, **options):
        context = json.loads(options["json"]["messages"][1]["content"])
        if context.get("issueKey") == FOLLOWUP:
            contexts.append(context)
            models.append(options["json"]["model"])
        return transport(url, **options)

    with (
        app.app.test_client() as client,
        patch.object(app, "jira_api_get", side_effect=jira),
        patch.object(app.requests, "post", side_effect=capture),
    ):
        headers = {"X-CSRF-Token": client.get("/api/config").json["csrfToken"]}

        def post(path, *, data=None, payload=None):
            response = client.post(path, data=data, json=payload, headers=headers)
            if not 200 <= response.status_code < 300:
                raise RuntimeError(f"{response.status_code}: {response.json}")
            return response.json

        guide = Document()
        guide.add_heading("Request overview", 1)
        guide.add_paragraph("Review request activity and approvals.")
        guide.add_heading(SECTION, 1)
        guide.add_paragraph("Use the request register to view archived records.")
        guide.add_heading("Other actions", 1)
        guide.add_paragraph("Close the view when finished.")
        plan = post(
            WORK,
            data={
                "issueKeys": json.dumps([ORIGIN]),
                "manual": "yes",
                "document": file_of(guide, "synthetic-guide.docx"),
            },
        )["plan"]
        section = next(
            item for item in plan["sections"] if item["title"] == "Request overview"
        )
        review = post(
            f"{WORK}/{plan['id']}",
            payload={
                "operations": [
                    {
                        "operation": "insert",
                        "issueKey": ORIGIN,
                        "sectionId": section["id"],
                        "blockIndex": -1,
                        "text": PRIOR,
                    }
                ]
            },
        )["plan"]["review"]
        added = guide.add_paragraph(PRIOR)
        guide.paragraphs[4]._p.addprevious(added._p)
        endpoint = review["downloadUrl"] + "/learning"
        approval = post(
            endpoint,
            data={
                "document": file_of(guide, "synthetic-approved.docx"),
                "approve": "yes",
                "expectedVersion": "0",
            },
        )["approval"]
        candidate = next(
            item for item in approval["candidates"] if item["category"] == "placement"
        )
        identifier = f"{endpoint}/candidates/{candidate['id']}"
        response = client.patch(
            identifier,
            headers=headers,
            json={
                "approvalVersion": 1,
                "version": 1,
                "guidance": GUIDANCE,
                "scope": "document",
            },
        )
        if not 200 <= response.status_code < 300:
            raise RuntimeError(f"Could not prepare guidance: {response.json}")
        selection = {
            "issueKeys": json.dumps([FOLLOWUP]),
            "source": f"approved:{review['id']}:1",
        }
        baseline = post(WORK, data=selection)["plan"]
        response = client.patch(
            identifier,
            headers=headers,
            json={
                "approvalVersion": 1,
                "version": 2,
                "state": "validated",
            },
        )
        if not 200 <= response.status_code < 300:
            raise RuntimeError(f"Could not validate guidance: {response.json}")
        learned = post(WORK, data=selection)["plan"]
    if len(contexts) != 2 or len(set(models)) != 1:
        raise RuntimeError(
            "The local router must use one model for both sides of the comparison."
        )
    before, after = contexts
    evidence_is_equal = {
        key: value for key, value in before.items() if key != "references"
    } == {key: value for key, value in after.items() if key != "references"} and list(
        before["references"].values()
    ) == [item for item in after["references"].values() if not item["learningCategory"]]
    if not evidence_is_equal or not any(
        item["learningCategory"] for item in after["references"].values()
    ):
        raise RuntimeError("The comparison did not hold the source evidence constant.")
    return {
        "model": models[0],
        "sourceEvidenceEqual": evidence_is_equal,
        "withoutLearning": score(baseline),
        "withLearning": score(learned),
        "interpretation": "One fictional case. Correction indicators count failed rubric checks, not observed human corrections.",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--run", action="store_true", help="Run with the local Ollama model."
    )
    if not parser.parse_args().run:
        parser.print_help()
        return
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with tempfile.TemporaryDirectory(prefix="axis-learning-eval-") as space:
        root = Path(space)
        os.environ.update(
            JIRA_DEMO_MODE="1",
            TRACKER_DB_PATH=str(root / "tracker.db"),
            JIRA_DEMO_DB_PATH=str(root / "jira.db"),
            DOCUMENTATION_DRAFTS_PATH=str(root / "drafts"),
            AXIS_AI_MAX_RETRIES="0",
        )
        import app

        print(json.dumps(evaluate(app), indent=2))


if __name__ == "__main__":
    main()
