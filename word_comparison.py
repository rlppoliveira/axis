"""Conservative structural comparison of three main-story Word versions."""

import re
from collections import Counter
from difflib import SequenceMatcher

from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph


SKIP = {qn("w:del"), qn("w:moveFrom")}
WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
PARA_ID = "{http://schemas.microsoft.com/office/word/2010/wordml}paraId"
P_FORMAT = {
    "pStyle",
    "numPr",
    "jc",
    "spacing",
    "ind",
    "keepNext",
    "keepLines",
    "pageBreakBefore",
    "shd",
    "pBdr",
}
R_FORMAT = {
    "rStyle",
    "b",
    "i",
    "u",
    "color",
    "highlight",
    "sz",
    "rFonts",
    "strike",
    "vertAlign",
    "caps",
}
RULE = re.compile(
    r"\b(?:only|apenas|somente|must|shall|cannot|deve[m]?|obrigat[óo]ri[oa]s?|proibid[oa]s?|"
    r"permission|permiss[ãa]o|unless|except|exceto|before|after|antes|depois|"
    r"\d+\s+(?:days?|hours?|minutes?|dias?|horas?|minutos?))\b",
    re.I,
)


def visible(node):
    return not any(parent.tag in SKIP for parent in node.iterancestors())


def text_of(paragraph):
    return " ".join(raw_text(paragraph).split())


def raw_text(paragraph):
    return "".join(
        node.text or "" if node.tag == qn("w:t") else " "
        for node in paragraph.iter(qn("w:t"), qn("w:tab"), qn("w:br"))
        if visible(node)
    )


def direct_format(element, names):
    if element is None:
        return ()
    return tuple(
        sorted(
            (
                child.tag,
                tuple(sorted(child.attrib.items())),
                tuple((sub.tag, tuple(sorted(sub.attrib.items()))) for sub in child),
            )
            for child in element
            if isinstance(child.tag, str) and child.tag.removeprefix(WORD_NS) in names
        )
    )


def structure(document):
    from documentation_intelligence import heading_level

    result, outline = [], []
    for paragraph in document.element.body.iter(qn("w:p")):
        if not visible(paragraph) or not (text := text_of(paragraph)):
            continue
        level = heading_level(Paragraph(paragraph, document)) or 0
        table = any(parent.tag == qn("w:tc") for parent in paragraph.iterancestors())
        if level and not table:
            while outline and outline[-1][0] >= level:
                outline.pop()
        path = tuple(title for _, title in outline)
        result.append(
            {
                "text": text,
                "id": paragraph.get(PARA_ID),
                "level": level,
                "section": path,
                "table": table,
                "style": direct_format(paragraph.pPr, P_FORMAT),
                "runs": run_formats(paragraph),
            }
        )
        if level and not table:
            outline.append((level, text))
    if len(result) > 5000 or sum(len(item["text"]) for item in result) > 750_000:
        raise ValueError("The document exceeds the comparison budget.")
    return result


def run_formats(paragraph):
    runs = []
    for run in paragraph.iter(qn("w:r")):
        if not visible(run):
            continue
        text = raw_text(run)
        if text:
            marker = direct_format(run.find(qn("w:rPr")), R_FORMAT)
            if runs and runs[-1][0] == marker:
                runs[-1] = (marker, runs[-1][1] + text)
            else:
                runs.append((marker, text))
    return tuple(
        (marker, len(" ".join(text.split()))) for marker, text in runs if text.strip()
    )


def align(before, after):
    matched, used = {}, set()

    def add_unique(identity):
        old = Counter(identity(item) for item in before)
        new = Counter(identity(item) for item in after)
        targets = {identity(item): i for i, item in enumerate(after)}
        for index, item in enumerate(before):
            key = identity(item)
            if (
                key
                and old[key] == new[key] == 1
                and index not in matched
                and targets[key] not in used
            ):
                matched[index] = targets[key]
                used.add(targets[key])

    add_unique(lambda item: item["id"])
    add_unique(lambda item: item["text"])
    old, new = [r["text"] for r in before], [r["text"] for r in after]
    for code, i, j, k, l in SequenceMatcher(None, old, new).get_opcodes():
        if code == "equal":
            pairs = zip(range(i, j), range(k, l))
        elif code == "replace":
            left = [n for n in range(i, j) if n not in matched]
            right = [n for n in range(k, l) if n not in used]
            pairs = zip(left, right) if len(left) == len(right) == 1 else ()
        else:
            continue
        for x, y in pairs:
            if x in matched or y in used:
                continue
            if code != "equal" and not (
                (before[x]["section"], before[x]["level"], before[x]["table"])
                == (after[y]["section"], after[y]["level"], after[y]["table"])
                and shared_words(old[x], new[y])
            ):
                continue
            matched[x] = y
            used.add(y)
    return matched


def shared_words(before, after):
    a = set(re.findall(r"\w+", before.casefold()))
    b = set(re.findall(r"\w+", after.casefold()))
    return bool(a and b and len(a & b) / max(len(a), len(b)) >= 0.4)


