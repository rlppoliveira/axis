"""Create a review copy using native WordprocessingML revisions."""

from copy import deepcopy
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph
from lxml import etree


OPERATIONS = {"insert", "replace", "heading", "subheading"}


def require_editable(document, raw):
    with ZipFile(BytesIO(raw)) as archive:
        if any(
            name.lower().startswith("_xmlsignatures/")
            or name.lower().endswith("vbaproject.bin")
            for name in archive.namelist()
        ):
            raise ValueError(
                "Signed and macro-enabled documents cannot be edited in this workflow."
            )
    settings = document.settings.element
    protection = settings.find(qn("w:documentProtection"))
    if protection is not None and protection.get(qn("w:enforcement")) in {
        "1",
        "true",
        "on",
    }:
        raise ValueError("This document is protected against editing.")


def has_external_resources(raw):
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    with ZipFile(BytesIO(raw)) as archive:
        for name in archive.namelist():
            if not name.endswith(".rels"):
                continue
            relationships = etree.fromstring(archive.read(name), parser)
            if any(
                rel.get("TargetMode") == "External"
                and not rel.get("Type", "").endswith("/hyperlink")
                for rel in relationships
            ):
                return True
    return False


def replacement_properties(paragraph):
    runs = [run._r for run in paragraph.runs]
    formatting = {
        etree.tostring(run.rPr, method="c14n") if run.rPr is not None else b""
        for run in runs
    }
    if len(formatting) != 1:
        raise ValueError(
            "This paragraph uses mixed formatting. Edit it directly in Word."
        )
    return deepcopy(runs[0].rPr)


def mark_replacement(paragraph, deletion):
    runs = [run._r for run in paragraph.runs]
    paragraph._p.append(deletion)
    for run in runs:
        for node in run.iter(qn("w:t")):
            node.tag = qn("w:delText")
        deletion.append(run)


def mark_insertion(
    document, paragraph, text, comment, revision, *, new, properties=None
):
    if new:
        marker = paragraph._p
        previous, following = marker.getprevious(), marker.getnext()
        # The final paragraph mark in Word cannot be deleted. At the end of
        # the body, track the new break on the preceding paragraph instead.
        if (
            (following is None or following.tag == qn("w:sectPr"))
            and previous is not None
            and previous.tag == qn("w:p")
        ):
            marker = previous
            old_properties = previous.pPr
            new_properties = paragraph._p.get_or_add_pPr()
            before = (
                deepcopy(old_properties)
                if old_properties is not None
                else OxmlElement("w:pPr")
            )
            for tag in ("w:sectPr", "w:pPrChange"):
                child = before.find(qn(tag))
                if child is not None:
                    before.remove(child)
            if etree.tostring(
                new_properties, method="c14n", exclusive=True
            ) != etree.tostring(before, method="c14n", exclusive=True):
                raise ValueError(
                    "Make this insertion directly in Word. Rejecting it in a review copy "
                    "could change the style of the preceding paragraph."
                )
        properties_element = marker.get_or_add_pPr()
        mark = properties_element.find(qn("w:rPr"))
        if mark is None:
            mark = properties_element.insert_element_before(
                OxmlElement("w:rPr"), "w:sectPr", "w:pPrChange"
            )
        mark.append(revision("w:ins", 0))
    run = paragraph.add_run(text)
    if properties is not None:
        run._r.insert(0, properties)
    document.add_comment(run, text=comment, author="AXIS", initials="AX")
    insertion = revision("w:ins", 1)
    run._r.addprevious(insertion)
    insertion.append(run._r)


def revision_factory(document, svc):
    revision_id, _, revision_date = svc["word_revision_metadata"](document)

    def revision(tag, offset):
        return svc["word_revision"](tag, revision_id + offset, "AXIS", revision_date)

    return revision


def enable_tracking(document, svc):
    svc["enable_word_track_changes"](document)
    document.settings.element.find(qn("w:trackRevisions")).attrib.pop(qn("w:val"), None)


def create_review(
    document, raw, sections, section_id, operation, block_index, text, comment, svc
):
    require_editable(document, raw)
    apply_review(
        document,
        sections,
        list(document.element.body),
        section_id,
        operation,
        block_index,
        text,
        comment,
        svc,
    )
    return save_package(document, raw)


