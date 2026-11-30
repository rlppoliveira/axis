"""Create a review copy using native WordprocessingML revisions."""

from copy import deepcopy
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph
from lxml import etree


OPERATIONS = {"insert", "replace", "heading", "subheading"}


def create_review(
    document, raw, sections, section_id, operation, block_index, text, comment, svc
):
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
    section = next((item for item in sections if item["id"] == section_id), None)
    if section is None:
        raise ValueError("The selected section is no longer available.")
    body = document.element.body
    blocks = list(body)
    revision_id, _, revision_date = svc["word_revision_metadata"](document)

    def revision(tag, offset):
        return svc["word_revision"](tag, revision_id + offset, "AXIS", revision_date)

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
        old_runs = [run._r for run in paragraph.runs]
        formatting = {
            etree.tostring(run.rPr, method="c14n") if run.rPr is not None else b""
            for run in old_runs
        }
        if len(formatting) != 1:
            raise ValueError(
                "This paragraph uses mixed formatting. Edit it directly in Word."
            )
        run_properties = deepcopy(old_runs[0].rPr)
        deletion = revision("w:del", 0)
        paragraph._p.append(deletion)
        for run in old_runs:
            for node in run.iter(qn("w:t")):
                node.tag = qn("w:delText")
            deletion.append(run)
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
        # Track the paragraph mark as well as its text. Rejecting an insertion
        # in Word should remove the paragraph itself instead of leaving a blank line.
        mark = OxmlElement("w:rPr")
        mark.append(revision("w:ins", 0))
        paragraph._p.get_or_add_pPr().append(mark)
        run_properties = None

    run = paragraph.add_run(text)
    if run_properties is not None:
        run._r.insert(0, run_properties)
    document.add_comment(run, text=comment, author="AXIS", initials="AX")
    insertion = revision("w:ins", 1)
    run._r.addprevious(insertion)
    insertion.append(run._r)
    svc["enable_word_track_changes"](document)
    settings.find(qn("w:trackRevisions")).attrib.pop(qn("w:val"), None)
    return save_package(document, raw)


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
