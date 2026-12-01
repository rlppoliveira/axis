"""Deterministic release impact and guide audit for the shared Word workflow."""

import json
import re
from collections import Counter, defaultdict
from urllib.parse import quote

from documentation_intelligence import (
    assess,
    fingerprint,
    jira_evidence_fields,
    source_fingerprint,
    source_from_fields,
)
from proposal_quality import coverage, guide_source_text, requirements

PROJECT = re.compile(r"[A-Z][A-Z0-9_]{0,39}")
VERSION = re.compile(r"[1-9]\d{0,19}")
ISSUE = re.compile(r"[A-Z][A-Z0-9_]*-\d+")
MAX_RELEASE_ISSUES = 100
PAGE_SIZE = 25
MAX_AUDIT_FINDINGS = 120
NEGATED = re.compile(r"\b(?:not|cannot|never|não|nunca|proibid[oa])\b", re.IGNORECASE)
OUTDATED = re.compile(
    r"\b(?:no longer|removed|replaced|superseded|já não|deixou de|substituíd[oa]|removid[oa])\b",
    re.IGNORECASE,
)
PRODUCTION = re.compile(
    r"\b(?:deployed|verified|released|live|available|disponível|implementad[oa]|verificad[oa])"
    r"\s+(?:in|to|em)\s+(?:production|produção)\b",
    re.IGNORECASE,
)


class ReleaseDataError(RuntimeError):
    """The Jira provider returned inconsistent release data."""


def release_versions(svc, project):
    if not isinstance(project, str) or not PROJECT.fullmatch(project):
        raise ValueError("Choose a valid Jira project.")
    preferences = svc["workspace_preferences"]() or {}
    if any(
        item["key"] == project and item["mode"] == "excluded"
        for item in preferences.get("projects", [])
    ):
        raise PermissionError("This project is excluded in Workspace settings.")
    rows = svc["jira_api_get"](f"project/{quote(project)}/versions")
    if not isinstance(rows, list):
        raise ReleaseDataError("Jira returned an invalid release list.")
    result = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        identifier = str(row.get("id", ""))
        if not VERSION.fullmatch(identifier) or not isinstance(row.get("name"), str):
            continue
        result.append(
            {
                "id": identifier,
                "name": row["name"][:200],
                "jiraReleased": row.get("released") is True,
                "archived": row.get("archived") is True,
                "releaseDate": str(row.get("releaseDate") or "")[:32],
            }
        )
    return result


