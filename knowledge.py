"""Bounded Jira indexing and evidence retrieval for AXIS Discovery."""

import hashlib
import json
import os
import re
from datetime import datetime, timezone
from urllib.parse import quote

from flask import jsonify, request


PAGE_SIZE = 30
MAX_GUIDE_EXCERPTS = 600
FIELDS = (
    "summary,description,status,project,updated,fixVersions,parent,subtasks,issuelinks"
)
REFERENCE_KINDS = {
    "Decision": "Records decision",
    "Dependency": "Depends on",
    "Jira issue": "References issue",
    "Word document": "Documents",
    "Confluence page": "Documents",
    "Functional Specification": "Documents",
    "Business Requirements": "Documents",
    "Release Notes": "Documents release",
    "Deployment Documentation": "Documents deployment",
    "Test Scenarios": "Documents verification",
    "Technical Specification": "Documents",
}
LIFECYCLE = {
    name.casefold(): name
    for name in (
        "Proposed",
        "Implemented",
        "Released",
        "Verified",
        "Superseded",
        "Removed",
    )
}


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS knowledge_entries (
            id INTEGER PRIMARY KEY, scope TEXT NOT NULL, source_id TEXT NOT NULL,
            issue_key TEXT NOT NULL, project TEXT NOT NULL, kind TEXT NOT NULL,
            title TEXT NOT NULL, body TEXT NOT NULL, version TEXT NOT NULL,
            metadata TEXT NOT NULL, UNIQUE(scope,source_id)
        );
        CREATE INDEX IF NOT EXISTS knowledge_ticket ON knowledge_entries(scope,issue_key,kind);
        CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_search USING fts5(title,body,
            tokenize='unicode61 remove_diacritics 2');
        CREATE TRIGGER IF NOT EXISTS knowledge_insert AFTER INSERT ON knowledge_entries BEGIN
            INSERT INTO knowledge_search(rowid,title,body) VALUES(NEW.id,NEW.title,NEW.body);
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_update AFTER UPDATE ON knowledge_entries BEGIN
            DELETE FROM knowledge_search WHERE rowid=OLD.id;
            INSERT INTO knowledge_search(rowid,title,body) VALUES(NEW.id,NEW.title,NEW.body);
        END;
        CREATE TRIGGER IF NOT EXISTS knowledge_delete AFTER DELETE ON knowledge_entries BEGIN
            DELETE FROM knowledge_search WHERE rowid=OLD.id;
        END;
        CREATE TABLE IF NOT EXISTS knowledge_jira_history (
            scope TEXT NOT NULL, issue_key TEXT NOT NULL, version TEXT NOT NULL,
            title TEXT NOT NULL, body TEXT NOT NULL, metadata TEXT NOT NULL,
            captured_at TEXT NOT NULL, PRIMARY KEY(scope,issue_key,version)
        );
        CREATE TABLE IF NOT EXISTS knowledge_sync (
            scope TEXT NOT NULL, project TEXT NOT NULL, cursor TEXT NOT NULL,
            complete INTEGER NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(scope,project)
        );
        CREATE TABLE IF NOT EXISTS knowledge_local_versions (
            scope TEXT NOT NULL, issue_key TEXT NOT NULL, version TEXT NOT NULL,
            PRIMARY KEY(scope,issue_key)
        );
        CREATE TABLE IF NOT EXISTS knowledge_briefings (
            scope TEXT NOT NULL, issue_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
            findings TEXT NOT NULL, PRIMARY KEY(scope,issue_key)
        );
    """)
    from knowledge_sources import initialize as initialize_sources

    initialize_sources(db)


def clock():
    return datetime.now(timezone.utc).isoformat()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def index_scope(svc):
    return digest(["demo" if svc["DEMO_MODE"] else "jira", svc["SITE_URL"]])


def entry(db, scope, source_id, key, project, kind, title, body, version, metadata):
    db.execute(
        """
        INSERT INTO knowledge_entries
        (scope,source_id,issue_key,project,kind,title,body,version,metadata)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(scope,source_id) DO UPDATE SET
        project=excluded.project,title=excluded.title,body=excluded.body,
        version=excluded.version,metadata=excluded.metadata
        WHERE knowledge_entries.version!=excluded.version
    """,
        (
            scope,
            source_id,
            key,
            project,
            kind,
            title,
            body,
            version,
            canonical(metadata),
        ),
    )


def acceptance_field():
    field = os.getenv("JIRA_ACCEPTANCE_CRITERIA_FIELD", "").strip()
    return field if re.fullmatch(r"customfield_\d+", field) else ""


def jira_snapshot(issue, project, text, acceptance):
    fields = issue["fields"]
    key = issue["key"]
    title = fields.get("summary") or key
    status = fields.get("status") or {}
    description = text(fields.get("description"))
    criteria = text(fields.get(acceptance)) if acceptance else ""
    links = []
    if parent := (fields.get("parent") or {}).get("key"):
        links.append({"type": "Parent", "key": parent})
    links.extend(
        {"type": "Child", "key": child["key"]}
        for child in fields.get("subtasks") or []
        if child.get("key")
    )
    for link in fields.get("issuelinks") or []:
        for direction in ("inward", "outward"):
            if other := (link.get(f"{direction}Issue") or {}).get("key"):
                links.append(
                    {
                        "type": (link.get("type") or {}).get(direction, "Linked"),
                        "key": other,
                    }
                )
    metadata = {
        "workflowStatus": status.get("name", "Unknown"),
        "lifecycle": "Proposed"
        if (status.get("statusCategory") or {}).get("key") == "new"
        else "Unknown",
        "updated": fields.get("updated"),
        "fixVersions": [
            version["name"]
            for version in fields.get("fixVersions") or []
            if version.get("name")
        ],
        "links": links,
        "truncated": len(description) > 12000 or len(criteria) > 6000,
    }
    body = "Description: " + description[:12000] if description else ""
    if criteria:
        body += "\nAcceptance criteria: " + criteria[:6000]
    if metadata["fixVersions"]:
        body += "\nFix versions: " + ", ".join(metadata["fixVersions"])
    # Jira status and fix versions are context, not verified release evidence.
    version = digest([project, title, body, metadata, digest([description, criteria])])
    return title, body, version, metadata


def store_jira(db, scope, project, issue, text, acceptance):
    key = issue["key"]
    title, body, version, metadata = jira_snapshot(issue, project, text, acceptance)
    entry(
        db,
        scope,
        f"jira:{key}",
        key,
        project,
        "Historical Jira",
        f"{key} · {title}",
        body,
        version,
        metadata,
    )
    db.execute(
        """
        INSERT OR IGNORE INTO knowledge_jira_history VALUES (?,?,?,?,?,?,?)
    """,
        (scope, key, version, title, body, canonical(metadata), clock()),
    )


def local_sources(
    db, scope, key, project, open_guide, structure_of, replaceable, memory
):
    reports = db.execute(
        """
        SELECT id,filename,content_hash FROM guide_impact_reports
        WHERE issue_key=? ORDER BY id DESC LIMIT 4
    """,
        (key,),
    ).fetchall()
    approvals = db.execute(
        """
        SELECT a.review_id,a.version,a.final_hash,a.filename,a.approved_at,r.id AS report_id
        FROM guide_approvals a JOIN guide_word_reviews w ON w.id=a.review_id
        JOIN guide_impact_reports r ON r.id=w.report_id
        WHERE r.issue_key=? AND a.version=(
            SELECT MAX(version) FROM guide_approvals WHERE review_id=a.review_id
        )
        ORDER BY a.approved_at DESC,a.review_id LIMIT 4
    """,
        (key,),
    ).fetchall()
    references = db.execute(
        """
        SELECT id,kind,title,url,body,source_ref,source_status,source_date,source_version,evidence
        FROM axis_context_view WHERE issue_key=? AND relation_state='confirmed'
        ORDER BY updated_at DESC,id LIMIT 100
    """,
        (key,),
    ).fetchall()
    guidance = memory(db, key)
    marker = digest(
        [
            2,
            project,
            *[
                [dict(row) for row in group]
                for group in (reports, approvals, references, guidance)
            ],
        ]
    )
    existing = db.execute(
        """
        SELECT version FROM knowledge_local_versions WHERE scope=? AND issue_key=?
    """,
        (scope, key),
    ).fetchone()
    if existing and existing["version"] == marker:
        return
    stored = set()

    def save(identifier, kind, title, body, metadata):
        stored.add(identifier)
        version = digest([title, body, metadata])
        entry(db, scope, identifier, key, project, kind, title, body, version, metadata)

    def index_structure(identifier, kind, filename, structure, metadata):
        indexed = 0
        for section in structure["sections"]:
            title = f"{filename} · {section['title']}"
            if section["level"] and not any(
                block["text"].strip() for block in section["blocks"]
            ):
                save(
                    f"{identifier}:{section['id']}:heading",
                    kind,
                    title,
                    "",
                    {
                        **metadata,
                        "sectionId": section["id"],
                        "sectionTitle": section["title"],
                    },
                )
                indexed += 1
            for block in section["blocks"]:
                body = block["text"].strip()
                if not body:
                    continue
                for start in range(0, min(len(body), 7200), 1200):
                    if indexed >= MAX_GUIDE_EXCERPTS:
                        return
                    save(
                        f"{identifier}:{section['id']}:{block['index']}:{start}",
                        kind,
                        title,
                        body[start : start + 1200],
                        {
                            **metadata,
                            "sectionId": section["id"],
                            "blockIndex": block["index"],
                            "sectionTitle": section["title"],
                            "excerptOffset": start,
                            "truncated": len(body) > 7200,
                        },
                    )
                    indexed += 1
            if indexed >= MAX_GUIDE_EXCERPTS:
                return

    with db:
        seen = set()
        for report in reports:
            content_hash = report["content_hash"]
            if content_hash in seen:
                continue
            seen.add(content_hash)
            row = db.execute(
                "SELECT structure FROM guide_snapshots WHERE content_hash=?",
                (content_hash,),
            ).fetchone()
            if row:
                index_structure(
                    f"guide:{report['id']}",
                    "Analyzed Word section",
                    report["filename"],
                    json.loads(row["structure"]),
                    {
                        "reportId": report["id"],
                        "documentHash": content_hash,
                        "lifecycle": "Unknown",
                    },
                )
        for approval in approvals:
            row = db.execute(
                "SELECT content FROM guide_approvals WHERE review_id=? AND version=?",
                (approval["review_id"], approval["version"]),
            ).fetchone()
            try:
                structure = structure_of(open_guide(row["content"]), replaceable)
            except ValueError:
                continue
            index_structure(
                f"approved:{approval['review_id']}:{approval['version']}",
                "Approved Word section",
                approval["filename"],
                structure,
                {
                    "reviewId": approval["review_id"],
                    "reportId": approval["report_id"],
                    "approvalVersion": approval["version"],
                    "documentHash": approval["final_hash"],
                    "updated": approval["approved_at"],
                    "lifecycle": "Unknown",
                },
            )
        for item in references:
            relation = REFERENCE_KINDS.get(item["kind"])
            if not relation:
                continue
            evidence = item["evidence"] or item["body"]
            lifecycle = (
                LIFECYCLE.get(item["source_status"].strip().casefold(), "Unknown")
                if evidence
                else "Unknown"
            )
            save(
                f"context:{item['id']}",
                item["kind"],
                item["title"],
                evidence or "",
                {
                    "lifecycle": lifecycle,
                    "workflowStatus": item["source_status"],
                    "sourceVersion": item["source_version"],
                    "sourceReference": item["source_ref"],
                    "updated": item["source_date"],
                    "url": item["url"],
                    "relationship": relation,
                    "evidenceOrigin": "Confirmed AXIS reference; status and evidence are user-provided",
                },
            )
        for item in guidance:
            details = json.loads(item["details"]) if item["details"] else {}
            save(
                f"guidance:{item['id']}",
                "Validated Word guidance",
                item["category"],
                item["guidance"],
                {
                    "lifecycle": "Unknown",
                    "reviewId": item["review_id"],
                    "approvalVersion": item["approval_version"],
                    "learningVersion": item["version"],
                    "scoped": bool(item["scoped"]),
                    "functionalEvidence": details.get("functionalEvidence"),
                },
            )
        stale = db.execute(
            """SELECT source_id FROM knowledge_entries WHERE scope=? AND issue_key=?
               AND kind!='Historical Jira' AND source_id NOT LIKE 'source:%'
               AND source_id NOT LIKE 'learning:%'""",
            (scope, key),
        )
        db.executemany(
            "DELETE FROM knowledge_entries WHERE scope=? AND source_id=?",
            [
                (scope, row["source_id"])
                for row in stale
                if row["source_id"] not in stored
            ],
        )
        db.execute(
            """
            INSERT INTO knowledge_local_versions VALUES (?,?,?)
            ON CONFLICT(scope,issue_key) DO UPDATE SET version=excluded.version
        """,
            (scope, key, marker),
        )


def fts_expression(tokens):
    words = sorted(tokens, key=lambda word: (-len(word), word))[:18]
    return " OR ".join('"' + word.replace('"', '""') + '"' for word in words)


def search(db, scope, key, project, tokens, *, include_sources=False):
    expression = fts_expression(tokens)
    if not expression:
        return []
    return db.execute(
        """
        SELECT k.*, snippet(knowledge_search,1,'','',' … ',40) AS excerpt
        FROM knowledge_search JOIN knowledge_entries k ON k.id=knowledge_search.rowid
        WHERE knowledge_search MATCH ? AND k.scope=? AND k.project=?
        AND k.source_id NOT LIKE 'learning:%'
        AND (k.issue_key=? OR k.kind='Historical Jira' OR (? AND k.source_id LIKE 'source:%'))
        ORDER BY bm25(knowledge_search,4.0,1.0), k.id LIMIT 40
    """,
        (expression, scope, project, key, include_sources),
    ).fetchall()


def get_issue(svc, key, fields):
    issue = svc["jira_api_get"](
        f"issue/{quote(key)}", {"fields": fields, "updateHistory": "false"}
    )
    if not isinstance(issue.get("fields"), dict):
        raise RuntimeError("Jira did not provide issue data.")
    return {**issue, "key": key}


def project_of(issue):
    return ((issue.get("fields") or {}).get("project") or {}).get("key", "")


def get_scope(svc, issue_key, fields):
    issue = get_issue(svc, issue_key, fields)
    project = project_of(issue)
    if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,39}", project):
        raise RuntimeError("The Jira project is unavailable.")
    preferences = svc["workspace_preferences"]()
    if preferences and any(
        item["key"] == project and item["mode"] == "excluded"
        for item in preferences["projects"]
    ):
        raise PermissionError("This project is excluded in Workspace settings.")
    return issue, project


def verified_results(
    rows,
    issue_key,
    issue,
    project,
    validated_guidance,
    svc,
    db,
    *,
    limit=8,
    document_hash=None,
):
    from documentation_intelligence import review_access_keys

    results = []
    checked = {issue_key: issue} if issue else {}
    sections_seen = set()
    counted = {}
    stale = False

    def current(key):
        if key not in checked:
            if len(checked) >= 13:
                return None
            try:
                checked[key] = get_issue(svc, key, "project,updated")
            except RuntimeError:
                checked[key] = None
        return checked[key]

    for row in rows:
        key = row["issue_key"]
        metadata = json.loads(row["metadata"])
        scoped = row["source_id"].startswith("learning:")
        if document_hash is not None and (
            metadata.get("documentHash") == document_hash
            or (key == issue_key and row["kind"] == "Historical Jira")
            or (row["source_id"].startswith("guidance:") and metadata.get("scoped"))
        ):
            continue
        live = current(key)
        if not live or project_of(live) != (row["project"] if scoped else project):
            continue
        if row["kind"] == "Historical Jira" and metadata["updated"] != live[
            "fields"
        ].get("updated"):
            stale = True
            continue
        if (
            row["kind"] == "Validated Word guidance"
            and not scoped
            and (
                validated_guidance.get(row["source_id"]) != metadata["learningVersion"]
            )
        ):
            continue
        access_keys = {key}
        if metadata.get("reviewId"):
            access_keys |= review_access_keys(
                db, metadata["reviewId"], include_anchor=True
            )
            if not all(current(access_key) for access_key in sorted(access_keys)):
                continue
        functional = metadata.get("functionalEvidence") or {}
        if functional.get("method") == "Jira quotation":
            access_keys.add(functional["issueKey"])
            record = current(functional["issueKey"])
            if not record or record["fields"].get("updated") != functional.get(
                "updated"
            ):
                continue
        group = (
            metadata.get("catalogId")
            or metadata.get("reviewId")
            or metadata.get("documentHash")
        )
        historical = row["kind"] == "Historical Jira"
        if scoped:
            group = "scoped-learning"
        elif historical:
            group = "jira-history"
        if (
            document_hash is not None
            and group
            and counted.get(group, 0) >= (3 if historical or scoped else 2)
        ):
            continue
        if metadata.get("sectionId"):
            section = (
                metadata.get("reviewId") or metadata.get("reportId"),
                metadata["sectionId"],
            )
            if section in sections_seen:
                continue
            sections_seen.add(section)
        # Related issue keys from a cached Jira payload have not had their own
        # access verified. Keep indexed links for internal provenance only.
        metadata.pop("links", None)
        value = {
            "sourceId": row["source_id"],
            "sourceVersion": row["version"],
            "issueKey": key,
            "kind": row["kind"],
            "title": row["title"],
            "excerpt": row["excerpt"] or row["body"][:400],
            "evidence": metadata,
            "relationship": metadata.get("relationship")
            or (
                "Current Jira evidence"
                if row["kind"] == "Historical Jira" and key == issue_key
                else "Possible reuse · terminology match"
            ),
        }
        if document_hash is not None:
            value["accessKeys"] = sorted(access_keys)
        results.append(value)
        if group:
            counted[group] = counted.get(group, 0) + 1
        if len(results) == limit:
            break
    return results, stale


def refresh_ticket_index(db, svc, key, project):
    from documentation_intelligence import open_guide, structure_of
    from documentation_learning import memory_for_ticket

    scope = index_scope(svc)
    local_sources(
        db,
        scope,
        key,
        project,
        open_guide,
        structure_of,
        svc["word_paragraph_is_replaceable"],
        memory_for_ticket,
    )
    return {
        f"guidance:{row['id']}": row["version"] for row in memory_for_ticket(db, key)
    }


def retrieve_documentation(
    db,
    svc,
    key,
    objective,
    document_hash="",
    *,
    document_lineage="",
    learning_labels=None,
):
    from learning_memory import scoped_matches
    from proposal_quality import guide_source_text

    issue, project = get_scope(svc, key, "project,updated,parent,subtasks,issuelinks")
    terms = svc["documentation_text_tokens"](guide_source_text(objective))
    guidance = refresh_ticket_index(db, svc, key, project)
    scope = index_scope(svc)
    rows = search(db, scope, key, project, terms, include_sources=True)
    preferences = svc["workspace_preferences"]() or {}
    excluded = {
        entry["key"]
        for entry in preferences.get("projects", [])
        if entry["mode"] == "excluded"
    }
    learning = [
        row
        for row in scoped_matches(
            db,
            svc,
            key,
            project,
            terms,
            document_lineage or document_hash,
            learning_labels or {},
        )
        if row["project"] not in excluded
    ][:6]
    linked = {
        link["key"]: link["type"]
        for link in jira_snapshot(issue, project, svc["jira_description_text"], "")[3][
            "links"
        ][:8]
    }
    ranked = {row["source_id"] for row in rows[:4]}
    related = []
    for related_key in linked:
        row = db.execute(
            """SELECT k.*, substr(body,1,400) AS excerpt FROM knowledge_entries k
               WHERE scope=? AND project=? AND source_id=? AND kind='Historical Jira'""",
            (scope, project, f"jira:{related_key}"),
        ).fetchone()
        if row and row["source_id"] not in ranked:
            related.append(row)
            ranked.add(row["source_id"])
    ordered = [
        *learning,
        *rows[:4],
        *related,
        *(row for row in rows[4:] if row["source_id"] not in ranked),
    ]
    results, stale = verified_results(
        ordered,
        key,
        issue,
        project,
        guidance,
        svc,
        db,
        limit=6,
        document_hash=document_hash,
    )
    for item in results:
        if item["kind"] == "Historical Jira" and (
            relation := linked.get(item["issueKey"])
        ):
            item["relationship"] = relation
    sync = db.execute(
        "SELECT complete FROM knowledge_sync WHERE scope=? AND project=?",
        (scope, project),
    ).fetchone()
    return {
        "results": results,
        "historyImported": bool(sync),
        "moreHistory": bool(sync and not sync["complete"]),
        "staleHistory": stale,
    }


def checked_plan_knowledge(db, svc, plan_id, *, current=False):
    rows = db.execute(
        "SELECT * FROM guide_plan_knowledge WHERE plan_id=?", (plan_id,)
    ).fetchall()
    if not rows:
        return True
    scope = index_scope(svc)
    checked = {}
    try:
        for row in rows:
            for key in json.loads(row["access_keys"]):
                if key not in checked:
                    checked[key] = get_issue(svc, key, "project,updated")
        if not current:
            return True
        for key in {row["issue_key"] for row in rows}:
            if key not in checked:
                checked[key] = get_issue(svc, key, "project,updated")
            refresh_ticket_index(db, svc, key, project_of(checked[key]))
        for row in rows:
            entry = db.execute(
                """SELECT issue_key,project,kind,metadata FROM knowledge_entries
                   WHERE scope=? AND source_id=? AND version=?""",
                (scope, row["source_id"], row["source_version"]),
            ).fetchone()
            if not entry:
                return False
            scoped = row["source_id"].startswith("learning:")
            if project_of(checked[entry["issue_key"]]) != entry["project"] or (
                not scoped and project_of(checked[row["issue_key"]]) != entry["project"]
            ):
                return False
            metadata = json.loads(entry["metadata"])
            if entry["kind"] == "Historical Jira" and json.loads(entry["metadata"])[
                "updated"
            ] != (checked[entry["issue_key"]]["fields"].get("updated")):
                return False
            functional = metadata.get("functionalEvidence") or {}
            if functional.get("method") == "Jira quotation" and checked[
                functional["issueKey"]
            ]["fields"].get("updated") != functional.get("updated"):
                return False
    except RuntimeError:
        return False
    return True


def plan_knowledge_versions_present(db, svc, plan_id):
    return not db.execute(
        """SELECT 1 FROM guide_plan_knowledge k WHERE k.plan_id=?
           AND NOT EXISTS (
               SELECT 1 FROM knowledge_entries e
               WHERE e.scope=? AND e.source_id=k.source_id AND e.version=k.source_version
           ) LIMIT 1""",
        (plan_id, index_scope(svc)),
    ).fetchone()


def register(app, svc):
    from documentation_intelligence import open_guide, structure_of
    from documentation_learning import memory_for_ticket
    from knowledge_sources import register as register_sources

    register_sources(app, svc)

    scope = index_scope(svc)

    def verify(rows, issue_key, issue, project, guidance):
        db = svc["get_db"]()
        try:
            return verified_results(rows, issue_key, issue, project, guidance, svc, db)
        finally:
            db.close()

    def guard(issue_key):
        return svc["require_issue_key"](issue_key) or svc["require_local_csrf"]()

    @app.get("/api/issues/<issue_key>/knowledge/briefing")
    def briefing(issue_key):
        invalid = svc["require_issue_key"](issue_key)
        if invalid:
            return invalid
        acceptance = acceptance_field()
        try:
            issue, project = get_scope(
                svc, issue_key, FIELDS + (f",{acceptance}" if acceptance else "")
            )
        except PermissionError as error:
            return jsonify({"error": str(error)}), 403
        except RuntimeError:
            return jsonify({"error": "Jira evidence could not be read."}), 503
        fields = issue["fields"]
        objective = fields.get("summary") or issue_key
        tokenize = svc["documentation_text_tokens"]
        evidence = gather(issue_key, issue, project, tokenize(objective), acceptance)
        text = svc["jira_description_text"]
        description = text(fields.get("description"))
        criteria = text(fields.get(acceptance)) if acceptance else ""
        has_criteria = bool(
            criteria
            or re.search(
                r"acceptance criteria|critérios de aceitação", description, re.I
            )
        )
        _, _, _, current = jira_snapshot(issue, project, text, acceptance)
        sources = [
            item
            for item in evidence["results"]
            if item["relationship"] != "Current Jira evidence"
        ][:5]
        fingerprint = digest(
            [
                1,
                bool(description),
                has_criteria,
                current["links"],
                sources,
                evidence["historyImported"],
                evidence["staleHistory"],
                current["fixVersions"],
            ]
        )
        db = svc["get_db"]()
        try:
            row = db.execute(
                "SELECT findings FROM knowledge_briefings WHERE scope=? AND issue_key=? AND fingerprint=?",
                (scope, issue_key, fingerprint),
            ).fetchone()
            if row:
                findings = json.loads(row["findings"])
            else:
                findings = []
                if not description:
                    findings.append(
                        {
                            "title": "Scope needs clarification",
                            "text": "Jira has no description.",
                        }
                    )
                if not has_criteria:
                    findings.append(
                        {
                            "title": "Review acceptance criteria",
                            "text": "No separate criteria or labelled criteria section was detected.",
                        }
                    )
                if current["links"]:
                    kinds = sorted({link["type"] for link in current["links"]})
                    findings.append(
                        {
                            "title": "Check linked issues",
                            "text": f"Jira returned {len(current['links'])} relationship(s): {', '.join(kinds)}.",
                        }
                    )
                if any(item["kind"] == "Historical Jira" for item in sources):
                    findings.append(
                        {
                            "title": "Check for reuse",
                            "text": "Matching Jira history is available below. Compare scope before extending an existing solution.",
                        }
                    )
                if any("Word section" in item["kind"] for item in sources):
                    findings.append(
                        {
                            "title": "Review related documentation",
                            "text": "Matching Word sections are available below. Use Docs to prepare any change.",
                        }
                    )
                if current["fixVersions"]:
                    findings.append(
                        {
                            "title": "Check release evidence",
                            "text": "Jira lists target versions. Confirm deployment separately if it matters to this decision.",
                        }
                    )
                if not evidence["historyImported"]:
                    findings.append(
                        {
                            "title": "Broaden the search",
                            "text": "Project history can be imported from Related to find more prior work.",
                        }
                    )
                with db:
                    db.execute(
                        """
                        INSERT INTO knowledge_briefings VALUES (?,?,?,?)
                        ON CONFLICT(scope,issue_key) DO UPDATE SET
                            fingerprint=excluded.fingerprint,findings=excluded.findings
                    """,
                        (scope, issue_key, fingerprint, canonical(findings)),
                    )
        finally:
            db.close()
        return jsonify(
            {
                "objective": objective,
                "findings": findings,
                "sources": sources,
                "coverage": evidence["coverage"],
                "cached": bool(row),
            }
        )

    @app.post("/api/knowledge/discover")
    def workspace_discovery():
        invalid = svc["require_local_csrf"]()
        if invalid:
            return invalid
        data = request.get_json(silent=True)
        project = data.get("project") if isinstance(data, dict) else None
        objective = data.get("objective") if isinstance(data, dict) else None
        if (
            not isinstance(project, str)
            or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,39}", project)
            or not isinstance(objective, str)
            or not 3 <= len(objective.strip()) <= 500
            or not (tokens := svc["documentation_text_tokens"](objective))
        ):
            return jsonify(
                {
                    "error": "Enter a project key and a specific idea of 3 to 500 characters."
                }
            ), 400
        preferences = svc["workspace_preferences"]()
        if preferences and any(
            item["key"] == project and item["mode"] == "excluded"
            for item in preferences["projects"]
        ):
            return jsonify(
                {"error": "This project is excluded in Workspace settings."}
            ), 403
        db = svc["get_db"]()
        try:
            search_fields = FIELDS
            if acceptance := acceptance_field():
                search_fields += f",{acceptance}"
            # One bounded, permission-filtered search supplies recent evidence.
            page = svc["jira_api_get"](
                "search/jql",
                {
                    "jql": f'project = "{project}" ORDER BY updated DESC',
                    "maxResults": PAGE_SIZE,
                    "fields": search_fields,
                },
            )
            with db:
                for item in page.get("issues", [])[:PAGE_SIZE]:
                    if project_of(item) == project and re.fullmatch(
                        r"[A-Z][A-Z0-9_]*-\d+", item.get("key", "")
                    ):
                        store_jira(
                            db,
                            scope,
                            project,
                            item,
                            svc["jira_description_text"],
                            acceptance,
                        )
            rows = search(db, scope, "", project, tokens, include_sources=True)
        except RuntimeError:
            return jsonify({"error": "Jira project access could not be verified."}), 503
        finally:
            db.close()
        results, stale = verify(rows, "", None, project, {})
        return jsonify(
            {
                "results": results,
                "staleHistory": stale,
                "moreHistory": False,
                "coverage": "Recent Jira issues, imported history and authorized documentation sources in this project. Ticket-specific Word documents and private context stay in their tickets.",
                "assessment": "Review these sources for reuse."
                if results
                else "No match in the Jira evidence checked. This does not establish that the functionality is absent.",
            }
        )

    @app.post("/api/issues/<issue_key>/knowledge/sync")
    def sync_knowledge(issue_key):
        invalid = guard(issue_key)
        if invalid:
            return invalid
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            return jsonify({"error": "Invalid knowledge sync request."}), 400
        acceptance = acceptance_field()
        try:
            _, project = get_scope(svc, issue_key, "project")
            db = svc["get_db"]()
            try:
                row = db.execute(
                    "SELECT * FROM knowledge_sync WHERE scope=? AND project=?",
                    (scope, project),
                ).fetchone()
                reset = data.get("restart") is True
                if row and row["complete"] and not reset:
                    return jsonify({"project": project, "processed": 0, "more": False})
                previous = row["cursor"] if row and not reset else ""
                params = {
                    "jql": f'project = "{project}" ORDER BY updated DESC',
                    "maxResults": PAGE_SIZE,
                    "fields": FIELDS + (f",{acceptance}" if acceptance else ""),
                }
                if previous:
                    params["nextPageToken"] = previous
                page = svc["jira_api_get"]("search/jql", params)
                cursor = page.get("nextPageToken") or ""
                if not isinstance(cursor, str) or (cursor and cursor == previous):
                    raise RuntimeError("The Jira history cursor is invalid.")
                more = bool(cursor and not page.get("isLast"))
                issues = [
                    item
                    for item in page.get("issues", [])[:PAGE_SIZE]
                    if project_of(item) == project
                    and re.fullmatch(r"[A-Z][A-Z0-9_]*-\d+", item.get("key", ""))
                ]
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    current = db.execute(
                        "SELECT version FROM knowledge_sync WHERE scope=? AND project=?",
                        (scope, project),
                    ).fetchone()
                    if (current["version"] if current else 0) != (
                        row["version"] if row else 0
                    ):
                        return jsonify(
                            {"error": "The history import changed. Retry this request."}
                        ), 409
                    for item in issues:
                        store_jira(
                            db,
                            scope,
                            project,
                            item,
                            svc["jira_description_text"],
                            acceptance,
                        )
                    db.execute(
                        """
                        INSERT INTO knowledge_sync VALUES (?,?,?,?,?,?)
                        ON CONFLICT(scope,project) DO UPDATE SET cursor=excluded.cursor,
                        complete=excluded.complete,version=excluded.version,updated_at=excluded.updated_at
                    """,
                        (
                            scope,
                            project,
                            cursor if more else "",
                            not more,
                            (row["version"] if row else 0) + 1,
                            clock(),
                        ),
                    )
                return jsonify(
                    {"project": project, "processed": len(issues), "more": more}
                )
            finally:
                db.close()
        except PermissionError as error:
            return jsonify({"error": str(error)}), 403
        except RuntimeError:
            return jsonify(
                {
                    "error": "Jira history could not be imported. Refresh recent history to restart an expired cursor."
                }
            ), 503

    @app.post("/api/issues/<issue_key>/knowledge/discover")
    def discover(issue_key):
        invalid = guard(issue_key)
        if invalid:
            return invalid
        data = request.get_json(silent=True)
        objective = data.get("objective", "") if isinstance(data, dict) else ""
        if not isinstance(objective, str) or not 3 <= len(objective.strip()) <= 500:
            return jsonify(
                {"error": "Enter an idea or question of 3 to 500 characters."}
            ), 400
        tokens = svc["documentation_text_tokens"](objective)
        if not tokens:
            return jsonify({"error": "Enter specific functional terms to search."}), 400
        acceptance = acceptance_field()
        try:
            issue, project = get_scope(
                svc, issue_key, FIELDS + (f",{acceptance}" if acceptance else "")
            )
        except PermissionError as error:
            return jsonify({"error": str(error)}), 403
        except RuntimeError:
            return jsonify({"error": "Jira access could not be verified."}), 503
        return jsonify(gather(issue_key, issue, project, tokens, acceptance))

    def gather(issue_key, issue, project, tokens, acceptance):
        db = svc["get_db"]()
        try:
            with db:
                store_jira(
                    db, scope, project, issue, svc["jira_description_text"], acceptance
                )
            local_sources(
                db,
                scope,
                issue_key,
                project,
                open_guide,
                structure_of,
                svc["word_paragraph_is_replaceable"],
                memory_for_ticket,
            )
            rows = search(db, scope, issue_key, project, tokens, include_sources=True)
            validated_guidance = {
                f"guidance:{row['id']}": row["version"]
                for row in memory_for_ticket(db, issue_key)
            }
            sync = db.execute(
                "SELECT complete FROM knowledge_sync WHERE scope=? AND project=?",
                (scope, project),
            ).fetchone()
        finally:
            db.close()
        results, stale = verify(rows, issue_key, issue, project, validated_guidance)
        return {
            "project": project,
            "results": results,
            "historyImported": bool(sync),
            "moreHistory": bool(sync and not sync["complete"]),
            "staleHistory": stale,
            "coverage": "Searches indexed Jira history and authorized documentation sources for this project, plus recent Word sections, validated guidance and confirmed references for this ticket. Results are terminology matches.",
            "assessment": (
                "Review these sources for reuse or extension before proposing a new solution."
                if results
                else "No match in the available sources. This does not establish that the functionality is absent."
            ),
        }
