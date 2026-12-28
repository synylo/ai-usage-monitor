# AI Usage Monitor - per-user Windows logon task.
[CmdletBinding()]
param([switch]$Uninstall, [switch]$Lan)
$ErrorActionPreference = 'Stop'
$task = 'AI Usage Monitor'
$taskPath = '\'
$installDir = Join-Path $env:LOCALAPPDATA 'AI-Usage-Monitor'
$app = Join-Path $installDir 'AI-Usage-Monitor.cjs'
$launcher = Join-Path $installDir 'start.vbs'
$linksFile = Join-Path $HOME '.ai-usage-monitor\dashboard-links.json'
$source = Join-Path $PSScriptRoot 'AI-Usage-Monitor.cjs'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$cscript = Join-Path $env:SystemRoot 'System32\cscript.exe'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$taskArgs = '//B //Nologo "' + $launcher + '"'
$backup = $null
$previous = $null
$previousXml = $null
$wasRunning = $false
$changing = $false
$registerAttempted = $false

function Read-Links {
    try { Get-Content -LiteralPath $linksFile -Raw | ConvertFrom-Json }
    catch { $null }
}
function Get-MonitorTask {
    # Enumerate the exact root task; do not suppress permission/query failures.
    Get-ScheduledTask | Where-Object { $_.TaskPath -eq $taskPath -and $_.TaskName -eq $task }
}
function Assert-OwnedTask($existing) {
    if (-not $existing) { return }
    $actions = @($existing.Actions)
    $owner = $existing.Principal.UserId
    try {
        if ($owner -match '^S-1-') { $ownerSid = $owner }
        else { $ownerSid = ([System.Security.Principal.NTAccount]::new([string]$owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value }
    } catch { throw 'Cannot verify ownership of existing task. It will not be changed.' }
    if ($ownerSid -ne $user.User.Value -or $actions.Count -ne 1 -or
        $actions[0].Execute -ne $wscript -or $actions[0].Arguments -ne $taskArgs -or
        $actions[0].WorkingDirectory -ne $installDir) {
        throw 'A task named AI Usage Monitor exists but does not match this installation. It will not be changed.'
    }
}
function Stop-InstalledMonitor {
    $existing = Get-MonitorTask
    Assert-OwnedTask $existing
    if ($existing -and $existing.State -eq 'Running') {
        Stop-ScheduledTask -TaskName $task -TaskPath $taskPath
    }
    # Only terminate a process if its PID and command line match our installed copy.
    $saved = Read-Links
    if ($saved -and ($saved.pid -as [int])) {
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
    $previous = Get-MonitorTask
    Assert-OwnedTask $previous
    if ($Uninstall) {
        if ($previous) {
            Stop-InstalledMonitor
            Unregister-ScheduledTask -TaskName $task -TaskPath $taskPath -Confirm:$false
        }
        Write-Host 'Autostart removed. Installed files, dashboard key and settings are retained.'
        exit 0
    }
    # Verify everything possible before interrupting a previous installation.
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw 'Put the updated AI-Usage-Monitor.cjs in the same folder as this installer.'
    }
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    & $node --check $source
    if ($LASTEXITCODE -ne 0) { throw 'Node.js could not parse the monitor source.' }
    $codex = Get-Command codex.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $codex) { $codex = Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1 }
    $codexDir = Split-Path -Parent $codex.Source
    if (-not (Test-Path -LiteralPath (Join-Path $codexDir 'node_modules\@openai\codex\bin\codex.js') -PathType Leaf) -and
        -not (Test-Path -LiteralPath (Join-Path $codexDir 'codex.exe') -PathType Leaf)) {
        throw 'Cannot find a supported Codex npm entry point or codex.exe. Install the official Codex CLI first.'
    }
    if (-not (Test-Path -LiteralPath $wscript) -or -not (Test-Path -LiteralPath $cscript)) { throw 'Windows Script Host is unavailable.' }
    $backup = Join-Path ([IO.Path]::GetTempPath()) ('ai-usage-monitor-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $backup | Out-Null
    $probe = Join-Path $backup 'probe.vbs'
    Set-Content -LiteralPath $probe -Value 'WScript.Quit 0' -Encoding Unicode
    & $cscript //B //Nologo $probe | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'VBScript is not available. Use manual launch or enable the Windows optional component if appropriate.' }

    $wasRunning = $previous -and $previous.State -eq 'Running'
    if ($previous) {
        $previousXml = Export-ScheduledTask -TaskName $task -TaskPath $taskPath
        Set-Content -LiteralPath (Join-Path $backup 'previous-task.xml') -Value $previousXml -Encoding Unicode
    }
    foreach ($file in @($app,$launcher)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Copy-Item -LiteralPath $file -Destination $backup }
    }
    if (-not $previous -and (Test-Port)) { throw 'Port 8765 is busy. Stop the old PowerShell monitor with Ctrl+C, then retry.' }

    $changing = $true
    if ($previous) { Stop-InstalledMonitor; Start-Sleep -Milliseconds 800 }
    if (Test-Port) { throw 'Port 8765 is busy. Stop the old PowerShell monitor with Ctrl+C, then retry.' }
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    if ([IO.Path]::GetFullPath($source) -ne [IO.Path]::GetFullPath($app)) {
        Copy-Item -LiteralPath $source -Destination $app -Force
    }
    # VBScript keeps the console hidden and waits for Node so Task Scheduler
    # can track the monitor and restart it on failure.
    $lanArg = if ($Lan) { ' --lan' } else { '' }
    $vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$installDir"
sh.Environment("PROCESS")("PATH") = "$codexDir;" & sh.Environment("PROCESS")("PATH")
code = sh.Run(Chr(34) & "$node" & Chr(34) & " " & Chr(34) & "$app" & Chr(34) & "$lanArg", 0, True)
WScript.Quit code
"@
    Set-Content -LiteralPath $launcher -Value $vbs -Encoding Unicode
    $action = New-ScheduledTaskAction -Execute $wscript -Argument $taskArgs -WorkingDirectory $installDir
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
    $principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $current = Get-MonitorTask
    Assert-OwnedTask $current
    if ($current -and -not $previous) { throw 'A task appeared during installation. Retry after checking Task Scheduler.' }
    $registerAttempted = $true
    $registration = @{
        TaskName=$task; TaskPath=$taskPath; Action=$action; Trigger=$trigger
        Principal=$principal; Settings=$settings
    }
    if ($previous) { $registration.Force = $true }
    Register-ScheduledTask @registration | Out-Null
    $startTime = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Start-ScheduledTask -TaskName $task -TaskPath $taskPath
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
    if (-not $ready) { throw 'The registered task did not start the dashboard.' }
    $changing = $false
    Write-Host ''
    Write-Host 'Autostart installed and dashboard is responding.' -ForegroundColor Green
    Write-Host ('Local:  ' + $ready.local)
    foreach ($url in @($ready.tablet)) { if ($url) { Write-Host ('Tablet: ' + $url) } }
    Write-Host ''
    Write-Host 'The monitor runs in the background and starts at Windows sign-in.'
    Write-Host 'Private network only; do not share the dashboard URL.'
    Write-Host 'Usage data may take a moment to refresh.'
} catch {
    $failure = $_.Exception.Message
    if ($changing) {
        try {
            if ($registerAttempted) {
                $current = Get-MonitorTask
                Assert-OwnedTask $current
                if ($current) { Stop-InstalledMonitor }
                if ($previousXml) {
                    Register-ScheduledTask -TaskName $task -TaskPath $taskPath -Xml $previousXml -Force | Out-Null
                } elseif ($current) {
                    Unregister-ScheduledTask -TaskName $task -TaskPath $taskPath -Confirm:$false
                }
            }
            foreach ($file in @($app,$launcher)) {
                $old = Join-Path $backup (Split-Path -Leaf $file)
                if (Test-Path -LiteralPath $old) { Copy-Item -LiteralPath $old -Destination $file -Force }
                elseif (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
            }
            if ($wasRunning) { Start-ScheduledTask -TaskName $task -TaskPath $taskPath }
            Write-Host 'Installation failed. Previous task and files restored where applicable.'
        } catch {
            Write-Host ('Rollback failed: ' + $_.Exception.Message) -ForegroundColor Red
            Write-Host ('Backup retained at: ' + $backup)
            $backup = $null
        }
    }
    Write-Host ('ERROR: ' + $failure) -ForegroundColor Red
    exit 1
} finally {
    if ($backup -and (Test-Path -LiteralPath $backup)) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
}