def release_snapshot(
    svc, project, version_id, *, with_evidence, all_members=False, selected=()
):
    if not isinstance(version_id, str) or not VERSION.fullmatch(version_id):
        raise ValueError("Choose a valid Jira version.")
    release = next(
        (item for item in release_versions(svc, project) if item["id"] == version_id),
        None,
    )
    if not release:
        raise LookupError("This version is unavailable for the selected project.")
    fields_requested = ["project", "fixVersions", "status", "updated", "summary"]
    if with_evidence:
        fields_requested.extend(
            field for field in jira_evidence_fields() if field not in fields_requested
        )
    params = {
        "jql": f'project = "{project}" AND fixVersion = {version_id} ORDER BY key ASC',
        "fields": ",".join(fields_requested),
        "maxResults": PAGE_SIZE,
    }
    members, seen_keys, seen_cursors = [], set(), set()
    truncated = False
    while True:
        page = svc["jira_api_get"]("search/jql", params)
        if not isinstance(page, dict) or not isinstance(page.get("issues"), list):
            raise ReleaseDataError("Jira returned an invalid release issue page.")
        cursor = page.get("nextPageToken")
        for issue in page["issues"]:
            if not all_members and len(members) == MAX_RELEASE_ISSUES:
                truncated = True
                break
            if not isinstance(issue, dict) or not isinstance(issue.get("fields"), dict):
                raise ReleaseDataError("Jira returned an invalid release issue.")
            key, fields = issue.get("key"), issue["fields"]
            issue_project, versions = fields.get("project"), fields.get("fixVersions")
            if (
                not isinstance(key, str)
                or not ISSUE.fullmatch(key)
                or key in seen_keys
                or not isinstance(issue_project, dict)
                or issue_project.get("key") != project
                or not isinstance(versions, list)
                or any(not isinstance(version, dict) for version in versions)
                or not any(str(item.get("id")) == version_id for item in versions)
            ):
                raise ReleaseDataError(
                    "A Jira result did not match the selected version and project."
                )
            seen_keys.add(key)
            status = fields.get("status")
            status_name = status.get("name") if isinstance(status, dict) else None
            member = {
                "key": key,
                "summary": svc["jira_description_text"](fields.get("summary"))[:200],
                "workflowStatus": status_name[:100]
                if isinstance(status_name, str) and status_name
                else "Unknown",
            }
            if with_evidence:
                member["source"] = source_from_fields(svc, key, fields)
            members.append(member)
        if page.get("isLast") is False and not cursor:
            raise ReleaseDataError("Jira did not supply the next release page token.")
        if not all_members and (truncated or len(members) >= MAX_RELEASE_ISSUES):
            truncated |= page.get("isLast") is not True and bool(cursor)
            break
        if page.get("isLast") is True or not cursor:
            break
        if not isinstance(cursor, str) or cursor in seen_cursors:
            raise ReleaseDataError("Jira returned an invalid release pagination token.")
        seen_cursors.add(cursor)
        params["nextPageToken"] = cursor
    for key in selected:
        if key in seen_keys or not truncated:
            continue
        issue = svc["jira_api_get"](f"issue/{quote(key)}", {"fields": params["fields"]})
        fields = issue.get("fields") or {}
        if (fields.get("project") or {}).get("key") != project or not any(
            str(item.get("id")) == version_id
            for item in fields.get("fixVersions") or []
        ):
            continue
        member = {
            "key": key,
            "summary": svc["jira_description_text"](fields.get("summary"))[:200],
            "workflowStatus": (fields.get("status") or {}).get("name") or "Unknown",
        }
        if with_evidence:
            member["source"] = source_from_fields(svc, key, fields)
        members.append(member)
    return {
        "project": project,
        "release": release,
        "members": members,
        "truncated": truncated,
    }


def release_fingerprint(snapshot):
    return fingerprint(
        [
            snapshot["project"],
            snapshot["release"],
            snapshot["truncated"],
            [
                (
                    item["key"],
                    item["workflowStatus"],
                    source_fingerprint(item["source"]),
                )
                for item in snapshot["members"]
            ],
        ]
    )


def release_impact(snapshot, structure, selected_reports, tokenize):
    by_section = defaultdict(list)
    members = []
    for item in snapshot["members"]:
        key = item["key"]
        report = selected_reports.get(key)
        impact = (
            json.loads(report["report"])
            if report
            else assess(structure, item["source"]["evidence"], tokenize)
        )
        targets = [
            {"id": hit["sectionId"], "title": hit["sectionTitle"]}
            for hit in impact["candidates"]
        ]
        members.append(
            {
                "key": key,
                "summary": item["summary"],
                "workflowStatus": item["workflowStatus"],
                "selected": report is not None,
                "matchingSections": targets,
                "sourceLimited": bool(item["source"]["limitedFields"]),
            }
        )
        for target in targets:
            by_section[(target["id"], target["title"])].append(key)
    return {
        "kind": "release",
        "project": snapshot["project"],
        "release": snapshot["release"],
        "truncated": snapshot["truncated"],
        "windowSize": MAX_RELEASE_ISSUES,
        "members": members,
        "sharedSections": [
            {"id": identifier, "title": title, "issueKeys": keys}
            for (identifier, title), keys in by_section.items()
            if len(keys) > 1
        ],
    }


