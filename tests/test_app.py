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

    def test_related_context_and_ai_review_only(self):
        path = "/api/issues/ORBIT-102/context"
        self.assertEqual(self.client.post(path, json={}).status_code, 403)
        self.call(
            "POST",
            path,
            {"kind": "Email", "title": "Unsafe", "url": "javascript:alert(1)"},
            400,
        )
        item = self.call(
            "POST",
            path,
            {"kind": "Decision", "title": "Reviewed scope", "body": "Keep history"},
        )["items"][0]
        self.assertEqual(self.call("GET", path)["items"][0]["title"], "Reviewed scope")
        self.call("DELETE", "/api/issues/ORBIT-103/context", {"id": item["id"]})
        self.assertEqual(len(self.call("GET", path)["items"]), 1)
        self.assertEqual(self.call("DELETE", path, {"id": item["id"]})["items"], [])
        with patch.object(backend.requests, "post") as post:
            post.return_value.json.return_value = {
                "message": {
                    "content": json.dumps(
                        {
                            "proposal": "Proposed next step: validate scope.",
                            "reason": "Review scope",
                            "evidence": [],
                        }
                    )
                }
            }
            proposal = self.call(
                "POST",
                "/api/issues/ORBIT-102/ai-proposal",
                {"action": "Next steps", "sources": ["description"]},
            )
            self.assertFalse(proposal["published"])
            self.assertEqual(proposal["provider"], "local")
        with patch.object(
            backend.requests, "post", side_effect=backend.requests.ConnectionError()
        ):
            self.call(
                "POST",
                "/api/issues/ORBIT-102/ai-proposal",
                {"action": "Blockers", "sources": ["description"]},
                503,
            )

    def ai_record(
        self, action="Draft Jira Comment", sources=None, extra=None, response=None
    ):
        with patch.object(backend.requests, "post") as post:
            post.return_value.json.return_value = {
                "message": {
                    "content": json.dumps(
                        response
                        or {
                            "proposal": "Review the scope before implementation.",
                            "reason": "Suggested next step; not a confirmed decision.",
                            "evidence": [],
                        }
                    )
                }
            }
            result = self.call(
                "POST",
                "/api/issues/ORBIT-102/ai-proposal",
                {
                    "action": action,
                    "sources": sources or ["description"],
                    **(extra or {}),
                },
            )
        return result["record"]

    def approve_ai(self, record):
        return self.call(
            "PUT",
            "/api/issues/ORBIT-102/ai-proposals/" + record["id"],
            {"version": record["version"], "decision": "approved", "confirmed": True},
        )["record"]

    def test_intelligence_privacy_and_preview_no_model(self):
        root = "/api/issues/ORBIT-102/"
        self.call("POST", root + "notes", {"body": "Private source sentinel"}, 201)
        self.call(
            "POST",
            root + "context",
            {"kind": "Decision", "title": "Unreviewed sentinel", "state": "suggested"},
        )
        with patch.object(backend.requests, "post") as post:
            self.call(
                "POST",
                root + "ai-proposal",
                {"action": "Smart Summary", "sources": ["notes"]},
                403,
            )
            self.call("POST", root + "ai-context", {"sources": ["emails"]}, 403)
            result = self.call(
                "POST", root + "ai-context", {"sources": ["related", "description"]}
            )
            self.assertNotIn("sentinel", json.dumps(result))
            result = self.call(
                "POST",
                root + "ai-context",
                {"sources": ["notes"], "privateConsent": True},
            )
            self.assertIn("Private source sentinel", json.dumps(result))
            self.call("GET", root + "ai-proposals")
            self.call("GET", "/api/intelligence/settings")
            post.assert_not_called()
        self.call(
            "POST",
            root + "ai-proposal",
            {"action": "Smart Summary", "context": "Client-injected context"},
            400,
        )

    def test_intelligence_cache_evidence_and_disabled_capabilities(self):
        root = "/api/issues/ORBIT-102/"
        request = {"action": "Smart Summary", "sources": ["description"]}
        with patch.object(backend.requests, "post") as post:
            post.return_value.json.return_value = {
                "message": {
                    "content": json.dumps(
                        {
                            "proposal": "Review scope.",
                            "reason": "Recommendation",
                            "evidence": [],
                        }
                    )
                }
            }
            self.call("POST", root + "ai-proposal", request)
            reused = self.call("POST", root + "ai-proposal", request)
            self.assertTrue(reused["record"]["cached"])
            self.assertEqual(post.call_count, 1)
            self.call("POST", root + "ai-proposal", {**request, "regenerate": True})
            self.assertEqual(post.call_count, 2)
            post.return_value.json.return_value = {
                "message": {
                    "content": json.dumps(
                        {
                            "proposal": "Unsupported fact",
                            "reason": "Bad evidence",
                            "evidence": [
                                {
                                    "sourceId": "jira-description",
                                    "quote": "invented source sentinel",
                                }
                            ],
                        }
                    )
                }
            }
            self.call(
                "POST", root + "ai-proposal", {**request, "regenerate": True}, 503
            )
            config = self.call("GET", "/api/intelligence/settings")["settings"]
            self.call(
                "PUT",
                "/api/intelligence/settings",
                {**config, "disabledActions": ["Smart Summary"]},
            )
            self.call("POST", root + "ai-proposal", request, 403)
            self.call("PUT", "/api/intelligence/settings", {**config, "enabled": False})
            self.call("POST", root + "ai-proposal", request, 403)
            self.assertEqual(post.call_count, 3)
        self.call("GET", root + "jira?section=overview")

    def test_intelligence_local_output_contract(self):
        root = "/api/issues/ORBIT-102/"
        content = json.dumps(
            {"proposal": "Review scope.", "reason": "Suggestion", "evidence": []}
        )
        with patch.object(backend.requests, "post") as post:
            post.return_value.json.return_value = {
                "message": {"content": content},
                "done_reason": "stop",
            }
            self.call(
                "POST",
                root + "ai-proposal",
                {"action": "Smart Summary", "sources": ["description"]},
            )
            payload = post.call_args.kwargs["json"]
            self.assertIs(payload["think"], False)
            schema = payload["format"]
            self.assertNotIn("transitionId", schema["properties"])
            self.assertEqual(
                schema["properties"]["evidence"]["items"]["properties"]["sourceId"][
                    "enum"
                ],
                ["jira-description"],
            )
            post.return_value.json.return_value["done_reason"] = "length"
            self.call(
                "POST",
                root + "ai-proposal",
                {
                    "action": "Smart Summary",
                    "sources": ["description"],
                    "regenerate": True,
                },
                503,
            )
            self.assertEqual(
                len(self.call("GET", root + "ai-proposals")["proposals"]), 1
            )
        with patch.object(backend.requests, "post") as post:
            self.call(
                "POST",
                root + "ai-proposal",
                {"action": "Ask AXIS", "sources": ["related"]},
                400,
            )
            post.assert_not_called()

    def test_intelligence_approval_edit_conflict_and_publication(self):
        root = "/api/issues/ORBIT-102/"
        record = self.ai_record()
        path = root + "ai-proposals/" + record["id"]
        self.call(
            "POST",
            path + "/prepare",
            {"version": record["version"], "confirmed": True},
            409,
        )
        self.call(
            "PUT", path, {"version": record["version"], "decision": "approved"}, 400
        )
        record = self.approve_ai(record)
        record = self.call(
            "PUT",
            path,
            {"version": record["version"], "body": "Edited recommendation."},
        )["record"]
        self.assertEqual(record["state"], "draft")
        self.call(
            "POST",
            path + "/prepare",
            {"version": record["version"], "confirmed": True},
            409,
        )
        record = self.approve_ai(record)
        prepared = self.call(
            "POST", path + "/prepare", {"version": record["version"], "confirmed": True}
        )
        again = self.call(
            "POST", path + "/prepare", {"version": record["version"], "confirmed": True}
        )
        self.assertEqual(prepared["draftId"], again["draftId"])
        draft = root + "drafts/" + str(prepared["draftId"])
        review = self.call("POST", draft + "/review", {})
        self.call(
            "POST", draft + "/publish", {"reviewToken": review["reviewToken"]}, 400
        )
        self.call(
            "POST",
            draft + "/publish",
            {"reviewToken": review["reviewToken"], "confirmed": True},
        )
        self.assertEqual(
            self.call("GET", root + "ai-proposals")["proposals"][0]["state"],
            "published",
        )
        self.assertTrue(
            self.call(
                "POST",
                draft + "/publish",
                {"reviewToken": review["reviewToken"], "confirmed": True},
            )["alreadyPublished"]
        )

    def test_intelligence_blocks_changed_sources_even_after_preparation(self):
        root = "/api/issues/ORBIT-102/"
        note = self.call(
            "POST", root + "notes", {"body": "Initial private context"}, 201
        )["note"]
        record = self.approve_ai(
            self.ai_record(
                sources=["description", "notes"], extra={"privateConsent": True}
            )
        )
        path = root + "ai-proposals/" + record["id"]
        prepared = self.call(
            "POST", path + "/prepare", {"version": record["version"], "confirmed": True}
        )
        draft = root + "drafts/" + str(prepared["draftId"])
        review = self.call("POST", draft + "/review", {})
        db = backend.get_db()
        db.execute(
            "UPDATE personal_notes SET body='Newer private context',version=version+1 WHERE id=?",
            (note["id"],),
        )
        db.commit()
        db.close()
        with patch.object(backend, "jira_api_post_comment") as writer:
            self.call(
                "POST",
                path + "/prepare",
                {"version": record["version"], "confirmed": True},
                409,
            )
            self.call(
                "POST",
                draft + "/publish",
                {"reviewToken": review["reviewToken"], "confirmed": True},
                409,
            )
            writer.assert_not_called()

    def test_intelligence_limits_rejection_and_uncertain_publication(self):
        root = "/api/issues/ORBIT-102/"
        config = self.call("GET", "/api/intelligence/settings")["settings"]
        self.call(
            "PUT", "/api/intelligence/settings", {**config, "maxContextChars": 2000}
        )
        self.call("POST", root + "notes", {"body": "x" * 3000}, 201)
        with patch.object(backend.requests, "post") as post:
            self.call(
                "POST",
                root + "ai-proposal",
                {
                    "action": "Smart Summary",
                    "sources": ["notes"],
                    "privateConsent": True,
                },
                400,
            )
            post.assert_not_called()
        record = self.ai_record()
        path = root + "ai-proposals/" + record["id"]
        record = self.call(
            "PUT", path, {"version": record["version"], "decision": "rejected"}
        )["record"]
        self.call(
            "POST",
            path + "/prepare",
            {"version": record["version"], "confirmed": True},
            409,
        )
        record = self.approve_ai(record)
        prepared = self.call(
            "POST", path + "/prepare", {"version": record["version"], "confirmed": True}
        )
        draft = root + "drafts/" + str(prepared["draftId"])
        review = self.call("POST", draft + "/review", {})
        with patch.object(
            backend,
            "jira_api_post_comment",
            side_effect=backend.JiraWriteUncertainError("Unknown result"),
        ) as writer:
            self.call(
                "POST",
                draft + "/publish",
                {"reviewToken": review["reviewToken"], "confirmed": True},
                502,
            )
            self.call(
                "POST",
                draft + "/publish",
                {"reviewToken": review["reviewToken"], "confirmed": True},
                409,
            )
            self.assertEqual(writer.call_count, 1)
        self.assertEqual(
            self.call("GET", root + "ai-proposals")["proposals"][0]["state"], "unknown"
        )

    def test_intelligence_field_and_status_preparation(self):
        root = "/api/issues/ORBIT-102/"
        record = self.approve_ai(self.ai_record(action="Improve Description"))
        self.assertTrue(record["original"])
        path = root + "ai-proposals/" + record["id"]
        self.assertFalse(
            self.call(
                "POST",
                path + "/prepare",
                {"version": record["version"], "confirmed": True},
            )["published"]
        )
        demo_jira.jira_api_edit_issue(
            "ORBIT-102", {"description": backend.comment_document("Newer description")}
        )
        self.call(
            "POST",
            path + "/prepare",
            {"version": record["version"], "confirmed": True},
            409,
        )
        transitions = backend.jira_api_get("issue/ORBIT-102/transitions")["transitions"]
        proposal = {
            "proposal": "Consider the available transition after team review.",
            "reason": "Suggestion",
            "evidence": [],
            "transitionId": str(transitions[0]["id"]),
        }
        record = self.approve_ai(
            self.ai_record(action="Status change", response=proposal)
        )
        result = self.call(
            "POST",
            root + "ai-proposals/" + record["id"] + "/prepare",
            {"version": record["version"], "confirmed": True},
        )
        self.assertEqual(result["record"]["transition_id"], proposal["transitionId"])
        self.assertFalse(result["published"])
        with patch.object(backend.requests, "post") as post:
            post.return_value.json.return_value = {
                "message": {
                    "content": json.dumps({**proposal, "transitionId": "not-permitted"})
                }
            }
            self.call(
                "POST",
                root + "ai-proposal",
                {
                    "action": "Status change",
                    "sources": ["description"],
                    "regenerate": True,
                },
                503,
            )

    def test_overview_does_not_fetch_comments(self):
        with patch.object(
            backend, "jira_api_get", wraps=backend.jira_api_get
        ) as getter:
            result = self.call("GET", "/api/issues/ORBIT-102/jira?section=overview")
            self.assertEqual(result["comments"], [])
            self.assertFalse(
                any("/comment" in call.args[0] for call in getter.call_args_list)
            )
        with patch.object(
            backend, "jira_api_get", wraps=backend.jira_api_get
        ) as getter:
            self.call("GET", "/api/issues/ORBIT-102/jira?section=comments")
            self.assertTrue(
                any("/comment" in call.args[0] for call in getter.call_args_list)
            )

    def test_comment_pages_and_jira_dependencies(self):
        for number in range(24):
            demo_jira.jira_api_post_comment(
                "ORBIT-102", backend.comment_document(f"Paged comment {number}")
            )
        first = self.call("GET", "/api/issues/ORBIT-102/comments?order=oldest")
        second = self.call(
            "GET", "/api/issues/ORBIT-102/comments?order=oldest&startAt=20"
        )
        self.assertEqual(len(first["comments"]), 20)
        self.assertGreater(len(second["comments"]), 0)
        self.assertFalse(
            {c["id"] for c in first["comments"]} & {c["id"] for c in second["comments"]}
        )
        self.assertEqual(
            first["total"], len(first["comments"]) + len(second["comments"])
        )
        self.assertFalse(first["capabilities"]["edit"])
        self.call("GET", "/api/issues/ORBIT-102/comments?startAt=-1", status=400)
        target = demo_jira.jira_api_get("issue/ORBIT-103")
        demo_jira._write(
            "ORBIT-102",
            lambda issue: issue["fields"].update(
                {
                    "issuelinks": [
                        {
                            "id": "fixture-link",
                            "type": {"inward": "is blocked by"},
                            "inwardIssue": target,
                        }
                    ]
                }
            ),
        )
        hierarchy = self.call("GET", "/api/issues/ORBIT-102/hierarchy")
        self.assertEqual(hierarchy["links"][0]["relationship"], "is blocked by")
        self.assertEqual(hierarchy["links"][0]["issue"]["key"], "ORBIT-103")

    def test_private_workspace_versions_drafts_and_shared_source(self):
        root = "/api/issues/ORBIT-102/notes"
        note = self.call("POST", root, {"body": "Original private note"}, 201)["note"]
        path = f"{root}/{note['id']}"
        self.call(
            "PATCH",
            path + "/metadata",
            {"version": 1, "pinned": True, "tags": ["investigation"]},
        )
        current = self.call("PUT", path, {"version": 2, "body": "Revised note"})["note"]
        self.assertEqual(current["version"], 3)
        self.assertEqual(current["pinned"], 1)
        versions = self.call("GET", path + "/versions")["versions"]
        self.assertEqual([v["version"] for v in versions], [3, 2, 1])
        self.assertEqual(versions[-1]["body"], "Original private note")
        self.call("PUT", path, {"version": 1, "body": "Stale write"}, 409)
        shared = self.call("GET", "/api/notes")
        self.assertEqual(shared["notes"][0]["id"], note["id"])
        self.assertEqual(shared["visibility"], "private")
        draft = "/api/issues/ORBIT-102/note-draft"
        self.call("PUT", draft, {"body": "Private draft", "version": 0})
        self.call("PUT", draft, {"body": "Overwrite", "version": 0}, 409)
        self.assertEqual(self.call("GET", draft)["draft"]["body"], "Private draft")
        self.call("DELETE", path, {"version": 3})
        self.call("GET", path + "/versions", status=404)

    def test_health_rules_without_ai(self):
        from ticket_health import evaluate_health

        fields = {
            "description": "Scope",
            "assignee": {"displayName": "Owner"},
            "updated": backend.datetime.now(backend.timezone.utc).isoformat(),
            "issuelinks": [],
        }
        rules = {"description": True, "acceptance": False, "staleDays": 7}
        self.assertEqual(evaluate_health(fields, {}, None, rules)["status"], "Healthy")
        self.assertEqual(
            evaluate_health({**fields, "assignee": None}, {}, None, rules)["status"],
            "Needs Attention",
        )
        blocker = {
            "type": {"inward": "is blocked by"},
            "inwardIssue": {
                "fields": {"status": {"statusCategory": {"key": "indeterminate"}}}
            },
        }
        self.assertEqual(
            evaluate_health({**fields, "issuelinks": [blocker]}, {}, None, rules)[
                "status"
            ],
            "At Risk",
        )
        self.assertEqual(
            evaluate_health(fields, {}, None, {**rules, "acceptance": True})["status"],
            "Unknown",
        )
        self.call("PUT", "/api/health-rules", rules)
        self.assertEqual(self.call("GET", "/api/health-rules")["rules"], rules)
        self.call("PUT", "/api/health-rules", {**rules, "staleDays": 0}, 400)
        health = self.call("GET", "/api/issues/ORBIT-102/health")
        self.assertIn(
            health["status"], ["Healthy", "Needs Attention", "At Risk", "Unknown"]
        )
        self.assertIn("no AI", health["source"])

    def test_docs_evidence_versions_and_requirement_change(self):
        key = "ORBIT-102"
        item = self.call(
            "POST",
            f"/api/issues/{key}/context",
            {
                "kind": "Word document",
                "title": "Specification",
                "url": "https://example.com/spec",
                "body": "Linked document",
            },
        )["items"][0]
        path = f"/api/issues/{key}/documents/{item['id']}"
        self.assertEqual(
            self.call("GET", f"/api/issues/{key}/documents")["documents"][0][
                "doc_status"
            ],
            "Unknown",
        )
        self.call(
            "PATCH", path, {"revision": 1, "status": "Up to Date", "evidence": ""}, 400
        )
        self.call(
            "PATCH",
            path,
            {
                "revision": 1,
                "status": "Up to Date",
                "evidence": "Reviewed requirements against version 2",
                "sourceVersion": "2",
            },
        )
        self.call("PATCH", path, {"revision": 1, "status": "Draft"}, 409)
        versions = self.call("GET", path + "/versions")["versions"]
        self.assertEqual([item["revision"] for item in versions], [2, 1])
        demo_jira._write(
            key,
            lambda issue: issue["fields"].update(
                {"description": backend.comment_document("Changed requirements")}
            ),
        )
        changed = self.call("GET", f"/api/issues/{key}/documents")["documents"][0]
        self.assertTrue(changed["reviewSuggested"])
        self.assertEqual(changed["doc_status"], "Up to Date")
        self.call(
            "GET", f"/api/issues/ORBIT-103/documents/{item['id']}/versions", status=404
        )
        self.call("DELETE", f"/api/issues/{key}/context", {"id": item["id"]})
        next_item = self.call(
            "POST",
            f"/api/issues/{key}/context",
            {"kind": "Confluence page", "title": "New reference"},
        )["items"][0]
        self.assertNotEqual(next_item["id"], item["id"])

    def test_activity_sources_and_partial_jira_failure(self):
        key = "ORBIT-102"
        note = self.call(
            "POST",
            f"/api/issues/{key}/notes",
            {"body": "Private content not copied into audit"},
            201,
        )["note"]
        self.call(
            "PUT",
            f"/api/issues/{key}/notes/{note['id']}",
            {"body": "Updated private text", "version": 1},
        )
        demo_jira.jira_api_edit_issue(key, {"summary": "Activity test title"})
        activity = self.call("GET", f"/api/issues/{key}/activity")
        self.assertIn(
            "summary changed", [event["type"] for event in activity["events"]]
        )
        self.assertEqual(
            {event["source"] for event in activity["events"]}, {"Jira", "AXIS"}
        )
        self.assertIn("Note updated", [event["type"] for event in activity["events"]])
        self.assertNotIn("Updated private text", json.dumps(activity))
        again = self.call("GET", f"/api/issues/{key}/activity")
        self.assertEqual(len(activity["events"]), len(again["events"]))
        with patch.object(
            backend, "jira_api_get", side_effect=RuntimeError("Integration unavailable")
        ):
            partial = self.call("GET", f"/api/issues/{key}/activity")
            self.assertTrue(partial["warnings"])
            self.assertTrue(partial["events"])
            self.assertEqual({event["source"] for event in partial["events"]}, {"AXIS"})

    def test_shared_references_deduplication_and_review(self):
        first = "/api/issues/ORBIT-102/context"
        second = "/api/issues/ORBIT-103/context"
        payload = {
            "kind": "Email",
            "title": "Scope discussion",
            "url": "https://example.com/message/123",
            "sourceRef": "mail-123",
        }
        one = self.call("POST", first, payload)["items"][0]
        duplicate = self.call("POST", first, payload)
        self.assertTrue(duplicate["alreadyLinked"])
        self.assertEqual(len(duplicate["items"]), 1)
        two = self.call(
            "POST", second, {"entityId": one["entity_id"], "state": "suggested"}
        )["items"][0]
        self.assertEqual(one["entity_id"], two["entity_id"])
        self.assertEqual(two["relation_state"], "suggested")
        proposed_doc = self.call(
            "POST",
            second,
            {"kind": "Word document", "title": "Unapproved doc", "state": "suggested"},
        )["items"]
        self.assertEqual(
            self.call("GET", "/api/issues/ORBIT-103/documents")["documents"], []
        )

        self.call(
            "PATCH", second, {"id": two["id"], "version": 1, "state": "confirmed"}
        )
        self.call(
            "PATCH", second, {"id": two["id"], "version": 1, "state": "rejected"}, 409
        )
        self.call("DELETE", first, {"id": one["id"]})
        self.assertEqual(
            self.call("GET", second)["items"][0]["title"], payload["title"]
        )
        entities = self.call("GET", "/api/context/entities?q=Scope")["entities"]
        self.assertEqual(len(entities), 1)
        self.assertEqual(entities[0]["linked_tickets"], 1)
        self.call(
            "POST", first, {**payload, "url": "https://user:secret@example.com/"}, 400
        )
        self.call("POST", first, {**payload, "title": "Different title"}, 409)

    def test_private_note_references_and_integration_preferences(self):
        note = self.call(
            "POST",
            "/api/issues/ORBIT-102/notes",
            {"body": "Private single source"},
            201,
        )["note"]
        linked = self.call(
            "POST", "/api/issues/ORBIT-103/context", {"noteId": note["id"]}
        )["items"][0]
        self.assertEqual(linked["kind"], "Personal note")
        self.assertEqual(linked["body"], "")
        self.call(
            "PUT",
            f"/api/issues/ORBIT-102/notes/{note['id']}",
            {"body": "Updated at source", "version": 1},
        )
        self.assertEqual(
            self.call("GET", f"/api/context/notes/{note['id']}")["note"]["body"],
            "Updated at source",
        )
        self.assertEqual(len(self.call("GET", "/api/notes")["notes"]), 1)
        config = self.call(
            "PUT", "/api/context/integrations", {"name": "ServiceNow", "enabled": False}
        )
        self.assertEqual(
            next(
                item for item in config["integrations"] if item["name"] == "ServiceNow"
            )["state"],
            "Disabled",
        )
        self.assertTrue(all(not item["connected"] for item in config["integrations"]))
        self.assertEqual(
            len(self.call("GET", "/api/issues/ORBIT-103/context")["items"]), 1
        )

    def test_existing_reference_migration_preserves_labels_and_docs(self):
        db = backend.get_db()
        try:
            db.execute(
                "INSERT INTO ticket_context(id,issue_key,kind,title,url,body) VALUES(1001,'ORBIT-102','Word document','Original label','https://example.com/migrate','Ticket-specific context')"
            )
            db.execute(
                "INSERT INTO ticket_context(id,issue_key,kind,title,url,body) VALUES(1002,'ORBIT-103','Word document','Other label','https://example.com/migrate','Other context')"
            )
            db.commit()
        finally:
            db.close()
        first = self.call("GET", "/api/issues/ORBIT-102/context")["items"][0]
        second = self.call("GET", "/api/issues/ORBIT-103/context")["items"][0]
        self.assertEqual(first["entity_id"], second["entity_id"])
        self.assertEqual(first["title"], "Original label")
        self.assertEqual(second["title"], "Other label")
        self.assertEqual(second["body"], "Other context")
        self.assertEqual(
            self.call("GET", "/api/issues/ORBIT-103/documents")["documents"][0][
                "title"
            ],
            "Other label",
        )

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
        self.assertEqual(
            backend.issue_properties({"duedate": "2026-12-31"})["dueDate"], "2026-12-31"
        )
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
        body = {
            "fields": {"summary": "Updated fictional title", "duedate": "2026-12-31"},
            "original": {key: data["values"][key] for key in ["summary", "duedate"]},
            "confirmed": True,
        }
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
