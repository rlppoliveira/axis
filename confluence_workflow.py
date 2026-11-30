"""Local Confluence review cycles, demo publishing and opt-in Cloud reads."""

import hashlib
import json
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from difflib import SequenceMatcher
from functools import wraps
from urllib.parse import urlsplit

import requests
from flask import jsonify, request
from lxml import etree


MAX_BODY = 250_000
DEMO_PAGE = "101"
DEMO_BODY = (
    "<h2>Request review</h2><p>Reviewers check the request before approving it.</p>"
    "<h2>Exceptions</h2><p>Refer exceptional requests to the workflow owner.</p>"
)
PAGE_ID = re.compile(r"[1-9][0-9]{0,19}")
HEADING = re.compile(r"h[1-6]")
OPERATIONS = {"replace", "extend", "new_section"}


class WorkflowError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class Page:
    id: str
    version: int
    title: str
    body: str
    date: str

    @property
    def digest(self):
        value = json.dumps([self.title, self.body], ensure_ascii=False)
        return hashlib.sha256(value.encode("utf-8")).hexdigest()


def clock():
    return datetime.now(timezone.utc).isoformat()


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS confluence_demo_versions (
            page_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
            body TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(page_id, version)
        );
        CREATE TABLE IF NOT EXISTS confluence_drafts (
            id TEXT PRIMARY KEY, issue_key TEXT NOT NULL, scope TEXT NOT NULL,
            page_id TEXT NOT NULL, page_title TEXT NOT NULL, base_version INTEGER NOT NULL,
            base_hash TEXT NOT NULL, base_body TEXT NOT NULL, proposal TEXT NOT NULL,
            state TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL,
            approved_at TEXT, published_version INTEGER
        );
        CREATE INDEX IF NOT EXISTS confluence_drafts_issue
            ON confluence_drafts(issue_key,scope,created_at DESC);
        CREATE TABLE IF NOT EXISTS confluence_draft_events (
            draft_id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
            occurred_at TEXT NOT NULL, PRIMARY KEY(draft_id,revision),
            FOREIGN KEY(draft_id) REFERENCES confluence_drafts(id)
        );
    """)


def mode_for(demo):
    value = (
        os.getenv("AXIS_CONFLUENCE_MODE", "demo" if demo else "disabled")
        .lower()
        .strip()
    )
    return value if value in {"demo", "cloud"} else "disabled"


def enabled_for(db):
    row = db.execute(
        "SELECT enabled FROM context_integration_settings WHERE name='Confluence'"
    ).fetchone()
    return not row or bool(row["enabled"])


def cloud_config():
    url = os.getenv("AXIS_CONFLUENCE_URL", "").rstrip("/")
    email = os.getenv("AXIS_CONFLUENCE_EMAIL", "").strip()
    token = os.getenv("AXIS_CONFLUENCE_API_TOKEN", "").strip()
    if (
        not re.fullmatch(r"https://[a-zA-Z0-9][a-zA-Z0-9-]*\.atlassian\.net/wiki", url)
        or not email
        or not token
    ):
        raise WorkflowError(
            "Cloud reads require a configured Atlassian site and approved credentials.",
            503,
        )
    allowlist = {
        part.strip()
        for part in os.getenv("AXIS_CONFLUENCE_PAGE_IDS", "").split(",")
        if part.strip()
    }
    if not allowlist or any(not PAGE_ID.fullmatch(part) for part in allowlist):
        raise WorkflowError(
            "Configure the approved Confluence page IDs before enabling Cloud reads.",
            503,
        )
    return url, email, token, allowlist


class CloudReader:
    publications = False

    def __init__(self):
        self.base, self.email, self.token, self.allowed = cloud_config()
        # Include the account and site, never the credential, in the local scope.
        self.scope = (
            "cloud:"
            + hashlib.sha256(
                f"{urlsplit(self.base).hostname}:{self.email.casefold()}".encode()
            ).hexdigest()
        )

    def fetch(self, page_id, suffix="", **params):
        if page_id not in self.allowed:
            raise WorkflowError(
                "This Confluence page is outside the approved page list.", 403
            )
        url = f"{self.base}/api/v2/pages/{page_id}{suffix}"
        try:
            with requests.get(
                url,
                params=params,
                auth=(self.email, self.token),
                headers={"Accept": "application/json"},
                allow_redirects=False,
                timeout=(4, 8),
                stream=True,
            ) as response:
                if response.status_code in {401, 403, 404}:
                    raise WorkflowError(
                        "The configured account cannot read this Confluence page.", 403
                    )
                if response.status_code != 200:
                    raise WorkflowError(
                        "Confluence Cloud did not return this page.", 503
                    )
                data = bytearray()
                for chunk in response.iter_content(8192):
                    data.extend(chunk)
                    if len(data) > 1_000_000:
                        raise WorkflowError(
                            "This Confluence response exceeds the inspection budget.",
                            413,
                        )
                result = json.loads(data)
                if not isinstance(result, dict):
                    raise ValueError
                return result
        except (requests.RequestException, ValueError) as error:
            raise WorkflowError("Confluence Cloud could not be read.", 503) from error

    def read(self, page_id, version=None):
        params = {"body-format": "storage"}
        if version is not None:
            params["version"] = version
        data = self.fetch(page_id, **params)
        try:
            number = data["version"]["number"]
            title = data["title"]
            body = data["body"]["storage"]["value"]
            date = data["version"].get("createdAt", "")
            if (
                str(data["id"]) != page_id
                or type(number) is not int
                or number < 1
                or (version is not None and number != version)
                or not isinstance(body, str)
                or not isinstance(title, str)
                or data.get("status") not in {"current", "historical"}
            ):
                raise ValueError
        except (KeyError, TypeError, ValueError, AttributeError) as error:
            raise WorkflowError(
                "Confluence did not return the requested page version.", 503
            ) from error
        return Page(page_id, number, title, body, date)

    def history(self, page_id):
        data = self.fetch(page_id, "/versions", limit=20)
        return [
            {"version": item["number"], "date": item.get("createdAt", "")}
            for item in data.get("results", [])[:20]
            if isinstance(item, dict) and type(item.get("number")) is int
        ]


class DemoConfluence:
    scope = "demo"
    publications = True

    def __init__(self, db):
        self.db = db
        with db:
            db.execute(
                "INSERT OR IGNORE INTO confluence_demo_versions VALUES (?,1,?,?,?)",
                (DEMO_PAGE, "Demo workflow guide", DEMO_BODY, clock()),
            )

    def read(self, page_id, version=None):
        sql = "SELECT * FROM confluence_demo_versions WHERE page_id=?"
        if version is not None:
            row = self.db.execute(sql + " AND version=?", (page_id, version)).fetchone()
        else:
            row = self.db.execute(
                sql + " ORDER BY version DESC LIMIT 1", (page_id,)
            ).fetchone()
        if not row:
            raise WorkflowError("Demo page or version not found.", 404)
        return Page(
            page_id, row["version"], row["title"], row["body"], row["created_at"]
        )

    def history(self, page_id):
        self.read(page_id)
        return [
            {"version": row["version"], "date": row["created_at"]}
            for row in self.db.execute(
                "SELECT version,created_at FROM confluence_demo_versions WHERE page_id=? ORDER BY version DESC LIMIT 20",
                (page_id,),
            )
        ]

    def publish(self, current, proposed):
        version = current.version + 1
        self.db.execute(
            "INSERT INTO confluence_demo_versions VALUES (?,?,?,?,?)",
            (current.id, version, current.title, proposed, clock()),
        )
        return version


def storage(body):
    if len(body) > MAX_BODY:
        raise WorkflowError("The page exceeds the inspection budget.", 413)
    parser = etree.XMLParser(
        resolve_entities=False, no_network=True, remove_blank_text=False
    )
    try:
        root = etree.fromstring(
            (
                '<axis xmlns:ac="http://atlassian.com/content" '
                'xmlns:ri="http://atlassian.com/resource/identifier">'
                + body
                + "</axis>"
            ).encode(),
            parser,
        )
    except (etree.XMLSyntaxError, UnicodeError) as error:
        raise WorkflowError(
            "This page storage format could not be analyzed safely.", 422
        ) from error
    if len(root) > 3000:
        raise WorkflowError("This page has too many blocks to inspect at once.", 413)
    return root


def text_of(element):
    return (
        " ".join("".join(element.itertext()).split())
        if isinstance(element.tag, str)
        else ""
    )


def sections_of(root):
    sections = [
        {
            "id": -1,
            "title": "Page introduction",
            "level": 0,
            "paragraphs": [],
            "preview": [],
        }
    ]
    for index, child in enumerate(root):
        if not isinstance(child.tag, str):
            continue
        if HEADING.fullmatch(child.tag):
            sections.append(
                {
                    "id": index,
                    "title": text_of(child)[:200] or "Untitled heading",
                    "level": int(child.tag[1]),
                    "paragraphs": [],
                    "preview": [],
                }
            )
        elif (
            child.tag == "p"
            and len(child) == 0
            and 0 < len(child.text or "") <= 8000
            and text_of(child)
        ):
            sections[-1]["paragraphs"].append(
                {"id": index, "text": text_of(child)[:240]}
            )
        if not HEADING.fullmatch(child.tag) and len(sections[-1]["preview"]) < 5:
            if text := text_of(child):
                sections[-1]["preview"].append(text[:400])
    return sections


def proposal_for(page, data):
    operation = data.get("operation")
    value = data.get("text")
    heading = data.get("heading", "")
    if (
        not isinstance(operation, str)
        or operation not in OPERATIONS
        or not isinstance(value, str)
        or not 0 < len(value.strip()) <= 8000
        or not isinstance(heading, str)
        or len(heading.strip()) > 200
        or re.search(
            r"[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]", value + heading
        )
    ):
        raise WorkflowError("Choose a supported change and enter its proposed text.")
    root = storage(page.body)
    if operation == "new_section":
        level = data.get("level")
        if (
            type(level) is not int
            or level not in {2, 3}
            or not heading.strip()
            or len(heading.splitlines()) != 1
        ):
            raise WorkflowError("Choose heading level 2 or 3 and enter a title.")
        etree.SubElement(root, f"h{level}").text = heading.strip()
        start = len(root)
    else:
        section_id = data.get("section")
        sections = sections_of(root)
        selected = next((item for item in sections if item["id"] == section_id), None)
        if type(section_id) is not int or selected is None:
            raise WorkflowError("Choose a section on the current page.")
        if operation == "replace":
            target = data.get("paragraph")
            if (
                type(target) is not int
                or not any(item["id"] == target for item in selected["paragraphs"])
                or len(value.strip().splitlines()) != 1
            ):
                raise WorkflowError(
                    "Choose a plain text paragraph and enter one replacement paragraph."
                )
            if (root[target].text or "").strip() == value.strip():
                raise WorkflowError("Enter text different from the current paragraph.")
            root[target].text = value.strip()
            start = None
        else:
            start = next(
                (item["id"] for item in sections if item["id"] > section_id), len(root)
            )
    if start is not None:
        paragraphs = [line.strip() for line in value.splitlines() if line.strip()]
        if len(paragraphs) > 30:
            raise WorkflowError("Limit each draft to 30 proposed paragraphs.")
        for offset, line in enumerate(paragraphs):
            element = etree.Element("p")
            element.text = line
            root.insert(start + offset, element)
    result = (
        etree.tostring(root, encoding="unicode")
        .split(">", 1)[1]
        .rsplit("</axis>", 1)[0]
    )
    if len(result) > MAX_BODY:
        raise WorkflowError("The proposed page exceeds the inspection budget.", 413)
    return result


def difference(before, after, *, full=False):
    def lines(body):
        result = []
        for child in storage(body):
            content = text_of(child)
            if content:
                if full:
                    content = "".join(child.itertext())
                label = (
                    child.tag.upper() + " · " if HEADING.fullmatch(child.tag) else ""
                )
                result.append(label + content)
        return result

    old, new = lines(before), lines(after)
    edits = SequenceMatcher(None, old, new).get_opcodes()
    changes = []
    for kind, a, b, c, d in edits:
        if kind == "equal":
            continue
        if full:
            changes.append({"before": old[a:b], "after": new[c:d], "limited": False})
            continue
        changes.append(
            {
                "before": [line[:600] for line in old[a:b][:5]],
                "after": [line[:600] for line in new[c:d][:5]],
                "limited": b - a > 5
                or d - c > 5
                or any(len(line) > 600 for line in old[a:b][:5] + new[c:d][:5]),
            }
        )
    return {
        "changes": changes if full else changes[:20],
        "count": len(changes),
        "storageChanged": before != after,
    }


def connection_info(db, demo):
    mode = mode_for(demo)
    if not enabled_for(db):
        return {
            "mode": "disabled",
            "canPublish": False,
            "reason": "Confluence is disabled in Integration availability.",
        }
    if mode == "cloud":
        try:
            cloud_config()
        except WorkflowError as error:
            return {"mode": "disabled", "canPublish": False, "reason": str(error)}
        return {
            "mode": "cloud",
            "canPublish": False,
            "reason": "Approved Cloud page IDs can be read. Publication is available only in the simulator.",
        }
    if mode == "demo":
        return {
            "mode": "demo",
            "canPublish": True,
            "samplePage": DEMO_PAGE,
            "reason": "Fictional pages and publication history are stored locally.",
        }
    return {
        "mode": "disabled",
        "canPublish": False,
        "reason": "Confluence has no enabled provider.",
    }


def draft_summary(row):
    return {
        "id": row["id"],
        "pageId": row["page_id"],
        "pageTitle": row["page_title"],
        "baseVersion": row["base_version"],
        "state": row["state"],
        "revision": row["revision"],
        "createdAt": row["created_at"],
        "approvedAt": row["approved_at"],
        "publishedVersion": row["published_version"],
    }


def register(app, svc):
    prefix = "/api/issues/<issue_key>/confluence"

    def guard(issue_key):
        return svc["require_issue_key"](issue_key) or (
            svc["require_local_csrf"]() if request.method != "GET" else None
        )

    def active(handler):
        @wraps(handler)
        def run(issue_key, **args):
            invalid = guard(issue_key)
            if invalid:
                return invalid
            db = svc["get_db"]()
            try:
                info = connection_info(db, svc["DEMO_MODE"])
                if info["mode"] == "disabled":
                    raise WorkflowError(info["reason"], 503)
                provider = (
                    DemoConfluence(db) if info["mode"] == "demo" else CloudReader()
                )
                if "page_id" in args and not PAGE_ID.fullmatch(args["page_id"]):
                    raise WorkflowError("Enter a numeric Confluence page ID.")
                return handler(db, provider, issue_key, **args)
            except WorkflowError as error:
                return jsonify({"error": str(error)}), error.status
            finally:
                db.close()

        return run

    def payload():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise WorkflowError("Invalid Confluence request.")
        return data

    def lookup(db, provider, issue_key, draft_id):
        row = db.execute(
            """
            SELECT * FROM confluence_drafts WHERE id=? AND issue_key=? AND scope=?
        """,
            (draft_id, issue_key, provider.scope),
        ).fetchone()
        if not row:
            raise WorkflowError(
                "Confluence draft not found for this ticket and provider.", 404
            )
        return row

    def matches(row, page):
        return row["base_version"] == page.version and row["base_hash"] == page.digest

    def change_state(db, row, state, published=None):
        revision = row["revision"] + 1
        stamp = clock()
        db.execute(
            """
            UPDATE confluence_drafts
            SET state=?,revision=?,approved_at=?,published_version=? WHERE id=?
        """,
            (
                state,
                revision,
                stamp if state == "approved" else row["approved_at"],
                published,
                row["id"],
            ),
        )
        db.execute(
            "INSERT INTO confluence_draft_events VALUES (?,?,?,?)",
            (row["id"], revision, state, stamp),
        )

    @app.get(prefix)
    def confluence_config(issue_key):
        invalid = guard(issue_key)
        if invalid:
            return invalid
        db = svc["get_db"]()
        try:
            return jsonify(connection_info(db, svc["DEMO_MODE"]))
        finally:
            db.close()

    @app.get(prefix + "/pages/<page_id>")
    @active
    def confluence_page(db, provider, issue_key, page_id):
        current = provider.read(page_id)
        root = storage(current.body)
        rows = db.execute(
            """
            SELECT id,page_id,page_title,base_version,state,revision,created_at,approved_at,published_version
            FROM confluence_drafts WHERE issue_key=? AND scope=? AND page_id=?
            ORDER BY created_at DESC LIMIT 20
        """,
            (issue_key, provider.scope, page_id),
        ).fetchall()
        return jsonify(
            {
                "page": {
                    "id": current.id,
                    "title": current.title,
                    "version": current.version,
                    "hash": current.digest,
                    "date": current.date,
                },
                "sections": [
                    {**section, "paragraphs": section["paragraphs"][:30]}
                    for section in sections_of(root)[:80]
                ],
                "history": provider.history(page_id),
                "drafts": [draft_summary(row) for row in rows],
                "canPublish": provider.publications,
            }
        )

    @app.get(prefix + "/pages/<page_id>/compare/<int:version>")
    @active
    def confluence_compare(db, provider, issue_key, page_id, version):
        current = provider.read(page_id)
        previous = provider.read(page_id, version)
        return jsonify(
            {
                "fromVersion": previous.version,
                "toVersion": current.version,
                "titleChanged": previous.title != current.title,
                "difference": difference(previous.body, current.body),
            }
        )

    @app.post(prefix + "/pages/<page_id>/drafts")
    @active
    def confluence_create_draft(db, provider, issue_key, page_id):
        data = payload()
        source = provider.read(page_id)
        if (
            type(data.get("baseVersion")) is not int
            or source.version != data["baseVersion"]
            or source.digest != data.get("baseHash")
        ):
            raise WorkflowError(
                "The Confluence page changed. Reload the page and prepare a new draft.",
                409,
            )
        proposed = proposal_for(source, data)
        identifier, stamp = secrets.token_hex(16), clock()
        with db:
            db.execute(
                """INSERT INTO confluence_drafts
                (id,issue_key,scope,page_id,page_title,base_version,base_hash,base_body,proposal,state,revision,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,'draft',1,?)""",
                (
                    identifier,
                    issue_key,
                    provider.scope,
                    source.id,
                    source.title,
                    source.version,
                    source.digest,
                    source.body,
                    proposed,
                    stamp,
                ),
            )
            db.execute(
                "INSERT INTO confluence_draft_events VALUES (?,1,'draft',?)",
                (identifier, stamp),
            )
        return jsonify(
            {"draft": draft_summary(lookup(db, provider, issue_key, identifier))}
        ), 201

    @app.get(prefix + "/drafts/<draft_id>")
    @active
    def confluence_draft(db, provider, issue_key, draft_id):
        row = lookup(db, provider, issue_key, draft_id)
        page = provider.read(row["page_id"])
        events = db.execute(
            "SELECT revision,state,occurred_at FROM confluence_draft_events WHERE draft_id=? ORDER BY revision",
            (draft_id,),
        ).fetchall()
        return jsonify(
            {
                "draft": draft_summary(row),
                "currentVersion": page.version,
                "sourceMatches": matches(row, page),
                "canPublish": provider.publications,
                "difference": difference(row["base_body"], row["proposal"], full=True),
                "events": [dict(event) for event in events],
            }
        )

    @app.post(prefix + "/drafts/<draft_id>/<action>")
    @active
    def confluence_review(db, provider, issue_key, draft_id, action):
        if action not in {"approve", "publish"}:
            raise WorkflowError("Unsupported Confluence review action.", 404)
        if action == "publish" and not provider.publications:
            raise WorkflowError("This provider allows page reads only.", 403)
        data = payload()
        if data.get("confirm") is not True or type(data.get("revision")) is not int:
            raise WorkflowError("Confirm the selected Confluence review action.")
        initial = lookup(db, provider, issue_key, draft_id)
        cloud_page = (
            None if provider.publications else provider.read(initial["page_id"])
        )
        conflict = False
        with db:
            db.execute("BEGIN IMMEDIATE")
            row = lookup(db, provider, issue_key, draft_id)
            if row["state"] == "published" and action == "publish":
                return jsonify({"draft": draft_summary(row)})
            expected = "draft" if action == "approve" else "approved"
            if row["state"] != expected or row["revision"] != data["revision"]:
                raise WorkflowError(
                    "The draft changed or still requires approval. Reload the review.",
                    409,
                )
            current = cloud_page or provider.read(row["page_id"])
            if not matches(row, current):
                change_state(db, row, "conflict")
                conflict = True
            elif action == "approve":
                change_state(db, row, "approved")
            else:
                number = provider.publish(current, row["proposal"])
                change_state(db, row, "published", published=number)
        if conflict:
            raise WorkflowError(
                "The Confluence page changed. Prepare a new draft against the current version.",
                409,
            )
        return jsonify(
            {"draft": draft_summary(lookup(db, provider, issue_key, draft_id))}
        )
