# PeerDesk Agent - Windows installer (run as Administrator)
# Usage:
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/Ancyent/peerdesk/main/scripts/deploy/install.ps1))) -Server "https://api.example.com" -ApiKey "YOUR_TOKEN"
#   .\install.ps1 -Server "https://api.example.com" -ApiKey "YOUR_TOKEN"
#   .\install.ps1 -Server "https://api.example.com" -Password "YOUR_PW"   # set/replace the access password
#   .\install.ps1 -BinaryPath C:\path\peerdesk-agent.exe                   # install a local build instead of downloading
#   .\install.ps1 -Server "https://api.example.com" -NoAutoUpdate           # agent never updates itself
#   .\install.ps1 -Server "https://api.example.com" -UpdateInterval 7d      # check for updates every 7 days
#                  (units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h; range 5m to 90d)
#   .\install.ps1 -Uninstall                                               # remove service, firewall rule and program files
#   .\install.ps1 -Uninstall -Purge                                        # also delete %ProgramData%\PeerDesk (identity, config, logs)
#
# Running it again over an installed agent upgrades it in place: the service is
# stopped, the binary replaced and the service restarted. The existing peer ID
# and password are kept unless -Password is given.
# The first install takes over the peer ID of the desktop app (or of an older
# agent) of the user running it, but always gets a NEW password, shown below.

param(
    [string]$ApiKey = "",
    [string]$Server = "",
    [string]$Password = "",
    [string]$BinaryPath = "",
    [switch]$NoAutoUpdate,
    [string]$UpdateInterval = "",
    [switch]$Uninstall,
    [switch]$Purge
)

$ErrorActionPreference = "Stop"
$ServiceName = "peerdesk-agent"
$FirewallRule = "PeerDesk Agent"
$InstallDir = "$env:ProgramFiles\PeerDesk"
$AgentExe = "$InstallDir\peerdesk-agent.exe"
$DataDir = "$env:ProgramData\PeerDesk"
$LogDir = "$DataDir\logs"
# The service reports failures it cannot write to $LogDir (e.g. when it cannot
# secure $DataDir) to the Application event log under this source.
$EventSource = "PeerDesk"

function Fail([string]$Message) {
    Write-Host "ERROR: $Message" -ForegroundColor Red
    exit 1
}

# Runs the agent with the given arguments, echoing and returning its output
# (stdout and stderr) as strings. Windows PowerShell 5.1 turns a native
# program's stderr into error records, which "Stop" would make fatal on the
# first line -- so relax it for the call and read $LASTEXITCODE instead.
function Invoke-Agent([string[]]$AgentArgs, [switch]$Quiet) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $lines = @(& $AgentExe @AgentArgs 2>&1 | ForEach-Object { "$_" })
    } finally {
        $ErrorActionPreference = $prev
    }
    if (-not $Quiet) {
        foreach ($l in $lines) {
            # The generated password is shown once, in the summary below.
            if ($l -notmatch '^Password: ') { Write-Host "    $l" }
        }
    }
    return ,$lines
}

# The service holds the binary and %ProgramData%\PeerDesk open, and may do so
# for a moment after reporting STOPPED; its session helpers are the same exe.
function Wait-AgentExit {
    $procs = @(Get-Process -Name "peerdesk-agent" -ErrorAction SilentlyContinue)
    if ($procs.Count -gt 0) {
        $procs | Wait-Process -Timeout 30 -ErrorAction SilentlyContinue
    }
    if (@(Get-Process -Name "peerdesk-agent" -ErrorAction SilentlyContinue).Count -gt 0) {
        Fail "peerdesk-agent is still running; close it or restart Windows and run again."
    }
}

function Stop-AgentService {
    $svc = Get-Service $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) { return }
    if ($svc.Status -ne "Stopped") {
        Write-Host "==> Stopping the $ServiceName service..."
        Stop-Service $ServiceName -Force
        $svc.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(30))
    }
    Wait-AgentExit
}

# Where to look when the service does not start: its own log, and the
# Application event log for what it could not write there.
function Show-ServiceErrors {
    $log = Get-ChildItem -Path $LogDir -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($log) {
        Write-Host "Last lines of $($log.FullName):"
        Get-Content -Path $log.FullName -Tail 20 | ForEach-Object { Write-Host "    $_" }
    } else {
        Write-Host "No log files in $LogDir."
    }
    $events = @()
    try {
        $events = @(Get-EventLog -LogName Application -Source $EventSource -After $InstallStart -Newest 5 -ErrorAction Stop)
    } catch { }
    if ($events.Count -gt 0) {
        Write-Host "Service errors in the Application event log (source $EventSource):"
        foreach ($e in $events) { Write-Host "    $($e.TimeGenerated): $($e.Message)" }
    } else {
        Write-Host "Also check the Application event log, source $EventSource (Event Viewer)."
    }
}

