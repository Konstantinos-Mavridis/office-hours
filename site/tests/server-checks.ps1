# Who may see and do what. A request from another computer cannot be made here, because
# sharing needs an administrator. So this takes the functions out of server.ps1 without
# starting it, and calls Invoke-Request with stand-in requests.
. "$PSScriptRoot\common.ps1"

function Import-Functions([string]$Path) {
    $script:Tree = [Management.Automation.Language.Parser]::ParseFile($Path, [ref]$null, [ref]$null)
    foreach ($f in $Tree.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) { $f.Extent.Text }
}
foreach ($text in @(Import-Functions "$Root\scripts\server.ps1")) { . ([scriptblock]::Create($text)) }
Add-Type -AssemblyName System.Net.Http
foreach ($name in '$Files', '$OpenFields', '$FullFields', '$AskMemory', '$Web', '$Fetches') {
    $line = $Tree.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq $name }, $false)
    . ([scriptblock]::Create($line[0].Extent.Text))
}
Add-Type -AssemblyName System.Runtime.Serialization
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$Outlook = $false; $MaxAsks = 20
$SiteDir = $Source; $DataDir = "$Temp\data"
$AskDir = "$DataDir\asks"; $BackDir = "$DataDir\backup"; $OldDir = "$DataDir\archive"; $CalDir = "$DataDir\calendars"
$Profile_ = "$DataDir\profile.json"; $Private_ = "$DataDir\private.json"; $Calendar = "$DataDir\calendar.json"

function Ask-Server($Method, $Path, $Body, $Local = $true, $HostName = 'localhost:8080', $Headers = @{}) {
    $sent = New-Object Net.WebHeaderCollection
    if ($Method -ne 'GET') { $sent.Set('X-Status-Site', '1') }
    foreach ($k in $Headers.Keys) { if ($null -eq $Headers[$k]) { $sent.Remove($k) } else { $sent.Set($k, [string]$Headers[$k]) } }
    $bytes = New-Object byte[] 0; if ($Body) { $bytes = $Utf8.GetBytes($Body) }
    $out = New-Object IO.MemoryStream
    $response = [pscustomobject]@{ StatusCode = 0; ContentType = ''; Headers = (New-Object Net.WebHeaderCollection); ContentLength64 = 0; OutputStream = $out }
    Add-Member -InputObject $response ScriptMethod Close { if ($args.Count) { $this.OutputStream.Write($args[0], 0, $args[0].Length) } }
    $request = [pscustomobject]@{ HttpMethod = $Method; Url = [Uri]"http://x$Path"; IsLocal = $Local; UserHostName = $HostName; Headers = $sent; InputStream = (New-Object IO.MemoryStream(, $bytes)); ContentLength64 = [long]$bytes.Length }
    Invoke-Request ([pscustomobject]@{ Request = $request; Response = $response })
    $text = $Utf8.GetString($out.ToArray()); $json = $null; try { $json = ConvertFrom-Json $text } catch { }
    return [pscustomobject]@{ Status = $response.StatusCode; Text = $text; Json = $json }
}
$owner = @{ Local = $true }
$viewer = @{ Local = $false; HostName = 'pc42:8080' }
function Day([int]$Ahead) { return (Get-Date).Date.AddDays($Ahead).ToString('yyyy-MM-dd') }
$one = Day 1; $two = Day 8; $past = Day -9

