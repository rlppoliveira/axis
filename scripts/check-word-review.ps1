param([string]$Python = "python")

$ErrorActionPreference = "Stop"
if (Get-Process WINWORD -ErrorAction SilentlyContinue) {
    throw "Close Microsoft Word before running this isolated smoke test."
}

$operations = @("replace", "insert", "heading", "subheading", "batch", "plan")
$directory = New-Item -ItemType Directory -Path (
    Join-Path ([IO.Path]::GetTempPath()) ("axis-word-" + [guid]::NewGuid().ToString("N"))
)
$env:AXIS_WORD_TEST_DIR = $directory.FullName
$word = $null
$document = $null
Push-Location (Join-Path $PSScriptRoot "..")
try {
    @'
import os
from pathlib import Path
from io import BytesIO
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

os.environ["JIRA_DEMO_MODE"] = "1"
import app
from documentation_intelligence import structure_of
from word_review import apply_batch_change, apply_review, create_review, save_package

folder = Path(os.environ["AXIS_WORD_TEST_DIR"])
baseline = Document()
baseline.add_heading("Procedures", 1)
baseline.add_paragraph("Original request approval.")
baseline.add_heading("Other section", 1)
baseline.add_paragraph("Keep this paragraph.")
original = BytesIO()
baseline.save(original)
raw = original.getvalue()
(folder / "baseline.docx").write_bytes(raw)
for operation in ("replace", "insert", "heading", "subheading"):
    guide = Document(BytesIO(raw))
    sections = structure_of(guide, app.word_paragraph_is_replaceable)["sections"]
    target = sections[1]
    result = create_review(
        guide, raw, sections, target["id"], operation, target["blocks"][0]["index"],
        "Proposed AXIS text", "Source Jira: ORBIT-102", vars(app),
    )
    (folder / f"{operation}.docx").write_bytes(result)

guide = Document(BytesIO(raw))
last_section = structure_of(guide, app.word_paragraph_is_replaceable)["sections"][-1]
try:
    create_review(
        guide, raw, [last_section], last_section["id"], "heading", None,
        "Proposed tail heading", "Source Jira: ORBIT-102", vars(app),
    )
except ValueError as error:
    if "directly in Word" not in str(error):
        raise
else:
    raise AssertionError("A tail heading with a different paragraph style requires manual Word editing.")

guide = Document(BytesIO(raw))
heading, target, other_heading, reference = guide.paragraphs
apply_batch_change(
    guide, {"target": target, "body": "Proposed AXIS text"}, "ORBIT-102", vars(app)
)
apply_batch_change(
    guide, {
        "target": None, "body": "Additional AXIS instruction",
        "reference": reference, "after": reference, "heading": other_heading,
    }, "ORBIT-105", vars(app)
)
(folder / "batch.docx").write_bytes(save_package(guide, raw))

guide = Document(BytesIO(raw))
sections = structure_of(guide, app.word_paragraph_is_replaceable)["sections"]
blocks = list(guide.element.body)
target = sections[1]
apply_review(
    guide, sections, blocks, target["id"], "replace", target["blocks"][0]["index"],
    "Proposed AXIS text", "Source Jira: ORBIT-102", vars(app),
)
apply_review(
    guide, sections, blocks, target["id"], "insert", -1,
    "Additional AXIS instruction", "Source Jira: ORBIT-105", vars(app),
)
(folder / "plan.docx").write_bytes(save_package(guide, raw))

metadata = Document()
toc = OxmlElement("w:fldSimple")
toc.set(qn("w:instr"), r'TOC \o "1-3"')
metadata.add_paragraph()._p.append(toc)
metadata.add_heading("Procedures", 1)
metadata.add_paragraph("Original request approval.")
table = metadata.add_table(rows=2, cols=5)
for cell, value in zip(table.rows[0].cells, ("Version", "Name", "Date", "Description", "Jira")):
    cell.text = value
for cell, value in zip(table.rows[1].cells, ("1.0", "Demo author", "11/01/2026", "Updated:", "Jira task:")):
    cell.text = value
bullet = table.rows[1].cells[3].add_paragraph("Initial section")
bullet._p.get_or_add_pPr().get_or_add_numPr().get_or_add_numId().val = 1
table.rows[1].cells[4].add_paragraph("DEMO-1")
section = metadata.sections[0]
footer = section.footer.add_table(rows=1, cols=1, width=section.page_width)
footer.cell(0, 0).text = "Version 1.0"
footer.cell(0, 0).add_paragraph("November 1, 2026")
version, _, footer_date = app.append_documentation_revision_row(metadata, ["Procedures"], ["ORBIT-102"])
rendered = BytesIO()
metadata.save(rendered)
metadata_path = folder / "metadata.docx"
metadata_path.write_bytes(app.add_documentation_footer_metadata(rendered.getvalue(), version, footer_date))
if app.update_documentation_word_contents(metadata_path) < 1:
    raise RuntimeError("Word did not refresh the synthetic table of contents.")
'@ | & $Python -
    if ($LASTEXITCODE) { throw "Could not generate the synthetic DOCX fixtures." }
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $document = $word.Documents.Open((Join-Path $directory.FullName "baseline.docx"), $false, $true)
    $baseline = $document.Content.Text
    $baselineLastStyle = $document.Paragraphs.Item($document.Paragraphs.Count).Style.NameLocal
    $document.Close(0)
    $document = $null
    foreach ($operation in $operations) {
        $path = Join-Path $directory.FullName "$operation.docx"
        $document = $word.Documents.Open($path, $false, $false)
        $expectedComments = if ($operation -in @("batch", "plan")) { 2 } else { 1 }
        if ($document.Revisions.Count -lt 1 -or $document.Comments.Count -ne $expectedComments) {
            throw "Word did not recognize the revisions and comment for $operation."
        }
        $document.AcceptAllRevisions()
        if ($document.Content.Text -notlike "*Proposed AXIS text*" -or
            ($operation -in @("replace", "batch", "plan") -and $document.Content.Text -like "*Original request approval.*") -or
            ($operation -in @("batch", "plan") -and $document.Content.Text -notlike "*Additional AXIS instruction*")) {
            throw "Accept did not produce the expected text for $operation."
        }
        $document.Close(0)
        $document = $null
        $document = $word.Documents.Open($path, $false, $false)
        $document.RejectAllRevisions()
        if ($document.Content.Text -cne $baseline) {
            throw "Reject did not restore the original text and paragraph boundaries for $operation."
        }
        if ($document.Paragraphs.Item($document.Paragraphs.Count).Style.NameLocal -cne $baselineLastStyle) {
            throw "Reject did not restore the original final paragraph style for $operation."
        }
        $document.Close(0)
        $document = $null
        Write-Output "Word accepted and rejected the $operation revision."
    }
    $document = $word.Documents.Open((Join-Path $directory.FullName "metadata.docx"), $false, $true)
    if ($document.TablesOfContents.Item(1).Range.Text -notlike "*Procedures*" -or
        $document.Sections.Item(1).Footers.Item(1).Range.Text -notlike "*Version 1.1*") {
        throw "Word did not preserve the refreshed contents and guide footer version."
    }
    $document.Close(0)
    $document = $null
    Write-Output "Word refreshed the guide contents and version footer."
} finally {
    try {
        if ($document) { $document.Close(0) }
        if ($word) { $word.Quit() }
    } finally {
        foreach ($name in @("baseline", "metadata") + $operations) {
            Remove-Item -LiteralPath (Join-Path $directory.FullName "$name.docx") -ErrorAction SilentlyContinue
        }
        Remove-Item -LiteralPath $directory.FullName -ErrorAction SilentlyContinue
        Remove-Item Env:AXIS_WORD_TEST_DIR -ErrorAction SilentlyContinue
        Pop-Location
    }
}
