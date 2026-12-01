"""Import explicitly authorized source versions into the local Knowledge index."""

import json
import re
from contextlib import closing
from datetime import date
from pathlib import PurePath
from urllib.parse import urlsplit

from flask import jsonify, request
from lxml.etree import XMLSyntaxError

from knowledge import (
    clock,
    digest,
    entry,
    get_issue,
    get_scope,
    index_scope,
    project_of,
)
from proposal_quality import guide_source_text


SOURCE_KINDS = (
    "Internal User Guide",
    "Internal Release Notes",
    "Broadcom User Guide",
    "Broadcom Release Notes",
    "Functional rule",
    "Historical implementation",
    "Functional relationship",
    "Production verification",
)
PRODUCT_SCOPES = (
    "Unknown",
    "Standard Clarity",
    "Organizational customization",
)
MAX_SOURCE_CHARS = 96_000
EXCERPT_CHARS = 1200


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS knowledge_sources (
            scope TEXT NOT NULL, source_id TEXT NOT NULL, version TEXT NOT NULL,
            issue_key TEXT NOT NULL, project TEXT NOT NULL, kind TEXT NOT NULL,
            title TEXT NOT NULL, reference TEXT NOT NULL, url TEXT NOT NULL,
            product_scope TEXT NOT NULL, verified_on TEXT NOT NULL,
            chunks TEXT NOT NULL, content_hash TEXT NOT NULL, created_at TEXT NOT NULL,
            PRIMARY KEY(scope,source_id,version)
        );
        CREATE TABLE IF NOT EXISTS knowledge_active_sources (
            scope TEXT NOT NULL, source_id TEXT NOT NULL, version TEXT NOT NULL,
            PRIMARY KEY(scope, source_id),
            FOREIGN KEY(scope,source_id,version) REFERENCES knowledge_sources(scope,source_id,version)
        );
    """)


def source_chunks(data, file, is_replaceable):
    if file and data.get("excerpt", "").strip():
        raise ValueError("Choose a file or enter an excerpt.")
    sections = []
    if file:
        ext = PurePath(file.filename).suffix.casefold()
        if ext == ".docx":
            from documentation_intelligence import open_guide, structure_of
            from documentation_learning import check_resolved

            raw = file.read()
            document = open_guide(raw)
            check_resolved(raw, document)
            sections = [
                (
                    section["title"],
                    "\n".join(block["text"] for block in section["blocks"]),
                )
                for section in structure_of(document, is_replaceable)["sections"]
            ]
        elif ext in {".md", ".txt"}:
            raw = file.read(MAX_SOURCE_CHARS * 4 + 1)
            if len(raw) > MAX_SOURCE_CHARS * 4:
                raise ValueError(
                    "This file exceeds the source limit. Import a relevant excerpt."
                )
            sections = [("", raw.decode("utf-8-sig"))]
        else:
            raise ValueError(
                "Choose a DOCX, Markdown or UTF-8 text file, or paste an authorized excerpt."
            )
    else:
        sections = [("", data.get("excerpt", ""))]
    if sum(len(body) + len(title) for title, body in sections) > MAX_SOURCE_CHARS:
        raise ValueError(
            "This source exceeds 96,000 characters. Import a relevant excerpt."
        )
    chunks = []
    for section, value in sections:
        body = guide_source_text(value).strip()
        while body:
            boundary = min(len(body), EXCERPT_CHARS)
            if boundary < len(body):
                whitespace = max(
                    body.rfind(" ", 0, boundary), body.rfind("\n", 0, boundary)
                )
                if whitespace >= boundary // 2:
                    boundary = whitespace
            chunks.append([section[:200], body[:boundary].rstrip()])
            if len(chunks) > 120:
                raise ValueError(
                    "This source contains too many sections. Import a relevant excerpt."
                )
            body = body[boundary:].lstrip()
    if not chunks:
        raise ValueError("This source contains no readable documentation text.")
    return chunks


def source_fields(data):
    if data.get("authorized") != "yes":
        raise PermissionError(
            "Confirm that this material is authorized for reuse within the Jira project."
        )
    kind = data.get("kind", "")
    product = data.get("productScope", "Unknown")
    if kind not in SOURCE_KINDS or product not in PRODUCT_SCOPES:
        raise ValueError("Choose a source type and product scope.")
    fields = {
        name: data.get(name, "").strip()
        for name in ("title", "reference", "version", "url", "verifiedOn")
    }
    if (
        not fields["title"]
        or len(fields["title"]) > 200
        or not fields["reference"]
        or len(fields["reference"]) > 200
        or not fields["version"]
        or len(fields["version"]) > 100
        or len(fields["url"]) > 1000
        or any(re.search(r"[\x00-\x1f\x7f]", value) for value in fields.values())
    ):
        raise ValueError(
            "Provide a title, source reference and version within the supported limits."
        )
    url = urlsplit(fields["url"])
    if fields["url"] and (
        url.scheme != "https" or not url.hostname or url.username or url.password
    ):
        raise ValueError("Enter a valid HTTPS source link or leave the field empty.")
    if kind.startswith("Broadcom"):
        product = "Standard Clarity"
        if fields["url"] and not (
            url.hostname == "broadcom.com" or url.hostname.endswith(".broadcom.com")
        ):
            raise ValueError(
                "Use the official Broadcom source URL, or record its reference without a URL."
            )
    verified_on = fields["verifiedOn"] if kind == "Production verification" else ""
    if kind == "Production verification":
        if product == "Unknown":
            raise ValueError(
                "Identify the scope of the production verification record."
            )
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", verified_on):
            raise ValueError(
                "Provide the date from the production verification record."
            )
        if date.fromisoformat(verified_on) > date.today():
            raise ValueError("A production verification date must be today or earlier.")
    return {**fields, "kind": kind, "productScope": product, "verifiedOn": verified_on}


def add_source(db, scope, key, project, fields, chunks):
    identifier = digest([project, key, fields["kind"], fields["reference"].casefold()])
    version = fields["version"]
    content_hash = digest([fields, chunks])
    previous = db.execute(
        "SELECT content_hash FROM knowledge_sources WHERE scope=? AND source_id=? AND version=?",
        (scope, identifier, version),
    ).fetchone()
    if previous and previous["content_hash"] != content_hash:
        raise ValueError(
            "This version already exists with different content. Use a new version."
        )
    db.execute(
        "INSERT OR IGNORE INTO knowledge_sources VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            scope,
            identifier,
            version,
            key,
            project,
            fields["kind"],
            fields["title"],
            fields["reference"],
            fields["url"],
            fields["productScope"],
            fields["verifiedOn"],
            json.dumps(chunks, ensure_ascii=False),
            content_hash,
            clock(),
        ),
    )
    # Source versions stay in the catalog. Only the active version participates in search.
    db.execute(
        "DELETE FROM knowledge_entries WHERE scope=? AND source_id LIKE ?",
        (scope, f"source:{identifier}:%"),
    )
    db.execute(
        """INSERT INTO knowledge_active_sources VALUES (?,?,?)
           ON CONFLICT(scope,source_id) DO UPDATE SET version=excluded.version""",
        (scope, identifier, version),
    )
    for index, (section, body) in enumerate(chunks):
        metadata = {
            "catalogId": identifier,
            "sourceReference": fields["reference"],
            "sourceVersion": version,
            "url": fields["url"],
            "productScope": fields["productScope"],
            "sectionTitle": section,
            "excerptIndex": index,
            "documentHash": content_hash,
            "evidenceOrigin": "User-authorized source excerpt",
            "lifecycle": "Verified" if fields["verifiedOn"] else "Unknown",
            "productionEvidence": "Supplied production verification record"
            if fields["verifiedOn"]
            else "Unverified",
            "verifiedOn": fields["verifiedOn"],
        }
        title = f"{fields['title']} · {section}" if section else fields["title"]
        entry(
            db,
            scope,
            f"source:{identifier}:{index}",
            key,
            project,
            fields["kind"],
            title,
            body,
            digest([content_hash, index]),
            metadata,
        )
    return identifier


def register(app, svc):
    root = "/api/issues/<issue_key>/knowledge/sources"

    @app.route(root, methods=["GET", "POST", "DELETE"])
    def manage_knowledge_sources(issue_key):
        invalid = svc["require_issue_key"](issue_key)
        if request.method != "GET":
            invalid = invalid or svc["require_local_csrf"]()
        if invalid:
            return invalid
        scope = index_scope(svc)
        try:
            _, project = get_scope(svc, issue_key, "project")
        except PermissionError as error:
            return jsonify({"error": str(error)}), 403
        except RuntimeError:
            return jsonify({"error": "Jira project access could not be verified."}), 503
        with closing(svc["get_db"]()) as db:
            if request.method == "GET":
                rows = db.execute(
                    """
                    SELECT s.source_id,s.version,s.issue_key,s.kind,s.title,s.reference,s.product_scope,s.created_at
                    FROM knowledge_active_sources a JOIN knowledge_sources s USING(scope,source_id,version)
                    WHERE s.scope=? AND s.project=? ORDER BY s.created_at DESC LIMIT 40
                """,
                    (scope, project),
                ).fetchall()
                checked = {issue_key: True}
                resources = []
                for row in rows:
                    key = row["issue_key"]
                    if key not in checked and len(checked) < 13:
                        try:
                            checked[key] = (
                                project_of(get_issue(svc, key, "project")) == project
                            )
                        except RuntimeError:
                            checked[key] = False
                    if checked.get(key):
                        resources.append(dict(row))
                return jsonify(
                    {
                        "sources": resources,
                        "kinds": SOURCE_KINDS,
                        "productScopes": PRODUCT_SCOPES,
                    }
                )
            if request.method == "DELETE":
                data = request.get_json(silent=True) or {}
                identifier = data.get("id") if isinstance(data, dict) else None
                version = data.get("version") if isinstance(data, dict) else None
                if (
                    not isinstance(identifier, str)
                    or not re.fullmatch(r"[0-9a-f]{64}", identifier)
                    or not isinstance(version, str)
                ):
                    return jsonify({"error": "Choose an active source version."}), 400
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    current = db.execute(
                        """
                        SELECT s.version FROM knowledge_active_sources a
                        JOIN knowledge_sources s USING(scope,source_id,version)
                        WHERE a.scope=? AND a.source_id=? AND s.issue_key=? AND s.project=?
                    """,
                        (scope, identifier, issue_key, project),
                    ).fetchone()
                    if not current or current["version"] != version:
                        return jsonify(
                            {
                                "error": "The source version changed or belongs to another Jira."
                            }
                        ), 409
                    db.execute(
                        "DELETE FROM knowledge_active_sources WHERE scope=? AND source_id=?",
                        (scope, identifier),
                    )
                    db.execute(
                        "DELETE FROM knowledge_entries WHERE scope=? AND source_id LIKE ?",
                        (scope, f"source:{identifier}:%"),
                    )
                return jsonify({"withdrawn": True})
            try:
                fields = source_fields(request.form)
                chunks = source_chunks(
                    request.form,
                    request.files.get("document"),
                    svc["word_paragraph_is_replaceable"],
                )
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    identifier = add_source(
                        db, scope, issue_key, project, fields, chunks
                    )
            except PermissionError as error:
                return jsonify({"error": str(error)}), 403
            except UnicodeDecodeError:
                return jsonify(
                    {"error": "Use UTF-8 for text documentation files."}
                ), 400
            except (ValueError, XMLSyntaxError) as error:
                return jsonify({"error": str(error)}), 400
            return jsonify({"id": identifier, "version": fields["version"]}), 201
