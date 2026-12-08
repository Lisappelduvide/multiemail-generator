<#
    Stop the local server of this project - and only this project.

    Safety rules (in order):
      1. Read data\server.pid written by server\server.py at startup.
      2. Verify the process still exists and its command line points at
         <this project>\server\server.py. Anything else is left untouched.
      3. Ask the server to stop gracefully by creating data\.stop-request
         (pythonw.exe has no console, so Ctrl+C is not available). The server
         then logs its stop time and removes the PID file itself.
      4. Only if it is still alive after the grace period, terminate it and
         clean up the PID file.

    Called by stop.bat. Manual use:
        powershell -NoProfile -ExecutionPolicy Bypass -File server\stop_server.ps1
#>
param(
    [string]$Root = '',
    [int]$Port = 8765
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Root)) {
    $Root = Split-Path -Parent $PSScriptRoot
}
$Root = [System.IO.Path]::GetFullPath($Root).TrimEnd('\')

$pidFile = Join-Path $Root 'data\server.pid'
$stopFlag = Join-Path $Root 'data\.stop-request'
$serverScript = 'server\server.py'
$graceSeconds = 6

function Test-OwnProcess {
    param([string]$CommandLine)
    if ([string]::IsNullOrWhiteSpace($CommandLine)) { return $false }
    # Normalize separators first: the command line may contain / or \
    $cmd = $CommandLine.Replace('/', '\')
    if ($cmd -notlike ('*' + $serverScript + '*')) { return $false }
    return ($cmd -like ('*' + $Root + '*'))
}

function Remove-PidFile {
    if (Test-Path -LiteralPath $pidFile) {
        Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }
}

function Remove-StopFlag {
    if (Test-Path -LiteralPath $stopFlag) {
        Remove-Item -LiteralPath $stopFlag -Force -ErrorAction SilentlyContinue
    }
}

# --- 1. Resolve the target process -----------------------------------------
$targetId = 0
$source = ''

if (Test-Path -LiteralPath $pidFile) {
    $first = Get-Content -LiteralPath $pidFile -Encoding UTF8 -TotalCount 1
    if ($null -ne $first) { $first = ([string]$first).Trim() }
    if ($first -match '^\d+$') {
        $targetId = [int]$first
        $source = 'PID file'
    } else {
        Write-Host '[WARN] data\server.pid is invalid - removing it.'
        Remove-PidFile
    }
}

if ($targetId -eq 0) {
    $listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -ne $listener) {
        $targetId = [int]$listener.OwningProcess
        $source = 'port ' + $Port
    }
}

if ($targetId -eq 0) {
    Write-Host '[INFO] Local server is not running. Nothing to stop.'
    Remove-PidFile
    Remove-StopFlag
    exit 2
}

# --- 2. Verify ownership ----------------------------------------------------
$proc = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $targetId) -ErrorAction SilentlyContinue
if ($null -eq $proc) {
    Write-Host ('[INFO] PID ' + $targetId + ' is not running any more. Cleaning up.')
    Remove-PidFile
    Remove-StopFlag
    exit 3
}

if (-not (Test-OwnProcess -CommandLine $proc.CommandLine)) {
    Write-Host ('[ERROR] PID ' + $targetId + ' is NOT this project server - refusing to stop it.')
    Write-Host ('        Command line: ' + $proc.CommandLine)
    Write-Host '        No process was touched. Check data\server.pid if this looks wrong.'
    exit 5
}

Write-Host ('[INFO] Stopping local server PID ' + $targetId + ' (found via ' + $source + ').')

# --- 3. Graceful stop -------------------------------------------------------
$null = New-Item -ItemType File -Path $stopFlag -Force
$deadline = (Get-Date).AddSeconds($graceSeconds)
while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Id $targetId -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 200
}

# --- 4. Force stop only if it is still alive --------------------------------
if (Get-Process -Id $targetId -ErrorAction SilentlyContinue) {
    Write-Host '[WARN] Graceful stop timed out - terminating the process.'
    try {
        Stop-Process -Id $targetId -Force -ErrorAction Stop
    } catch {
        Write-Host ('[ERROR] Failed to stop PID ' + $targetId + ': ' + $_.Exception.Message)
        exit 6
    }
    for ($i = 0; $i -lt 30; $i++) {
        if (-not (Get-Process -Id $targetId -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 100
    }
}

Remove-PidFile
Remove-StopFlag

if (Get-Process -Id $targetId -ErrorAction SilentlyContinue) {
    Write-Host ('[ERROR] PID ' + $targetId + ' is still running.')
    exit 6
}

Write-Host ('[OK] Local server stopped (PID ' + $targetId + ').')
exit 0