function Remove-AgentFirewallRule {
    Get-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail "Run this script as Administrator."
}

if ($Purge -and -not $Uninstall) {
    Fail "-Purge only applies together with -Uninstall."
}

# -- Uninstall -----------------------------------------------------------------
if ($Uninstall) {
    if (Get-Service $ServiceName -ErrorAction SilentlyContinue) {
        Write-Host "==> Removing the $ServiceName service..."
        if (Test-Path $AgentExe) {
            $null = Invoke-Agent @("--uninstall-service")
            if ($LASTEXITCODE -ne 0) {
                Fail "'$AgentExe --uninstall-service' failed with exit code $LASTEXITCODE."
            }
        } else {
            # Program files already gone: remove the registration directly.
            Stop-AgentService
            sc.exe delete $ServiceName | Out-Null
            # 1060 = ERROR_SERVICE_DOES_NOT_EXIST: already gone, which is the goal.
            if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 1060) {
                Fail "'sc.exe delete $ServiceName' failed with exit code $LASTEXITCODE."
            }
        }
    }
    Wait-AgentExit

    Write-Host "==> Removing the firewall rule..."
    Remove-AgentFirewallRule

    if (Test-Path $InstallDir) {
        Write-Host "==> Removing $InstallDir..."
        Remove-Item $InstallDir -Recurse -Force
    }
    if ($Purge -and (Test-Path $DataDir)) {
        Write-Host "==> Removing $DataDir (peer ID, config, logs)..."
        Remove-Item $DataDir -Recurse -Force
    }
    if ($Purge) {
        try {
            if ([System.Diagnostics.EventLog]::SourceExists($EventSource)) {
                [System.Diagnostics.EventLog]::DeleteEventSource($EventSource)
            }
        } catch { Write-Host "Warning: could not remove the event log source $EventSource." }
    }

    Write-Host ""
    Write-Host "PeerDesk Agent uninstalled." -ForegroundColor Green
    if (-not $Purge) {
        Write-Host "Kept $DataDir (peer ID and password) - reinstalling reuses them. Add -Purge to delete it."
    }
    exit 0
}

# -- Install / upgrade ---------------------------------------------------------
# Validate the update interval before anything is downloaded or stopped.
$IntervalHelp = "units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h"
if ($PSBoundParameters.ContainsKey("UpdateInterval")) {
    if ($UpdateInterval -notmatch '^\s*[0-9]+\s*[mhdwMHDW]\s*$') {
        Fail "invalid -UpdateInterval '$UpdateInterval' ($IntervalHelp; range 5m to 90d)"
    }
    $intervalText = ($UpdateInterval -replace '\s', '').ToLowerInvariant()
    $digits = $intervalText.Substring(0, $intervalText.Length - 1).TrimStart('0')
    if ($digits.Length -eq 0) { $digits = "0" }
    if ($digits.Length -gt 7) {
        Fail "-UpdateInterval '$UpdateInterval' is out of range, use 5m to 90d ($IntervalHelp)"
    }
    $intervalNum = [int64]$digits
    switch ($intervalText.Substring($intervalText.Length - 1)) {
        "m" { $intervalMinutes = $intervalNum }
        "h" { $intervalMinutes = $intervalNum * 60 }
        "d" { $intervalMinutes = $intervalNum * 1440 }
        "w" { $intervalMinutes = $intervalNum * 10080 }
    }
    if ($intervalMinutes -lt 5 -or $intervalMinutes -gt 129600) {
        Fail "-UpdateInterval '$UpdateInterval' is out of range, use 5m to 90d ($IntervalHelp)"
    }
    $UpdateInterval = $intervalText
}

if ($BinaryPath) {
    if (-not (Test-Path $BinaryPath -PathType Leaf)) {
        Fail "-BinaryPath '$BinaryPath' does not exist."
    }
    $Source = (Resolve-Path $BinaryPath).Path
    $Downloaded = $false
} else {
    if (-not $Server) {
        Fail "-Server <url> is required to resolve the agent binary (e.g. -Server https://api.example.com), unless -BinaryPath is given."
    }
    Write-Host "==> Resolving agent binary from $Server..."
    # Resolve from the PeerDesk server, not the GitHub API - see install.sh.
    $manifest = Invoke-RestMethod -Uri "$Server/api/releases/latest"
    # Match the agent's name shape, not the substring "windows": that also matches
    # the Windows viewer installers (peerdesk-viewer-windows-*), and asset order
    # in the manifest is controlled by GitHub, not us. The detached signature
    # (<asset>.exe.sig) shares the prefix, so require the .exe suffix.
    $asset = $manifest.assets | Where-Object { $_.name -like "peerdesk-agent-windows*.exe" } | Select-Object -First 1
    if (-not $asset) {
        Fail "No Windows agent binary in $Server/api/releases/latest - the server may not have fetched a release yet."
    }
    # Download before stopping anything, so a failed download leaves the
    # running agent untouched.
    $Source = Join-Path $env:TEMP ("peerdesk-agent-" + [guid]::NewGuid().ToString("N") + ".exe")
    Write-Host "==> Downloading $($asset.name)..."
    Invoke-WebRequest -Uri "$Server/api/releases/download/$($asset.name)" -OutFile $Source
    $Downloaded = $true
}

