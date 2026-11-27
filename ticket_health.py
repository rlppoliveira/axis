"""Deterministic ticket health, independent of AI and external writes."""

from datetime import datetime, timezone, date
import re


def evaluate_health(fields, tracking, documentation, rules):
    checks = []

    def add(name, state, reason, action):
        checks.append(dict(name=name, state=state, reason=reason, action=action))

    description = fields.get("description")
    text = str(description or "")
    if rules["description"]:
        add(
            "Description",
            "pass" if description else "attention",
            "Description is available." if description else "Description is missing.",
            "Add the business objective and scope.",
        )
    if rules["acceptance"]:
        criteria = fields.get("_acceptance") or re.search(
            r"acceptance criteria|crit[eé]rios de aceita", text, re.I
        )
        add(
            "Acceptance criteria",
            "pass" if criteria else "unknown",
            "Acceptance criteria found."
            if criteria
            else "No structured acceptance criteria detected; review the original description.",
            "Confirm the acceptance criteria with the team.",
        )
    add(
        "Assignee",
        "pass" if fields.get("assignee") else "attention",
        "Assignee is set." if fields.get("assignee") else "Ticket has no assignee.",
        "Assign an owner.",
    )
    try:
        updated = datetime.fromisoformat(
            fields.get("updated", "").replace("Z", "+00:00")
        )
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=timezone.utc)
        stale = (datetime.now(timezone.utc) - updated).days >= rules["staleDays"]
        add(
            "Recent activity",
            "attention" if stale else "pass",
            f"No update within {rules['staleDays']} days."
            if stale
            else "Recent update available.",
            "Check progress with the owner.",
        )
    except (ValueError, TypeError):
        add(
            "Recent activity",
            "unknown",
            "Last update is unavailable.",
            "Refresh Jira data.",
        )
    if "issuelinks" not in fields:
        add(
            "Blockers",
            "unknown",
            "Jira dependency information is unavailable.",
            "Check dependencies in Jira.",
        )
    else:
        blockers = [
            link.get("inwardIssue")
            for link in fields["issuelinks"]
            if "blocked by" in (link.get("type", {}).get("inward", "")).lower()
            and link.get("inwardIssue")
        ]
        active = [
            item
            for item in blockers
            if (
                (item.get("fields", {}).get("status") or {}).get("statusCategory") or {}
            ).get("key")
            not in {"done", None}
        ]
        unknown = any(
            not (
                (item.get("fields", {}).get("status") or {}).get("statusCategory") or {}
            ).get("key")
            for item in blockers
        )
        add(
            "Blockers",
            "risk" if active else "unknown" if unknown else "pass",
            f"{len(active)} unresolved blocking issue(s)."
            if active
            else "Blocker status incomplete."
            if unknown
            else "No unresolved blockers returned.",
            "Review blocking issues.",
        )
    followup = tracking.get("follow_up_date")
    if followup:
        try:
            overdue = date.fromisoformat(followup) <= datetime.now(timezone.utc).date()
        except ValueError:
            overdue = False
        add(
            "Follow-up",
            "attention" if overdue else "pass",
            f"Follow-up scheduled for {followup}.",
            "Complete or reschedule the follow-up.",
        )
    if documentation:
        add(
            "Documentation",
            "pass" if documentation.get("state") == "documented" else "attention",
            "Documentation is marked documented."
            if documentation.get("state") == "documented"
            else "Documentation work is pending.",
            "Review the linked documentation; do not assume it is outdated.",
        )
    state = (
        "At Risk"
        if any(c["state"] == "risk" for c in checks)
        else "Needs Attention"
        if any(c["state"] == "attention" for c in checks)
        else "Unknown"
        if any(c["state"] == "unknown" for c in checks)
        else "Healthy"
    )
    action = (
        next((c["action"] for c in checks if c["state"] == "risk"), None)
        or next((c["action"] for c in checks if c["state"] == "attention"), None)
        or next(
            (c["action"] for c in checks if c["state"] == "unknown"),
            "No action required by the configured checks.",
        )
    )
    return dict(
        status=state,
        checks=checks,
        nextAction=action,
        source="Deterministic rules; no AI",
    )
