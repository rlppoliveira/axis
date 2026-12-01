"""Explicit Word approvals, three-way comparison and scoped review memory."""

import hashlib
import json
import re
import secrets
from datetime import datetime, timezone
from difflib import SequenceMatcher
from io import BytesIO
from zipfile import ZipFile

from docx.oxml.ns import qn
from flask import jsonify, request, send_file, url_for
from lxml import etree
from werkzeug.utils import secure_filename
from learning_memory import (
    SCOPES,
    active_version,
    candidate_diffs,
    conflict_with,
    current_records,
    details_for,
    initialize as initialize_memory,
    make_scope,
    record_snapshot,
    write_details,
)
from word_comparison import compare_structure


CATEGORIES = {
    "functional": "Functional knowledge",
    "preference": "Documentation preference",
    "placement": "Documentation placement",
    "structure": "Document structure",
    "terminology": "Terminology",
    "writing": "Writing preferences",
    "analytical": "Analytical guidance",
    "example": "Approved examples",
    "exception": "Document exceptions",
    "aesthetic": "Aesthetic changes",
    "uncertain": "Uncertain changes",
}
MAX_BLOCKS = 5000
MAX_TEXT = 750_000
REVISION_TAGS = {
    qn(f"w:{name}")
    for name in (
        "ins",
        "del",
        "moveFrom",
        "moveTo",
        "moveFromRangeStart",
        "moveToRangeStart",
        "pPrChange",
        "rPrChange",
        "tblPrChange",
        "tblGridChange",
        "trPrChange",
        "tcPrChange",
        "sectPrChange",
        "numberingChange",
        "cellIns",
        "cellDel",
        "cellMerge",
    )
}


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS guide_originals (
            content_hash TEXT PRIMARY KEY, content BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS guide_approvals (
            review_id TEXT NOT NULL, version INTEGER NOT NULL, final_hash TEXT NOT NULL,
            filename TEXT NOT NULL, content BLOB NOT NULL, comparison TEXT NOT NULL,
            approved_at TEXT NOT NULL, PRIMARY KEY(review_id,version),
            FOREIGN KEY(review_id) REFERENCES guide_word_reviews(id)
        );
        CREATE TABLE IF NOT EXISTS guide_learning (
            id TEXT PRIMARY KEY, review_id TEXT NOT NULL, approval_version INTEGER NOT NULL,
            category TEXT NOT NULL, guidance TEXT NOT NULL,
            FOREIGN KEY(review_id,approval_version) REFERENCES guide_approvals(review_id,version)
        );
        CREATE TABLE IF NOT EXISTS guide_learning_events (
            learning_id TEXT NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL,
            occurred_at TEXT NOT NULL, PRIMARY KEY(learning_id,version),
            FOREIGN KEY(learning_id) REFERENCES guide_learning(id)
        );
        CREATE INDEX IF NOT EXISTS guide_learning_by_review ON guide_learning(review_id,approval_version);
    """)
    initialize_memory(db)


def remember_original(db, content_hash, content):
    db.execute(
        "INSERT OR IGNORE INTO guide_originals VALUES (?,?)", (content_hash, content)
    )


def now():
    return datetime.now(timezone.utc).isoformat()


def digest(content):
    return hashlib.sha256(content).hexdigest()


def check_resolved(raw, document):
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    main = str(document.part.partname).lstrip("/")
    with ZipFile(BytesIO(raw)) as archive:
        if any(name.lower().endswith("vbaproject.bin") for name in archive.namelist()):
            raise ValueError("Choose a macro-free Word document.")
        for name in archive.namelist():
            if name != main and not re.fullmatch(
                r"word/(?:header\d*|footer\d*|footnotes|endnotes)\.xml", name
            ):
                continue
            root = etree.fromstring(archive.read(name), parser)
            if any(node.tag in REVISION_TAGS for node in root.iter()):
                raise ValueError(
                    "Resolve all tracked revisions in Word before approving the document."
                )


def visible_blocks(document):
    """Read the main story with inserted text visible and deleted text hidden."""
    paragraphs = []
    for paragraph in document.element.body.iter(qn("w:p")):
        if any(
            node.tag in {qn("w:del"), qn("w:moveFrom")}
            for node in paragraph.iterancestors()
        ):
            continue
        text = "".join(
            node.text or "" if node.tag == qn("w:t") else " "
            for node in paragraph.iter(qn("w:t"), qn("w:tab"), qn("w:br"))
            if not any(
                node.tag in {qn("w:del"), qn("w:moveFrom")}
                for node in node.iterancestors()
            )
        )
        normalized = " ".join(text.split())
        if normalized:
            paragraphs.append(normalized)
    if len(paragraphs) > MAX_BLOCKS or sum(map(len, paragraphs)) > MAX_TEXT:
        raise ValueError("The document exceeds the comparison budget.")
    return paragraphs


def compare(original, proposal, approved):
    def pair(before, after):
        matcher = SequenceMatcher(None, before, after)
        return [
            (action, i, j, k, l)
            for action, i, j, k, l in matcher.get_opcodes()
            if action != "equal"
        ]

    def summarize(before, after, changes):
        return {
            "count": len(changes),
            "changes": [
                {
                    "kind": action,
                    "before": [line[:500] for line in before[i:j][:6]],
                    "after": [line[:500] for line in after[k:l][:6]],
                    "truncated": j - i > 6
                    or l - k > 6
                    or any(
                        len(line) > 500 for line in before[i:j][:6] + after[k:l][:6]
                    ),
                }
                for action, i, j, k, l in changes[:25]
            ],
        }

    planned = pair(original, proposal)
    correction = pair(proposal, approved)
    final = pair(original, approved)
    outcome = "uncertain"
    if planned and not correction:
        outcome = "accepted"
    elif planned and not final:
        outcome = "rejected"
    elif len(planned) == 1 and planned[0][0] == "replace":
        action, i, j, k, l = planned[0]
        exact_anchor = [
            (m, n) for kind, a, b, m, n in final if (a, b) == (i, j) and kind == action
        ]
        if len(exact_anchor) == 1 and j == i + 1 and original.count(original[i]) == 1:
            m, n = exact_anchor[0]
            if proposal[k:l] == approved[m:n]:
                outcome = "accepted"
            elif n == m + 1:
                outcome = "modified"
    return {
        "outcome": outcome,
        "originalToProposal": summarize(original, proposal, planned),
        "proposalToApproved": summarize(proposal, approved, correction),
        "originalToApproved": summarize(original, approved, final),
        "scope": "Main document text, including table paragraphs. Formatting and layout changes are outside this comparison.",
    }


def memory_for_ticket(db, issue_key):
    return db.execute(
        """
        SELECT g.id,g.category,g.guidance,e.version,g.review_id,g.approval_version,
            d.details IS NOT NULL AS scoped,d.details
        FROM guide_learning g
        JOIN guide_learning_events e ON e.learning_id=g.id
        JOIN guide_word_reviews w ON w.id=g.review_id
        JOIN guide_impact_reports r ON r.id=w.report_id
        LEFT JOIN guide_learning_details d ON d.learning_id=g.id
        WHERE r.issue_key=? AND e.state='validated'
        AND g.category NOT IN ('aesthetic','uncertain')
        AND NOT EXISTS (
            SELECT 1 FROM guide_learning_details d WHERE d.learning_id=g.id
            AND json_extract(d.details, '$.scope')!='jira'
        )
        AND e.version=(SELECT MAX(version) FROM guide_learning_events WHERE learning_id=g.id)
        AND g.approval_version=(SELECT MAX(version) FROM guide_approvals WHERE review_id=w.id)
        ORDER BY e.occurred_at DESC, g.id LIMIT 5
    """,
        (issue_key,),
    ).fetchall()


def register(app, svc):
    from documentation_intelligence import (
        jira_source,
        open_guide,
        review_accessible,
        review_access_keys,
    )
    from knowledge import get_scope, index_scope
    from learning_memory import register as register_memory

    register_memory(app, svc)

    root = "/api/issues/<issue_key>/documents/impact/<int:report_id>/word-review/<review_id>/learning"

    def review_for(db, issue_key, report_id, review_id):
        row = db.execute(
            """
            SELECT w.id,r.content_hash,r.filename AS original_filename
            FROM guide_word_reviews w JOIN guide_impact_reports r ON r.id=w.report_id
            WHERE r.issue_key=? AND r.id=? AND w.id=?
        """,
            (issue_key, report_id, review_id),
        ).fetchone()
        return row if row and review_accessible(db, svc, review_id) else None

    def versions_for(db, review_id):
        return db.execute(
            """
            SELECT version,final_hash,filename,approved_at FROM guide_approvals
            WHERE review_id=? ORDER BY version DESC
        """,
            (review_id,),
        ).fetchall()

    def learning_state(db, review_id, version):
        rows = current_records(
            db, "g.review_id=? AND g.approval_version=?", (review_id, version), 5000
        )
        result = []
        for row in rows:
            history = db.execute(
                """SELECT e.version,e.state,e.occurred_at,a.snapshot
                   FROM guide_learning_events e LEFT JOIN guide_learning_audit a
                   USING(learning_id,version) WHERE e.learning_id=? ORDER BY e.version DESC""",
                (row["id"],),
            ).fetchall()
            result.append(
                {
                    **{
                        key: row[key]
                        for key in (
                            "id",
                            "category",
                            "guidance",
                            "state",
                            "version",
                            "occurred_at",
                        )
                    },
                    **details_for(row),
                    "history": [
                        dict(event)
                        | {
                            "snapshot": json.loads(event["snapshot"])
                            if event["snapshot"]
                            else None
                        }
                        for event in history
                    ],
                }
            )
        return result

    def decision_event(db, identifier, version, state):
        db.execute(
            "INSERT INTO guide_learning_events VALUES (?,?,?,?)",
            (identifier, version, state, now()),
        )
        record_snapshot(db, identifier, version)

    def add_candidate(db, review_id, version, category, guidance, details):
        identifier = secrets.token_hex(16)
        db.execute(
            "INSERT INTO guide_learning VALUES (?,?,?,?,?)",
            (identifier, review_id, version, category, guidance),
        )
        write_details(db, identifier, details)
        decision_event(db, identifier, 1, "pending")
        return identifier

    def approved_record(db, args, version):
        row = db.execute(
            """
            SELECT comparison FROM guide_approvals WHERE review_id=? AND version=?
        """,
            (args["review_id"], version),
        ).fetchone()
        if not row:
            return None
        return {
            "version": version,
            "comparison": json.loads(row["comparison"]),
            "downloadUrl": url_for("download_approved_guide", **args, version=version),
            "candidates": learning_state(db, args["review_id"], version),
        }

    @app.route(root, methods=["GET", "POST"])
    def guide_learning(issue_key, report_id, review_id):
        invalid = svc["require_issue_key"](issue_key)
        if request.method == "POST":
            invalid = invalid or svc["require_local_csrf"]()
        if invalid:
            return invalid
        args = dict(issue_key=issue_key, report_id=report_id, review_id=review_id)
        db = svc["get_db"]()
        try:
            review = review_for(db, **args)
            if not review:
                return jsonify({"error": "Word review not found."}), 404
            versions = versions_for(db, review_id)
            latest = versions[0]["version"] if versions else 0
            original = db.execute(
                "SELECT content FROM guide_originals WHERE content_hash=?",
                (review["content_hash"],),
            ).fetchone()
            if request.method == "GET":
                selected = request.args.get("version", latest, type=int)
                approval = approved_record(db, args, selected) if selected else None
                if selected and not approval:
                    return jsonify({"error": "Approved version not found."}), 404
                return jsonify(
                    {
                        "latestVersion": latest,
                        "approval": approval,
                        "categories": CATEGORIES,
                        "scopes": SCOPES,
                        "originalAvailable": bool(original),
                        "originalUrl": url_for("download_original_guide", **args)
                        if original
                        else None,
                        "versions": [dict(row) for row in versions],
                    }
                )
            return record_approval(db, args, review, original, latest)
        finally:
            db.close()

    def record_approval(db, args, review, original, latest):
        if request.form.get("approve") != "yes":
            return jsonify(
                {"error": "Confirm that you approve the final Word document."}
            ), 400
        expected = request.form.get("expectedVersion", type=int)
        if expected != latest:
            return jsonify(
                {"error": "An approved version already changed. Reload the review."}
            ), 409
        final = request.files.get("document")
        if not final or not final.filename.lower().endswith(".docx"):
            return jsonify({"error": "Choose the approved Word .docx file."}), 400
        original_file = request.files.get("original")
        baseline = (
            original["content"]
            if original
            else (original_file.read() if original_file else b"")
        )
        if digest(baseline) != review["content_hash"]:
            return jsonify(
                {"error": "Provide the exact original document used for this review."}
            ), 409
        raw = final.read()
        checksum = digest(raw)
        try:
            final_document = open_guide(raw)
            check_resolved(raw, final_document)
            proposal = db.execute(
                "SELECT content FROM guide_word_reviews WHERE id=?",
                (args["review_id"],),
            ).fetchone()["content"]
            documents = open_guide(baseline), open_guide(proposal), final_document
            comparison = compare(*(visible_blocks(doc) for doc in documents))
            comparison["structure"] = compare_structure(*documents)
            comparison["hashes"] = {
                "original": review["content_hash"],
                "proposal": digest(proposal),
                "approved": checksum,
            }
        except (ValueError, etree.XMLSyntaxError) as error:
            return jsonify({"error": str(error)}), 400
        filename = secure_filename(final.filename)[-200:] or "approved.docx"
        review_id = args["review_id"]
        with db:
            # Serialize approval writes before checking the explicit version.
            db.execute("BEGIN IMMEDIATE")
            current = db.execute(
                """
                SELECT version,final_hash FROM guide_approvals WHERE review_id=? ORDER BY version DESC LIMIT 1
            """,
                (review_id,),
            ).fetchone()
            if (current["version"] if current else 0) != expected:
                return jsonify(
                    {"error": "The approved version changed. Reload the review."}
                ), 409
            if current and current["final_hash"] == checksum:
                return jsonify({"approval": approved_record(db, args, expected)})
            version = expected + 1
            remember_original(db, review["content_hash"], baseline)
            db.execute(
                "INSERT INTO guide_approvals VALUES (?,?,?,?,?,?,?)",
                (
                    review_id,
                    version,
                    checksum,
                    filename,
                    raw,
                    json.dumps(comparison),
                    now(),
                ),
            )
            previous = current_records(
                db,
                "g.review_id=? AND g.approval_version<? AND e.state IN ('pending','validated')",
                (review_id, version),
                5000,
            )
            for item in previous:
                decision_event(db, item["id"], item["version"] + 1, "superseded")
                db.execute(
                    "DELETE FROM knowledge_entries WHERE scope=? AND source_id=?",
                    (index_scope(svc), f"learning:{item['id']}"),
                )
            seen = set()
            for category, guidance, change in candidate_diffs(
                comparison["structure"]["proposalToApproved"]
            ):
                if (category, guidance) in seen:
                    continue
                seen.add((category, guidance))
                default = (
                    "document" if category in {"placement", "structure"} else "jira"
                )
                details = make_scope(
                    db, review_id, args["issue_key"], {"scope": default}
                )
                details["provenance"] = {
                    "method": "Word comparison V2/V3",
                    "change": change,
                    "hashes": comparison["hashes"],
                }
                add_candidate(db, review_id, version, category, guidance, details)
        return jsonify({"approval": approved_record(db, args, version)}), 201

    @app.post(root + "/candidates")
    @app.patch(root + "/candidates/<candidate_id>")
    def edit_learning(issue_key, report_id, review_id, candidate_id=None):
        invalid = svc["require_issue_key"](issue_key) or svc["require_local_csrf"]()
        if invalid:
            return invalid
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or type(data.get("approvalVersion")) is not int:
            return jsonify({"error": "Choose a valid approved version."}), 400
        db = svc["get_db"]()
        try:
            if not review_for(db, issue_key, report_id, review_id):
                return jsonify({"error": "Word review not found."}), 404
            try:
                _, project = get_scope(svc, issue_key, "project")
                evidence = verified_learning_evidence(db, review_id, issue_key, data)
            except PermissionError as error:
                return jsonify({"error": str(error)}), 403
            except RuntimeError:
                return jsonify({"error": "Jira evidence could not be verified."}), 503
            except ValueError as error:
                return jsonify({"error": str(error)}), 400
            with db:
                db.execute("BEGIN IMMEDIATE")
                versions = versions_for(db, review_id)
                version = data["approvalVersion"]
                if not versions or versions[0]["version"] != version:
                    return jsonify(
                        {
                            "error": "Learning can only be changed for the current approval."
                        }
                    ), 409
                if candidate_id is None:
                    try:
                        category, guidance = learning_text(data)
                        details = make_scope(db, review_id, issue_key, data)
                    except ValueError as error:
                        return jsonify({"error": str(error)}), 400
                    details["provenance"] = {
                        "method": "Reviewer entry",
                        "approvedHash": versions[0]["final_hash"],
                    }
                    add_candidate(db, review_id, version, category, guidance, details)
                else:
                    failure = update_candidate(
                        db,
                        project,
                        issue_key,
                        review_id,
                        version,
                        candidate_id,
                        data,
                        evidence,
                    )
                    if failure:
                        return failure
            return jsonify({"candidates": learning_state(db, review_id, version)})
        finally:
            db.close()

    def learning_text(data):
        category, guidance = data.get("category"), data.get("guidance")
        if (
            not isinstance(category, str)
            or category not in CATEGORIES
            or not isinstance(guidance, str)
            or not 0 < len(guidance.strip()) <= 1200
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", guidance)
        ):
            raise ValueError("Choose a category and enter up to 1,200 characters.")
        return category, guidance.strip()

    def verified_learning_evidence(db, review_id, issue_key, data):
        if data.get("state") != "validated":
            return None
        quote = data.get("evidenceQuote", "")
        key = data.get("evidenceIssue", "") or issue_key
        if not isinstance(quote, str) or len(quote) > 700 or not isinstance(key, str):
            raise ValueError(
                "Enter an exact Jira evidence quotation of up to 700 characters."
            )
        if quote.strip():
            if key not in review_access_keys(db, review_id, include_anchor=True):
                raise PermissionError("Choose a Jira in the authorized review lineage.")
            source = jira_source(svc, key)
            excerpt = quote.strip()
            if not source["updated"]:
                raise ValueError(
                    "The Jira quotation has no verifiable source version. Use explicit functional confirmation."
                )
            if not any(
                excerpt in item["text"]
                for item in source["evidence"]
                if item["id"] != "summary"
            ):
                raise ValueError(
                    "The quotation was not found in the current Jira description or acceptance criteria."
                )
            return {
                "method": "Jira quotation",
                "issueKey": key,
                "quote": excerpt,
                "updated": source["updated"],
            }
        if data.get("functionalConfirmation") is True:
            return {"method": "Explicit functional confirmation", "issueKey": issue_key}
        return None

    def update_candidate(
        db, project, issue_key, review_id, approval_version, identifier, data, evidence
    ):
        rows = current_records(
            db,
            "g.review_id=? AND g.approval_version=? AND g.id=?",
            (review_id, approval_version, identifier),
            1,
        )
        if not rows:
            return jsonify({"error": "Learning candidate not found."}), 404
        row = rows[0]
        if type(data.get("version")) is not int or row["version"] != data["version"]:
            return jsonify({"error": "The candidate changed. Reload the review."}), 409
        details = details_for(row)
        if any(key in data for key in ("category", "guidance", "scope", "scopeValue")):
            if "state" in data or row["state"] == "superseded":
                return jsonify({"error": "Save edits for separate validation."}), 400
            try:
                category, guidance = learning_text(dict(row) | data)
                scope = make_scope(db, review_id, issue_key, details | data)
            except ValueError as error:
                return jsonify({"error": str(error)}), 400
            details |= scope
            details.pop("functionalEvidence", None)
            if not db.execute(
                "SELECT 1 FROM guide_learning_audit WHERE learning_id=? AND version=?",
                (identifier, row["version"]),
            ).fetchone():
                record_snapshot(db, identifier, row["version"])
            write_details(db, identifier, details)
            db.execute(
                "UPDATE guide_learning SET category=?,guidance=? WHERE id=?",
                (category, guidance, identifier),
            )
            state = "pending"
        else:
            actions = {
                "pending": {"validated", "rejected", "superseded"},
                "validated": {"revoked", "superseded"},
                "rejected": {"validated", "superseded"},
                "revoked": {"validated", "superseded"},
                "superseded": set(),
            }
            state = data.get("state")
            if not isinstance(state, str) or state not in actions[row["state"]]:
                return jsonify({"error": "Invalid learning decision."}), 400
            if state == "validated":
                if row["category"] == "uncertain":
                    return jsonify(
                        {
                            "error": "Resolve the uncertainty and reclassify before validating."
                        }
                    ), 400
                if row["category"] == "functional":
                    if evidence is None:
                        return jsonify(
                            {
                                "error": "Functional learning requires an exact Jira quotation or explicit functional confirmation."
                            }
                        ), 400
                    details["functionalEvidence"] = evidence
                if conflict := conflict_with(db, row, details):
                    return jsonify({"error": conflict}), 409
                write_details(db, identifier, details)
        decision_event(db, identifier, row["version"] + 1, state)
        active_version(
            db, svc, current_records(db, "g.id=?", (identifier,), 1)[0], project
        )
        return None

    @app.get(root + "/original")
    @app.get(root + "/approved/<int:version>", endpoint="download_approved_guide")
    def download_original_guide(issue_key, report_id, review_id, version=None):
        invalid = svc["require_issue_key"](issue_key)
        if invalid:
            return invalid
        db = svc["get_db"]()
        try:
            review = review_for(db, issue_key, report_id, review_id)
            row = None
            if review and version is None:
                row = db.execute(
                    "SELECT content FROM guide_originals WHERE content_hash=?",
                    (review["content_hash"],),
                ).fetchone()
                filename = review["original_filename"]
            elif review:
                row = db.execute(
                    "SELECT content,filename FROM guide_approvals WHERE review_id=? AND version=?",
                    (review_id, version),
                ).fetchone()
                filename = row["filename"] if row else ""
        finally:
            db.close()
        if not row:
            return jsonify({"error": "Document version not found."}), 404
        response = send_file(
            BytesIO(row["content"]),
            download_name=filename,
            as_attachment=True,
            mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            conditional=False,
        )
        response.cache_control.no_store = True
        return response
