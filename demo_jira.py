"""Local Jira-shaped adapter. No network calls, tokens or Atlassian account.

Supports the subset of JQL emitted by app.py. Unsupported queries fail rather
than silently returning data outside the requested project/person scope.
"""

import json
import os
import re
import sqlite3
from copy import deepcopy
from datetime import datetime, timezone
from html import escape
from pathlib import Path
from uuid import uuid4

SITE_URL = "https://jira-demo.invalid"
ROOT = Path(__file__).resolve().parent
DEMO_DATABASE_PATH = Path(
    os.getenv("JIRA_DEMO_DB_PATH", ROOT / "local-data" / "jira-demo.sqlite3")
)
STATUSES = [
    "Open",
    "Groomed",
    "In Development",
    "In QA Testing",
    "Ready for UAT",
    "Ready for PROD",
    "Blocked /On Hold",
    "Done",
    "Canceled",
]
VIEWER = {
    "accountId": "demo-alex",
    "displayName": "Alex Martins",
    "active": True,
    "accountType": "atlassian",
}


class JiraWriteUncertainError(RuntimeError):
    pass


def _status(name):
    category = (
        "done"
        if name in {"Done", "Canceled"}
        else "new"
        if name in {"Open", "Groomed"}
        else "indeterminate"
    )
    return {"name": name, "statusCategory": {"key": category}}


def _document(text):
    return {
        "type": "doc",
        "version": 1,
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": line}]}
            for line in text.splitlines()
        ],
    }


def _text(value):
    if isinstance(value, dict):
        return value.get("text", "") + " ".join(
            _text(item) for item in value.get("content", [])
        )
    return ""


def _seed():
    people = [
        VIEWER,
        {
            "accountId": "demo-ines",
            "displayName": "Inês Costa",
            "active": True,
            "accountType": "atlassian",
        },
        {
            "accountId": "demo-tiago",
            "displayName": "Tiago Silva",
            "active": True,
            "accountType": "atlassian",
        },
    ]
    projects = [
        {"key": "ORBIT", "name": "Portal de pedidos (fictício)"},
        {"key": "NOVA", "name": "Relatórios (fictício)"},
    ]
    rows = [
        ("ORBIT-101", "Portal de pedidos", "In Development", 0, 1, "Epic", None, True),
        (
            "ORBIT-102",
            "Validação de pedidos",
            "In QA Testing",
            1,
            0,
            "Story",
            "ORBIT-101",
            True,
        ),
        (
            "ORBIT-103",
            "Guardar rascunhos de pedidos",
            "Open",
            0,
            1,
            "Story",
            "ORBIT-101",
            True,
        ),
        (
            "ORBIT-104",
            "Rever mensagens de erro",
            "Groomed",
            2,
            0,
            "Sub-task",
            "ORBIT-102",
            False,
        ),
        ("ORBIT-105", "Exportação de pedidos", "Done", 1, 0, "Story", None, True),
        ("NOVA-201", "Relatório mensal", "Ready for UAT", 2, 0, "Story", None, True),
        (
            "NOVA-202",
            "Corrigir totais duplicados",
            "Blocked /On Hold",
            0,
            1,
            "Bug",
            None,
            False,
        ),
        (
            "NOVA-203",
            "Filtros por departamento",
            "In Development",
            2,
            1,
            "Story",
            None,
            True,
        ),
        ("NOVA-204", "Data da última atualização", "Done", 0, 2, "Story", None, True),
    ]
    issues = {}
    for index, (key, summary, status, assignee, ba, kind, parent, docs) in enumerate(
        rows
    ):
        description = f"{summary}.\nO utilizador deve conseguir consultar os dados do seu departamento. Apenas administradores podem alterar as configurações. A operação deve apresentar uma mensagem de confirmação."
        fields = {
            "summary": summary,
            "status": _status(status),
            "project": next(p for p in projects if key.startswith(p["key"] + "-")),
            "assignee": people[assignee],
            "customfield_10127": people[ba],
            "reporter": people[assignee],
            "issuetype": {"name": kind, "subtask": kind == "Sub-task"},
            "priority": {"name": "High" if index % 3 == 1 else "Medium"},
            "labels": ["documentation"] if docs else [],
            "created": "2026-11-01T09:00:00+00:00",
            "updated": f"2026-11-{23 - index:02}T10:00:00+00:00",
            "description": _document(description),
            "attachment": [],
            "customfield_10020": [
                {"id": 24, "name": "Sprint Demo 24", "state": "active"}
            ],
            "parent": {"key": parent} if parent else None,
            "subtasks": [],
        }
        issues[key] = {
            "key": key,
            "fields": fields,
            "renderedFields": {
                "description": "<p>"
                + escape(description).replace("\n", "</p><p>")
                + "</p>"
            },
            "comments": [
                {
                    "id": f"seed-{index}",
                    "body": _document(
                        "Comentário fictício: critérios revistos pela equipa."
                    ),
                    "author": people[ba],
                    "created": "2026-11-12T09:00:00+00:00",
                }
            ],
            "history": []
            if status == "Open"
            else [
                {
                    "created": fields["updated"],
                    "items": [
                        {"field": "status", "fromString": "Open", "toString": status}
                    ],
                }
            ],
        }
    return {"people": people, "projects": projects, "issues": issues}


