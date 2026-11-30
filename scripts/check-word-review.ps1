param([string]$Python = "python")

$ErrorActionPreference = "Stop"
if (Get-Process WINWORD -ErrorAction SilentlyContinue) {
    throw "Close Microsoft Word before running this isolated smoke test."
}

$operations = @("replace", "insert", "heading", "subheading")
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

os.environ["JIRA_DEMO_MODE"] = "1"
import app
from documentation_intelligence import structure_of
from word_review import create_review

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
'@ | & $Python -
    if ($LASTEXITCODE) { throw "Could not generate the synthetic DOCX fixtures." }
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $document = $word.Documents.Open((Join-Path $directory.FullName "baseline.docx"), $false, $true)
    $baseline = $document.Content.Text
    $document.Close(0)
    $document = $null
    foreach ($operation in $operations) {
        $path = Join-Path $directory.FullName "$operation.docx"
        $document = $word.Documents.Open($path, $false, $false)
        if ($document.Revisions.Count -lt 1 -or $document.Comments.Count -ne 1) {
            throw "Word did not recognize the revisions and comment for $operation."
        }
        $document.AcceptAllRevisions()
        if ($document.Content.Text -notlike "*Proposed AXIS text*" -or
            ($operation -eq "replace" -and $document.Content.Text -like "*Original request approval.*")) {
            throw "Accept did not produce the expected text for $operation."
        }
        $document.Close(0)
        $document = $null
        $document = $word.Documents.Open($path, $false, $false)
        $document.RejectAllRevisions()
        if ($document.Content.Text -cne $baseline) {
            throw "Reject did not restore the original text and paragraph boundaries for $operation."
        }
        $document.Close(0)
        $document = $null
        Write-Output "Word accepted and rejected the $operation revision."
    }
} finally {
    try {
        if ($document) { $document.Close(0) }
        if ($word) { $word.Quit() }
    } finally {
        foreach ($name in @("baseline") + $operations) {
            Remove-Item -LiteralPath (Join-Path $directory.FullName "$name.docx") -ErrorAction SilentlyContinue
        }
        Remove-Item -LiteralPath $directory.FullName -ErrorAction SilentlyContinue
        Remove-Item Env:AXIS_WORD_TEST_DIR -ErrorAction SilentlyContinue
        Pop-Location
    }
}
