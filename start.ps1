$ErrorActionPreference = 'Stop'
$portablePython = Join-Path $PSScriptRoot '..\.tools\python\python.exe'
$venvPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
$pythonExecutable = if (Test-Path -LiteralPath $venvPython) { $venvPython }
    elseif (Test-Path -LiteralPath $portablePython) { $portablePython }
    else { (Get-Command python -ErrorAction Stop).Source }
Push-Location $PSScriptRoot
try {
    & $pythonExecutable app.py
    if ($LASTEXITCODE -ne 0) { throw "Flask exited with code $LASTEXITCODE" }
} finally {
    Pop-Location
}