# Upgrade: the running service locks the exe.
Stop-AgentService

if (-not (Test-Path $InstallDir)) { New-Item -ItemType Directory -Path $InstallDir | Out-Null }
Copy-Item -Path $Source -Destination $AgentExe -Force
if ($Downloaded) { Remove-Item $Source -Force -ErrorAction SilentlyContinue }
Write-Host "==> Installed to $AgentExe"

$ExtraArgs = @()
if ($Server)   { $ExtraArgs += "--server=$Server" }
if ($ApiKey)   { $ExtraArgs += "--api-key=$ApiKey" }
# Only an explicit password replaces the existing one; otherwise the agent
# keeps it, or - on the first install, also when it takes over the desktop
# app's peer ID - generates a new one and prints "Password: ...".
if ($Password) { $ExtraArgs += "--password=$Password" }
if ($NoAutoUpdate) { $ExtraArgs += "--no-auto-update" }
if ($UpdateInterval) { $ExtraArgs += "--update-interval=$UpdateInterval" }

# Register the event log source so the service's failure events read cleanly.
try {
    if (-not [System.Diagnostics.EventLog]::SourceExists($EventSource)) {
        [System.Diagnostics.EventLog]::CreateEventSource($EventSource, "Application")
    }
} catch { Write-Host "Warning: could not register the event log source $EventSource." }

Write-Host "==> Installing Windows service..."
$InstallStart = Get-Date
$out = Invoke-Agent (@("--install-service") + $ExtraArgs)
if ($LASTEXITCODE -ne 0) {
    # 0xC0000135 (-1073741515) = a DLL is missing, e.g. the Visual C++ runtime.
    $code = $LASTEXITCODE
    Show-ServiceErrors
    Fail "'$AgentExe --install-service' failed with exit code $code (see the messages above)."
}
$GeneratedPw = $false
if (-not $Password) {
    $pwLine = $out | Where-Object { $_ -match '^Password: (.+)$' } | Select-Object -First 1
    if ($pwLine) {
        $Password = ($pwLine -replace '^Password: ', '').Trim()
        $GeneratedPw = $true
    }
}

$svc = Get-Service $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
    Fail "the $ServiceName service was not registered."
}
try { $svc.WaitForStatus("Running", [TimeSpan]::FromSeconds(15)) } catch { }
$svc.Refresh()
if ($svc.Status -ne "Running") {
    Write-Host "ERROR: the $ServiceName service is not running (status: $($svc.Status))." -ForegroundColor Red
    Show-ServiceErrors
    exit 1
}

Write-Host "==> Allowing the agent through Windows Firewall..."
Remove-AgentFirewallRule
New-NetFirewallRule -DisplayName $FirewallRule -Program $AgentExe -Direction Inbound -Action Allow -Profile Any | Out-Null

$PeerID = (Invoke-Agent @("--get-id") -Quiet | Where-Object { $_ -match '^\s*\d+\s*$' } | Select-Object -First 1)
if ($PeerID) { $PeerID = $PeerID.Trim() } else { $PeerID = "(unknown - run: `"$AgentExe`" --get-id)" }

Write-Host ""
Write-Host "===============================================" -ForegroundColor Green
Write-Host " PeerDesk Agent installed successfully!"       -ForegroundColor Green
Write-Host " Peer ID : $PeerID"
if ($Password) {
    Write-Host " Password: $Password"
} else {
    Write-Host " Password: unchanged - the existing password is kept"
}
Write-Host " Service : Get-Service $ServiceName"
Write-Host " Logs    : $LogDir"
Write-Host "===============================================" -ForegroundColor Green
if ($GeneratedPw) {
    Write-Host " NOTE: password auto-generated - save it. Connect with Peer ID + Password." -ForegroundColor Yellow
    Write-Host "       Pass -Password YOUR_PW to choose your own, or later run (as administrator):" -ForegroundColor Yellow
    Write-Host "       & `"$AgentExe`" --set-password" -ForegroundColor Yellow
}
