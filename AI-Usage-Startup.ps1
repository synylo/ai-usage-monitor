# AI Usage Monitor - per-user Windows logon task.
[CmdletBinding()]
param([switch]$Uninstall, [switch]$Lan)
$ErrorActionPreference = 'Stop'
$task = 'AI Usage Monitor'
$installDir = Join-Path $env:LOCALAPPDATA 'AI-Usage-Monitor'
$app = Join-Path $installDir 'AI-Usage-Monitor.cjs'
$launcher = Join-Path $installDir 'start.vbs'
$linksFile = Join-Path $HOME '.ai-usage-monitor\dashboard-links.json'
$source = Join-Path $PSScriptRoot 'AI-Usage-Monitor.cjs'

function Read-Links {
    try { Get-Content -LiteralPath $linksFile -Raw | ConvertFrom-Json }
    catch { $null }
}
function Stop-InstalledMonitor {
    $existing = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    if ($existing) {
        Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    }
    # Only terminate a process if its PID and command line match our installed copy.
    $saved = Read-Links
    if ($saved -and $saved.pid) {
        $proc = Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$saved.pid) -ErrorAction SilentlyContinue
        if ($proc -and $proc.Name -eq 'node.exe' -and $proc.CommandLine -and
            $proc.CommandLine.IndexOf('"' + $app + '"', [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $proc.ProcessId /T /F 2>$null | Out-Null
        }
    }
}
function Test-Port {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect('127.0.0.1', 8765, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(300)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch { return $false }
    finally { $client.Close() }
}

try {
    if ($Uninstall) {
        Stop-InstalledMonitor
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $task -Confirm:$false
        }
        Write-Host 'Autostart removed. Your saved dashboard key and settings are retained.'
        exit 0
    }
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw 'Put the updated AI-Usage-Monitor.cjs in the same folder as this installer.'
    }
    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $codex = (Get-Command codex.cmd -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $codexDir = Split-Path -Parent $codex
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    if (-not (Test-Path -LiteralPath $wscript)) { throw 'Windows Script Host is unavailable.' }
    Stop-InstalledMonitor
    Start-Sleep -Milliseconds 800
    if (Test-Port) { throw 'Port 8765 is busy. Stop the old PowerShell monitor with Ctrl+C, then retry.' }
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $app -Force
    # VBScript keeps the console hidden and waits for Node so Task Scheduler
    # can track the monitor and restart it on failure.
    $lanArg = if ($Lan) { " --lan" } else { "" }
    $vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$installDir"
sh.Environment("PROCESS")("PATH") = "$codexDir;" & sh.Environment("PROCESS")("PATH")
code = sh.Run(Chr(34) & "$node" & Chr(34) & " " & Chr(34) & "$app" & Chr(34) & "$lanArg", 0, True)
WScript.Quit code
"@
    Set-Content -LiteralPath $launcher -Value $vbs -Encoding Unicode
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "' + $launcher + '"') -WorkingDirectory $installDir
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    $startTime = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Start-ScheduledTask -TaskName $task
    $ready = $null
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 1
        $saved = Read-Links
        if ($saved -and $saved.startedAt -ge $startTime -and $saved.local -match '^http://127\.0\.0\.1:8765/[a-f0-9]{36}/$') {
            try {
                $response = Invoke-WebRequest -Uri $saved.local -UseBasicParsing -TimeoutSec 2
                if ($response.StatusCode -eq 200 -and $response.Content -match 'AI Usage Monitor') {
                    $ready = $saved
                    break
                }
            } catch {}
        }
    }
    if (-not $ready) {
        throw 'Task was registered, but the dashboard did not respond. Check Task Scheduler, or run this installer again.'
    }
    Write-Host ''
    Write-Host 'Autostart installed and dashboard is responding.' -ForegroundColor Green
    Write-Host ('Local:  ' + $ready.local)
    foreach ($url in @($ready.tablet)) { if ($url) { Write-Host ('Tablet: ' + $url) } }
    Write-Host ''
    Write-Host 'The monitor runs in the background and starts at Windows sign-in.'
    Write-Host 'Private network only; do not share the dashboard URL.'
    Write-Host 'Usage data may take a moment to refresh.'
} catch {
    Write-Host ('ERROR: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