def _connect():
    DEMO_DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DEMO_DATABASE_PATH, timeout=15)
    db.execute(
        "CREATE TABLE IF NOT EXISTS jira_demo (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)"
    )
    db.execute("INSERT OR IGNORE INTO jira_demo VALUES (1, ?)", (json.dumps(_seed()),))
    db.commit()
    return db


def _load(db):
    return json.loads(db.execute("SELECT body FROM jira_demo WHERE id=1").fetchone()[0])


def _read():
    db = _connect()
    try:
        return _load(db)
    finally:
        db.close()


def _issue(state, key):
    if key not in state["issues"]:
        raise RuntimeError(f"Demo ticket {key} does not exist.")
    return state["issues"][key]


def _related(issue):
    return {
        "key": issue["key"],
        "fields": {
            key: deepcopy(issue["fields"][key])
            for key in ("summary", "status", "issuetype")
        },
    }


DEMO_RELEASES = {
    "ORBIT": [
        {
            "id": "10001",
            "name": "2026.12",
            "released": False,
            "releaseDate": "2026-12-15",
        },
        {
            "id": "10002",
            "name": "2026.11",
            "released": True,
            "releaseDate": "2026-11-15",
        },
    ]
}
DEMO_RELEASE_MEMBERS = {
    "10001": {"ORBIT-102", "ORBIT-103", "ORBIT-105"},
    "10002": {"ORBIT-101"},
}


def _versions_for(issue):
    if "fixVersions" in issue["fields"]:
        return issue["fields"]["fixVersions"]
    project = issue["fields"]["project"]["key"]
    return [
        version
        for version in DEMO_RELEASES.get(project, [])
        if issue["key"] in DEMO_RELEASE_MEMBERS[version["id"]]
    ]


def _detail(state, issue):
    result = deepcopy(issue)
    result["fields"]["fixVersions"] = deepcopy(_versions_for(issue))
    result.pop("comments", None)
    result.pop("history", None)
    parent = result["fields"].get("parent")
    if parent:
        result["fields"]["parent"] = _related(_issue(state, parent["key"]))
    result["fields"]["subtasks"] = [
        _related(child)
        for child in state["issues"].values()
        if (child["fields"].get("parent") or {}).get("key") == issue["key"]
        and child["fields"]["issuetype"]["subtask"]
    ]
    return result


def _matches(jql):
    query = re.split(r"\s+ORDER\s+BY\s+", jql, flags=re.IGNORECASE)[0]
    pattern = re.compile(
        r'\s*(currentUser\(\)|"(?:[^"\\]|\\.)*"|>=|=|[(),]|\d+|[A-Za-z_][A-Za-z0-9_\[\]]*)'
    )
    tokens, offset = [], 0
    while offset < len(query):
        if not query[offset:].strip():
            break
        match = pattern.match(query, offset)
        if not match:
            raise RuntimeError("Unsupported demo JQL.")
        tokens.append(match.group(1))
        offset = match.end()
    position = 0

    def take(expected=None):
        nonlocal position
        if position >= len(tokens):
            raise RuntimeError("Incomplete demo JQL.")
        token = tokens[position]
        position += 1
        if expected is not None and token.upper() != expected:
            raise RuntimeError("Unsupported demo JQL.")
        return token

    def peek(value):
        return position < len(tokens) and tokens[position].upper() == value

    def literal():
        token = take()
        if token == "currentUser()":
            return VIEWER["accountId"]
        if token.startswith('"'):
            return json.loads(token)
        if token.isdecimal():
            return token
        raise RuntimeError("Unsupported demo JQL value.")

    def primary():
        if peek("("):
            take("(")
            result = disjunction()
            take(")")
            return result
        field, operator = take(), take().upper()
        if field not in {
            "assignee",
            "reporter",
            "cf[10127]",
            "project",
            "parent",
            "created",
            "fixVersion",
        }:
            raise RuntimeError("Unsupported demo JQL field.")
        if operator == "IN":
            take("(")
            values = [literal()]
            while peek(","):
                take(",")
                values.append(literal())
            take(")")
        elif operator in {"=", ">="}:
            values = [literal()]
        else:
            raise RuntimeError("Unsupported demo JQL operator.")

        def evaluate(issue):
            fields = issue["fields"]
            if field == "fixVersion":
                return any(
                    str(version["id"]) in values for version in _versions_for(issue)
                )
            value = fields.get("customfield_10127" if field == "cf[10127]" else field)
            if isinstance(value, dict):
                value = (
                    value.get("key")
                    if field in {"parent", "project"}
                    else value.get("accountId")
                )
            return isinstance(value, str) and (
                value >= values[0] if operator == ">=" else value in values
            )

        return evaluate

    def conjunction():
        result = primary()
        while peek("AND"):
            take("AND")
            left, right = result, primary()
            result = lambda issue, left=left, right=right: left(issue) and right(issue)
        return result

    def disjunction():
        result = conjunction()
        while peek("OR"):
            take("OR")
            left, right = result, conjunction()
            result = lambda issue, left=left, right=right: left(issue) or right(issue)
        return result

    result = disjunction()
    if position != len(tokens):
        raise RuntimeError("Unsupported trailing demo JQL.")
    return result


