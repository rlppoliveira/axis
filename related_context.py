"""Shared reference entities and ticket relationships; no external connectors."""

import json
import secrets
from datetime import datetime, timezone
from urllib.parse import urlsplit, urlunsplit
from flask import jsonify, request

KINDS = {
    "Email",
    "ServiceNow ticket",
    "Meeting transcript",
    "Personal note",
    "Decision",
    "Word document",
    "Confluence page",
    "Follow-up",
    "Task",
    "Functional Specification",
    "Technical Specification",
    "Deployment Documentation",
    "Test Scenarios",
    "Business Requirements",
    "Release Notes",
    "Dependency",
    "Jira issue",
}


def identity(kind, url, reference=""):
    if url:
        parsed = urlsplit(url)
        if (
            parsed.scheme not in {"https", "http"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or any(c.isspace() for c in url)
        ):
            raise ValueError("Use an HTTP(S) URL without embedded credentials.")
        _ = parsed.port
        return (
            kind
            + "|url|"
            + urlunsplit(
                (
                    parsed.scheme.lower(),
                    parsed.netloc.lower(),
                    parsed.path or "/",
                    parsed.query,
                    parsed.fragment,
                )
            )
        )
    return kind + "|ref|" + reference if reference else "local|" + secrets.token_hex(16)


def initialize(db):
    db.executescript("""
      CREATE TABLE IF NOT EXISTS axis_entities (id INTEGER PRIMARY KEY,identity_key TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,source_ref TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'Unknown',source_date TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS context_integration_settings (name TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 1);
    """)
    columns = {row[1] for row in db.execute("PRAGMA table_info(ticket_context)")}
    for name, definition in {
        "entity_id": "INTEGER",
        "alias_title": "TEXT NOT NULL DEFAULT ''",
        "relation_state": "TEXT NOT NULL DEFAULT 'confirmed'",
        "origin": "TEXT NOT NULL DEFAULT 'manual'",
        "link_version": "INTEGER NOT NULL DEFAULT 1",
    }.items():
        if name not in columns:
            db.execute(f"ALTER TABLE ticket_context ADD COLUMN {name} {definition}")
    for row in db.execute(
        "SELECT * FROM ticket_context WHERE entity_id IS NULL"
    ).fetchall():
        try:
            key = identity(row["kind"], row["url"])
        except ValueError:
            key = "legacy|" + str(row["id"])
        entity = db.execute(
            "SELECT * FROM axis_entities WHERE identity_key=?", (key,)
        ).fetchone()
        if not entity:
            entity_id = secrets.randbits(48)
            db.execute(
                "INSERT INTO axis_entities(id,identity_key,kind,title,url) VALUES(?,?,?,?,?)",
                (entity_id, key, row["kind"], row["title"], row["url"]),
            )
            alias = ""
        else:
            entity_id = entity["id"]
            alias = row["title"] if row["title"] != entity["title"] else ""
        db.execute(
            "UPDATE ticket_context SET entity_id=?,alias_title=?,title='',url='' WHERE id=?",
            (entity_id, alias, row["id"]),
        )
    db.executescript("""
      CREATE VIEW IF NOT EXISTS axis_context_view AS SELECT c.id,c.issue_key,e.kind,CASE WHEN c.alias_title!='' THEN c.alias_title ELSE e.title END AS title,e.url,c.body,c.doc_status,c.source_version,c.evidence,c.baseline_hash,c.revision,c.created_at,c.updated_at,c.entity_id,c.relation_state,c.origin,c.link_version,e.source_ref,e.status AS source_status,e.source_date FROM ticket_context c JOIN axis_entities e ON e.id=c.entity_id;
      CREATE INDEX IF NOT EXISTS context_entity_links ON ticket_context(entity_id,issue_key);
      CREATE TRIGGER IF NOT EXISTS context_relation_review AFTER UPDATE ON ticket_context WHEN OLD.relation_state!=NEW.relation_state BEGIN
        INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Relationship reviewed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'reference:'||NEW.id,OLD.relation_state,NEW.relation_state);
      END;
    """)
    migrated = (
        db.execute(
            "SELECT 1 FROM local_migrations WHERE name='shared-reference-entities-v1'"
        ).fetchone()
        is None
    )
    if migrated:
        db.executescript("""
          DROP TRIGGER IF EXISTS context_created;
          DROP TRIGGER IF EXISTS context_removed;
          DROP TRIGGER IF EXISTS context_version;
          CREATE TRIGGER context_created AFTER INSERT ON ticket_context BEGIN
            UPDATE ticket_context SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
            INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,new_value) VALUES(NEW.issue_key,CASE WHEN NEW.relation_state='suggested' THEN 'Relationship proposed' ELSE 'Reference linked' END,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'reference:'||NEW.id,NEW.kind||': '||(SELECT title FROM axis_entities WHERE id=NEW.entity_id));
          END;
          CREATE TRIGGER context_removed AFTER DELETE ON ticket_context BEGIN
            INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value) VALUES(OLD.issue_key,'Reference removed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'reference:'||OLD.id,OLD.kind||': '||(SELECT title FROM axis_entities WHERE id=OLD.entity_id));
          END;
          CREATE TRIGGER context_version BEFORE UPDATE ON ticket_context WHEN NEW.revision>OLD.revision BEGIN
            INSERT OR IGNORE INTO document_reference_versions SELECT OLD.id,OLD.issue_key,OLD.revision,title,kind,url,OLD.body,OLD.doc_status,OLD.source_version,OLD.evidence,OLD.updated_at FROM axis_context_view WHERE id=OLD.id;
            INSERT INTO axis_activity(issue_key,event_type,occurred_at,reference,previous_value,new_value) VALUES(NEW.issue_key,'Documentation metadata updated',NEW.updated_at,'reference:'||NEW.id,OLD.doc_status,NEW.doc_status);
          END;
        """)
        db.execute(
            "INSERT OR IGNORE INTO local_migrations(name) VALUES('shared-reference-entities-v1')"
        )
    db.commit()


def register(app, services):
    def guard(key=None, write=False):
        return (services["require_issue_key"](key) if key else None) or (
            services["require_local_csrf"]() if write else None
        )

    def rows(db, key):
        return [
            dict(row)
            for row in db.execute(
                "SELECT * FROM axis_context_view WHERE issue_key=? ORDER BY created_at,id",
                (key,),
            )
        ]

    @app.route(
        "/api/issues/<issue_key>/context", methods=["GET", "POST", "DELETE", "PATCH"]
    )
    def related_context(issue_key):
        invalid = guard(issue_key, request.method != "GET")
        if invalid:
            return invalid
        db = services["get_db"]()
        try:
            if request.method != "GET":
                db.execute("BEGIN IMMEDIATE")
            data = request.get_json(silent=True) or {}
            if request.method != "GET" and not isinstance(data, dict):
                return jsonify({"error": "Invalid relationship."}), 400
            if request.method == "POST":
                body = data.get("body", "")
                if not isinstance(body, str) or len(body) > 12000:
                    return jsonify(
                        {"error": "Context must be at most 12,000 characters."}
                    ), 400
                note_id = data.get("noteId")
                if note_id is not None:
                    if type(note_id) is not int:
                        return jsonify({"error": "Invalid private note ID."}), 400
                    note = db.execute(
                        "SELECT id,issue_key FROM personal_notes WHERE id=?", (note_id,)
                    ).fetchone()
                    if not note:
                        return jsonify({"error": "Private note not found."}), 404
                    data = {
                        **data,
                        "kind": "Personal note",
                        "title": f"Private note #{note_id}",
                        "url": "",
                        "sourceRef": f"note:{note_id}",
                    }
                entity_id = data.get("entityId")
                if entity_id is not None:
                    if type(entity_id) is not int:
                        return jsonify({"error": "Invalid shared reference ID."}), 400
                    entity = db.execute(
                        "SELECT * FROM axis_entities WHERE id=?", (entity_id,)
                    ).fetchone()
                    if not entity:
                        return jsonify({"error": "Shared reference not found."}), 404
                else:
                    values = {
                        key: data.get(key, "")
                        for key in [
                            "kind",
                            "title",
                            "url",
                            "sourceRef",
                            "status",
                            "date",
                        ]
                    }
                    if any(not isinstance(value, str) for value in values.values()):
                        return jsonify({"error": "Reference fields must be text."}), 400
                    kind, title, url, reference, status, source_date = (
                        values[key].strip()
                        for key in [
                            "kind",
                            "title",
                            "url",
                            "sourceRef",
                            "status",
                            "date",
                        ]
                    )
                    if kind == "Personal note" and note_id is None:
                        return jsonify(
                            {
                                "error": "Choose an existing private note; notes are not copied into relationships."
                            }
                        ), 400
                    if (
                        kind not in KINDS
                        or not title
                        or len(title) > 200
                        or len(url) > 2000
                        or len(reference) > 200
                        or len(status) > 100
                        or len(source_date) > 40
                    ):
                        return jsonify({"error": "Invalid reference fields."}), 400
                    if source_date:
                        try:
                            datetime.fromisoformat(source_date.replace("Z", "+00:00"))
                        except ValueError:
                            return jsonify({"error": "Invalid source date."}), 400
                    try:
                        entity_key = identity(kind, url, reference)
                    except ValueError as error:
                        return jsonify({"error": str(error)}), 400
                    entity = db.execute(
                        "SELECT * FROM axis_entities WHERE identity_key=?",
                        (entity_key,),
                    ).fetchone()
                    if entity and entity["title"] != title:
                        return jsonify(
                            {
                                "error": "This source already exists with a different title. Use the shared-reference picker to link the existing entity without overwriting it."
                            }
                        ), 409
                    if not entity:
                        entity_id = secrets.randbits(48)
                        db.execute(
                            "INSERT INTO axis_entities VALUES(?,?,?,?,?,?,?,?)",
                            (
                                entity_id,
                                entity_key,
                                kind,
                                title,
                                url,
                                reference,
                                status or "Unknown",
                                source_date,
                            ),
                        )
                        entity = db.execute(
                            "SELECT * FROM axis_entities WHERE id=?", (entity_id,)
                        ).fetchone()
                existing = db.execute(
                    "SELECT id,body,relation_state FROM ticket_context WHERE issue_key=? AND entity_id=?",
                    (issue_key, entity["id"]),
                ).fetchone()
                if existing:
                    if body.strip() and body.strip() != existing["body"]:
                        return jsonify(
                            {
                                "error": "This reference is already linked with different context. The existing relationship was preserved."
                            }
                        ), 409
                    return jsonify(
                        {"items": rows(db, issue_key), "alreadyLinked": True}
                    )
                state = data.get("state", "confirmed")
                if state not in ("confirmed", "suggested"):
                    return jsonify({"error": "Invalid relationship state."}), 400
                ref_id = secrets.randbits(48)
                db.execute(
                    "INSERT INTO ticket_context(id,issue_key,kind,title,url,body,entity_id,relation_state) VALUES(?,?,?,'','',?,?,?)",
                    (
                        ref_id,
                        issue_key,
                        entity["kind"],
                        body.strip(),
                        entity["id"],
                        state,
                    ),
                )
            elif request.method in {"DELETE", "PATCH"}:
                if type(data.get("id")) is not int:
                    return jsonify({"error": "Relationship ID required."}), 400
                if request.method == "DELETE":
                    db.execute(
                        "DELETE FROM ticket_context WHERE issue_key=? AND id=?",
                        (issue_key, data["id"]),
                    )
                else:
                    if (
                        data.get("state") not in ("confirmed", "rejected")
                        or type(data.get("version")) is not int
                    ):
                        return jsonify(
                            {"error": "Relationship decision and version required."}
                        ), 400
                    result = db.execute(
                        "UPDATE ticket_context SET relation_state=?,link_version=link_version+1,updated_at=? WHERE issue_key=? AND id=? AND link_version=? AND relation_state='suggested'",
                        (
                            data["state"],
                            datetime.now(timezone.utc).isoformat(),
                            issue_key,
                            data["id"],
                            data["version"],
                        ),
                    )
                    if result.rowcount != 1:
                        return jsonify(
                            {
                                "error": "Relationship changed or is no longer awaiting review. Reload first."
                            }
                        ), 409
            db.commit()
            return jsonify({"items": rows(db, issue_key)})
        finally:
            db.close()

    @app.get("/api/context/entities")
    def shared_entities():
        query = request.args.get("q", "").strip().casefold()[:200]
        db = services["get_db"]()
        try:
            entities = [
                dict(row)
                for row in db.execute(
                    "SELECT e.*,COUNT(DISTINCT c.issue_key) AS linked_tickets FROM axis_entities e LEFT JOIN ticket_context c ON c.entity_id=e.id GROUP BY e.id ORDER BY e.title"
                )
            ]
            matches = [
                item
                for item in entities
                if not query
                or query
                in (
                    item["title"] + " " + item["source_ref"] + " " + item["kind"]
                ).casefold()
            ]
            for item in matches:
                item.pop("identity_key", None)
            return jsonify({"entities": matches[:100], "total": len(matches)})
        finally:
            db.close()

    @app.get("/api/context/notes/<int:note_id>")
    def referenced_note(note_id):
        db = services["get_db"]()
        try:
            row = db.execute(
                "SELECT id,issue_key,body,version,updated_at FROM personal_notes WHERE id=?",
                (note_id,),
            ).fetchone()
            if not row:
                return jsonify({"error": "Private note no longer exists."}), 404
            return jsonify({"note": dict(row), "visibility": "private"})
        finally:
            db.close()

    @app.route("/api/context/integrations", methods=["GET", "PUT"])
    def integrations():
        invalid = guard(write=request.method == "PUT")
        if invalid:
            return invalid
        names = ["ServiceNow", "Emails", "Meetings", "Confluence"]
        db = services["get_db"]()
        try:
            if request.method == "PUT":
                data = request.get_json(silent=True)
                if (
                    not isinstance(data, dict)
                    or data.get("name") not in names
                    or type(data.get("enabled")) is not bool
                ):
                    return jsonify({"error": "Invalid integration setting."}), 400
                db.execute(
                    "INSERT INTO context_integration_settings VALUES(?,?) ON CONFLICT(name) DO UPDATE SET enabled=excluded.enabled",
                    (data["name"], int(data["enabled"])),
                )
                db.commit()
            enabled = {
                row["name"]: bool(row["enabled"])
                for row in db.execute("SELECT * FROM context_integration_settings")
            }
            from confluence_workflow import connection_info

            confluence = connection_info(db, services["DEMO_MODE"])
            states = {
                name: "Unavailable" if enabled.get(name, True) else "Disabled"
                for name in names
            }
            states["Confluence"] = {"demo": "Demo", "cloud": "Read only"}.get(
                confluence["mode"], states["Confluence"]
            )
            return jsonify(
                {
                    "integrations": [
                        {
                            "name": name,
                            "enabled": enabled.get(name, True),
                            "connected": False,
                            "state": states[name],
                            "reason": confluence["reason"]
                            if name == "Confluence"
                            else "No authorized connector is configured. Manual references remain available.",
                        }
                        for name in names
                    ]
                }
            )
        finally:
            db.close()