try {
    foreach ($d in $DataDir, $AskDir, $BackDir, $OldDir, $CalDir) { [void][IO.Directory]::CreateDirectory($d) }
    [IO.File]::Copy("$Sample\profile.json", $Profile_)
    [IO.File]::WriteAllText($Private_, '{"tasks":[{"text":"SECRETTASK"}]}')

    # --- the two sides
    $s = Ask-Server GET /api/state $null @owner
    Check 'owner gets the private side' ($s.Json.owner -and $s.Text -match 'SECRETTASK' -and $s.Json.rev.private -ne '0')
    $v = Ask-Server GET /api/state $null @viewer
    Check 'viewer gets no private side' (-not $v.Json.owner -and $v.Text -notmatch 'SECRETTASK' -and $v.Text -notmatch '"private"')
    Check 'local browser on the shared name is a viewer' (-not (Ask-Server GET /api/state $null $true 'pc42:8080').Json.owner)
    Check 'remote request posing as localhost is a viewer' (-not (Ask-Server GET /api/state $null $false 'localhost:8080').Json.owner)
    Check 'owner gets desk.js' ((Ask-Server GET /desk.js $null @owner).Status -eq 200)
    Check 'viewer gets no desk.js' ((Ask-Server GET /desk.js $null @viewer).Status -eq 404)
    Check 'the address that corrects past days gives a viewer nothing more' ((Ask-Server GET '/api/state?correct' $null @viewer).Text -ceq $v.Text -and (Ask-Server GET '/?correct' $null @viewer).Text -ceq (Ask-Server GET / $null @viewer).Text -and (Ask-Server GET '/desk.js?correct' $null @viewer).Status -eq 404)
    foreach ($p in '/../server.ps1', '/../../scripts/server.ps1', '/scripts/server.ps1', '/first-run.json', '/src/app.js', '/tests/run.ps1') { Check "unknown path is 404: $p" ((Ask-Server GET $p $null @owner).Status -eq 404) }
    foreach ($p in '/api/profile', '/api/private') { Check "viewer cannot save $p" ((Ask-Server PUT $p '{"a":1}' @viewer).Status -eq 403) }
    Check 'another web site cannot post here' ((Ask-Server POST /api/asks '{"from":"a","text":"b"}' -Headers @{ 'X-Status-Site' = $null }).Status -eq 403)

    # --- imported calendars: titles and places, for the owner alone
    $cal = '/api/calendars/abc123def'; $body = '{"events":[{"title":"SECRETMEETING"}]}'
    Check 'viewer cannot save a calendar' ((Ask-Server PUT $cal $body @viewer).Status -eq 403 -and -not (Test-Path "$CalDir\abc123def.json"))
    Check 'owner saves one and gets it back' ((Ask-Server PUT $cal $body @owner).Status -eq 200 -and (Ask-Server GET $cal $null @owner).Text -eq $body)
    Check 'viewer cannot read it' ((Ask-Server GET $cal $null @viewer).Status -eq 404)
    Check 'nor does the colleague view, not even here' ((Ask-Server GET "${cal}?as=guest" $null @owner).Status -eq 404)
    Check 'viewer cannot delete it' ((Ask-Server DELETE $cal $null @viewer).Status -eq 403 -and (Test-Path "$CalDir\abc123def.json"))
    $v = Ask-Server GET /api/state $null @viewer; $s = Ask-Server GET /api/state $null @owner
    Check 'only the owner hears that it exists' ($v.Text -notmatch 'abc123def|SECRETMEETING|calendars' -and @($s.Json.calendars)[0] -eq 'abc123def' -and $s.Text -notmatch 'SECRETMEETING')
    Check 'viewer gets no calendars.js' ((Ask-Server GET /calendars.js $null @viewer).Status -eq 404 -and (Ask-Server GET /calendars.js $null @owner).Status -eq 200)
    Check 'a calendar that is not JSON is refused' ((Ask-Server PUT /api/calendars/abc123xyz "{'a':1}" @owner).Status -eq 400)
    foreach ($p in '/api/calendars/..%2Fprofile', '/api/calendars/ABC', '/api/calendars/profile.json', '/api/calendars/') { Check "no calendar has the name $p" ((Ask-Server GET $p $null @owner).Status -eq 404 -and (Ask-Server PUT $p $body @owner).Status -eq 404) }
    Check 'another web site cannot put one here' ((Ask-Server PUT $cal $body -Headers @{ 'X-Status-Site' = $null }).Status -eq 403)
    Check 'owner deletes it' ((Ask-Server DELETE $cal $null @owner).Status -eq 200 -and -not (Test-Path "$CalDir\abc123def.json") -and (Ask-Server GET $cal $null @owner).Status -eq 404)
    $s = Ask-Server GET /api/state $null @owner

    # --- following a calendar by its address
    Check 'viewer cannot make the server fetch anything' ((Ask-Server POST /api/fetch '{"url":"https://example.org/a.ics"}' @viewer).Status -eq 403)
    foreach ($u in 'http://example.org/a.ics', 'file:///c:/windows/win.ini', 'ftp://example.org/a', '\\\\server\\share', 'example.org', '') { Check "the address '$u' is refused" ((Ask-Server POST /api/fetch "{`"url`":`"$u`"}" @owner).Status -eq 400 -and $Fetches.Count -eq 0) }
    $probe = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0); $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $remote = New-Object Net.HttpListener; $remote.Prefixes.Add("http://localhost:$port/"); $remote.Start()
    function Ask-Remote([string]$At, [int]$Status, [string]$Text, [string]$Header = '', [string]$Value = '') {
        $out = New-Object IO.MemoryStream
        $response = [pscustomobject]@{ StatusCode = 0; ContentType = ''; Headers = (New-Object Net.WebHeaderCollection); ContentLength64 = 0; OutputStream = $out }
        Add-Member -InputObject $response ScriptMethod Close { if ($args.Count) { $this.OutputStream.Write($args[0], 0, $args[0].Length) } }
        Start-Fetch ([pscustomobject]@{ Request = [pscustomobject]@{ HttpMethod = 'POST' }; Response = $response }) $At
        $sent = ''
        if ($Status) {
            $c = $remote.GetContextAsync().Result
            $sent = @($c.Request.Headers.AllKeys | Sort-Object) -join ','
            $bytes = $Utf8.GetBytes($Text); $c.Response.StatusCode = $Status
            if ($Header) { $c.Response.Headers.Set($Header, $Value) }
            $c.Response.Close($bytes, $true)
            if ($Header -eq 'Location' -and $Value -like '/*') {   # the second address answers as well
                for ($i = 0; $i -lt 200 -and -not $Fetches[0].Address.AbsolutePath.Equals($Value); $i++) { Complete-Fetches; Start-Sleep -Milliseconds 25 }
                $c = $remote.GetContextAsync().Result; $c.Response.Close($Utf8.GetBytes("at $($c.Request.Url.AbsolutePath)"), $true)
            }
        }
        for ($i = 0; $i -lt 600 -and $response.StatusCode -eq 0; $i++) { Complete-Fetches; Start-Sleep -Milliseconds 25 }
        return [pscustomobject]@{ Status = $response.StatusCode; Text = $Utf8.GetString($out.ToArray()); Sent = $sent }
    }
    $greek = [string][char]0x395 + [char]0x3BF
    $r = Ask-Remote "http://localhost:$port/a.ics" 200 "BEGIN:VCALENDAR $greek"
    Check 'what the other site answers is passed on as it is' ($r.Status -eq 200 -and $r.Text -ceq "BEGIN:VCALENDAR $greek") $r.Text
    Check 'nothing but the usual headers is sent there' ($r.Sent -cmatch '^(Connection,)?Host(,User-Agent)?$') $r.Sent
    $r = Ask-Remote "http://localhost:$port/b.ics" 404 'no'; Check 'an error there is said' ($r.Status -eq 502 -and $r.Text -match 'answered 404') $r.Text
    [void](Ask-Remote "http://localhost:$port/d.ics" 200 'x' 'Set-Cookie' 'track=me123; path=/'); $r = Ask-Remote "http://localhost:$port/e.ics" 200 'x'
    Check 'a cookie from there is not kept' ($r.Sent -notmatch 'Cookie') $r.Sent
    $r = Ask-Remote "http://localhost:$port/f.ics" 302 '' 'Location' '/g.ics'; Check 'a site may send on to another address' ($r.Status -eq 200 -and $r.Text -eq 'at /g.ics') $r.Text
    $Fetches.Clear(); $sent = [pscustomobject]@{ StatusCode = 0; ContentType = ''; Headers = (New-Object Net.WebHeaderCollection); ContentLength64 = 0; OutputStream = (New-Object IO.MemoryStream) }
    Add-Member -InputObject $sent ScriptMethod Close { if ($args.Count) { $this.OutputStream.Write($args[0], 0, $args[0].Length) } }
    $moved = New-Object Net.Http.HttpResponseMessage 302; $moved.Headers.Location = [Uri]'http://localhost:8080/api/state'
    $Fetches.Add(@{ Context = [pscustomobject]@{ Request = [pscustomobject]@{ HttpMethod = 'POST' }; Response = $sent }; Address = [Uri]'https://example.org/a.ics'; Left = 5; Task = [Threading.Tasks.Task]::FromResult($moved) }); Complete-Fetches
    Check 'but not from https to plain http' ($sent.StatusCode -eq 502 -and $Fetches.Count -eq 0) $sent.StatusCode
    $remote.Close(); $r = Ask-Remote "http://localhost:$port/c.ics" 0 ''; Check 'so is a site that is not there' ($r.Status -eq 502 -and $r.Text -match 'could not be reached') $r.Text
    Check 'nothing is left waiting' ($Fetches.Count -eq 0)

    # --- saving
    Check 'save without a revision is refused' ((Ask-Server PUT /api/private '{"a":1}' @owner).Status -eq 409)
    $first = @{ 'X-Status-Rev' = $s.Json.rev.private }
    $r = Ask-Server PUT /api/private '{"tasks":[]}' @owner -Headers $first
    Check 'save with the right revision works' ($r.Status -eq 200 -and $r.Json.rev)
    Start-Sleep -Milliseconds 30
    Check 'second save with the old revision is refused' ((Ask-Server PUT /api/private '{"tasks":[1]}' @owner -Headers $first).Status -eq 409)
    Check 'save with the returned revision works' ((Ask-Server PUT /api/private '{"tasks":[2]}' @owner -Headers @{ 'X-Status-Rev' = $r.Json.rev }).Status -eq 200)
    Check 'broken JSON is refused' ((Ask-Server PUT /api/private "{'a':1}" @owner -Headers @{ 'X-Status-Rev' = $r.Json.rev }).Status -eq 400)

    # --- questions, and who learns what of them
    $open = Ask-Server POST /api/asks '{"from":"ASKERONE","text":"public one ,\"key\":\"0123456789abcdef0123456789abcdef\" end","urgency":"now"}' @viewer
    $mine = Ask-Server POST /api/asks '{"from":"ASKERTWO","text":"PRIVATEONE","seen":"me"}' @viewer
    $talk = Ask-Server POST /api/asks ('{"from":"ASKERTHREE","text":"TALKTOPIC","slot":"' + $one + 'T10:00","mins":15}') @viewer
    $openKey = @{ 'X-Status-Keys' = $open.Json.key }; $mineKey = @{ 'X-Status-Keys' = $mine.Json.key }
    Check 'sending returns id and secret' ($open.Status -eq 201 -and $open.Json.key.Length -eq 32 -and $talk.Status -eq 201)
    $v = Ask-Server GET /api/state $null @viewer
    Check 'viewer sees the public question only' (@($v.Json.asks).Count -eq 1 -and $v.Text -notmatch 'PRIVATEONE|TALKTOPIC|ASKERTWO|ASKERTHREE')
    Check 'others do not learn who asked' ($v.Text -notmatch 'ASKER')
    Check 'owner as guest gets exactly what a viewer gets' ((Ask-Server GET '/api/state?as=guest' $null @owner).Text -ceq $v.Text)
    Check 'guest view cannot write' ((Ask-Server PUT '/api/private?as=guest' '{"a":1}' @owner).Status -eq 403)
    Check 'viewers get no revisions' ($v.Text -notmatch '"rev"')
Check 'the order of dates is for the owner alone' ($s.Json.dateOrder -ceq 'dmy' -and $v.Text -notmatch 'dateOrder') "$($s.Json.dateOrder)"
$code = [Management.Automation.Language.Parser]::ParseFile("$Root\scripts\server.ps1", [ref]$null, [ref]$null).FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in 'Get-Setting', 'Get-DateOrder' }, $false) | ForEach-Object { $_.Extent.Text }
$orders = & ([scriptblock]::Create(($code -join "`n") + "`n" + 'foreach ($f in $args) { $env:SITE_DATES = $f; Get-DateOrder }')) 'M/d/yyyy' 'dd.MM.yyyy' 'yyyy-MM-dd' "dddd, d 'de' MMMM yyyy" 'ddd, MMM d, yy' '"}<x' 'mm/dd/yyyy' 'DD/MM/YYYY' "'Md' d/M/yyyy" ''; $env:SITE_DATES = 'd/M/yyyy'
$here = -join @([regex]::Matches(((Get-Culture).DateTimeFormat.ShortDatePattern -replace "'[^']*'|d{3,}", ''), '[dMy]') | ForEach-Object { $_.Value.ToLowerInvariant() } | Select-Object -Unique)
Check 'every format gives its order, and nothing else' (($orders[0..8] -join ',') -ceq 'mdy,dmy,ymd,dmy,mdy,,mdy,dmy,dmy') ($orders -join ',')
Check 'without a setting it is the order of Windows on this computer' ($here -and $orders[9] -ceq $here) "$($orders[9]), $here"
    Check 'text that looks like a secret survives' ($v.Json.asks[0].text -match 'key":"0123456789abcdef0123456789abcdef" end')
    Check 'no secret reaches a viewer' ($v.Text -notmatch $open.Json.key -and $v.Text -notmatch $mine.Json.key)
    Check 'requested time shows as taken' ($v.Json.taken[0].slot -eq "${one}T10:00" -and $v.Json.taken[0].mins -eq 15 -and -not $v.Json.taken[0].agreed)
    $w = Ask-Server GET /api/state $null @viewer -Headers @{ 'X-Status-Keys' = "zz,$($mine.Json.key)" }
    Check 'the sender sees their private question' ($w.Text -match 'PRIVATEONE' -and $w.Text -notmatch 'TALKTOPIC' -and $w.Text -notmatch $mine.Json.key)
    $o = Ask-Server GET /api/state $null @owner
    Check 'owner sees all three and no secrets' (@($o.Json.asks).Count -eq 3 -and $o.Text -notmatch $mine.Json.key)

    # --- answering and taking back
    Check 'viewer cannot answer' ((Ask-Server PUT "/api/asks/$($open.Json.id)" '{"status":"done"}' @viewer).Status -eq 403)
    Check 'viewer with the secret cannot answer' ((Ask-Server PUT "/api/asks/$($open.Json.id)" '{"status":"done"}' @viewer -Headers $openKey).Status -eq 403)
    Check 'viewer without the secret cannot delete' ((Ask-Server DELETE "/api/asks/$($open.Json.id)" $null @viewer -Headers $mineKey).Status -eq 403)
    Check 'owner answers' ((Ask-Server PUT "/api/asks/$($mine.Json.id)" '{"status":"done","reply":"yes"}' @owner).Status -eq 200)
    Check 'sender cannot delete an answered one' ((Ask-Server DELETE "/api/asks/$($mine.Json.id)" $null @viewer -Headers $mineKey).Status -eq 403)
    Check 'sender takes back an open one' ((Ask-Server DELETE "/api/asks/$($open.Json.id)" $null @viewer -Headers $openKey).Status -eq 200)
    Check 'owner promises a day' ((Ask-Server PUT "/api/asks/$($mine.Json.id)" ('{"status":"open","due":"' + $two + '"}') @owner).Status -eq 200)
    Check 'nonsense day is refused' ((Ask-Server PUT "/api/asks/$($mine.Json.id)" '{"status":"open","due":"soon"}' @owner).Status -eq 400)
    Check 'owner turns a time down' ((Ask-Server PUT "/api/asks/$($talk.Json.id)" '{"status":"no","reply":"Tuesday?"}' @owner).Status -eq 200)
    Check 'a time turned down is free again' (@((Ask-Server GET /api/state $null @viewer).Json.taken).Count -eq 0)

    # --- times
    $times = foreach ($t in @('10:00', 30), @('10:15', 15), @('10:30', 15)) { (Ask-Server POST /api/asks ('{"from":"a","text":"b","slot":"' + $two + 'T' + $t[0] + '","mins":' + $t[1] + '}') @viewer).Status }
    Check 'a second request for the same time is refused, one beside it is not' ("$times" -eq '201 409 201') "$times"
    foreach ($t in '2026-13-40T10:00', 'x', "$one 10:00") { Check "bad time $(if ($t -match '^20') { $t.Substring(10) } else { $t }) is refused" ((Ask-Server POST /api/asks ('{"from":"a","text":"b","slot":"' + $t + '","mins":15}') @viewer).Status -eq 400) }
    Check 'bad length is refused' ((Ask-Server POST /api/asks ('{"from":"a","text":"b","slot":"' + $one + 'T10:00","mins":500}') @viewer).Status -eq 400)

    # --- files from other versions
    $old = [Guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText("$AskDir\$old.json", '{"id":"0","from":"Old","text":"old format","urgency":"week","created":1,"status":"open","reply":""}')
    Check 'a question saved by the old version still loads' ((Ask-Server GET /api/state $null @viewer).Text -match 'old format')
    [IO.File]::WriteAllText("$AskDir\$([Guid]::NewGuid().ToString('N')).json", '{"id":"0","from":"Odd","text":"ODDSEEN","created":1,"status":"open","seen":"True","later":"NEWFIELD"}')
    $o = Ask-Server GET /api/state $null @owner
    Check 'an unknown audience means owner only' ((Ask-Server GET /api/state $null @viewer).Text -notmatch 'ODDSEEN' -and $o.Text -match 'ODDSEEN')
    Check 'a field nobody listed is sent to nobody' ($o.Text -notmatch 'NEWFIELD')
    Check 'the old question can be answered' ((Ask-Server PUT "/api/asks/$old" '{"status":"done","reply":"x"}' @owner).Status -eq 200)
    Check 'and nobody can delete it without a secret' ((Ask-Server DELETE "/api/asks/$old" $null @viewer).Status -eq 403)

    # --- a full list: closed ones make room, except a talk still to come
    [IO.File]::WriteAllText("$AskDir\$([Guid]::NewGuid().ToString('N')).json", '{"id":"0","from":"a","text":"TALKTOCOME","created":1,"status":"done","seen":"me","slot":"' + $one + 'T12:00","mins":15}')
    [IO.File]::WriteAllText("$AskDir\$([Guid]::NewGuid().ToString('N')).json", '{"id":"0","from":"a","text":"TALKGONE","created":1,"status":"done","seen":"me","slot":"' + $past + 'T12:00","mins":15}')
    $MaxAsks = 8; $status = 201
    for ($i = 0; $i -lt 12 -and $status -eq 201; $i++) { $status = (Ask-Server POST /api/asks '{"from":"a","text":"fill"}' @viewer).Status }
    $archived = "$(Get-ChildItem $OldDir | ForEach-Object { [IO.File]::ReadAllText($_.FullName) })"
    Check 'a full list makes room, and refuses only when all are open' ($status -eq 429 -and $archived -match 'old format' -and $archived -match 'TALKGONE') $archived
    Check 'an agreed talk still to come is not archived' ($archived -notmatch 'TALKTOCOME' -and (Ask-Server GET /api/state $null @owner).Text -match 'TALKTOCOME')

    # --- calendar.ps1: what lies wholly outside the working hours never leaves the computer.
    # Outlook itself is not touched here, only the function that decides.
    foreach ($text in @(Import-Functions "$Root\scripts\calendar.ps1")) { . ([scriptblock]::Create($text)) }
    $hours = @(Get-Hours "$Sample\profile.json")   # Monday to Friday, 09:00 to 17:00
    foreach ($c in @(
        @('in the middle of the day', '2026-12-28 11:00', '2026-12-28 12:00', $true), @('in the evening', '2026-12-28 19:30', '2026-12-28 20:15', $false),
        @('on a Sunday', '2026-12-27 10:00', '2026-12-27 11:00', $false), @('until the minute work starts', '2026-12-28 08:00', '2026-12-28 09:00', $false),
        @('one minute into work', '2026-12-28 08:00', '2026-12-28 09:01', $true), @('from one minute before the end', '2026-12-28 16:59', '2026-12-28 18:00', $true),
        @('from the minute work ends', '2026-12-28 17:00', '2026-12-28 18:00', $false), @('through the night', '2026-12-28 22:00', '2026-12-29 02:00', $false),
        @('through the night into work', '2026-12-28 22:00', '2026-12-29 10:00', $true), @('over several days', '2026-12-26 00:00', '2026-12-29 00:00', $true),
        @('for the whole of a Saturday', '2026-12-26 00:00', '2026-12-27 00:00', $false), @('for the whole of a Monday', '2026-12-28 00:00', '2026-12-29 00:00', $true)
    )) { Check "calendar entry $($c[0]): $(if ($c[3]) { 'sent' } else { 'left out' })" ((Test-Hours $hours ([datetime]$c[1]) ([datetime]$c[2])) -eq $c[3]) }
    # Tuesday 29 December has hours of its own here, and so has Saturday. Wednesday has only a desk.
    $page = [IO.File]::ReadAllText("$Sample\profile.json").Replace('"placeToday": null', '"days": { "2026-12-29": { "hours": [{ "from": "10:00", "to": "20:00" }] }, "2026-12-30": { "desk": "4.127" }, "2027-01-02": { "hours": [{ "from": "09:00", "to": "11:00" }, { "from": "12:00", "to": "14:00" }] } }')
    [IO.File]::WriteAllText("$Temp\days.json", $page); $hours = @(Get-Hours "$Temp\days.json")
    foreach ($c in @(
        @('in the evening of a day with later hours', '2026-12-29 19:30', '2026-12-29 20:15', $true), @('before that day starts', '2026-12-29 09:00', '2026-12-29 10:00', $false),
        @('in the evening a week later', '2027-01-05 19:30', '2027-01-05 20:15', $false), @('on a Saturday with hours', '2027-01-02 13:00', '2027-01-02 13:30', $true),
        @('between the hours of that Saturday', '2027-01-02 11:00', '2027-01-02 12:00', $false), @('on a day with only a desk', '2026-12-30 10:00', '2026-12-30 11:00', $true), @('in the evening of that one', '2026-12-30 19:00', '2026-12-30 20:00', $false)
    )) { Check "calendar entry $($c[0]): $(if ($c[3]) { 'sent' } else { 'left out' })" ((Test-Hours $hours ([datetime]$c[1]) ([datetime]$c[2])) -eq $c[3]) }
    foreach ($day in @('null', '{ "hours": "10-18" }', '{ "hours": [{ "from": "10:00" }] }', '{ "hours": [null] }', '[]')) {
        [IO.File]::WriteAllText("$Temp\days.json", [IO.File]::ReadAllText("$Sample\profile.json").Replace('"placeToday": null', '"days": { "2026-12-29": ' + $day + ' }')); $hours = @(Get-Hours "$Temp\days.json")
        Check "a damaged day $day does not open the evenings" (@($hours).Count -eq 7 -and -not (Test-Hours $hours ([datetime]'2026-12-30 19:00') ([datetime]'2026-12-30 20:00')) -and (Test-Hours $hours ([datetime]'2026-12-29 11:00') ([datetime]'2026-12-29 12:00'))) @($hours).Count
    }
    # --- where everything is: start.bat finds the server, and the server the page and the data, also without start.bat
    $start = [IO.File]::ReadAllText("$Root\start.bat"); $script_ = [regex]::Match($start, '-File "%~dp0([^"]+)"').Groups[1].Value
    Check 'start.bat starts the server that is there' ($script_ -and [IO.File]::Exists("$Root\$script_")) $script_
    foreach ($name in 'start.bat', 'correct-past-days.bat', 'site\tests\run-tests.bat') { $text = [IO.File]::ReadAllText("$Root\$name"); Check "$name has the line endings that Windows needs" ($text.Contains("`r`n") -and -not $text.Replace("`r`n", '').Contains("`n")) }
    # Every topic of the checks and every kind of random weeks has a computer on GitHub: one that is missing there would never run.
    $list = { param($file, $pattern) @([regex]::Matches([IO.File]::ReadAllText($file).Replace("`r", ''), $pattern) | ForEach-Object { $_.Groups[1].Value }) }
    if (Test-Path "$Root\.github\workflows\checks.yml") {
        $here = @(& $list "$PSScriptRoot\run.ps1" "@\('[^']+', '[^']+\.ps1', '[^']*', '([^']+)'\)" | Sort-Object -Unique) -join '|'; $there = @(& $list "$Root\.github\workflows\checks.yml" '(?m)^ {10}- (.+)$' | Sort-Object) -join '|'
        Check 'every topic of the checks runs on GitHub, under its name' ($here -and $here -ceq $there) "$here  $there"
        $here = @(& $list "$PSScriptRoot\random-checks.js" "(?m)^    '([^']+)': \{") -join '|'; $there = @(& $list "$Root\.github\workflows\random.yml" '(?m)^ {10}- (.+)$') -join '|'; $run_ = [regex]::Match([IO.File]::ReadAllText("$PSScriptRoot\run.ps1"), "(?m)^\`$kinds = @\('(.+)'\)").Groups[1].Value.Replace("', '", '|')
        Check 'and so does every kind of random weeks, in the same order' ($here -and $here -ceq $there -and $here -ceq $run_) "$here  $there  $run_"
    }
    Check 'and keeps the data folder beside itself' ($start -match '(?m)^set "SITE_DATA=%~dp0data"\s*$')
    # --- a data folder that cannot be used: said at the start, and not with the first question of a colleague.
    # The port is taken, so that the server ends in any case. Where Windows allows long paths, nothing is wrong with one.
    $long = "$Temp\long"; while ($long.Length -lt 225) { $long += '\' + ('x' * [Math]::Max(1, [Math]::Min(40, 224 - $long.Length))) }
    [void][IO.Directory]::CreateDirectory("$long\asks"); $works = $true; try { [IO.File]::WriteAllText("$long\asks\$('1' * 32).json.tmp", '') } catch { $works = $false }
    # 200 characters are not too many, even if something else is wrong there. And a drive that is not there is said as well.
    $near = "$Temp\near"; while ($near.Length -lt 200) { $near += '\' + ('y' * [Math]::Max(1, [Math]::Min(40, 199 - $near.Length))) }
    [void][IO.Directory]::CreateDirectory($near); [IO.File]::WriteAllText("$near\asks", ''); $letter = @('Q', 'X', 'Y', 'Z', 'W', 'V' | Where-Object { -not [IO.Directory]::Exists("${_}:\") })[0]
    [IO.File]::WriteAllText("$Temp\a file", ''); $hold = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0); $hold.Start(); $kept = $env:SITE_PORT, $env:SITE_DATA
    try {
        $env:SITE_PORT = $hold.LocalEndpoint.Port; $said = foreach ($data in $long, "$Temp\a file", $near, "${letter}:\data", " `"$Temp\quoted\`" ", "$Temp\a|b", "${letter}:") { $env:SITE_DATA = $data; (& powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "$Root\scripts\server.ps1") -join ' ' }
    } finally { $hold.Stop(); $env:SITE_PORT, $env:SITE_DATA = $kept }
    Check 'a path that is too long is said at the start' ($(if ($works) { $said[0] -like 'Could not start on port*' } else { $said[0] -like 'The data folder cannot be used*too long for Windows*' })) "$works $($said[0])"
    Check 'so is a folder that cannot be used for another reason' ($said[1] -like 'The data folder cannot be used*' -and $said[1] -notlike '*too long*') $said[1]
    Check 'and the length is only named if it is the reason' ($said[2] -like 'The data folder cannot be used*' -and $said[2] -notlike '*too long*') $said[2]
    Check 'a drive that is not there is said in the same way' ($said[3] -like 'The data folder cannot be used*' -and $said[3] -notlike '*Join-Path*') $said[3]
    Check 'so is a name that Windows does not allow' ($said[5] -like 'The data folder cannot be used*' -and $said[5] -notlike '*too long*' -and $said[5] -notlike '*server.ps1*') $said[5]
    Check 'a drive alone is its main folder, and not the one where the server was started' ($said[6] -like 'The data folder cannot be used*' -and -not [IO.Directory]::Exists("$Root\asks") -and [IO.File]::ReadAllText("$Root\scripts\server.ps1") -match '\$AskDir   = "\$DataDir\\asks"') $said[6]
    Check 'quotes and blanks around the folder do no harm' ($said[4] -like 'Could not start on port*' -and [IO.Directory]::Exists("$Temp\quoted\asks")) $said[4]
    # A ZIP that was downloaded and not unblocked: Windows refuses the script, and start.bat says what to do.
    [void][IO.Directory]::CreateDirectory("$Temp\got & it\scripts"); [IO.File]::WriteAllText("$Temp\got & it\start.bat", $start.Replace('pause', 'echo WAITS')); $fails = "$Temp\got & it\scripts\server.ps1"
    [IO.File]::WriteAllText($fails, 'exit 1'); $plain = (& "$Temp\got & it\start.bat" 2>&1 | Out-String)
    Set-Content -LiteralPath $fails -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3"; $ErrorActionPreference = 'Continue'; $blocked = (& "$Temp\got & it\start.bat" 2>&1 | Out-String); $ErrorActionPreference = 'Stop'
    Check 'a start that fails waits, and says nothing of a download that there was not' ($plain -match 'WAITS' -and $plain -notmatch 'Unblock|cannot find') $plain
    Check 'after a download that was not unblocked it says what to do' ($blocked -match 'tick Unblock' -and $blocked -match 'WAITS') $blocked
    [IO.File]::WriteAllText($fails, 'exit 0'); Check 'a start that ends well just ends' ((& "$Temp\got & it\start.bat" 2>&1 | Out-String) -notmatch 'WAITS')
    $lines = @([IO.File]::ReadAllLines("$Root\$script_") | Where-Object { $_ -match '^\$(Root|SiteDir|DataDir) +=' }) -join "`n"
    $found = & ([scriptblock]::Create("function Get-Setting(`$Name, `$Default) { `$Default }`n$($lines.Replace('$PSScriptRoot', "'$([Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent((Split-Path -Parent "$Root\$script_")))'"))`n`$SiteDir, `$DataDir"))
    Check 'without start.bat the server uses the same data folder' ($found[1] -eq (Join-Path $Root 'data')) $found[1]
    Check 'and all that it sends or starts with is there' ($found[0] -eq $Source -and -not @(@($Files.Values | ForEach-Object { $_[0] }) + 'first-run.json' | Where-Object { -not [IO.File]::Exists("$($found[0])\$_") }).Count) $found[0]
    # --- the ZIP of a release has only what it needs to run. A copy of just that is started, and sends all its files.
    if (Test-Path "$Root\.github\workflows\release.yml") {
        $list = [regex]::Match([IO.File]::ReadAllText("$Root\.github\workflows\release.yml"), '(?m)^  PACKAGE: (.+?)\s*$').Groups[1].Value -split ' '; $pack = "$Temp\pack"
        foreach ($item in $list) { $to = "$pack\$($item.Replace('/', '\'))"; [void][IO.Directory]::CreateDirectory((Split-Path -Parent $to)); Copy-Item -LiteralPath "$Root\$($item.Replace('/', '\'))" $to -Recurse }
        $there = @(Get-ChildItem -LiteralPath $pack -Recurse -File | ForEach-Object { $_.FullName.Substring($pack.Length + 1) })
        Check 'the ZIP of a release has no checks and nothing for GitHub' ($there.Count -gt 10 -and -not @($there | Where-Object { $_ -match 'tests|github|releases|sample' }).Count) ($there -join ', ')
        $readme = [IO.File]::ReadAllText("$pack\docs\README.md"); $pictures = @([regex]::Matches($readme, '(?:src|srcset)="([^":]+)"') | ForEach-Object { $_.Groups[1].Value })
        Check 'it has the pictures of its README' ($pictures.Count -and -not @($pictures | Where-Object { -not [IO.File]::Exists("$pack\docs\$($_.Replace('/', '\'))") }).Count) ($pictures -join ', ')
        $kept = $env:SITE_PORT, $env:SITE_DATA; $site = Start-Site "$Temp\pack-data" "$pack\scripts\server.ps1"
        try { $bad = @(@($Files.Keys) + '/api/state' | Where-Object { try { (Invoke-WebRequest "$($site.Url)$_" -UseBasicParsing -TimeoutSec 15).StatusCode -ne 200 } catch { $true } }) } finally { Stop-Started $site.Process; $env:SITE_PORT, $env:SITE_DATA = $kept }
        Check 'and it starts and sends the whole page with nothing else there' (-not $bad.Count) ($bad -join ', ')
    }
    # --- the file that opens the page for past days: it takes the port from start.bat, and says so if nothing runs there
    [void][IO.Directory]::CreateDirectory("$Temp\a & b")
    [IO.File]::WriteAllText("$Temp\a & b\correct.bat", [IO.File]::ReadAllText("$Root\correct-past-days.bat").Replace('start ""', 'echo OPENS').Replace('pause', 'echo WAITS').Replace('SITE_PORT=8080', 'SITE_PORT=1').Replace('curl.exe --noproxy "*" -s -o nul --max-time 5', 'call "%~dp0ask.bat"'))
    [IO.File]::WriteAllText("$Temp\a & b\ask.bat", '@exit /b 0')
    foreach ($line in 'set "SITE_PORT=8123" ', 'set SITE_PORT=8123', 'SET "SITE_PORT=8123"', '  set SITE_PORT=8123  ') {
        [IO.File]::WriteAllText("$Temp\a & b\start.bat", "@echo off`r`nrem SITE_PORT is below.`r`n$line`r`n"); $said = (& "$Temp\a & b\correct.bat") -join ' '
        Check "it finds the port in '$line'" ($said -like '*OPENS "http://localhost:8123/?correct"*') $said
    }
    [IO.File]::WriteAllText("$Temp\a & b\start.bat", ([IO.File]::ReadAllText("$Root\start.bat") -replace 'SITE_PORT=\d+', 'SITE_PORT=8123'))   # whatever port is set there
    foreach ($up in $true, $false) {
        [IO.File]::WriteAllText("$Temp\a & b\ask.bat", "@exit /b $(if ($up) { 0 } else { 7 })"); $said = (& "$Temp\a & b\correct.bat") -join ' '
        if ($up) { Check 'the file for past days opens the port of start.bat' ($said -like '*OPENS "http://localhost:8123/?correct"*') $said }
        else { Check 'without a running site it says what to do' ($said -like '*The site is not running.*start.bat*WAITS*' -and $said -notlike '*OPENS*') $said }
    }
    'end'
} finally { Remove-Temp }
