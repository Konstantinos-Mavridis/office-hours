# office hours: a small status site. Windows PowerShell 5.1 or later, no modules, no installation.
# Settings come from environment variables set in start.bat.
# Keep this file ASCII: Windows PowerShell 5.1 misreads UTF-8 scripts without a BOM.

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

if ("$($ExecutionContext.SessionState.LanguageMode)" -ne 'FullLanguage') {
    Write-Host 'PowerShell is locked down on this computer (Constrained Language Mode).'
    Write-Host 'The server cannot run here. See "If PowerShell is locked down" in docs\README.md.'
    exit 1
}

function Get-Setting([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ([string]::IsNullOrEmpty($value)) { return $Default }
    return $value
}

$Port     = [int](Get-Setting 'SITE_PORT' '8080')
$Share    = (Get-Setting 'SITE_SHARE' '0') -eq '1'
$OpenPage = (Get-Setting 'SITE_OPEN' '0') -eq '1'
$Root     = Split-Path -Parent $PSScriptRoot
$SiteDir  = Join-Path $Root 'site\src'
# Put together as text: Join-Path breaks off if something is wrong with the folder, and the start says it better.
$DataDir  = (Get-Setting 'SITE_DATA' (Join-Path $Root 'data')).Trim(' ', '"').TrimEnd('\', '/')
if (-not $DataDir) { $DataDir = Join-Path $Root 'data' }
$AskDir   = "$DataDir\asks"
$BackDir  = "$DataDir\backup"
$OldDir   = "$DataDir\archive"
$CalDir   = "$DataDir\calendars"
$Profile_ = "$DataDir\profile.json"
$Private_ = "$DataDir\private.json"
$Outlook  = (Get-Setting 'SITE_OUTLOOK' '0') -eq '1'
$Calendar = "$DataDir\calendar.json"
$Utf8    = New-Object System.Text.UTF8Encoding($false)
$MaxAsks  = 500

# Only these files are ever served, so a crafted path cannot reach anything else. The
# last value says who gets a file: the code of the private desk is for the owner alone.
$Files = @{
    '/'          = @('index.html', 'text/html; charset=utf-8',       'all')
    '/app.js'    = @('app.js',     'text/javascript; charset=utf-8', 'all')
    '/desk.js'   = @('desk.js',    'text/javascript; charset=utf-8', 'owner')
    '/calendars.js' = @('calendars.js', 'text/javascript; charset=utf-8', 'owner')
    '/style.css' = @('style.css',  'text/css; charset=utf-8',        'all')
}

# The order of day, month and year in the short date that Windows is set to under Region, such as
# "mdy" for M/d/yyyy. The owner's page writes its dates in that order. It is read each time, so a
# change there shows without a restart. SITE_DATES goes before it, like SITE_DATES=d/M/yyyy.
function Get-DateOrder {
    $format = Get-Setting 'SITE_DATES' "$([Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Control Panel\International', 'sShortDate', ''))"
    $format = ($format -replace "'[^']*'", '') -replace 'd{3,}', ''   # names of days and words in quotes
    return -join @([regex]::Matches($format, '(?i)[dmy]') | ForEach-Object { $_.Value.ToLowerInvariant() } | Select-Object -Unique)
}

# ---------- storage ----------

function Read-Text([string]$Path) { return [IO.File]::ReadAllText($Path, $Utf8) }

# Write to a temp file, then swap it in, so a crash cannot leave a half-written file.
function Write-Text([string]$Path, [string]$Text) {
    $temp = "$Path.tmp"
    [IO.File]::WriteAllText($temp, $Text, $Utf8)
    if ([IO.File]::Exists($Path)) {
        [IO.File]::Replace($temp, $Path, "$Path.bak")
        [IO.File]::Delete("$Path.bak")
    } else {
        [IO.File]::Move($temp, $Path)
    }
}

# Keeps a file as it was at the start of each day it is changed.
function Backup-File([string]$Path, [string]$Name) {
    $copy = Join-Path $BackDir ('{0}-{1:yyyy-MM-dd}.json' -f $Name, (Get-Date))
    if ([IO.File]::Exists($Path) -and -not [IO.File]::Exists($copy)) { [IO.File]::Copy($Path, $copy) }
}

# Names the version of a file on disk. The page sends it back when it saves, so a change
# made in a second tab, or by hand in the file, is noticed instead of being overwritten.
function Get-Revision([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return '0' }
    return [string][IO.File]::GetLastWriteTimeUtc($Path).Ticks
}

function Get-AskFiles { return @(Get-ChildItem -LiteralPath $AskDir -Filter '*.json' -File) }

# ---------- http ----------

function Send-Bytes($Context, [int]$Status, [string]$Type, [byte[]]$Bytes) {
    $response = $Context.Response
    $response.StatusCode = $Status
    $response.ContentType = $Type
    $response.Headers.Set('Cache-Control', 'no-store')
    $response.Headers.Set('X-Content-Type-Options', 'nosniff')
    $response.Headers.Set('Referrer-Policy', 'no-referrer')
    $response.Headers.Set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
    $response.ContentLength64 = $Bytes.Length
    # A HEAD request gets the headers only. Writing a body to one is an error. The rest is
    # handed to Windows without waiting, so a visitor who stops reading holds up nobody.
    if ($Context.Request.HttpMethod -eq 'HEAD') { $response.Close() } else { $response.Close($Bytes, $false) }
}

function Send-Json($Context, [int]$Status, [string]$Json) {
    Send-Bytes $Context $Status 'application/json; charset=utf-8' $Utf8.GetBytes($Json)
}

function Send-Problem($Context, [int]$Status, [string]$Message) {
    Send-Json $Context $Status (ConvertTo-Json -Compress -InputObject @{ error = $Message })
}

# The owner is whoever opens http://localhost on this computer. Everyone else can
# read and ask. The Host check stops a hostile web page from posing as localhost.
function Test-Owner($Request) {
    $hostName = ("$($Request.UserHostName)" -replace ':\d+$', '')
    return ($Request.IsLocal -and (@('localhost', '127.0.0.1') -contains $hostName))
}

# Returns the body text, or $null if it is missing, too large, or not here in 3 seconds:
# requests are handled one at a time, so nobody may hold up the others.
function Read-Body($Request, [int]$Limit) {
    $length = $Request.ContentLength64
    if ($length -le 0 -or $length -gt $Limit) { return $null }
    $buffer = New-Object byte[] ([int]$length)
    $read = 0
    $until = [DateTime]::UtcNow.AddSeconds(3)
    while ($read -lt $length) {
        $part = $Request.InputStream.ReadAsync($buffer, $read, [int]$length - $read)
        if (-not $part.Wait([Math]::Max(0, [int]($until - [DateTime]::UtcNow).TotalMilliseconds))) { return $null }
        if ($part.Result -le 0) { break }
        $read += $part.Result
    }
    return $Utf8.GetString($buffer, 0, $read)
}

function ConvertFrom-Body([string]$Text) {
    if ([string]::IsNullOrEmpty($Text)) { return $null }
    try { $value = ConvertFrom-Json -InputObject $Text } catch { return $null }
    if ($value -isnot [System.Management.Automation.PSCustomObject]) { return $null }
    return $value
}

# ConvertFrom-Json also takes 'single quotes', bare names and line breaks inside text,
# which a browser refuses. The profile goes to the page exactly as it is on disk, so it
# has to pass this stricter reader as well.
Add-Type -AssemblyName System.Runtime.Serialization
function Test-Profile([string]$Text) {
    if ($null -eq (ConvertFrom-Body $Text)) { return $false }
    $reader = [System.Runtime.Serialization.Json.JsonReaderWriterFactory]::CreateJsonReader($Utf8.GetBytes($Text), [System.Xml.XmlDictionaryReaderQuotas]::Max)
    try { while ($reader.Read()) { }; return $true } catch { return $false } finally { $reader.Close() }
}

function Get-Field($Object, [string]$Name, [int]$Max) {
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property -or $null -eq $property.Value) { return '' }
    $text = ([string]$property.Value).Trim()
    if ($text.Length -gt $Max) { $text = $text.Substring(0, $Max) }
    return $text
}

# The secrets of the questions this browser has sent. Whoever sends a question gets its
# secret once, in the answer to sending it. No other answer ever carries one.
function Get-Keys($Request) {
    return @("$($Request.Headers['X-Status-Keys'])" -split ',' | Where-Object { $_ -cmatch '^[0-9a-f]{32}$' } | Select-Object -First 40)
}

function New-Secret {
    $bytes = New-Object byte[] 16
    $source = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $source.GetBytes($bytes) } finally { $source.Dispose() }
    return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

# ---------- actions ----------

# What others get of a question that everyone may read. The name of whoever asked is not
# in it. A field that is added to the files later stays on this computer unless it is
# added here too.
$OpenFields = @('id', 'text', 'urgency', 'created', 'status', 'reply', 'due')
$FullFields = $OpenFields + @('from', 'seen', 'slot', 'mins')

function ConvertTo-AskJson($Ask, [string[]]$Fields) {
    $picked = [ordered]@{}
    foreach ($name in $Fields) {
        $property = $Ask.PSObject.Properties[$name]
        if ($null -ne $property) { $picked[$name] = $property.Value }
    }
    return ConvertTo-Json -Compress -InputObject ([pscustomobject]$picked)
}

# Questions stay in memory, so a refresh reads only the files that have changed.
$AskMemory = @{}
function Get-Asks {
    $kept = @{}
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($file in Get-AskFiles) {
        $entry = $script:AskMemory[$file.Name]
        if ($null -eq $entry -or $entry.Time -ne $file.LastWriteTimeUtc.Ticks) {
            $ask = ConvertFrom-Body (Read-Text $file.FullName)
            if ($null -eq $ask) { continue }
            # A time someone asked for is taken for everybody until it is turned down.
            # Others learn the time and nothing else: not who asked, nor what about.
            $slot = Get-Field $ask 'slot' 16
            if ($slot -cnotmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d$') { $slot = '' }
            $status = Get-Field $ask 'status' 20
            $taken = ''
            if ($slot -ne '' -and $status -ne 'no') {
                $taken = ConvertTo-Json -Compress -InputObject ([pscustomobject]@{ slot = $slot; mins = [int](Get-Field $ask 'mins' 3); agreed = ($status -eq 'done') })
            }
            $entry = @{
                Time  = $file.LastWriteTimeUtc.Ticks
                Key   = Get-Field $ask 'key' 32
                Open  = @('', 'all') -ccontains (Get-Field $ask 'seen' 5)   # anything else is for the owner alone
                Taken = $taken
                Slot  = $slot
                Mins  = [int]('0' + (Get-Field $ask 'mins' 3))
                Full  = ConvertTo-AskJson $ask $FullFields
                Part  = ConvertTo-AskJson $ask $OpenFields
            }
        }
        $kept[$file.Name] = $entry
        $list.Add($entry)
    }
    $script:AskMemory = $kept
    return ,$list
}

function Send-State($Context, [bool]$Owner) {
    $revision = Get-Revision $Profile_
    $text = Read-Text $Profile_
    if (-not (Test-Profile $text)) {
        Send-Problem $Context 500 'data/profile.json is not valid JSON. Fix it, or copy the latest file from data/backup over it.'
        return
    }
    $asks = New-Object System.Collections.Generic.List[string]
    $taken = New-Object System.Collections.Generic.List[string]
    $keys = @(Get-Keys $Context.Request)
    foreach ($entry in (Get-Asks)) {
        if ($entry.Taken -ne '') { $taken.Add($entry.Taken) }
        # The owner, and the browser that sent it, get a question whole. Others get the
        # open part, and nothing at all of one that is for the owner alone.
        if ($Owner -or ($entry.Key -ne '' -and $keys -ccontains $entry.Key)) { $asks.Add($entry.Full) }
        elseif ($entry.Open) { $asks.Add($entry.Part) }
    }
    # The private side is added for the owner and for nobody else. This is the only
    # place that reads private.json, so no other answer can carry it.
    $ownerText = 'false'
    $mine = ''
    if ($Owner) {
        $ownerText = 'true'
        $mine = ',"rev":{"profile":"' + $revision + '","private":"' + (Get-Revision $Private_) + '"}'
        if ([IO.File]::Exists($Private_)) {
            $private = Read-Text $Private_
            if (-not (Test-Profile $private)) {
                Send-Problem $Context 500 'data/private.json is not valid JSON. Fix it, or copy the latest file from data/backup over it.'
                return
            }
            $mine += ',"private":' + $private
        }
        # Only the names of the imported calendars. Their content is fetched one by one.
        $names = @(Get-ChildItem -LiteralPath $CalDir -Filter '*.json' -File | Where-Object { $_.BaseName -cmatch '^[0-9a-z]{6,40}$' } | ForEach-Object { '"' + $_.BaseName + '"' })
        $mine += ',"calendars":[' + ($names -join ',') + '],"dateOrder":"' + (Get-DateOrder) + '"'
    }
    # With the Outlook link on, everyone gets the busy times calendar.ps1 last read. They
    # hold times and states only. null says the link is on but nothing could be read.
    $busy = ''
    if ($Outlook) {
        $busy = ',"calendar":null'
        try {
            $calendar = Read-Text $Calendar
            if (Test-Profile $calendar) { $busy = ',"calendar":' + $calendar }
        } catch { }
    }
    Send-Json $Context 200 ('{"owner":' + $ownerText + ',"profile":' + $text + ',"asks":[' + ($asks -join ',') + '],"taken":[' + ($taken -join ',') + ']' + $mine + $busy + '}')
}

# Saves the public page or the private desk, always as a whole. If the file has changed
# since the page read it, nothing is saved: the page loads the new one and tries again.
function Save-File($Context, [string]$Path, [string]$Name) {
    $text = Read-Body $Context.Request 1000000
    if (-not (Test-Profile $text)) { Send-Problem $Context 400 'The page sent something unreadable. Nothing was saved.'; return }
    if ("$($Context.Request.Headers['X-Status-Rev'])" -cne (Get-Revision $Path)) {
        Send-Problem $Context 409 'This was changed somewhere else in the meantime. Nothing was saved. Load the page again.'
        return
    }
    Backup-File $Path $Name
    Write-Text $Path $text
    Send-Json $Context 200 ('{"ok":true,"rev":"' + (Get-Revision $Path) + '"}')
}

# The calendars the owner imported, one file each. They hold titles and places, so they are
# for the owner alone: Invoke-Request asks who it is before it comes here.
function Use-Calendar($Context, [string]$Id) {
    $path = Join-Path $CalDir "$Id.json"
    $method = $Context.Request.HttpMethod
    if ($method -eq 'PUT') {
        $text = Read-Body $Context.Request 4000000
        if (-not (Test-Profile $text)) { Send-Problem $Context 400 'The calendar could not be read, or it is too large.'; return }
        if (-not [IO.File]::Exists($path) -and @(Get-ChildItem -LiteralPath $CalDir -Filter '*.json' -File).Count -ge 40) { Send-Problem $Context 429 'There are too many calendars already.'; return }
        Write-Text $path $text
    } elseif (-not [IO.File]::Exists($path)) {
        Send-Problem $Context 404 'That calendar is not here any more.'
        return
    } elseif ($method -eq 'DELETE') {
        [IO.File]::Delete($path)
    } else {
        Send-Json $Context 200 (Read-Text $path)
        return
    }
    Send-Json $Context 200 '{"ok":true}'
}

# Fetches a calendar the owner follows from its address, for the owner's page alone: a page
# may not talk to other sites itself. Nothing is sent along but the address: no cookies are
# kept, and a site that sends on to another address is followed only over https. The answer
# can take a while, so it is waited for beside the other visitors (see Complete-Fetches).
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Web = New-Object System.Net.Http.HttpClient((New-Object System.Net.Http.HttpClientHandler -Property @{ UseCookies = $false; AllowAutoRedirect = $false }))
$Web.Timeout = [TimeSpan]::FromSeconds(20)
$Web.MaxResponseContentBufferSize = 8000000
[void]$Web.DefaultRequestHeaders.TryAddWithoutValidation('User-Agent', 'Mozilla/5.0 (compatible; calendar reader)')
$Fetches = New-Object System.Collections.Generic.List[object]

function Start-Fetch($Context, [Uri]$Address, [int]$Left = 5) {
    $script:Fetches.Add(@{ Context = $Context; Address = $Address; Left = $Left; Task = $Web.GetAsync($Address) })
}
function Read-Address($Context) {
    $body = ConvertFrom-Body (Read-Body $Context.Request 4000)
    $address = $null
    if ($null -eq $body -or -not [Uri]::TryCreate(((Get-Field $body 'url' 2000) -replace '^webcal://', 'https://'), [UriKind]::Absolute, [ref]$address) -or $address.Scheme -ne 'https') {
        Send-Problem $Context 400 'The address has to begin with https:// or webcal://.'
        return
    }
    if ($script:Fetches.Count -ge 10) { Send-Problem $Context 429 'Other calendars are still being fetched. Try again in a moment.'; return }
    Start-Fetch $Context $address
}
# Passes on what has arrived. The page checks whether it is a calendar.
function Complete-Fetches {
    foreach ($fetch in @($script:Fetches | Where-Object { $_.Task.IsCompleted })) {
        [void]$script:Fetches.Remove($fetch)
        try {
            if ($fetch.Task.IsCanceled) { Send-Problem $fetch.Context 502 'The other site did not answer in 20 seconds.'; continue }
            if ($fetch.Task.IsFaulted) {
                $why = $fetch.Task.Exception
                while ($null -ne $why.InnerException) { $why = $why.InnerException }
                Send-Problem $fetch.Context 502 "The other site could not be reached. $($why.Message)"
                continue
            }
            $answer = $fetch.Task.Result
            if (@(301, 302, 303, 307, 308) -contains [int]$answer.StatusCode -and $null -ne $answer.Headers.Location) {
                $next = New-Object Uri($fetch.Address, $answer.Headers.Location)
                if ($fetch.Left -le 0 -or ($next.Scheme -ne 'https' -and $fetch.Address.Scheme -eq 'https')) { Send-Problem $fetch.Context 502 'The other site sends on to an address that is not safe to follow.'; continue }
                Start-Fetch $fetch.Context $next ($fetch.Left - 1)
                continue
            }
            if (-not $answer.IsSuccessStatusCode) { Send-Problem $fetch.Context 502 "The other site answered $([int]$answer.StatusCode) $($answer.ReasonPhrase)."; continue }
            Send-Bytes $fetch.Context 200 'text/plain; charset=utf-8' $answer.Content.ReadAsByteArrayAsync().Result
        } catch { try { $fetch.Context.Response.Abort() } catch { } }   # the page did not wait for it
    }
}

# Makes room when the list is full: the 50 closed questions that were changed longest
# ago move to the archive folder. Nothing is deleted, and a talk that is still to come
# stays. Returns $false if there is nothing to move.
function Move-OldAnswers {
    $today = Get-Date -Format 'yyyy-MM-dd'
    $done = @(Get-AskFiles | Where-Object {
        $ask = ConvertFrom-Body (Read-Text $_.FullName)
        $null -ne $ask -and (Get-Field $ask 'status' 20) -ne 'open' -and [string]::CompareOrdinal((Get-Field $ask 'slot' 10), $today) -lt 0
    } | Sort-Object LastWriteTimeUtc | Select-Object -First 50)
    foreach ($file in $done) {
        $target = Join-Path $OldDir $file.Name
        if ([IO.File]::Exists($target)) { [IO.File]::Delete($target) }   # an older copy of the same question
        [IO.File]::Move($file.FullName, $target)
    }
    return ($done.Count -gt 0)
}

function Add-Ask($Context) {
    $body = ConvertFrom-Body (Read-Body $Context.Request 16000)
    if ($null -eq $body) { Send-Problem $Context 400 'The question could not be read, or it is too long.'; return }
    $from = Get-Field $body 'from' 80
    $text = Get-Field $body 'text' 1000
    if ($from -eq '' -or $text -eq '') { Send-Problem $Context 400 'Fill in your name and your question.'; return }
    $urgency = Get-Field $body 'urgency' 10
    if (@('now', 'today', 'week') -cnotcontains $urgency) { $urgency = 'week' }
    # A question can also ask for a short talk at a time on the owner's clock. Those are
    # always for the owner alone.
    $slot = Get-Field $body 'slot' 20
    $mins = Get-Field $body 'mins' 5
    if ($slot -ne '') {
        $when = [DateTime]::MinValue
        $known = [DateTime]::TryParseExact($slot, "yyyy-MM-dd'T'HH:mm", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$when)
        if (-not $known -or @('15', '30') -cnotcontains $mins) { Send-Problem $Context 400 'That time could not be read.'; return }
        foreach ($entry in (Get-Asks)) {
            if ($entry.Taken -eq '' -or $entry.Slot.Substring(0, 10) -cne $slot.Substring(0, 10)) { continue }
            $gap = ([DateTime]$entry.Slot - $when).TotalMinutes
            if ($gap -lt [int]$mins -and -$gap -lt $entry.Mins) { Send-Problem $Context 409 'Someone else has just asked for that time. Pick another one.'; return }
        }
    }
    $seen = 'all'
    if ($slot -ne '' -or (Get-Field $body 'seen' 5) -eq 'me') { $seen = 'me' }
    if (@(Get-AskFiles).Count -ge $MaxAsks -and -not (Move-OldAnswers)) { Send-Problem $Context 429 'The question list is full. Please send a message instead.'; return }
    $id = [Guid]::NewGuid().ToString('N')
    $key = New-Secret
    $epoch = New-Object DateTime(1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc))
    $ask = [ordered]@{
        id      = $id
        key     = $key
        from    = $from
        text    = $text
        urgency = $urgency
        created = [long]([DateTime]::UtcNow - $epoch).TotalMilliseconds
        status  = 'open'
        reply   = ''
        due     = ''
        seen    = $seen
    }
    if ($slot -ne '') { $ask.slot = $slot; $ask.mins = [int]$mins }
    Write-Text (Join-Path $AskDir "$id.json") (ConvertTo-Json -Compress -InputObject ([pscustomobject]$ask))
    Send-Json $Context 201 ('{"ok":true,"id":"' + $id + '","key":"' + $key + '"}')
}

# The owner answers, promises a day, or deletes. Whoever sent a question can take it back
# with its secret while it is still open.
function Update-Ask($Context, [string]$Id, [bool]$Owner) {
    $path = Join-Path $AskDir "$Id.json"
    if (-not [IO.File]::Exists($path)) { Send-Problem $Context 404 'That question no longer exists.'; return }
    $ask = ConvertFrom-Json -InputObject (Read-Text $path)
    if ($Context.Request.HttpMethod -eq 'DELETE') {
        $key = Get-Field $ask 'key' 32
        $sender = $key -ne '' -and @(Get-Keys $Context.Request) -ccontains $key -and (Get-Field $ask 'status' 20) -eq 'open'
        if (-not $Owner -and -not $sender) { Send-Problem $Context 403 'Only the owner can change this.'; return }
        [IO.File]::Delete($path)
        Send-Json $Context 200 '{"ok":true}'
        return
    }
    if (-not $Owner) { Send-Problem $Context 403 'Only the owner can change this.'; return }
    $body = ConvertFrom-Body (Read-Body $Context.Request 16000)
    if ($null -eq $body) { Send-Problem $Context 400 'The reply could not be read, or it is too long.'; return }
    # 'no' is a request for a talk that was turned down.
    $status = Get-Field $body 'status' 20
    if (@('open', 'done', 'no') -cnotcontains $status) { Send-Problem $Context 400 'Unknown status.'; return }
    $due = Get-Field $body 'due' 10
    if ($due -cnotmatch '^(\d{4}-\d\d-\d\d)?$') { Send-Problem $Context 400 'That day could not be read.'; return }
    foreach ($change in @(@('status', $status), @('reply', (Get-Field $body 'reply' 2000)), @('due', $due))) {
        Add-Member -InputObject $ask -NotePropertyName $change[0] -NotePropertyValue $change[1] -Force
    }
    Write-Text $path (ConvertTo-Json -Compress -InputObject $ask)
    Send-Json $Context 200 '{"ok":true}'
}

function Invoke-Request($Context) {
    $request = $Context.Request
    $method  = $request.HttpMethod
    $path    = $request.Url.AbsolutePath
    # The address with ?as=guest is the page exactly as a colleague gets it, for the owner to
    # check. It can only take rights away.
    $owner   = (Test-Owner $request) -and $request.Url.Query -cne '?as=guest'

    if (@('GET', 'HEAD') -contains $method) {
        if ($path -eq '/api/state') { Send-State $Context $owner; return }
        if ($owner -and $path -cmatch '^/api/calendars/([0-9a-z]{6,40})$') { Use-Calendar $Context $Matches[1]; return }
        if ($Files.ContainsKey($path) -and ($owner -or $Files[$path][2] -eq 'all')) {
            $entry = $Files[$path]
            Send-Bytes $Context 200 $entry[1] ([IO.File]::ReadAllBytes((Join-Path $SiteDir $entry[0])))
            return
        }
        Send-Problem $Context 404 'Not found.'
        return
    }

    # Browsers do not let other web sites send this header, so they cannot post here.
    if ($request.Headers['X-Status-Site'] -ne '1') { Send-Problem $Context 403 'Open the site itself to make changes.'; return }
    if ($method -eq 'POST' -and $path -eq '/api/asks') { Add-Ask $Context; return }
    if (@('PUT', 'DELETE') -contains $method -and $path -cmatch '^/api/asks/([0-9a-f]{32})$') { Update-Ask $Context $Matches[1] $owner; return }

    if (-not $owner) { Send-Problem $Context 403 'Only the owner can change this.'; return }
    if ($method -eq 'PUT' -and $path -eq '/api/profile') { Save-File $Context $Profile_ 'profile'; return }
    if ($method -eq 'PUT' -and $path -eq '/api/private') { Save-File $Context $Private_ 'private'; return }
    if ($method -eq 'POST' -and $path -eq '/api/fetch') { Read-Address $Context; return }
    if (@('PUT', 'DELETE') -contains $method -and $path -cmatch '^/api/calendars/([0-9a-z]{6,40})$') { Use-Calendar $Context $Matches[1]; return }
    Send-Problem $Context 404 'Not found.'
}

# ---------- the Outlook calendar ----------

# calendar.ps1 runs as a process of its own every five minutes, so a slow or stuck
# Outlook cannot hold up the site. A reader that takes over a minute is stopped.
$reader = $null
$readerDue = [DateTime]::UtcNow
$readerLimit = [DateTime]::UtcNow
function Update-Calendar {
    $now = [DateTime]::UtcNow
    if ($null -ne $script:reader) {
        if ($script:reader.HasExited) {
            if ($script:reader.ExitCode -ne 0) {
                $why = ''
                try { $why = Read-Text "$Calendar.err" } catch { }
                Write-Host "$(Get-Date -Format s)  The Outlook calendar could not be read. $why"
            }
            $script:reader = $null
        } elseif ($now -gt $script:readerLimit) {
            try { $script:reader.Kill() } catch { }
            Write-Host "$(Get-Date -Format s)  Reading the Outlook calendar took over a minute and was stopped."
            $script:reader = $null
        }
        return
    }
    if ($now -lt $script:readerDue) { return }
    $script:readerDue = $now.AddMinutes(5)
    $script:readerLimit = $now.AddSeconds(60)
    $arguments = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', ('"{0}"' -f (Join-Path $PSScriptRoot 'calendar.ps1')), '-Out', ('"{0}"' -f $Calendar))
    try {
        $script:reader = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList $arguments -WindowStyle Hidden -PassThru
        $null = $script:reader.Handle   # without this, the exit code cannot be read later
    } catch {
        Write-Host "$(Get-Date -Format s)  The Outlook calendar reader could not be started. $($_.Exception.Message)"
    }
}

# ---------- start ----------

# Better now than with the first question from a colleague: its file has the longest name of all.
try {
    foreach ($dir in @($AskDir, $BackDir, $OldDir, $CalDir)) { [void][IO.Directory]::CreateDirectory($dir) }
    $probe = "$AskDir\$('0' * 32).json.tmp"; [IO.File]::WriteAllText($probe, ''); [IO.File]::Delete($probe)
} catch {
    Write-Host "The data folder cannot be used: $DataDir"
    Write-Host $_.Exception.GetBaseException().Message
    # 212 and the longest name in it make the 259 characters that Windows allows.
    $long = try { [IO.Path]::GetFullPath("$DataDir\").TrimEnd('\').Length -gt 212 } catch [IO.PathTooLongException] { $true } catch { $false }
    if ($long) { Write-Host 'Its path is too long for Windows. Move the whole folder to a shorter one, such as C:\office-hours.' }
    exit 1
}
if (-not [IO.File]::Exists($Profile_)) { [IO.File]::Copy((Join-Path $SiteDir 'first-run.json'), $Profile_) }

$listener = New-Object System.Net.HttpListener
if ($Share) { $listener.Prefixes.Add("http://+:$Port/") } else { $listener.Prefixes.Add("http://localhost:$Port/") }
try {
    $listener.Start()
} catch {
    Write-Host "Could not start on port ${Port}: $($_.Exception.Message)"
    if ($Share) { Write-Host 'Sharing needs a one-time permission from an administrator. See "Sharing it" in docs\README.md.' }
    else { Write-Host 'Is it already running? If not, set another SITE_PORT in start.bat.' }
    exit 1
}
# Drop visitors that stall halfway through a request (Windows only).
try { $listener.TimeoutManager.EntityBody = [TimeSpan]::FromSeconds(10) } catch { }

Write-Host "Your page (you can edit):  http://localhost:$Port"
if ($Share) { Write-Host "Link for colleagues:       http://$([Net.Dns]::GetHostName()):$Port" }
Write-Host "Your data:                 $DataDir"
if ($Outlook) { Write-Host 'Outlook calendar:          busy times are read while classic Outlook is open' }
Write-Host 'Press Ctrl+C or close this window to stop.'
if ($OpenPage) { try { Start-Process "http://localhost:$Port" } catch { } }

try {
    while ($listener.IsListening) {
        # A visitor who breaks off halfway through a request makes this fail. The site goes on.
        try {
            $pending = $listener.GetContextAsync()
            if ($Outlook) { Update-Calendar }
            while (-not $pending.Wait($(if ($Fetches.Count) { 50 } else { 300 }))) { if ($Outlook) { Update-Calendar }; Complete-Fetches }   # short waits keep Ctrl+C working
            $context = $pending.Result
        } catch { continue }
        Complete-Fetches   # also when visitors come without a pause
        try {
            Invoke-Request $context
        } catch {
            Write-Host "$(Get-Date -Format s)  $($context.Request.HttpMethod) $($context.Request.RawUrl)  $($_.Exception.Message)"
            try { Send-Problem $context 500 'Something failed on the server. Details are in its window.' } catch { try { $context.Response.Abort() } catch { } }
        }
    }
} finally {
    $listener.Close()
    if ($null -ne $reader -and -not $reader.HasExited) { try { $reader.Kill() } catch { } }
}
