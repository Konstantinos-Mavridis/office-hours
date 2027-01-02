# The real server with a full list of 500 questions, and visitors that misbehave. The time
# limits are generous: they tell "answers" from "is held up", not fast from slow.
. "$PSScriptRoot\common.ps1"

Add-Type -AssemblyName System.Net.Http
$http = New-Object Net.Http.HttpClient
$http.Timeout = [TimeSpan]::FromSeconds(60)
$site = $null; $shared = $null

function Get-Page([string]$Path) {
    $w = [Diagnostics.Stopwatch]::StartNew()
    try { $r = $http.GetAsync("$($site.Url)$Path").Result; $status = [int]$r.StatusCode; $text = $r.Content.ReadAsStringAsync().Result }
    catch { $status = 0; $text = '{"asks":[]}' }   # no answer: the time says so
    return [pscustomobject]@{ Ms = $w.ElapsedMilliseconds; Status = $status; Text = $text }
}
function Send-Raw([string]$Text, [int]$Buffer = 8192) {
    $c = New-Object Net.Sockets.TcpClient; $c.ReceiveBufferSize = $Buffer; $c.Connect('localhost', $site.Port)
    $b = [Text.Encoding]::ASCII.GetBytes($Text); $c.GetStream().Write($b, 0, $b.Length)
    return $c
}

try {
    $data = "$Temp\data"; [void][IO.Directory]::CreateDirectory("$data\asks")
    $long = ('Which queue do we use for forwarding events when the consumer is down? ' * 14).Substring(0, 980)
    foreach ($i in 1..500) {
        $id = [Guid]::NewGuid().ToString('N'); $status = if ($i % 3) { 'done' } else { 'open' }
        [IO.File]::WriteAllText("$data\asks\$id.json", ('{"id":"' + $id + '","key":"' + $id + '","from":"P' + $i + '","text":"' + $long + '","urgency":"week","created":' + (1798000000000 + $i) + ',"status":"' + $status + '","reply":"yes","due":"","seen":"all"}'))
    }
    $site = Start-Site $data

    $r = Get-Page '/api/state?as=guest'
    Check 'a first start without a profile works' (Test-Path "$data\profile.json")
    Check 'all 500 questions arrive' (@((ConvertFrom-Json $r.Text).asks).Count -eq 500)
    $again = @(1..10 | ForEach-Object { (Get-Page '/api/state?as=guest').Ms } | Sort-Object)[5]
    Check 'a refresh with 500 questions is quick' ($again -lt 700) "$again ms"

    $stalled = @(1..5 | ForEach-Object { Send-Raw "GET /api/state?as=guest HTTP/1.1`r`nHost: localhost:$($site.Port)`r`n`r`n" 1024 })
    Start-Sleep -Milliseconds 700
    $ms = (Get-Page '/style.css').Ms; $stalled | ForEach-Object { $_.Close() }
    Check 'visitors who stop reading hold up nobody' ($ms -lt 2500) "$ms ms"

    $slow = Send-Raw "POST /api/asks HTTP/1.1`r`nHost: localhost:$($site.Port)`r`nX-Status-Site: 1`r`nContent-Type: application/json`r`nContent-Length: 9000`r`n`r`n{"
    Start-Sleep -Milliseconds 300
    $ms = (Get-Page '/style.css').Ms; $slow.Close()
    Check 'a question that never finishes arriving holds others up for 3 seconds at most' ($ms -lt 5500) "$ms ms"

    foreach ($i in 1..300) {
        $c = Send-Raw ("GET /api/state HTTP/1.1`r`nHost: localhost:$($site.Port)`r`nX-Pad: " + ('x' * 6000) + "`r`n`r`n")
        $c.LingerState = New-Object Net.Sockets.LingerOption($true, 0); $c.Close()
    }
    # On a busy computer it needs a moment to get through them. It has to answer again, not at once.
    $up = $false
    foreach ($n in 1..10) { Start-Sleep -Milliseconds 500; if ((Get-Page '/').Status -eq 200) { $up = $true; break } }
    Check 'the server survives 300 broken-off requests' ($up -and -not $site.Process.HasExited)

    $r = Invoke-WebRequest "$($site.Url)/api/asks" -Method POST -Headers @{ 'X-Status-Site' = '1' } -ContentType application/json -Body '{"from":"a","text":"one more"}' -UseBasicParsing
    $left = @(Get-ChildItem "$data\asks").Count; $moved = @(Get-ChildItem "$data\archive").Count
    Check 'question 501 is accepted, and 50 closed ones are archived' ($r.StatusCode -eq 201 -and $left -eq 451 -and $moved -eq 50) "$left left, $moved moved"

    # Windows turns nonsense host names away itself, until the site is shared. Sharing needs an
    # administrator, so this part uses a copy of the server that takes any name, on this
    # computer only.
    $text = [IO.File]::ReadAllText("$Root\scripts\server.ps1"); $line = '$listener.Prefixes.Add("http://localhost:$Port/")'
    if (-not $text.Contains($line)) { throw 'The line in server.ps1 that sets the address has changed. Change it here too.' }
    foreach ($folder in 'scripts', 'site') { [void][IO.Directory]::CreateDirectory("$Temp\copy\$folder") }; Copy-Item -LiteralPath $Source "$Temp\copy\site\src" -Recurse
    [IO.File]::WriteAllText("$Temp\copy\scripts\server.ps1", $text.Replace($line, $line + '; $listener.Prefixes.Add("http://127.0.0.1:$Port/")'))
    $shared = Start-Site "$Temp\copy-data" "$Temp\copy\scripts\server.ps1"
    $answers = foreach ($name in '~:8080', "a'b", 'pc42:8080') {
        try {
            $c = New-Object Net.Sockets.TcpClient('127.0.0.1', $shared.Port); $c.ReceiveTimeout = 15000
            $b = [Text.Encoding]::ASCII.GetBytes("GET / HTTP/1.1`r`nHost: $name`r`nConnection: close`r`n`r`n"); $c.GetStream().Write($b, 0, $b.Length)
            (New-Object IO.StreamReader($c.GetStream())).ReadLine().Split(' ')[1]; $c.Close()
        } catch { 'none' }
    }
    Check 'a nonsense host name does not end a shared server' (-not $shared.Process.HasExited -and "$answers" -eq '500 500 200') "answers: $answers"
    'end'
} finally {
    foreach ($s in $site, $shared) { if ($s) { Stop-Started $s.Process } }
    Remove-Temp
}
