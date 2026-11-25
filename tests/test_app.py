import ast
import io
import json
import os
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

os.environ["JIRA_DEMO_MODE"] = "1"
import app as backend
import demo_jira
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from lxml import etree


class TrackerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.patches = [
            patch.object(backend, "DATABASE_PATH", root / "tracker.db"),
            patch.object(backend, "DOCUMENTATION_DRAFTS_PATH", root / "drafts"),
            patch.object(backend, "FRONTEND_DIST", root / "frontend"),
            patch.object(demo_jira, "DEMO_DATABASE_PATH", root / "jira.db"),
            patch(
                "requests.sessions.Session.request",
                side_effect=AssertionError(
                    "Network access is forbidden in offline tests"
                ),
            ),
        ]
        for item in self.patches:
            item.start()
        backend.app.config.update(TESTING=True)
        self.client = backend.app.test_client()
        config = self.client.get("/api/config").json
        self.assertTrue(config["demoMode"])
        self.headers = {"X-CSRF-Token": config["csrfToken"]}

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def call(self, method, path, body=None, status=200):
        response = self.client.open(
            path, method=method, json=body, headers=self.headers
        )
        self.assertEqual(response.status_code, status, response.get_data(as_text=True))
        return response.json

    def draft(self, **extra):
        return self.call(
            "POST",
            "/api/issues/ORBIT-102/drafts",
            {
                "title": "QA review",
                "body": "Verified fictional acceptance criteria.",
                **extra,
            },
            201,
        )["draft"]

    def word(self):
        document = Document()
        document.add_heading("User guide", 0)
        document.add_heading("Portal de pedidos", 1)
        document.add_heading("Validação de pedidos", 2)
        document.add_paragraph("O utilizador consulta pedidos do seu departamento.")
        return document

    def word_bytes(self, document=None):
        output = io.BytesIO()
        (document or self.word()).save(output)
        output.seek(0)
        return output

    def test_list_filters_pagination_people_and_hierarchy(self):
        mine = self.call("GET", "/api/issues")["issues"]
        everyone = self.call("GET", "/api/issues?scope=everyone")["issues"]
        self.assertEqual(len(mine), 8)
        self.assertEqual(len(everyone), 9)
        self.assertNotIn("NOVA-203", [i["key"] for i in mine])
        self.assertEqual(len(self.call("GET", "/api/issues?paged=1")["issues"]), 8)
        self.call("GET", "/api/issues?scope=everyone&accountId=demo-ines", status=400)
        self.call("GET", "/api/issues?scope=invalid", status=400)
        self.call("GET", "/api/issues?paged=1&pageToken=invalid", status=503)
        self.assertEqual(
            self.call("GET", "/api/people?q=Ti")["people"][0]["accountId"], "demo-tiago"
        )
        hierarchy = self.call("GET", "/api/issues/ORBIT-101/hierarchy")
        self.assertEqual(
            {i["key"] for i in hierarchy["children"]}, {"ORBIT-102", "ORBIT-103"}
        )
        detail = self.call("GET", "/api/issues/ORBIT-102/jira")
        for issue in [mine[0], hierarchy["issue"], detail["issue"]]:
            self.assertEqual(issue["projectKey"], "ORBIT")
            self.assertTrue(issue["reporter"])
            self.assertTrue(issue["created"])
            self.assertEqual(issue["sprints"][0]["name"], "Sprint Demo 24")
            self.assertEqual(issue["dueDate"], "")
        self.assertEqual(backend.issue_properties({"duedate": "2026-12-31"})["dueDate"], "2026-12-31")
        self.assertEqual(detail["issue"]["assignee"], "Inês Costa")
        self.assertEqual(detail["total"], 1)
        history = self.call("GET", "/api/issues/ORBIT-103/history")
        self.assertEqual(history["statusSinceSource"], "created")
        self.assertEqual(
            self.call("GET", "/api/issues/ORBIT-102/history")["statusSinceSource"],
            "history",
        )
        self.call("GET", "/api/issues/not-valid/notes", status=400)
        self.call("GET", "/api/issues/ORBIT-102/images/123", status=404)

    def test_dynamic_edit_permissions_conflicts_and_fields(self):
        path = "/api/issues/ORBIT-102/editable"
        data = self.call("GET", path)
        self.assertTrue(data["canEdit"])
        self.assertNotIn("status", data["fields"])
        body = {"fields": {"summary": "Updated fictional title", "duedate": "2026-12-31"},
                "original": {key: data["values"][key] for key in ["summary", "duedate"]}, "confirmed": True}
        self.assertEqual(self.client.put(path, json=body).status_code, 403)
        self.call("PUT", path, {**body, "confirmed": False}, status=400)
        self.call("PUT", path, {**body, "fields": {"status": "Done"}}, status=403)
        self.call("PUT", path, {**body, "fields": {"summary": ""}}, status=400)
        self.call("PUT", path, {**body, "fields": {"summary": []}}, status=400)
        self.call("PUT", path, {**body, "fields": {"duedate": "bad date"}}, status=400)
        self.call("PUT", path, body)
        after = self.call("GET", path)
        self.assertEqual(after["values"]["summary"], "Updated fictional title")
        self.assertEqual(after["values"]["duedate"], "2026-12-31")
        self.call("PUT", path, body, status=409)
        real_get = backend.jira_api_get
        def denied(route, params=None):
            if route == "mypermissions":
                return {"permissions": {"EDIT_ISSUES": {"havePermission": False}}}
            return real_get(route, params)
        with patch.object(backend, "jira_api_get", side_effect=denied):
            self.call("GET", path, status=403)
            self.call("PUT", path, body, status=403)
        with patch.object(demo_jira, "jira_api_edit_issue", None):
            self.assertFalse(self.call("GET", path)["canEdit"])

    def test_workspace_rules_and_stale_settings(self):
        projects = self.call("GET", "/api/workspace-projects")["projects"]
        self.assertEqual(len(projects), 2)
        data = {
            "version": 0,
            "projects": [
                {"key": "ORBIT", "mode": "mine", "roles": ["ba"]},
                {"key": "NOVA", "mode": "excluded", "roles": []},
            ],
        }
        self.call("PUT", "/api/workspace-settings", data)
        self.call("PUT", "/api/workspace-settings", data, 409)
        issues = self.call("GET", "/api/issues")["issues"]
        self.assertEqual(
            {i["key"] for i in issues}, {"ORBIT-102", "ORBIT-104", "ORBIT-105"}
        )
        all_issues = self.call("GET", "/api/issues?scope=everyone")["issues"]
        self.assertEqual(len(all_issues), 5)
        self.assertTrue(all(i["key"].startswith("ORBIT-") for i in all_issues))

    def test_tracking_notes_versions_and_local_history(self):
        path = "/api/issues/ORBIT-102/tracking"
        self.assertEqual(self.client.put(path, json={}).status_code, 403)
        self.call("PUT", path, ["invalid"], 400)
        self.call("PUT", path, {"followUpDate": "2026-02-30"}, 400)
        self.call(
            "PUT",
            path,
            {
                "watched": True,
                "nextStep": "Follow up",
                "notes": "Legacy note",
                "followUpDate": "2026-11-25",
            },
        )
        note = self.call(
            "POST",
            "/api/issues/ORBIT-102/notes",
            {"body": "Personal note", "jiraStatus": "In QA Testing"},
            201,
        )["note"]
        edited = self.call(
            "PUT",
            f"/api/issues/ORBIT-102/notes/{note['id']}",
            {"body": "Edited", "version": 1},
        )["note"]
        self.assertEqual(edited["version"], 2)
        self.call(
            "PUT",
            f"/api/issues/ORBIT-102/notes/{note['id']}",
            {"body": "Stale", "version": 1},
            409,
        )
        items = self.call("GET", "/api/issues")["issues"]
        self.assertEqual(
            next(i for i in items if i["key"] == "ORBIT-102")["notesCount"], 2
        )
        history = self.call("GET", "/api/issues/ORBIT-102/local-history")["entries"]
        self.assertEqual(len(history), 2)
        self.call("DELETE", f"/api/issues/ORBIT-102/notes/{note['id']}", {"version": 2})
        legacy = self.call("GET", "/api/issues/ORBIT-102/notes")["notes"][0]
        self.call(
            "DELETE",
            f"/api/issues/ORBIT-102/notes/{legacy['id']}",
            {"version": legacy["version"]},
        )
        self.assertEqual(self.call("GET", "/api/issues/ORBIT-102/notes")["notes"], [])

    def test_draft_edit_history_and_review_invalidation(self):
        draft = self.draft()
        path = f"/api/issues/ORBIT-102/drafts/{draft['id']}"
        review = self.call("POST", path + "/review")
        changed = self.call(
            "PUT",
            path,
            {"title": "Updated", "body": "Changed body", "version": draft["version"]},
        )["draft"]
        self.call(
            "POST",
            path + "/publish",
            {"confirmed": True, "reviewToken": review["reviewToken"]},
            409,
        )
        self.assertEqual(len(self.call("GET", path + "/history")["versions"]), 1)
        self.assertEqual(
            len(self.call("GET", "/api/issues/ORBIT-102/local-history")["entries"]), 2
        )
        self.call("DELETE", path, {"version": changed["version"], "historyVersion": 1})
        self.assertEqual(self.call("GET", path + "/history")["versions"], [])
        self.call("DELETE", path, {"version": changed["version"]})
        self.assertEqual(self.call("GET", "/api/issues/ORBIT-102/drafts")["drafts"], [])

    def test_review_publish_is_local_and_idempotent(self):
        draft = self.draft()
        path = f"/api/issues/ORBIT-102/drafts/{draft['id']}"
        self.call(
            "POST",
            path + "/publish",
            {"confirmed": True, "reviewToken": "invalid"},
            409,
        )
        review = self.call("POST", path + "/review")
        data = {"confirmed": True, "reviewToken": review["reviewToken"]}
        self.assertEqual(
            self.call("POST", path + "/publish", data)["draft"]["state"], "published"
        )
        self.assertTrue(self.call("POST", path + "/publish", data)["alreadyPublished"])
        content = self.call("GET", "/api/issues/ORBIT-102/jira")
        self.assertEqual(content["total"], 2)
        self.assertEqual(len(demo_jira._read()["issues"]["ORBIT-102"]["comments"]), 2)

    def test_status_review_and_persistent_history(self):
        transitions = self.call("GET", "/api/issues/ORBIT-102/transitions")[
            "transitions"
        ]
        target = next(t for t in transitions if t["toStatus"] == "Done")
        draft = self.draft(targetStatus="Done", targetTransitionId=target["id"])
        path = f"/api/issues/ORBIT-102/drafts/{draft['id']}"
        review = self.call("POST", path + "/review-status")
        data = {"confirmed": True, "reviewToken": review["reviewToken"]}
        self.assertEqual(
            self.call("POST", path + "/apply-status", data)["draft"]["status_state"],
            "applied",
        )
        self.assertTrue(
            self.call("POST", path + "/apply-status", data)["alreadyApplied"]
        )
        history = self.call("GET", "/api/issues/ORBIT-102/history")
        self.assertEqual(history["currentStatus"], "Done")
        self.assertEqual(history["history"][-1]["from"], "In QA Testing")
        self.assertEqual(
            demo_jira.jira_api_get("issue/ORBIT-102")["fields"]["status"]["name"],
            "Done",
        )

    def test_uncertain_publication_and_status_are_not_retried(self):
        draft = self.draft(targetStatus="Done")
        path = f"/api/issues/ORBIT-102/drafts/{draft['id']}"
        review = self.call("POST", path + "/review")
        with patch.object(
            backend,
            "jira_api_post_comment",
            side_effect=backend.JiraWriteUncertainError("uncertain"),
        ):
            result = self.call(
                "POST",
                path + "/publish",
                {"confirmed": True, "reviewToken": review["reviewToken"]},
                502,
            )
        self.assertEqual(result["publicationState"], "unknown")
        self.call("POST", path + "/review", status=409)
        review = self.call("POST", path + "/review-status")
        with patch.object(
            backend,
            "jira_api_post_transition",
            side_effect=backend.JiraWriteUncertainError("uncertain"),
        ):
            result = self.call(
                "POST",
                path + "/apply-status",
                {"confirmed": True, "reviewToken": review["reviewToken"]},
                502,
            )
        self.assertEqual(result["statusState"], "unknown")
        self.assertEqual(
            self.call("POST", path + "/verify-status")["draft"]["status_state"],
            "pending",
        )

    def test_documentation_queue_versions_and_empty_drafts(self):
        data = {"summary": "Exportação de pedidos", "status": "Done"}
        item = self.call("POST", "/api/issues/ORBIT-105/documentation", data, 201)[
            "item"
        ]
        self.assertEqual(len(self.call("GET", "/api/documentation")["items"]), 1)
        change = {
            "items": [
                {
                    "key": "ORBIT-105",
                    "summary": data["summary"],
                    "status": "Done",
                    "version": item["version"],
                }
            ],
            "state": "documented",
            "documentRef": "Manual, secção 3",
        }
        self.call("PUT", "/api/documentation/state", change)
        self.call("PUT", "/api/documentation/state", change, 409)
        self.assertEqual(self.call("GET", "/api/documentation/drafts")["batches"], [])
        self.call("GET", "/api/documentation/drafts/invalid/file", status=404)

    def test_word_inspect_preview_and_source_comments(self):
        response = self.client.post(
            "/api/documentation/docx/inspect",
            data={"document": (self.word_bytes(), "guide.docx")},
            headers=self.headers,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json["headings"]), 2)
        response = self.client.post(
            "/api/issues/ORBIT-102/documentation/preview",
            data={
                "document": (self.word_bytes(), "guide.docx"),
                "paragraphIndex": "2",
                "body": "Only administrators can edit settings.",
                "mode": "insert",
            },
            headers=self.headers,
        )
        self.assertEqual(response.status_code, 200)
        with ZipFile(io.BytesIO(response.data)) as archive:
            xml = etree.fromstring(archive.read("word/document.xml"))
            self.assertEqual(len(list(xml.iter(qn("w:ins")))), 1)
        commented = backend.add_documentation_source_comments(
            response.data, {"Only administrators can edit settings.": "ORBIT-102"}
        )
        with ZipFile(io.BytesIO(commented)) as archive:
            self.assertIn(b"Source Jira: ORBIT-102", archive.read("word/comments.xml"))
        with backend.app.test_request_context():
            plan, error = backend.prepare_documentation_change(
                self.word(), {"paragraphIndex": "2", "body": "Two\nparagraphs"}
            )
            self.assertIsNone(plan)
            self.assertIsNotNone(error)

    def test_documentation_text_recovery_and_required_facts(self):
        self.assertEqual(
            backend.jira_description_text(demo_jira._document("First\nSecond")),
            "First\nSecond",
        )
        segments = backend.documentation_evidence_segments("First.\nSecond.")
        self.assertEqual([s["text"] for s in segments], ["First.", "Second."])
        self.assertTrue(
            backend.documentation_fact_is_guide_relevant(
                "Users may view requests.", ["Users may view requests."]
            )
        )
        self.assertEqual(
            backend.documentation_content_for_guide("Users may view requests.")[1], None
        )
        self.assertEqual(
            backend.documentation_content_for_guide("Maybe users may edit?")[1],
            "internal_or_uncertain_content",
        )
        source = "Only administrators must edit settings."
        result, reason = backend.validate_documentation_summary(
            source,
            {
                "summary": source,
                "summary_evidence_ids": ["S1"],
                "facts": [
                    {
                        "text": source,
                        "evidence_ids": ["S1"],
                        "confidence": 1,
                        "include_in_guide": True,
                    }
                ],
            },
        )
        self.assertIsNone(reason)
        self.assertEqual(result["facts"][0]["text"], source)
        sections = backend.documentation_candidate_sections(
            self.word(),
            "Validação de pedidos",
            "O utilizador consulta pedidos do seu departamento.",
        )
        self.assertTrue(sections)
        self.assertEqual(sections[0]["text"], "Validação de pedidos")

    def test_react_build_routing_and_missing_frontend(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"/static/app.js", response.data)
        self.assertIn(b"/static/vendor/purify.min.js", response.data)
        with patch.object(backend, "ROOT", Path(self.temp.name)):
            self.call("GET", "/", status=503)
        directory = backend.FRONTEND_DIST
        (directory / "assets").mkdir(parents=True)
        (directory / "index.html").write_text(
            '<div id="root">React fixture</div>', encoding="utf-8"
        )
        (directory / "assets" / "main.js").write_text(
            "console.log('fixture')", encoding="utf-8"
        )
        for path in ("/", "/tickets/ORBIT-101", "/assets/main.js"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            response.close()
        self.call("GET", "/assets/missing.js", status=404)
        self.call("GET", "/api/unknown", status=404)

    def revision_guide(self):
        document = self.word()
        table = document.add_table(rows=2, cols=5)
        for cell, text in zip(
            table.rows[0].cells, ["Version", "Name", "Date", "Description", "Jira"]
        ):
            cell.text = text
        for cell, text in zip(
            table.rows[1].cells,
            ["1.0", "Demo author", "11/01/2026", "Updated:", "Jira task:"],
        ):
            cell.text = text
        bullet = table.rows[1].cells[3].add_paragraph("Initial section")
        numbering = OxmlElement("w:numPr")
        number_id = OxmlElement("w:numId")
        number_id.set(qn("w:val"), "1")
        numbering.append(number_id)
        bullet._p.get_or_add_pPr().append(numbering)
        table.rows[1].cells[4].add_paragraph("DEMO-1")
        footer = document.sections[0].footer.add_table(
            rows=1, cols=1, width=document.sections[0].page_width
        )
        footer.cell(0, 0).text = "Version 1.0"
        footer.cell(0, 0).add_paragraph("November 1, 2026")
        return document

    def test_word_revision_history_and_footer_recovery(self):
        document = self.revision_guide()
        version, revision_date, footer_date = backend.append_documentation_revision_row(
            document, ["Validação de pedidos"], ["ORBIT-102"]
        )
        self.assertEqual(version, "1.1")
        self.assertEqual(len(document.tables[0].rows), 3)
        self.assertEqual(
            backend.append_documentation_revision_row(
                document, ["Validação de pedidos"], ["ORBIT-102"]
            )[0],
            "1.1",
        )
        self.assertEqual(len(document.tables[0].rows), 3)
        updated = backend.add_documentation_footer_metadata(
            self.word_bytes(document).getvalue(), version, footer_date
        )
        with ZipFile(io.BytesIO(updated)) as archive:
            footer = etree.fromstring(archive.read("word/footer1.xml"))
            self.assertIn("Version 1.1", backend.visible_word_text(footer))

    def test_documentation_batch_saved_and_listed_with_model_and_word_stubbed(self):
        fact = "Apenas administradores podem alterar as configurações."
        summary = {
            "summary": "Validação de pedidos",
            "facts": [{"text": fact, "evidence": [fact], "required": True}],
        }
        proposal = {
            "action": "insert",
            "heading": "Validação de pedidos",
            "after_text": "",
            "target_text": "",
            "new_text": fact,
            "confidence": 1.0,
            "covered_requirements": ["R1"],
            "evidence": [fact],
            "reason": "Confirmed requirement",
        }
        with (
            patch.object(
                backend, "local_documentation_summary", return_value=(summary, None)
            ),
            patch.object(
                backend, "local_documentation_proposal", return_value=proposal
            ),
            patch.object(backend, "update_documentation_word_contents", return_value=0),
        ):
            response = self.client.post(
                "/api/documentation/drafts",
                data={
                    "document": (self.word_bytes(self.revision_guide()), "guide.docx"),
                    "items": json.dumps([{"key": "ORBIT-102", "version": 0}]),
                },
                headers=self.headers,
            )
        self.assertEqual(response.status_code, 201, response.get_data(as_text=True))
        self.assertEqual(response.json["items"][0]["state"], "drafted")
        batches = self.call("GET", "/api/documentation/drafts")["batches"]
        self.assertEqual(len(batches), 1)
        self.assertEqual(batches[0]["items"][0]["current_state"], "drafted")
        downloaded = self.client.get(response.json["downloadUrl"])
        self.assertEqual(downloaded.status_code, 200)
        self.assertTrue(downloaded.data.startswith(b"PK"))
        downloaded.close()

    def test_all_literal_regexes_compile(self):
        tree = ast.parse(Path(backend.__file__).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "re"
                and node.args
            ):
                pattern = node.args[0]
                if isinstance(pattern, ast.Constant) and isinstance(pattern.value, str):
                    with self.subTest(line=node.lineno, pattern=pattern.value):
                        re.compile(pattern.value)


if __name__ == "__main__":
    unittest.main()
