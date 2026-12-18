# KambalOps One-Click Local Launcher (Embedded Moto AWS Mode or LocalStack)
# Usage:
#   .\start_kambalops.ps1                -> Starts full-stack app at http://localhost:8000 (Embedded AWS mode)
#   .\start_kambalops.ps1 -LocalStack    -> Bootstraps LocalStack (localhost:4566) and starts against it

param(
    [switch]$LocalStack
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($LocalStack) {
    Write-Host "Starting KambalOps in LOCALSTACK AWS mode (http://localhost:4566)..." -ForegroundColor Cyan
    $env:AWS_MODE = "localstack"
    $env:AWS_ENDPOINT_URL = "http://localhost:4566"
    $env:AWS_DEFAULT_REGION = "ap-south-1"
    $env:AWS_ACCESS_KEY_ID = "test"
    $env:AWS_SECRET_ACCESS_KEY = "test"
    & "$Root\backend\.venv\Scripts\python.exe" "$Root\infra\scripts\bootstrap_localstack.py"
} else {
    Write-Host "Starting KambalOps in EMBEDDED AWS mode (Real boto3 + Moto + AWS Cedar + Strands Agents)..." -ForegroundColor Yellow
    $env:AWS_MODE = "embedded"
}

Write-Host "Launching KambalOps Command Center at http://127.0.0.1:8000 ..." -ForegroundColor Green
Set-Location "$Root\backend"
& ".\.venv\Scripts\uvicorn.exe" app.main:app --host 127.0.0.1 --port 8000