def _page(items, params, key="values"):
    try:
        start = max(0, int(params.get("startAt", 0)))
        size = min(100, max(1, int(params.get("maxResults", 100))))
    except (TypeError, ValueError) as error:
        raise RuntimeError("Invalid demo pagination.") from error
    return {
        key: items[start : start + size],
        "startAt": start,
        "maxResults": size,
        "total": len(items),
        "isLast": start + size >= len(items),
    }


def connection_status():
    return {
        "connected": True,
        "configured": False,
        "demoMode": True,
        "mode": "demo",
        "siteUrl": SITE_URL,
        "displayName": VIEWER["displayName"],
        "accountId": VIEWER["accountId"],
        "canPublishComments": True,
        "canReadSprints": True,
        "notice": "Dados fictícios. Comentários e mudanças de estado são simulados localmente.",
    }


def oauth_configured():
    return False


def authorization_url(*args, **kwargs):
    raise RuntimeError("Demo mode does not use Atlassian authentication.")


def complete_authorization(*args, **kwargs):
    raise RuntimeError("Demo mode does not use Atlassian authentication.")


def disconnect():
    # There is no account/token to revoke in an offline workspace.
    return None


def jira_api_get(path, params=None):
    params = params or {}
    state = _read()
    versions = re.fullmatch(r"project/([A-Z][A-Z0-9_]*)/versions", path)
    if versions:
        if not any(
            issue["fields"]["project"]["key"] == versions[1]
            for issue in state["issues"].values()
        ):
            raise RuntimeError("Unknown demo project.")
        return deepcopy(DEMO_RELEASES.get(versions[1], []))
    edit = re.fullmatch(r"issue/([A-Z][A-Z0-9_]*-\d+)/editmeta", path)
    if edit:
        _issue(state, edit[1])

        def field(name, kind, required=False, values=None):
            value = {
                "name": name,
                "schema": {"type": kind},
                "required": required,
                "operations": ["set"],
            }
            if values is not None:
                value["allowedValues"] = values
            return value

        return {
            "fields": {
                "summary": field("Summary", "string", True),
                "description": {
                    **field("Description", "string"),
                    "schema": {"type": "string", "system": "description"},
                },
                "assignee": field("Assignee", "user", values=state["people"]),
                "reporter": field("Reporter", "user", True, state["people"]),
                "customfield_10127": field("BA", "user", values=state["people"]),
                "priority": field(
                    "Priority",
                    "priority",
                    values=[
                        {"id": name, "name": name} for name in ["Low", "Medium", "High"]
                    ],
                ),
                "labels": {
                    **field("Labels", "array"),
                    "schema": {"type": "array", "items": "string"},
                },
                "duedate": field("Due date", "date"),
            }
        }
    if path == "myself":
        return deepcopy(VIEWER)
    if path == "mypermissions":
        _issue(state, params.get("issueKey"))
        return {
            "permissions": {
                name: {"havePermission": True}
                for name in params.get("permissions", "").split(",")
            }
        }
    if path == "project/search":
        return _page(sorted(state["projects"], key=lambda p: p["name"]), params)
    if path == "user/viewissue/search":
        query = params.get("query", "").casefold()
        project = params.get("projectKey")
        visible = {
            person["accountId"]
            for issue in state["issues"].values()
            if issue["fields"]["project"]["key"] == project
            for person in (
                issue["fields"]["assignee"],
                issue["fields"]["reporter"],
                issue["fields"]["customfield_10127"],
            )
        }
        return [
            p
            for p in state["people"]
            if p["accountId"] in visible and query in p["displayName"].casefold()
        ]
    if path == "search/jql":
        jql = params.get("jql", "")
        matches = _matches(jql)
        issues = [issue for issue in state["issues"].values() if matches(issue)]
        by_key = bool(re.search(r"ORDER BY key", jql, re.IGNORECASE))
        issues.sort(
            key=lambda i: i["key"] if by_key else i["fields"]["updated"],
            reverse=bool(re.search(r"DESC\s*$", jql, re.IGNORECASE)),
        )
        page = _page(
            issues, {**params, "startAt": params.get("nextPageToken", 0)}, "issues"
        )
        page["issues"] = [_detail(state, i) for i in page["issues"]]
        page["nextPageToken"] = (
            None if page["isLast"] else str(page["startAt"] + page["maxResults"])
        )
        return page
    match = re.fullmatch(
        r"issue/([A-Z][A-Z0-9_]*-\d+)(?:/(comment|changelog|transitions))?", path
    )
    if not match:
        raise RuntimeError(f"Unsupported demo endpoint: {path}")
    issue = _issue(state, match[1])
    if match[2] == "comment":
        comments = sorted(
            issue["comments"],
            key=lambda c: c["created"],
            reverse=params.get("orderBy") == "-created",
        )
        return _page(
            [
                {**c, "renderedBody": "<p>" + escape(_text(c["body"])) + "</p>"}
                for c in comments
            ],
            params,
            "comments",
        )
    if match[2] == "changelog":
        return _page(issue["history"], params)
    if match[2] == "transitions":
        return {
            "transitions": [
                {"id": str(index + 1), "name": status, "to": _status(status)}
                for index, status in enumerate(STATUSES)
                if status != issue["fields"]["status"]["name"]
            ]
        }
    return _detail(state, issue)


