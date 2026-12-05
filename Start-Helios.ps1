[CmdletBinding()]
param(
    [ValidateRange(1024,65535)][int]$Port = 8787,
    [string]$Python = "python"
)
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot
$venvPython = Join-Path $PSScriptRoot ".venv/Scripts/python.exe"
if (!(Test-Path -LiteralPath $venvPython)) {
    & $Python -m venv .venv
    if ($LASTEXITCODE) { throw "Unable to create a Python 3.11+ virtual environment." }
}
& $venvPython -c "import fastapi, uvicorn, pytest, numpy, httpx, mapbox_vector_tile; from google.cloud import firestore"
if ($LASTEXITCODE) {
    & $venvPython -m pip install --cache-dir .pip-cache -r requirements.txt
    if ($LASTEXITCODE) { throw "Python dependency installation failed." }
}
if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot "node_modules/.bin/vite.cmd"))) {
    npm.cmd ci --cache .npm-cache --no-audit --no-fund
    if ($LASTEXITCODE) { throw "Frontend dependency installation failed." }
}
npm.cmd run build
if ($LASTEXITCODE) { throw "Frontend build failed." }
Write-Host "HELIOS is starting at http://127.0.0.1:$Port"
& $venvPython -m uvicorn backend.main:app --host 127.0.0.1 --port $Port
exit $LASTEXITCODE
