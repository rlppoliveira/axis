"""Inspect an uploaded Word guide and rank sections against Jira evidence."""

import hashlib
import json
import os
import re
import secrets
import unicodedata
from collections import Counter
from datetime import datetime, timezone
from io import BytesIO
from urllib.parse import quote
from zipfile import BadZipFile, ZipFile

from docx import Document
from docx.opc.exceptions import PackageNotFoundError
from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph
from flask import jsonify, request, send_file
from lxml.etree import XMLSyntaxError
from werkzeug.utils import secure_filename
from documentation_learning import remember_original
from word_review import OPERATIONS, create_review
from proposal_quality import requirements


ANALYSIS_VERSION = 1
MAX_EXPANDED_SIZE = 64 * 1024 * 1024
MAX_PART_SIZE = 16 * 1024 * 1024
MAX_STRUCTURE_CHARS = 750_000
MAX_EVIDENCE_CHARS = 16_000
PARAGRAPH_ID = "{http://schemas.microsoft.com/office/word/2010/wordml}paraId"


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS guide_snapshots (
            content_hash TEXT PRIMARY KEY, structure TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS guide_impact_reports (
            id INTEGER PRIMARY KEY, issue_key TEXT NOT NULL, content_hash TEXT NOT NULL,
            source_hash TEXT NOT NULL, analysis_version INTEGER NOT NULL,
            filename TEXT NOT NULL, report TEXT NOT NULL, created_at TEXT NOT NULL,
            UNIQUE(issue_key, content_hash, source_hash, analysis_version),
            FOREIGN KEY(content_hash) REFERENCES guide_snapshots(content_hash)
        );
        CREATE INDEX IF NOT EXISTS guide_impact_by_issue
            ON guide_impact_reports(issue_key, id DESC);
        CREATE TABLE IF NOT EXISTS guide_word_reviews (
            id TEXT PRIMARY KEY, report_id INTEGER NOT NULL, request_hash TEXT NOT NULL,
            filename TEXT NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL,
            proposal TEXT NOT NULL,
            UNIQUE(report_id, request_hash),
            FOREIGN KEY(report_id) REFERENCES guide_impact_reports(id)
        );
        CREATE TABLE IF NOT EXISTS guide_review_tickets (
            review_id TEXT NOT NULL, report_id INTEGER NOT NULL,
            PRIMARY KEY(review_id, report_id),
            FOREIGN KEY(review_id) REFERENCES guide_word_reviews(id),
            FOREIGN KEY(report_id) REFERENCES guide_impact_reports(id)
        );
    """)


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def source_fingerprint(source):
    return fingerprint(
        {key: value for key, value in source.items() if key != "updated"}
    )


def review_access_keys(db, review_id, *, include_anchor=False):
    return {
        row[0]
        for row in db.execute(
            """WITH RECURSIVE lineage(id) AS (
               VALUES (?) UNION
               SELECT p.base_review_id FROM guide_update_plans p JOIN lineage l ON l.id=p.review_id
               WHERE p.base_review_id IS NOT NULL
           )
           SELECT DISTINCT r.issue_key FROM guide_review_tickets t
           JOIN guide_impact_reports r ON r.id=t.report_id JOIN lineage l ON l.id=t.review_id
           UNION
           SELECT DISTINCT r.issue_key FROM lineage l JOIN guide_word_reviews w ON w.id=l.id
           JOIN guide_impact_reports r ON r.id=w.report_id
           WHERE l.id != ? OR ?
           UNION
           SELECT DISTINCT access.value FROM lineage l
           JOIN guide_update_plans p ON p.review_id=l.id
           JOIN guide_plan_knowledge k ON k.plan_id=p.id
           CROSS JOIN json_each(k.access_keys) access""",
            (review_id, review_id, include_anchor),
        )
    }


def review_accessible(db, svc, review_id, *, include_anchor=False):
    try:
        for key in review_access_keys(db, review_id, include_anchor=include_anchor):
            svc["jira_api_get"](f"issue/{quote(key)}", {"fields": "project"})
    except RuntimeError:
        return False
    return True


def inspect_structure(db, content_hash, raw, is_replaceable, *, document=None):
    row = db.execute(
        "SELECT structure FROM guide_snapshots WHERE content_hash=?", (content_hash,)
    ).fetchone()
    if row:
        return json.loads(row["structure"])
    structure = structure_of(
        document if document is not None else open_guide(raw), is_replaceable
    )
    if len(json.dumps(structure, ensure_ascii=False)) > MAX_STRUCTURE_CHARS:
        raise ValueError("The extracted document exceeds the inspection budget.")
    return structure


def store_impact(db, structure, content_hash, filename, source, tokenize):
    selector = (
        source["issueKey"],
        content_hash,
        source_fingerprint(source),
        ANALYSIS_VERSION,
    )
    query = """SELECT * FROM guide_impact_reports
               WHERE issue_key=? AND content_hash=? AND source_hash=? AND analysis_version=?"""
    existing = db.execute(query, selector).fetchone()
    if existing:
        return existing, True
    result = assess(structure, source["evidence"], tokenize)
    result["source"] = {
        key: value for key, value in source.items() if key != "evidence"
    }
    result["sectionCount"] = sum(
        bool(section["level"]) for section in structure["sections"]
    )
    result["coverage"] = "Main document body and available Jira requirement fields."
    db.execute(
        "INSERT OR IGNORE INTO guide_snapshots VALUES (?,?)",
        (content_hash, json.dumps(structure, ensure_ascii=False)),
    )
    saved = db.execute(
        """INSERT INTO guide_impact_reports
           (issue_key,content_hash,source_hash,analysis_version,filename,report,created_at)
           VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(issue_key,content_hash,source_hash,analysis_version) DO NOTHING""",
        (
            *selector,
            filename,
            json.dumps(result, ensure_ascii=False),
            datetime.now(timezone.utc).isoformat(),
        ),
    )
    return db.execute(query, selector).fetchone(), saved.rowcount == 0


def open_guide(raw):
    try:
        with ZipFile(BytesIO(raw)) as archive:
            parts = archive.infolist()
            if (
                len(parts) > 2000
                or len({part.filename for part in parts}) != len(parts)
                or sum(part.file_size for part in parts) > MAX_EXPANDED_SIZE
                or any(
                    part.file_size > MAX_PART_SIZE or part.flag_bits & 1
                    for part in parts
                )
            ):
                raise ValueError(
                    "This Word document exceeds the safe inspection limits."
                )
        return Document(BytesIO(raw))
    except (
        BadZipFile,
        PackageNotFoundError,
        XMLSyntaxError,
        KeyError,
        RuntimeError,
        NotImplementedError,
    ) as error:
        raise ValueError("Choose a readable Word .docx file.") from error


def heading_level(paragraph):
    properties = [paragraph._p.pPr]
    style = paragraph.style
    seen = set()
    name = None
    while style is not None and style.style_id not in seen:
        seen.add(style.style_id)
        name = re.fullmatch(r"Heading\s*([1-9])", style.style_id, re.I)
        if name:
            properties.append(style.element.find(qn("w:pPr")))
            break
        properties.append(style.element.find(qn("w:pPr")))
        style = style.base_style
    for prop in properties:
        outline = prop.find(qn("w:outlineLvl")) if prop is not None else None
        if outline is not None:
            value = outline.get(qn("w:val"), "")
            return int(value) + 1 if re.fullmatch(r"[0-8]", value) else None
    return int(name.group(1)) if name else None


def visible_text(element):
    return " ".join(
        node.text or ""
        for node in element.iter(qn("w:t"))
        if not any(parent.tag == qn("w:del") for parent in node.iterancestors())
    ).strip()


def structure_of(document, is_replaceable):
    body = document.element.body
    if len(body) > 5000:
        raise ValueError("This Word document has too many blocks to inspect at once.")
    ids = Counter(node.get(PARAGRAPH_ID) for node in body.iter(qn("w:p")))
    bookmarks = Counter(
        node.get(qn("w:name")) for node in body.iter(qn("w:bookmarkStart"))
    )
    root = {
        "id": "body",
        "parentId": None,
        "level": 0,
        "title": "Document body",
        "blocks": [],
    }
    sections = [root]
    stack = [root]
    occurrences = Counter()
    for index, element in enumerate(body):
        if element.tag == qn("w:p"):
            paragraph = Paragraph(element, document)
            title = paragraph.text.strip() or visible_text(element)
            level = heading_level(paragraph) if title else None
            if level:
                while stack[-1]["level"] >= level:
                    stack.pop()
                parent = stack[-1]["id"]
                normalized = unicodedata.normalize(
                    "NFKC", " ".join(title.split())
                ).casefold()
                key = (parent, normalized, level)
                occurrences[key] += 1
                para_id = element.get(PARAGRAPH_ID)
                bookmark = next(
                    (
                        node.get(qn("w:name"))
                        for node in element.iter(qn("w:bookmarkStart"))
                        if node.get(qn("w:name"))
                        and bookmarks[node.get(qn("w:name"))] == 1
                        and not node.get(qn("w:name")).startswith("_")
                    ),
                    None,
                )
                if para_id and ids[para_id] == 1:
                    section_id = f"paragraph:{para_id}"
                elif bookmark:
                    section_id = f"bookmark:{bookmark}"
                else:
                    section_id = "heading:" + fingerprint([*key, occurrences[key]])
                section = {
                    "id": section_id,
                    "parentId": parent,
                    "level": level,
                    "title": title,
                    "style": paragraph.style.name,
                    "blockIndex": index,
                    "blocks": [],
                }
                sections.append(section)
                stack.append(section)
                continue
            block = {
                "kind": "paragraph",
                "text": title,
                "style": paragraph.style.name,
                "replaceable": is_replaceable(paragraph),
            }
        elif element.tag == qn("w:tbl"):
            table = Table(element, document)
            block = {
                "kind": "table",
                "text": visible_text(element),
                "style": table.style.name,
                "rows": len(element.findall(qn("w:tr"))),
                "columns": len(table.columns),
            }
        elif element.tag == qn("w:sectPr"):
            continue
        else:
            block = {"kind": "container", "text": visible_text(element)}
        block.update(
            index=index,
            images=sum(
                1
                for node in element.iter()
                if node.tag in {qn("w:drawing"), qn("w:pict")}
            ),
            numbered=next(element.iter(qn("w:numPr")), None) is not None,
            bookmarks=[
                node.get(qn("w:name")) for node in element.iter(qn("w:bookmarkStart"))
            ],
            hyperlinks=sum(1 for _ in element.iter(qn("w:hyperlink"))),
            fields=[
                str(node.text or node.get(qn("w:instr"), "")).strip()
                for node in element.iter()
                if node.tag in {qn("w:instrText"), qn("w:fldSimple")}
            ],
        )
        stack[-1]["blocks"].append(block)
    return {
        "title": document.core_properties.title or "",
        "revision": document.core_properties.revision,
        "pageSections": len(document.sections),
        "sections": sections,
    }


def matching_excerpt(text, terms):
    match = next(
        (
            word
            for word in re.finditer(r"[^\W_]+", text)
            if word.group().casefold() in terms
        ),
        None,
    )
    start = max(0, match.start() - 80) if match else 0
    return (
        ("…" if start else "")
        + text[start : start + 500]
        + ("…" if start + 500 < len(text) else "")
    )


def assess(structure, evidence, tokenize):
    source_words = [tokenize(source["text"]) for source in evidence]
    proposed = []
    for section in structure["sections"]:
        heading_words = tokenize(section["title"]) if section["level"] else set()
        overlaps = []
        for block in section["blocks"]:
            tokens = tokenize(block["text"])
            matches = [
                (index, sorted(tokens & words))
                for index, words in enumerate(source_words)
            ]
            matches = [(index, words) for index, words in matches if words]
            if matches:
                overlaps.append(
                    (sum(len(words) for _, words in matches), block, matches)
                )
        heading_matches = [
            (index, sorted(heading_words & words))
            for index, words in enumerate(source_words)
        ]
        heading_matches = [(index, words) for index, words in heading_matches if words]
        overlaps.sort(key=lambda entry: (-entry[0], entry[1]["index"]))
        score = sum(len(words) for _, words in heading_matches) * 2 + (
            overlaps[0][0] if overlaps else 0
        )
        if not score:
            continue
        matches_by_source = {}
        for index, words in heading_matches + [
            item for _, _, matches in overlaps[:3] for item in matches
        ]:
            matches_by_source.setdefault(index, set()).update(words)
        proposed.append(
            (
                score,
                {
                    "sectionId": section["id"],
                    "sectionTitle": section["title"],
                    "parentSectionId": section["parentId"],
                    "level": section["level"],
                    "changeType": "Review Required",
                    "validation": "Pending human review",
                    "reason": "Jira and document terminology overlap in the heading or cited passages.",
                    "originalContent": [
                        {
                            "block": block["index"],
                            "kind": block["kind"],
                            "excerpt": matching_excerpt(
                                block["text"],
                                {term for _, terms in matches for term in terms},
                            ),
                        }
                        for _, block, matches in overlaps[:3]
                    ],
                    "proposedContent": None,
                    "jiraEvidence": [
                        {**evidence[index], "matchedTerms": sorted(words)}
                        for index, words in sorted(
                            matches_by_source.items(),
                            key=lambda item: (-len(item[1]), item[0]),
                        )[:4]
                    ],
                },
            )
        )
    proposed.sort(key=lambda entry: -entry[0])
    return {
        "status": "Review Required" if proposed else "Insufficient Evidence",
        "candidates": [candidate for _, candidate in proposed[:5]],
        "matchedSections": len(proposed),
        "uncertainty": (
            "Terminology matches suggest where to review. They do not verify a functional impact or production release."
            if proposed
            else "No section matched the available Jira wording. A documentation change may still be needed."
        ),
    }


def jira_evidence_fields():
    acceptance = os.getenv("JIRA_ACCEPTANCE_CRITERIA_FIELD", "").strip()
    if not re.fullmatch(r"customfield_\d+", acceptance):
        acceptance = ""
    names = {"summary": "Summary", "description": "Description"}
    if acceptance:
        names[acceptance] = "Acceptance criteria"
    return names


def jira_source(svc, issue_key):
    names = jira_evidence_fields()
    fields = svc["jira_api_get"](
        f"issue/{quote(issue_key)}",
        {
            "fields": ",".join([*names, "updated", "fixVersions"]),
            "updateHistory": "false",
        },
    )["fields"]
    return source_from_fields(svc, issue_key, fields)


def source_from_fields(svc, issue_key, fields):
    names = jira_evidence_fields()
    text = svc["jira_description_text"]
    evidence = []
    limited_fields = []
    for field, label in names.items():
        value = text(fields.get(field))
        if len(value) > MAX_EVIDENCE_CHARS:
            limited_fields.append(label)
        content = value[:MAX_EVIDENCE_CHARS]
        cursor = 0
        while cursor < len(content):
            end = min(cursor + 900, len(content))
            if end < len(content):
                boundary = max(
                    content.rfind(" ", cursor, end),
                    content.rfind("\n", cursor, end),
                )
                if boundary > cursor:
                    end = boundary
            excerpt = content[cursor:end].strip()
            if excerpt:
                evidence.append(
                    {"id": field, "label": label, "offset": cursor, "text": excerpt}
                )
            cursor = end
    return {
        "issueKey": issue_key,
        "updated": fields.get("updated"),
        "releases": [
            item["name"] for item in fields.get("fixVersions") or [] if item.get("name")
        ],
        "acceptanceCriteriaAvailable": any(
            fields.get(field)
            for field in names
            if field not in {"summary", "description"}
        ),
        "limitedFields": limited_fields,
        "evidence": evidence,
    }


def proposal_context(db, svc, issue_key, target):
    if (
        not isinstance(target, dict)
        or type(target.get("reportId")) is not int
        or not isinstance(target.get("sectionId"), str)
        or len(target["sectionId"]) > 250
    ):
        raise ValueError("Choose a section from a saved impact report.")
    row = db.execute(
        """
        SELECT r.report,r.filename,r.source_hash,s.structure FROM guide_impact_reports r
        JOIN guide_snapshots s USING(content_hash) WHERE r.id=? AND r.issue_key=?
    """,
        (target["reportId"], issue_key),
    ).fetchone()
    if not row:
        raise ValueError("Impact report not found for this ticket.")
    section_id = target["sectionId"]
    report = json.loads(row["report"])
    candidate = next(
        (item for item in report["candidates"] if item["sectionId"] == section_id), None
    )
    section = next(
        (
            item
            for item in json.loads(row["structure"])["sections"]
            if item["id"] == section_id
        ),
        None,
    )
    if not candidate or not section:
        raise ValueError("Choose a section matched in this impact report.")
    if row["source_hash"] != source_fingerprint(jira_source(svc, issue_key)):
        raise ValueError(
            "Jira requirements changed. Refresh the documentation impact report."
        )
    excerpts = [item["excerpt"] for item in candidate["originalContent"]]
    adjacent = [block["text"][:350] for block in section["blocks"] if block["text"]][:4]
    original = "\n".join(dict.fromkeys([*excerpts, *adjacent]))[:3200]
    source_title = f"{row['filename']} · {section['title']}"
    sources = [
        (
            "word-section",
            source_title,
            original or section["title"],
            "AXIS saved Word section",
        )
    ]
    for index, excerpt in enumerate(candidate["jiraEvidence"]):
        sources.append(
            (
                f"impact-evidence:{index}",
                excerpt["label"],
                excerpt["text"],
                "Jira impact evidence",
            )
        )
    return (
        sources,
        original,
        source_title,
        requirements(candidate["jiraEvidence"], section["title"], original),
    )


def register(app, svc):
    @app.route("/api/issues/<issue_key>/documents/impact", methods=["GET", "POST"])
    def documentation_impact(issue_key):
        invalid = svc["require_issue_key"](issue_key)
        if invalid:
            return invalid
        if request.method == "GET":
            return list_reports(issue_key)
        invalid = svc["require_local_csrf"]()
        if invalid:
            return invalid
        upload = request.files.get("document")
        if not upload or not upload.filename.lower().endswith(".docx"):
            return jsonify({"error": "Choose a Word .docx file."}), 400
        raw = upload.read()
        content_hash = hashlib.sha256(raw).hexdigest()
        filename = secure_filename(upload.filename)[-200:] or "guide.docx"
        db = svc["get_db"]()
        try:
            try:
                structure = inspect_structure(
                    db, content_hash, raw, svc["word_paragraph_is_replaceable"]
                )
            except ValueError as error:
                return jsonify({"error": str(error)}), 400
            try:
                source = jira_source(svc, issue_key)
            except RuntimeError:
                return jsonify({"error": "Jira evidence could not be retrieved."}), 503
            with db:
                report, reused = store_impact(
                    db,
                    structure,
                    content_hash,
                    filename,
                    source,
                    svc["documentation_text_tokens"],
                )
            return jsonify({"report": serialize(report), "reused": reused}), (
                200 if reused else 201
            )
        finally:
            db.close()

    def list_reports(issue_key):
        db = svc["get_db"]()
        try:
            rows = db.execute(
                "SELECT * FROM guide_impact_reports WHERE issue_key=? ORDER BY id DESC LIMIT 10",
                (issue_key,),
            )
            return jsonify({"reports": [serialize(row) for row in rows]})
        finally:
            db.close()

    @app.route(
        "/api/issues/<issue_key>/documents/impact/<int:report_id>/word-review",
        methods=["GET", "POST"],
    )
    def word_review(issue_key, report_id):
        invalid = svc["require_issue_key"](issue_key)
        if request.method == "POST":
            invalid = invalid or svc["require_local_csrf"]()
        if invalid:
            return invalid
        db = svc["get_db"]()
        try:
            report = db.execute(
                """SELECT r.*, s.structure FROM guide_impact_reports r
                   JOIN guide_snapshots s USING(content_hash)
                   WHERE r.id=? AND r.issue_key=?""",
                (report_id, issue_key),
            ).fetchone()
            if not report:
                return jsonify(
                    {"error": "Impact report not found for this ticket."}
                ), 404
            sections = json.loads(report["structure"])["sections"]
            if request.method == "GET":
                reviews = db.execute(
                    """SELECT w.id,w.filename,w.created_at,w.report_id,anchor.issue_key
                       FROM guide_word_reviews w JOIN guide_impact_reports anchor ON anchor.id=w.report_id
                       WHERE w.report_id=? OR EXISTS (SELECT 1 FROM guide_review_tickets t
                           WHERE t.review_id=w.id AND t.report_id=?)
                       ORDER BY w.created_at DESC LIMIT 20""",
                    (report_id, report_id),
                )
                return jsonify(
                    {
                        "sections": [
                            {
                                "id": section["id"],
                                "title": section["title"],
                                "level": section["level"],
                                "paragraphs": [
                                    {
                                        "index": block["index"],
                                        "excerpt": block["text"][:160],
                                    }
                                    for block in section["blocks"]
                                    if block.get("replaceable") and block["text"]
                                ],
                            }
                            for section in sections
                        ],
                        "reviews": [
                            review_metadata(row["issue_key"], row["report_id"], row)
                            for row in reviews
                            if review_accessible(db, svc, row["id"])
                        ],
                    }
                )
            return save_word_review(db, issue_key, report, sections)
        finally:
            db.close()

    def save_word_review(db, issue_key, report, sections):
        upload = request.files.get("document")
        if not upload or not upload.filename.lower().endswith(".docx"):
            return jsonify({"error": "Choose the original Word .docx file."}), 400
        raw = upload.read()
        if hashlib.sha256(raw).hexdigest() != report["content_hash"]:
            return jsonify(
                {
                    "error": "The selected file differs from the analyzed document. Analyze it again."
                }
            ), 409
        operation = request.form.get("operation")
        section_id = request.form.get("section", "")
        text = request.form.get("text", "").strip()
        reason = request.form.get("reason", "").strip()
        block_index = (
            request.form.get("block", type=int) if operation == "replace" else None
        )
        if (
            operation not in OPERATIONS
            or not section_id
            or not text
            or len(text) > 4000
            or len(reason) > 1000
            or re.search(r"[\x00-\x1F\uFFFE\uFFFF]", text + reason)
            or (operation in {"heading", "subheading"} and len(text) > 200)
        ):
            return jsonify(
                {"error": "Choose an operation and enter a single line of review text."}
            ), 400
        try:
            source_hash = source_fingerprint(jira_source(svc, issue_key))
        except RuntimeError:
            return jsonify(
                {"error": "Current Jira evidence could not be verified."}
            ), 503
        if source_hash != report["source_hash"]:
            return jsonify(
                {
                    "error": "Jira evidence changed. Analyze the document again before preparing a review."
                }
            ), 409
        report_id = report["id"]
        request_hash = fingerprint([operation, section_id, block_index, text, reason])
        select = """SELECT id,filename,created_at FROM guide_word_reviews
                    WHERE report_id=? AND request_hash=?"""
        existing = db.execute(select, (report_id, request_hash)).fetchone()
        if existing:
            with db:
                remember_original(db, report["content_hash"], raw)
            return jsonify({"review": review_metadata(issue_key, report_id, existing)})
        comment = f"Source Jira: {issue_key}. Impact report: {report_id}. Proposed for human review."
        if reason:
            comment += f" Rationale: {reason}"
        try:
            content = create_review(
                open_guide(raw),
                raw,
                sections,
                section_id,
                operation,
                block_index,
                text,
                comment,
                svc,
            )
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        filename = (
            f"{report['filename'][:-5]}-{operation}-{request_hash[:8]}-review.docx"
        )
        proposal = json.dumps(
            {
                "operation": operation,
                "sectionId": section_id,
                "blockIndex": block_index,
                "text": text,
                "reason": reason,
                "author": "User",
            },
            ensure_ascii=False,
        )
        with db:
            remember_original(db, report["content_hash"], raw)
            saved = db.execute(
                """INSERT INTO guide_word_reviews
                   (id,report_id,request_hash,filename,content,created_at,proposal)
                   VALUES (?,?,?,?,?,?,?)
                   ON CONFLICT(report_id,request_hash) DO NOTHING""",
                (
                    secrets.token_hex(16),
                    report_id,
                    request_hash,
                    filename,
                    content,
                    datetime.now(timezone.utc).isoformat(),
                    proposal,
                ),
            )
            review = db.execute(select, (report_id, request_hash)).fetchone()
        return jsonify({"review": review_metadata(issue_key, report_id, review)}), (
            201 if saved.rowcount else 200
        )

    @app.get(
        "/api/issues/<issue_key>/documents/impact/<int:report_id>/word-review/<review_id>"
    )
    def download_word_review(issue_key, report_id, review_id):
        invalid = svc["require_issue_key"](issue_key)
        if invalid:
            return invalid
        db = svc["get_db"]()
        try:
            row = db.execute(
                """SELECT w.filename,w.content FROM guide_word_reviews w
                   JOIN guide_impact_reports r ON r.id=w.report_id
                   WHERE r.issue_key=? AND r.id=? AND w.id=?""",
                (issue_key, report_id, review_id),
            ).fetchone()
            if row and not review_accessible(db, svc, review_id):
                row = None
        finally:
            db.close()
        if not row:
            return jsonify({"error": "Word review copy not found."}), 404
        response = send_file(
            BytesIO(row["content"]),
            download_name=row["filename"],
            as_attachment=True,
            mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            conditional=False,
        )
        response.cache_control.no_store = True
        return response


def review_metadata(issue_key, report_id, row):
    return {
        "id": row["id"],
        "filename": row["filename"],
        "createdAt": row["created_at"],
        "downloadUrl": f"/api/issues/{quote(issue_key)}/documents/impact/{report_id}/word-review/{row['id']}",
    }


def serialize(row):
    return {
        "id": row["id"],
        "filename": row["filename"],
        "documentHash": row["content_hash"],
        "sourceHash": row["source_hash"],
        "createdAt": row["created_at"],
        **json.loads(row["report"]),
    }