def guide_audit(structure, evidence, tokenize):
    sections = structure["sections"]
    by_id = {section["id"]: section for section in sections}
    has_content, headings, repeated = set(), defaultdict(list), defaultdict(list)
    blocks = []
    counts, findings, seen = Counter(), [], set()

    def record(kind, section, block=None, excerpt="", note="", key="", proof=""):
        identity = (kind, section["id"], block, key, proof)
        if identity in seen:
            return
        seen.add(identity)
        counts[kind] += 1
        if len(findings) < MAX_AUDIT_FINDINGS:
            findings.append(
                {
                    "kind": kind,
                    "sectionId": section["id"],
                    "sectionTitle": section["title"],
                    "blockIndex": block,
                    "excerpt": excerpt[:350],
                    "note": note,
                    "issueKey": key,
                    "evidence": proof[:450],
                }
            )

    for section in sections:
        for block in section["blocks"]:
            text = block["text"].strip()
            if not text:
                continue
            has_content.add(section["id"])
            if block["kind"] in {"paragraph", "table"}:
                blocks.append((section, block, tokenize(text)))
                if PRODUCTION.search(text):
                    record(
                        "Production wording to verify",
                        section,
                        block["index"],
                        text,
                        "Check for a dated production verification record for this wording.",
                    )
            normalized = " ".join(text.casefold().split())
            if block["kind"] == "paragraph" and len(normalized) >= 24:
                repeated[normalized].append((section, block))
        if section["level"]:
            parent = by_id[section["parentId"]]
            headings[
                (
                    parent["id"],
                    section["level"],
                    " ".join(section["title"].casefold().split()),
                )
            ].append(section)
            if section["level"] > parent["level"] + 1:
                record(
                    "Heading level jump",
                    section,
                    excerpt=section["title"],
                    note=f"Heading {section['level']} follows a level {parent['level']} parent.",
                )
    for section in reversed(sections):
        if section["id"] in has_content and section["parentId"] is not None:
            has_content.add(section["parentId"])
    for section in sections:
        if section["level"] and section["id"] not in has_content:
            record(
                "Empty section",
                section,
                excerpt=section["title"],
                note="The section and its subheadings contain no visible text.",
            )
    for group in headings.values():
        if len(group) > 1:
            for section in group:
                record(
                    "Repeated heading",
                    section,
                    excerpt=section["title"],
                    note="This heading is repeated under the same parent.",
                )
    for group in repeated.values():
        if len(group) > 1:
            for section, block in group:
                record(
                    "Repeated paragraph",
                    section,
                    block["index"],
                    block["text"],
                    f"This exact normalized paragraph appears {len(group)} times.",
                )

    checked_requirements = 0
    for source in evidence:
        excerpts = [
            {**item, "text": guide_source_text(item["text"])}
            for item in source["evidence"]
        ]
        summary = " ".join(
            item["text"] for item in excerpts if item["label"] == "Summary"
        )
        source_rules = requirements(
            excerpts, summary, " ".join(item["text"] for item in excerpts)
        )
        checked_requirements += len(source_rules)
        for rule in source_rules:
            phrase = rule["text"]
            words = tokenize(phrase)
            strongest = sorted(
                (
                    (len(words & terms), section, block, terms)
                    for section, block, terms in blocks
                    if words & terms
                ),
                key=lambda item: -item[0],
            )[:8]
            compatible = False
            for overlap, section, block, terms in strongest:
                text = block["text"]
                similarity = overlap / max(1, len(words | terms))
                conflicting = bool(NEGATED.search(text)) != bool(NEGATED.search(phrase))
                if similarity >= 0.65 and conflicting:
                    record(
                        "Possible contradiction",
                        section,
                        block["index"],
                        text,
                        "Similar wording differs in negation. Check the business rule.",
                        source["issueKey"],
                        phrase,
                    )
                    continue
                if similarity >= 0.65 and OUTDATED.search(phrase):
                    record(
                        "Possibly outdated wording",
                        section,
                        block["index"],
                        text,
                        "The Jira evidence describes a removal or replacement.",
                        source["issueKey"],
                        phrase,
                    )
                    continue
                if not coverage([rule], text)["missing"]:
                    compatible = True
            if not compatible:
                target = strongest[0][1] if strongest else sections[0]
                record(
                    "Potential evidence gap",
                    target,
                    note="No inspected passage met the textual coverage check.",
                    key=source["issueKey"],
                    proof=phrase,
                )
    return {
        "kind": "audit",
        "findings": findings,
        "findingCounts": dict(counts),
        "findingCount": sum(counts.values()),
        "sectionsExamined": len(sections),
        "textBlocksExamined": len(blocks),
        "requirementsChecked": checked_requirements,
        "issuesChecked": len(evidence),
    }
