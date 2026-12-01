"""Versioned review guidance and scoped retrieval through the shared Knowledge index."""

import json
import re
import unicodedata
from contextlib import closing
from urllib.parse import quote

from flask import jsonify, request

from knowledge import digest, entry, get_issue, get_scope, index_scope


SCOPES = {
    "jira": "Specific Jira",
    "document": "Specific document",
    "document_type": "Document type",
    "area": "Business area",
    "product": "Product",
    "global": "Global",
}
PROFILE_FIELDS = {"document_type", "area", "product"}
PROCEDURE = re.compile(
    r"\b(?:choose|select|enter|open|use|review|check|submit|"
    r"selecion[ae]|escolh[ae]|introduz[ai]|abr[ae]|us[ae]|verifiqu[ei]|submet[ae])\b",
    re.I,
)
RETRIEVABLE = {
    "functional",
    "placement",
    "structure",
    "terminology",
    "writing",
    "analytical",
    "example",
    "exception",
    "preference",
}


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS guide_learning_details (
            learning_id TEXT PRIMARY KEY, details TEXT NOT NULL,
            FOREIGN KEY(learning_id) REFERENCES guide_learning(id)
        );
        CREATE TABLE IF NOT EXISTS guide_learning_audit (
            learning_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL,
            PRIMARY KEY(learning_id,version),
            FOREIGN KEY(learning_id,version) REFERENCES guide_learning_events(learning_id,version)
        );
    """)


def tidy(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def profile(data):
    if not isinstance(data, dict):
        raise ValueError("Choose valid learning scope labels.")
    values = {}
    for key in sorted(PROFILE_FIELDS):
        value = data.get(key, "")
        if (
            not isinstance(value, str)
            or len(value) > 100
            or re.search(r"[\x00-\x1f\x7f]", value)
        ):
            raise ValueError("Limit scope labels to 100 characters on one line.")
        if value.strip():
            values[key] = tidy(value)
    return values


def document_root(db, review_id):
    row = db.execute(
        """
        WITH RECURSIVE lineage(id, depth) AS (
            VALUES (?,0) UNION ALL
            SELECT p.base_review_id, depth+1 FROM guide_update_plans p JOIN lineage l ON l.id=p.review_id
            WHERE p.base_review_id IS NOT NULL AND depth<80
        )
        SELECT r.content_hash FROM lineage l JOIN guide_word_reviews w ON w.id=l.id
        JOIN guide_impact_reports r ON r.id=w.report_id ORDER BY l.depth DESC LIMIT 1
    """,
        (review_id,),
    ).fetchone()
    return row["content_hash"] if row else ""


def document_context(db, content_hash, base_review_id=None):
    if base_review_id:
        return document_root(db, base_review_id)
    rows = db.execute(
        "SELECT DISTINCT review_id FROM guide_approvals WHERE final_hash=? LIMIT 20",
        (content_hash,),
    ).fetchall()
    roots = {document_root(db, row["review_id"]) for row in rows}
    return next(iter(roots)) if len(roots) == 1 and len(rows) < 20 else content_hash


def make_scope(db, review_id, issue_key, data):
    mode = data.get("scope", "jira")
    value = data.get("scopeValue", "")
    if not isinstance(mode, str) or mode not in SCOPES or not isinstance(value, str):
        raise ValueError("Choose a valid learning scope.")
    if mode in PROFILE_FIELDS:
        value = profile({mode: value}).get(mode, "")
        if not value:
            raise ValueError(
                "Enter the product, business area or document type for this scope."
            )
    elif mode == "document":
        value = document_root(db, review_id)
    else:
        value = issue_key if mode == "jira" else ""
    return {"scope": mode, "scopeValue": value}


def details_for(row):
    raw = row["details"]
    return (
        json.loads(raw)
        if raw
        else {"scope": "jira", "scopeValue": row["issue_key"], "provenance": {}}
    )


def current_records(db, clause, params, limit=60):
    return db.execute(
        f"""
        SELECT g.*,e.version,e.state,e.occurred_at,r.issue_key,r.id AS report_id,d.details,
            a.final_hash, g.approval_version=(SELECT MAX(version) FROM guide_approvals x
                WHERE x.review_id=g.review_id) AS current_approval
        FROM guide_learning g
        JOIN guide_learning_events e ON e.learning_id=g.id
        JOIN guide_approvals a ON a.review_id=g.review_id AND a.version=g.approval_version
        JOIN guide_word_reviews w ON w.id=g.review_id
        JOIN guide_impact_reports r ON r.id=w.report_id
        LEFT JOIN guide_learning_details d ON d.learning_id=g.id
        WHERE e.version=(SELECT MAX(version) FROM guide_learning_events WHERE learning_id=g.id)
        AND ({clause}) ORDER BY e.occurred_at DESC,e.rowid DESC LIMIT ?
    """,
        (*params, limit),
    ).fetchall()


def write_details(db, identifier, payload):
    db.execute(
        """INSERT INTO guide_learning_details VALUES (?,?)
                  ON CONFLICT(learning_id) DO UPDATE SET details=excluded.details""",
        (identifier, json.dumps(payload, ensure_ascii=False)),
    )


def record_snapshot(db, identifier, version):
    row = current_records(db, "g.id=?", (identifier,), 1)[0]
    snapshot = {
        "category": row["category"],
        "guidance": row["guidance"],
        **details_for(row),
    }
    db.execute(
        "INSERT INTO guide_learning_audit VALUES (?,?,?)",
        (identifier, version, json.dumps(snapshot, ensure_ascii=False)),
    )


def active_version(db, svc, row, project):
    scope = index_scope(svc)
    source_id = f"learning:{row['id']}"
    db.execute(
        "DELETE FROM knowledge_entries WHERE scope=? AND source_id=?",
        (scope, source_id),
    )
    if (
        row["state"] != "validated"
        or not row["current_approval"]
        or row["category"] not in RETRIEVABLE
    ):
        return
    values = details_for(row)
    metadata = {
        **values,
        "category": row["category"],
        "reviewId": row["review_id"],
        "reportId": row["report_id"],
        "approvalVersion": row["approval_version"],
        "learningVersion": row["version"],
        "lifecycle": "Unknown",
        "relationship": "Validated learning",
        "productionEvidence": "Unverified",
    }
    body = row["guidance"]
    entry(
        db,
        scope,
        source_id,
        row["issue_key"],
        project,
        "Validated Word guidance",
        row["category"].replace("_", " ").capitalize(),
        body,
        digest([body, metadata]),
        metadata,
    )


def conflict_with(db, row, details):
    ours = tidy(row["guidance"])
    words = set(re.findall(r"\w+", ours))
    polarity = re.compile(r"\b(?:not|cannot|never|não|nunca|proibid[oa])\b")
    for other in current_records(
        db,
        "e.state='validated' AND g.category=? AND g.id!=?",
        (row["category"], row["id"]),
        500,
    ):
        definition = details_for(other)
        if not other["current_approval"] or (
            definition["scope"],
            definition["scopeValue"],
        ) != (details["scope"], details["scopeValue"]):
            continue
        text = tidy(other["guidance"])
        if ours == text:
            return "Equivalent guidance is already validated for this scope."
        existing = set(re.findall(r"\w+", text))
        overlap = len(words & existing) / max(1, len(words | existing))
        numbers = set(re.findall(r"\b\d+\b", ours)), set(re.findall(r"\b\d+\b", text))
        if overlap >= 0.65 and (
            bool(polarity.search(ours)) != bool(polarity.search(text))
            or (all(numbers) and numbers[0] != numbers[1])
        ):
            return "This guidance may conflict with an active rule in the same scope. Review and supersede the outdated rule first."
    return ""


def matching_index(db, svc, terms):
    from knowledge import fts_expression

    expression = fts_expression(terms)
    if not expression:
        return []
    return db.execute(
        """
        SELECT k.*,snippet(knowledge_search,1,'','',' … ',50) AS excerpt
        FROM knowledge_search JOIN knowledge_entries k ON k.id=knowledge_search.rowid
        WHERE knowledge_search MATCH ? AND k.scope=? AND k.source_id LIKE 'learning:%'
        ORDER BY bm25(knowledge_search,4.0,1.0), k.id LIMIT 40
    """,
        (expression, index_scope(svc)),
    ).fetchall()


def scoped_matches(db, svc, issue_key, project, terms, root, labels):
    allowed = []
    for row in matching_index(db, svc, terms):
        values = json.loads(row["metadata"])
        mode, key = values["scope"], values["scopeValue"]
        if (
            mode == "global"
            or (mode == "jira" and key == issue_key)
            or (mode == "document" and key and key == root)
            or (
                mode in PROFILE_FIELDS
                and key
                and key == labels.get(mode, tidy(project) if mode == "area" else "")
            )
        ):
            allowed.append(row)
    return allowed


def candidate_diffs(comparison):
    for event in comparison["changes"]:
        category = event["category"]
        if category in {"aesthetic", "uncertain"}:
            continue
        before, after = event["before"] or {}, event["after"] or {}
        proposed, approved = before.get("text", ""), after.get("text", "")
        if category == "example" and not PROCEDURE.search(approved):
            continue
        if category == "writing" and re.findall(r"\w+", tidy(proposed)) == re.findall(
            r"\w+", tidy(approved)
        ):
            continue
        if category == "placement":
            guidance = f"Place “{approved[:420]}” under {after['section'][:250]}."
        elif category == "structure":
            value = after.get("level", 0)
            if not value:
                continue
            guidance = f"Use heading level {value} for “{approved[:420]}”."
        else:
            guidance = f"Proposed: {proposed or '(empty)'}\nApproved: {approved or '(removed)'}"
        yield category, guidance[:1200], event


def register(app, svc):
    path = "/api/issues/<issue_key>/knowledge/learning"

    @app.get(path)
    def learning_library(issue_key):
        from documentation_intelligence import review_accessible, review_metadata
        from documentation_learning import CATEGORIES

        invalid = svc["require_issue_key"](issue_key)
        if invalid:
            return invalid
        try:
            get_scope(svc, issue_key, "project")
        except PermissionError as error:
            return jsonify({"error": str(error)}), 403
        except RuntimeError:
            return jsonify({"error": "Jira access could not be verified."}), 503
        objective = request.args.get("q", "")[:500].strip()
        with closing(svc["get_db"]()) as db:
            rows = list(current_records(db, "r.issue_key=?", (issue_key,), 25))
            if objective:
                terms = svc["documentation_text_tokens"](objective)
                preferences = svc["workspace_preferences"]() or {}
                excluded = {
                    item["key"]
                    for item in preferences.get("projects", [])
                    if item["mode"] == "excluded"
                }
                for matching in matching_index(db, svc, terms):
                    if matching["project"] in excluded:
                        continue
                    rows.extend(
                        current_records(
                            db, "g.id=?", (matching["source_id"].split(":", 1)[1],), 1
                        )
                    )
            seen = set()
            checked_evidence = {}
            result = []
            for row in rows:
                if row["id"] in seen or not review_accessible(
                    db, svc, row["review_id"], include_anchor=True
                ):
                    continue
                seen.add(row["id"])
                values = details_for(row)
                functional = values.get("functionalEvidence") or {}
                outdated = not row["current_approval"]
                if (
                    row["state"] == "validated"
                    and functional.get("method") == "Jira quotation"
                ):
                    key = functional["issueKey"]
                    if key not in checked_evidence:
                        try:
                            checked_evidence[key] = get_issue(svc, key, "updated")[
                                "fields"
                            ].get("updated")
                        except RuntimeError:
                            checked_evidence[key] = None
                    outdated |= (
                        checked_evidence[key] is None
                        or checked_evidence[key] != functional["updated"]
                    )
                review = db.execute(
                    "SELECT id,filename,created_at FROM guide_word_reviews WHERE id=?",
                    (row["review_id"],),
                ).fetchone()
                result.append(
                    {
                        "id": row["id"],
                        "category": CATEGORIES.get(row["category"], row["category"]),
                        "state": row["state"]
                        if row["current_approval"]
                        else "superseded",
                        "outdated": outdated,
                        "guidance": row["guidance"],
                        "scope": SCOPES[values["scope"]],
                        "scopeValue": ""
                        if values["scope"] == "document"
                        else values["scopeValue"],
                        "issueKey": row["issue_key"],
                        "version": row["version"],
                        "review": review_metadata(
                            row["issue_key"], row["report_id"], review
                        ),
                    }
                )
                if len(result) >= 30:
                    break
            return jsonify({"items": result})
