# Used by the check scripts beside it. Keep these files ASCII, like server.ps1.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$Root   = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
$Source = Join-Path $Root 'site\src'
$Sample = Join-Path $PSScriptRoot 'sample-data'
$Temp   = Join-Path ([IO.Path]::GetTempPath()) ('status-site-test-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($Temp)

function Check([string]$Name, $Good, $Seen = '') {
    if ($Good) { "ok    $Name" } else { "FAIL  $Name  $Seen" }
}

# Starts the real server.ps1 on a free port. It gets a data folder inside $Temp, never the
# one of the project: that is checked here because an empty setting would mean the real one.
# $env:SITE_DATES says how dates are written: day first, unless a part of the checks asks for something else.
if (-not $env:SITE_DATES) { $env:SITE_DATES = 'd/M/yyyy' }
function Start-Site([string]$Data, [string]$Script = "$Root\scripts\server.ps1", [int]$Tries = 5) {
    if (-not $Data.StartsWith("$Temp\")) { throw "The test server may only use a folder in $Temp." }
    [void][IO.Directory]::CreateDirectory($Data)
    $probe = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $env:SITE_PORT = $port; $env:SITE_DATA = $Data; $env:SITE_SHARE = '0'; $env:SITE_OPEN = '0'; $env:SITE_OUTLOOK = '0'
    $process = Start-Process powershell.exe -WindowStyle Hidden -PassThru -RedirectStandardOutput "$Temp\server.txt" -RedirectStandardError "$Temp\server-errors.txt" `
        -ArgumentList '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', "`"$Script`""
    $site = [pscustomobject]@{ Port = $port; Url = "http://localhost:$port"; Process = $process }
    for ($i = 0; $i -lt 100; $i++) {
        if ($process.HasExited) {
            # Between finding a free port and using it, another program can take it. Then another one will do.
            $said = [IO.File]::ReadAllText("$Temp\server.txt")
            if ($Tries -gt 1 -and $said -like '*Could not start on port*') { return Start-Site $Data $Script ($Tries - 1) }
            throw "The server did not start. $said"
        }
        try { $c = New-Object Net.Sockets.TcpClient('localhost', $port); $c.Close(); return $site } catch { Start-Sleep -Milliseconds 100 }
    }
    Stop-Started $process
    throw 'The server did not answer within 10 seconds.'
}

# Stops a program that these checks started, and only that.
function Stop-Started($Process) {
    if ($null -ne $Process -and -not $Process.HasExited) { try { $Process.Kill(); [void]$Process.WaitForExit(5000) } catch { } }
}

function Remove-Temp {
    for ($i = 0; $i -lt 60 -and [IO.Directory]::Exists($Temp); $i++) {
        try { [IO.Directory]::Delete($Temp, $true) } catch { Start-Sleep -Milliseconds 250 }
    }
}