def apply_review(
    document, sections, blocks, section_id, operation, block_index, text, comment, svc
):
    section = next((item for item in sections if item["id"] == section_id), None)
    if section is None:
        raise ValueError("The selected section is no longer available.")
    body = document.element.body
    revision = revision_factory(document, svc)

    if operation == "replace":
        target = next(
            (block for block in section["blocks"] if block["index"] == block_index),
            None,
        )
        if not target or not target.get("replaceable"):
            raise ValueError("Choose a plain text paragraph in the selected section.")
        paragraph = Paragraph(blocks[block_index], document)
        if (
            not svc["word_paragraph_is_replaceable"](paragraph)
            or not paragraph.text.strip()
        ):
            raise ValueError(
                "This paragraph contains content that must be reviewed directly in Word."
            )
        if paragraph.text == text:
            raise ValueError("Enter different text for the replacement.")
        run_properties = replacement_properties(paragraph)
        mark_replacement(paragraph, revision("w:del", 0))
    else:
        level = section["level"]
        selected_position = sections.index(section)
        following = sections[selected_position + 1 :]
        end = next(
            (
                item["blockIndex"]
                for item in following
                if operation == "insert" or item["level"] <= level
            ),
            None,
        )
        anchor = blocks[end] if end is not None else body.find(qn("w:sectPr"))
        if operation == "insert":
            reference = next(
                (
                    block
                    for block in section["blocks"]
                    if block.get("replaceable") and block["text"]
                ),
                None,
            )
            style = (
                Paragraph(blocks[reference["index"]], document).style
                if reference
                else None
            )
        else:
            target_level = level + (operation == "subheading")
            if not 1 <= target_level <= 9:
                raise ValueError("A heading must use a Word outline level from 1 to 9.")
            try:
                style = document.styles[f"Heading {target_level}"]
            except KeyError as error:
                raise ValueError(
                    f"The document has no Heading {target_level} style."
                ) from error
        paragraph = document.add_paragraph(style=style)
        if anchor is not None:
            anchor.addprevious(paragraph._p)
        run_properties = None

    mark_insertion(
        document,
        paragraph,
        text,
        comment,
        revision,
        new=operation != "replace",
        properties=run_properties,
    )
    enable_tracking(document, svc)


def apply_batch_change(document, plan, issue_key, svc):
    revision = revision_factory(document, svc)
    paragraph = plan["target"]
    new = paragraph is None
    properties = None
    if new:
        paragraph = document.add_paragraph()
        reference = plan["reference"]
        if reference._p.pPr is not None:
            copied = deepcopy(reference._p.pPr)
            for tag in ("w:sectPr", "w:pPrChange"):
                child = copied.find(qn(tag))
                if child is not None:
                    copied.remove(child)
            paragraph._p.append(copied)
        anchor = plan["after"] if plan["after"] is not None else plan["heading"]
        anchor._p.addnext(paragraph._p)
    else:
        properties = replacement_properties(paragraph)
        mark_replacement(paragraph, revision("w:del", 0))
    mark_insertion(
        document,
        paragraph,
        plan["body"],
        f"Source Jira: {issue_key}",
        revision,
        new=new,
        properties=properties,
    )
    enable_tracking(document, svc)


def save_package(document, raw):
    """Keep unrelated parts byte-identical, including images and field resources."""
    edited = BytesIO()
    document.save(edited)
    main = str(document.part.partname).lstrip("/")
    rels = str(document.part.partname.rels_uri).lstrip("/")
    changed = {
        main,
        rels,
        str(document.part._settings_part.partname).lstrip("/"),
        str(document.part._comments_part.partname).lstrip("/"),
    }
    output = BytesIO()
    with (
        ZipFile(BytesIO(raw)) as original,
        ZipFile(edited) as generated,
        ZipFile(output, "w", ZIP_DEFLATED) as result,
    ):
        manifest_name = "[Content_Types].xml"
        parser = etree.XMLParser(resolve_entities=False, no_network=True)
        manifest = etree.fromstring(original.read(manifest_name), parser)
        current_parts = {part.get("PartName") for part in manifest}
        for part in etree.fromstring(generated.read(manifest_name), parser):
            part_name = part.get("PartName") or ""
            if part_name.lstrip("/") in changed and part_name not in current_parts:
                manifest.append(part)
        for part in original.infolist():
            if part.filename == manifest_name:
                result.writestr(
                    part,
                    etree.tostring(manifest, encoding="UTF-8", xml_declaration=True),
                )
                continue
            source = generated if part.filename in changed else original
            result.writestr(part, source.read(part.filename))
        for name in changed.difference(original.namelist()):
            result.writestr(name, generated.read(name))
    return output.getvalue()