def changes(before, after, matched):
    used = set(matched.values())
    paired = list(matched.items())
    old_counts = Counter(item["text"] for item in before)
    new_counts = Counter(item["text"] for item in after)
    old_ids = Counter(item["id"] for item in before)
    new_ids = Counter(item["id"] for item in after)
    heading_paths = {}
    for left, right in paired:
        old, new = before[left], after[right]
        if old["level"] and new["level"] and not old["table"] and not new["table"]:
            heading_paths[old["section"] + (old["text"],)] = new["section"] + (
                new["text"],
            )
    # Text that stays in the same section but switches order has more than one
    # possible moved paragraph. Preserve this as reorganization evidence.
    ordered = sorted(paired)
    target_order = [right for _, right in ordered]
    reorganized = set()
    for code, i, j, _, _ in SequenceMatcher(
        None, target_order, sorted(target_order)
    ).get_opcodes():
        if code in {"delete", "replace"}:
            reorganized.update(left for left, _ in ordered[i:j])
    for left, right in ordered:
        old, new = before[left], after[right]
        flags = []
        if old["text"] != new["text"]:
            flags.append("text")
        if old["level"] != new["level"]:
            flags.append("hierarchy")
        expected_path = heading_paths.get(old["section"], old["section"])
        if expected_path != new["section"] or old["table"] != new["table"]:
            flags.append("placement")
            stable_id = (
                old["id"]
                and old["id"] == new["id"]
                and old_ids[old["id"]] == new_ids[new["id"]] == 1
            )
            if not stable_id and (
                old_counts[old["text"]] > 1 or new_counts[new["text"]] > 1
            ):
                flags.append("uncertain_alignment")
        elif left in reorganized:
            flags.append("reorganized")
        if old["style"] != new["style"] or (
            old["text"] == new["text"] and old["runs"] != new["runs"]
        ):
            flags.append("formatting")
        if flags:
            yield left, right, flags
    for left in range(len(before)):
        if left not in matched:
            yield left, None, ["removed"]
    for right in range(len(after)):
        if right not in used:
            yield None, right, ["added"]


def paragraph_view(item):
    if item is None:
        return None
    return {
        "text": item["text"][:550],
        "section": " › ".join(item["section"])[:300] or "Document body",
        "level": item["level"],
        "table": item["table"],
    }


def classify(old, new, flags):
    if "uncertain_alignment" in flags:
        return "uncertain"
    if flags == ["formatting"]:
        return "aesthetic"
    if "hierarchy" in flags or (
        flags in (["added"], ["removed"]) and (new or old)["level"]
    ):
        return "structure"
    if "text" in flags and new and new["level"]:
        return "structure"
    if "placement" in flags and "text" not in flags:
        return "placement"
    if "reorganized" in flags:
        return "uncertain"
    before, after = (old or {}).get("text", ""), (new or {}).get("text", "")
    if (not old or "text" in flags) and RULE.search(before + " " + after):
        return "functional"
    if flags == ["removed"]:
        return "uncertain"
    if not old:
        return "example"
    if "text" not in flags:
        return "uncertain"
    a, b = re.findall(r"\w+", before), re.findall(r"\w+", after)
    differences = [
        op for op in SequenceMatcher(None, a, b).get_opcodes() if op[0] != "equal"
    ]
    if len(differences) == 1:
        _, i, j, k, l = differences[0]
        if 0 < j - i <= 2 and 0 < l - k <= 2:
            return "terminology"
    return "writing" if shared_words(before, after) else "uncertain"


def compare_structure(original, proposal, approved):
    v1, v2, v3 = (structure(document) for document in (original, proposal, approved))
    planned, corrected, final = align(v1, v2), align(v2, v3), align(v1, v3)
    approved_texts = {item["text"] for item in v3}
    comparisons = {}
    for name, before, after, match in (
        ("originalToProposal", v1, v2, planned),
        ("proposalToApproved", v2, v3, corrected),
        ("originalToApproved", v1, v3, final),
    ):
        events = []
        for left, right, flags in changes(before, after, match):
            old = before[left] if left is not None else None
            new = after[right] if right is not None else None
            event = {
                "index": len(events) + 1,
                "changes": flags,
                "before": paragraph_view(old),
                "after": paragraph_view(new),
                "category": classify(old, new, flags),
                "beforeIndex": left,
                "afterIndex": right,
            }
            if name == "originalToProposal":
                event["outcome"] = outcome(
                    v1, v2, v3, left, right, flags, corrected, final, approved_texts
                )
            events.append(event)
        comparisons[name] = {"count": len(events), "changes": events}
    return comparisons


def outcome(v1, v2, v3, left, right, flags, corrected, final, approved_texts):
    def same(a, b):
        return all(
            a[key] == b[key]
            for key in ("text", "level", "section", "table", "style", "runs")
        )

    final_index = final.get(left)
    corrected_index = corrected.get(right)
    if "reorganized" in flags or "uncertain_alignment" in flags:
        return "uncertain"
    if corrected_index is not None and same(v2[right], v3[corrected_index]):
        return "accepted"
    if final_index is not None and same(v1[left], v3[final_index]):
        return "rejected"
    if corrected_index is not None or (left is not None and final_index is not None):
        return "modified"
    if (
        flags == ["removed"]
        and left is not None
        and v1[left]["text"] not in approved_texts
    ):
        return "accepted" if final else "uncertain"
    if (
        flags == ["added"]
        and right is not None
        and v2[right]["text"] not in approved_texts
    ):
        neighbors = [index for index in (right - 1, right + 1) if index in corrected]
        if neighbors and all(
            same(v2[index], v3[corrected[index]]) for index in neighbors
        ):
            return "rejected"
    return "uncertain"
