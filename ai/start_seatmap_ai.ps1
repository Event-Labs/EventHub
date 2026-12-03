$ErrorActionPreference = "Stop"
$AI_DIR = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $AI_DIR

$VENV_DIR = Join-Path $AI_DIR ".venv"
$VENV_PYTHON = Join-Path $VENV_DIR "Scripts\python.exe"
$FALLBACK_PYTHON = "D:\seatmap_dataset\.venv\Scripts\python.exe"
$VENV_CREATED = $false

if (-not (Test-Path $VENV_PYTHON) -and (Test-Path $FALLBACK_PYTHON)) {
    $PYTHON_EXE = $FALLBACK_PYTHON
} else {
    if (-not (Test-Path $VENV_PYTHON)) {
        Write-Host "Creating Python virtual environment at $VENV_DIR ..." -ForegroundColor Yellow
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        & python -m venv $VENV_DIR
        $venvExit = $LASTEXITCODE
        $ErrorActionPreference = $prevPref
        if ($venvExit -ne 0 -or -not (Test-Path $VENV_PYTHON)) {
            throw "Failed to create virtual environment at $VENV_DIR (exit code $venvExit)."
        }
        $VENV_CREATED = $true
    }
    $PYTHON_EXE = $VENV_PYTHON
}

$REQ_FILE = Join-Path $AI_DIR "requirements-seatmap.txt"
if (-not (Test-Path $REQ_FILE)) {
    $REQ_FILE = Join-Path $AI_DIR "requirements.txt"
}

if (Test-Path $REQ_FILE) {
    $VENV_ROOT = Split-Path -Parent (Split-Path -Parent $PYTHON_EXE)
    $HASH_FILE = Join-Path $VENV_ROOT ".requirements.sha256"
    $currentHash = (Get-FileHash -Path $REQ_FILE -Algorithm SHA256).Hash
    $savedHash = ""
    if (Test-Path $HASH_FILE) {
        $savedHash = (Get-Content -Path $HASH_FILE -Raw).Trim()
    }

    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & $PYTHON_EXE -c "import fastapi, uvicorn, multipart, ultralytics, cv2, numpy, PIL, yaml" *> $null
    $importsOk = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prevPref

    if ($VENV_CREATED -or -not $importsOk -or ($savedHash -ne $currentHash)) {
        Write-Host "Installing/updating Seatmap AI dependencies from $(Split-Path -Leaf $REQ_FILE) ..." -ForegroundColor Yellow
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        & $PYTHON_EXE -c "import torch" *> $null
        $hasTorch = ($LASTEXITCODE -eq 0)
        if (-not $hasTorch) {
            Write-Host "Installing CPU PyTorch & TorchVision ..." -ForegroundColor Yellow
            & $PYTHON_EXE -m pip install --disable-pip-version-check torch torchvision --index-url https://download.pytorch.org/whl/cpu
            if ($LASTEXITCODE -ne 0) {
                $ErrorActionPreference = $prevPref
                throw "Failed to install PyTorch CPU packages (exit code $LASTEXITCODE)."
            }
        }

        & $PYTHON_EXE -m pip install --disable-pip-version-check -r $REQ_FILE
        $pipExit = $LASTEXITCODE
        $ErrorActionPreference = $prevPref
        if ($pipExit -ne 0) {
            throw "Failed to install dependencies from $REQ_FILE (exit code $pipExit)."
        }
        Set-Content -Path $HASH_FILE -Value $currentHash -NoNewline -Encoding UTF8
    }
}

$env:PYTHONUNBUFFERED = "1"
Write-Host "Starting EventHub Seatmap AI Service (FastAPI + YOLO11) from $AI_DIR on http://localhost:8001 ..." -ForegroundColor Cyan
$ErrorActionPreference = "Continue"
& $PYTHON_EXE -m uvicorn main:app --host 0.0.0.0 --port 8001
exit $LASTEXITCODE

