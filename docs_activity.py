"""Shared documentation references and factual activity for the ticket panel."""

import hashlib
import json
from datetime import datetime, timezone
from urllib.parse import quote
from flask import request, jsonify

DOC_TYPES = {
    "Word document",
    "Confluence page",
    "Functional Specification",
    "Technical Specification",
    "Deployment Documentation",
    "Test Scenarios",
    "Business Requirements",
    "Release Notes",
}
DOC_STATES = {
    "Up to Date",
    "Review Required",
    "Draft",
    "Pending Approval",
    "Outdated",
    "Unknown",
}


def initialize(db):
    db.execute(
        "CREATE TABLE IF NOT EXISTS ticket_context (id INTEGER PRIMARY KEY, issue_key TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, body TEXT NOT NULL)"
    )
    columns = {row[1] for row in db.execute("PRAGMA table_info(ticket_context)")}
    for name, definition in {
        "doc_status": "TEXT NOT NULL DEFAULT 'Unknown'",
        "source_version": "TEXT NOT NULL DEFAULT ''",
        "evidence": "TEXT NOT NULL DEFAULT ''",
        "baseline_hash": "TEXT NOT NULL DEFAULT ''",
        "revision": "INTEGER NOT NULL DEFAULT 1",
        "created_at": "TEXT NOT NULL DEFAULT ''",
        "updated_at": "TEXT NOT NULL DEFAULT ''",
    }.items():
        if name not in columns:
            db.execute(f"ALTER TABLE ticket_context ADD COLUMN {name} {definition}")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS axis_activity (id INTEGER PRIMARY KEY,issue_key TEXT NOT NULL,event_type TEXT NOT NULL,actor TEXT NOT NULL DEFAULT 'Local user',occurred_at TEXT NOT NULL,reference TEXT NOT NULL,previous_value TEXT,new_value TEXT);
        CREATE INDEX IF NOT EXISTS activity_ticket_time ON axis_activity(issue_key,occurred_at);
        CREATE TABLE IF NOT EXISTS document_reference_versions (reference_id INTEGER NOT NULL,issue_key TEXT NOT NULL,revision INTEGER NOT NULL,title TEXT NOT NULL,kind TEXT NOT NULL,url TEXT NOT NULL,body TEXT NOT NULL,doc_status TEXT NOT NULL,source_version TEXT NOT NULL,evidence TEXT NOT NULL,saved_at TEXT NOT NULL,PRIMARY KEY(reference_id,revision));
        CREATE TRIGGER IF NOT EXISTS context_created AFTER INSERT ON ticket_context BEGIN
          UPDATE ticket_context SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,new_value) VALUES(NEW.issue_key,'Reference linked',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'reference:'||NEW.id,NEW.kind||': '||NEW.title);
        END;
        CREATE TRIGGER IF NOT EXISTS context_version BEFORE UPDATE ON ticket_context WHEN NEW.revision > OLD.revision BEGIN
          INSERT OR IGNORE INTO document_reference_versions VALUES(OLD.id,OLD.issue_key,OLD.revision,OLD.title,OLD.kind,OLD.url,OLD.body,OLD.doc_status,OLD.source_version,OLD.evidence,OLD.updated_at);
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Documentation metadata updated',NEW.updated_at,'reference:'||NEW.id,OLD.doc_status,NEW.doc_status);
        END;
        CREATE TRIGGER IF NOT EXISTS context_removed AFTER DELETE ON ticket_context BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value) VALUES(OLD.issue_key,'Reference removed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'reference:'||OLD.id,OLD.kind||': '||OLD.title);
        END;
        CREATE TRIGGER IF NOT EXISTS note_activity_created AFTER INSERT ON personal_notes BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,new_value) VALUES(NEW.issue_key,'Note created',NEW.created_at,'note:'||NEW.id,'Private note');
        END;
        CREATE TRIGGER IF NOT EXISTS note_activity_updated AFTER UPDATE ON personal_notes BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Note updated',NEW.updated_at,'note:'||NEW.id,'Version '||OLD.version,'Version '||NEW.version);
        END;
        CREATE TRIGGER IF NOT EXISTS note_activity_removed AFTER DELETE ON personal_notes BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value) VALUES(OLD.issue_key,'Note removed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'note:'||OLD.id,'Private note');
        END;
        CREATE TRIGGER IF NOT EXISTS publication_activity AFTER UPDATE ON comment_drafts WHEN OLD.state != NEW.state OR OLD.status_state != NEW.status_state BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Publication workflow',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'draft:'||NEW.id,OLD.state||' / '||OLD.status_state,NEW.state||' / '||NEW.status_state);
        END;
        CREATE TRIGGER IF NOT EXISTS word_draft_activity AFTER INSERT ON documentation_batch_items BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,new_value) VALUES(NEW.issue_key,'Word draft recorded',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'word-draft:'||NEW.batch_id,NEW.state);
        END;
        CREATE TRIGGER IF NOT EXISTS documentation_queue_activity AFTER UPDATE ON documentation_queue WHEN OLD.state != NEW.state BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Documentation workflow',NEW.updated_at,NEW.issue_key,OLD.state,NEW.state);
        END;
        CREATE TRIGGER IF NOT EXISTS followup_created_activity AFTER INSERT ON ticket_tracking WHEN NEW.follow_up_date != '' BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,new_value) VALUES(NEW.issue_key,'Follow-up scheduled',NEW.updated_at,NEW.issue_key,NEW.follow_up_date);
        END;
        CREATE TRIGGER IF NOT EXISTS followup_activity AFTER UPDATE ON ticket_tracking WHEN OLD.follow_up_date != NEW.follow_up_date BEGIN
          INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Follow-up changed',NEW.updated_at,NEW.issue_key,OLD.follow_up_date,NEW.follow_up_date);
        END;
    """)
    db.commit()


def register(app, services):
    from documentation_intelligence import review_accessible

    get_db = services["get_db"]
    jira_get = lambda *args: services["jira_api_get"](*args)

    def guard(key, write=False):
        return services["require_issue_key"](key) or (
            services["require_local_csrf"]() if write else None
        )

    def description_hash(key):
        field = services["os"].getenv("JIRA_ACCEPTANCE_CRITERIA_FIELD", "")
        if not services["re"].fullmatch(r"customfield_\d+", field):
            field = ""
        fields = jira_get(
            f"issue/{quote(key)}",
            {"fields": "description" + ("," + field if field else "")},
        ).get("fields", {})
        raw = {
            "description": fields.get("description"),
            "acceptance": fields.get(field) if field else None,
        }
        return hashlib.sha256(
            json.dumps(raw, sort_keys=True, ensure_ascii=False).encode()
        ).hexdigest()

    @app.get("/api/issues/<issue_key>/documents")
    def documents(issue_key):
        invalid = guard(issue_key)
        if invalid:
            return invalid
        db = get_db()
        try:
            items = [
                dict(row)
                for row in db.execute(
                    "SELECT * FROM axis_context_view WHERE issue_key=? ORDER BY id",
                    (issue_key,),
                )
                if row["kind"] in DOC_TYPES and row["relation_state"] == "confirmed"
            ]
            batches = [
                dict(row)
                for row in db.execute(
                    "SELECT b.id,b.draft_filename,b.guide_version,b.created_at,i.state,i.reason FROM documentation_batches b JOIN documentation_batch_items i ON i.batch_id=b.id WHERE i.issue_key=? ORDER BY b.created_at DESC",
                    (issue_key,),
                )
            ]
            reviews = db.execute(
                """
                SELECT w.id, EXISTS (
                    SELECT 1 FROM guide_approvals a WHERE a.review_id=w.id
                ) AS approved
                FROM guide_word_reviews w JOIN guide_impact_reports r ON r.id=w.report_id
                WHERE r.issue_key=? OR EXISTS (
                    SELECT 1 FROM guide_review_tickets t JOIN guide_impact_reports related ON related.id=t.report_id
                    WHERE t.review_id=w.id AND related.issue_key=?
                )
            """,
                (issue_key, issue_key),
            ).fetchall()
            visible = [
                item for item in reviews if review_accessible(db, services, item["id"])
            ]
            word_review = {
                "total": len(visible),
                "approved": sum(item["approved"] for item in visible),
            }
        finally:
            db.close()
        warnings = []
        baseline = None
        if any(item["baseline_hash"] for item in items):
            try:
                baseline = description_hash(issue_key)
            except RuntimeError:
                warnings.append(
                    "Jira requirements could not be checked. Documentation status has not been changed."
                )
        for item in items:
            item["reviewSuggested"] = bool(
                item["baseline_hash"] and baseline and item["baseline_hash"] != baseline
            )
        return jsonify(
            {
                "documents": items,
                "wordDrafts": batches,
                "wordReviews": {
                    "pending": word_review["total"] - word_review["approved"],
                    "approved": word_review["approved"],
                },
                "warnings": warnings,
                "externalPublishing": False,
            }
        )

    @app.patch("/api/issues/<issue_key>/documents/<int:reference_id>")
    def update_document(issue_key, reference_id):
        invalid = guard(issue_key, True)
        if invalid:
            return invalid
        data = request.get_json(silent=True)
        if (
            not isinstance(data, dict)
            or type(data.get("revision")) is not int
            or not isinstance(data.get("status"), str)
            or data.get("status") not in DOC_STATES
            or not isinstance(data.get("sourceVersion", ""), str)
            or len(data.get("sourceVersion", "")) > 100
            or not isinstance(data.get("evidence", ""), str)
            or len(data.get("evidence", "")) > 2000
        ):
            return jsonify({"error": "Invalid document metadata."}), 400
        if (
            data["status"] in {"Up to Date", "Outdated", "Review Required"}
            and not data.get("evidence", "").strip()
        ):
            return jsonify(
                {"error": "Explain the evidence supporting this documentation status."}
            ), 400
        baseline = None
        if data["status"] == "Up to Date":
            try:
                baseline = description_hash(issue_key)
            except RuntimeError:
                return jsonify(
                    {
                        "error": "Cannot record a reviewed baseline while Jira is unavailable."
                    }
                ), 503
        db = get_db()
        try:
            row = db.execute(
                "SELECT * FROM axis_context_view WHERE issue_key=? AND id=?",
                (issue_key, reference_id),
            ).fetchone()
            if (
                not row
                or row["kind"] not in DOC_TYPES
                or row["relation_state"] != "confirmed"
            ):
                return jsonify({"error": "Document reference not found."}), 404
            result = db.execute(
                "UPDATE ticket_context SET doc_status=?,source_version=?,evidence=?,baseline_hash=?,revision=revision+1,updated_at=? WHERE id=? AND issue_key=? AND revision=?",
                (
                    data["status"],
                    data.get("sourceVersion", ""),
                    data.get("evidence", "").strip(),
                    baseline if baseline is not None else row["baseline_hash"],
                    datetime.now(timezone.utc).isoformat(),
                    reference_id,
                    issue_key,
                    data["revision"],
                ),
            )
            if result.rowcount != 1:
                return jsonify(
                    {"error": "Document metadata changed. Reload before saving."}
                ), 409
            db.commit()
            return jsonify({"saved": True, "externalChange": False})
        finally:
            db.close()

    @app.get("/api/issues/<issue_key>/documents/<int:reference_id>/versions")
    def document_versions(issue_key, reference_id):
        invalid = guard(issue_key)
        if invalid:
            return invalid
        db = get_db()
        try:
            row = db.execute(
                "SELECT * FROM axis_context_view WHERE id=? AND issue_key=?",
                (reference_id, issue_key),
            ).fetchone()
            if (
                not row
                or row["kind"] not in DOC_TYPES
                or row["relation_state"] != "confirmed"
            ):
                return jsonify({"error": "Document reference not found."}), 404
            previous = [
                dict(item)
                for item in db.execute(
                    "SELECT * FROM document_reference_versions WHERE reference_id=? AND issue_key=? ORDER BY revision DESC",
                    (reference_id, issue_key),
                )
            ]
            return jsonify(
                {
                    "versions": [dict(row)] + previous,
                    "scope": "AXIS reference metadata; not external document contents",
                }
            )
        finally:
            db.close()

    @app.get("/api/issues/<issue_key>/activity")
    def activity(issue_key):
        invalid = guard(issue_key)
        if invalid:
            return invalid
        db = get_db()
        try:
            events = [
                {
                    "id": f"axis:{row['id']}",
                    "source": "AXIS",
                    "type": row["event_type"],
                    "user": row["actor"],
                    "timestamp": row["occurred_at"],
                    "reference": row["reference"],
                    "previous": row["previous_value"],
                    "new": row["new_value"],
                }
                for row in db.execute(
                    "SELECT * FROM axis_activity WHERE issue_key=?", (issue_key,)
                )
            ]
            known = {
                event["reference"]
                for event in events
                if event["type"] == "Note created"
            }
            for row in db.execute(
                "SELECT id,created_at FROM personal_notes WHERE issue_key=?",
                (issue_key,),
            ):
                if f"note:{row['id']}" not in known:
                    events.append(
                        dict(
                            id=f"note:{row['id']}:created",
                            source="AXIS",
                            type="Note created",
                            user="Unknown",
                            timestamp=row["created_at"],
                            reference=f"note:{row['id']}",
                            previous=None,
                            new="Private note (existing record)",
                        )
                    )
        finally:
            db.close()
        warnings = []
        for resource, collection in [("changelog", "values"), ("comment", "comments")]:
            start = 0
            try:
                for page in range(20):
                    result = jira_get(
                        f"issue/{quote(issue_key)}/{resource}",
                        {"startAt": start, "maxResults": 100, "orderBy": "created"},
                    )
                    rows = result.get(collection, [])
                    for row_index, row in enumerate(rows):
                        author = (row.get("author") or {}).get("displayName", "Unknown")
                        if resource == "comment":
                            events.append(
                                dict(
                                    id=f"jira:comment:{row.get('id', start + row_index)}",
                                    source="Jira",
                                    type="Comment added",
                                    user=author,
                                    timestamp=row.get("created", ""),
                                    reference=str(row.get("id", "")),
                                    previous=None,
                                    new="Published Jira comment",
                                )
                            )
                        else:
                            for index, item in enumerate(row.get("items", [])):
                                events.append(
                                    dict(
                                        id=f"jira:change:{row.get('id', start + row_index)}:{index}",
                                        source="Jira",
                                        type=f"{item.get('field', 'Field')} changed",
                                        user=author,
                                        timestamp=row.get("created", ""),
                                        reference=issue_key,
                                        previous=item.get("fromString"),
                                        new=item.get("toString"),
                                    )
                                )
                    start += len(rows)
                    if (
                        result.get("isLast")
                        or start >= result.get("total", start)
                        or not rows
                    ):
                        break
                else:
                    warnings.append(
                        f"{resource}: displaying only the first {start} source records."
                    )
            except RuntimeError as error:
                warnings.append(f"Jira {resource} unavailable: {error}")

        def chronological(event):
            try:
                value = datetime.fromisoformat(
                    (event["timestamp"] or "").replace("Z", "+00:00")
                )
                return (
                    value.replace(tzinfo=timezone.utc).timestamp()
                    if value.tzinfo is None
                    else value.timestamp()
                )
            except (ValueError, TypeError, OverflowError):
                return float("-inf")

        events.sort(key=chronological)
        return jsonify(
            {
                "events": events,
                "warnings": warnings,
                "demoMode": services["DEMO_MODE"],
                "coverage": "Local audit starts when this feature is installed. Earlier events are included only when backed by existing records.",
            }
        )