def _write(key, action):
    db = _connect()
    try:
        db.execute("BEGIN IMMEDIATE")
        state = _load(db)
        result = action(_issue(state, key))
        db.execute("UPDATE jira_demo SET body=? WHERE id=1", (json.dumps(state),))
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def jira_api_post_comment(issue_key, body):
    def add(issue):
        now = datetime.now(timezone.utc).isoformat()
        comment = {
            "id": uuid4().hex,
            "body": deepcopy(body),
            "author": VIEWER,
            "created": now,
        }
        issue["comments"].append(comment)
        issue["fields"]["updated"] = now
        return deepcopy(comment)

    return _write(issue_key, add)


def jira_api_edit_issue(issue_key, fields):
    metadata = jira_api_get(f"issue/{issue_key}/editmeta")["fields"]

    def edit(issue):
        changes = []

        def display(value):
            if isinstance(value, dict):
                return value.get("displayName") or value.get("name") or _text(value)
            if isinstance(value, list):
                return ", ".join(str(item) for item in value)
            return "" if value is None else str(value)

        for key, value in fields.items():
            if key not in metadata:
                raise RuntimeError("This field is not editable.")
            choices = metadata[key].get("allowedValues")
            if value is not None and choices:
                identity = (
                    "accountId" if metadata[key]["schema"]["type"] == "user" else "id"
                )
                value = next(
                    (
                        choice
                        for choice in choices
                        if choice.get(identity) == value.get(identity)
                    ),
                    None,
                )
                if value is None:
                    raise RuntimeError("The selected value is not available.")
            previous = issue["fields"].get(key)
            if previous != value:
                changes.append(
                    {
                        "field": key,
                        "fromString": display(previous),
                        "toString": display(value),
                    }
                )
            issue["fields"][key] = deepcopy(value)
        issue["fields"]["updated"] = datetime.now(timezone.utc).isoformat()
        if changes:
            issue["history"].append(
                {
                    "id": uuid4().hex,
                    "created": issue["fields"]["updated"],
                    "author": deepcopy(VIEWER),
                    "items": changes,
                }
            )
        if "description" in fields:
            issue["renderedFields"]["description"] = (
                "<p>" + escape(_text(fields["description"])) + "</p>"
            )

    _write(issue_key, edit)


def jira_api_post_transition(issue_key, transition_id):
    if str(transition_id) not in {str(index + 1) for index in range(len(STATUSES))}:
        raise RuntimeError("Unknown demo transition.")
    target = STATUSES[int(transition_id) - 1]

    def transition(issue):
        previous = issue["fields"]["status"]["name"]
        if previous == target:
            raise RuntimeError("The demo ticket is already in that status.")
        now = datetime.now(timezone.utc).isoformat()
        issue["fields"]["status"] = _status(target)
        issue["fields"]["updated"] = now
        issue["history"].append(
            {
                "created": now,
                "items": [
                    {"field": "status", "fromString": previous, "toString": target}
                ],
            }
        )

    return _write(issue_key, transition)


def jira_api_get_image(attachment_id):
    raise RuntimeError("The demo fixtures do not include image attachments.")
