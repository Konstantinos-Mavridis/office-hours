# Runs one part of page-checks.js in a hidden Firefox window with an empty profile of its own, see page-checks.ps1
# for Edge. The part "hands" is here instead: the most important things with a real mouse and real keys.
#
# Firefox is steered over its debugging port (WebDriver BiDi), which is open on this computer only, and only while
# this runs. Your own Firefox windows, profile and passwords are not involved.
param([Parameter(Mandatory = $true)][string]$Part)
. "$PSScriptRoot\common.ps1"

$site = $null; $firefox = $null; $socket = $null; $Mine = "$Temp\firefox"
$stop = New-Object Threading.CancellationTokenSource(480000)   # nothing here may hang for ever
$Utf8 = New-Object Text.UTF8Encoding($false)

$script:Number = 0
function Send-Firefox([string]$Method, $Params = @{}) {
    $script:Number++; $id = $script:Number
    $bytes = $Utf8.GetBytes((ConvertTo-Json -Compress -Depth 9 -InputObject @{ id = $id; method = $Method; params = $Params }))
    $socket.SendAsync((New-Object ArraySegment[byte] (, $bytes)), 'Text', $true, $stop.Token).Wait()
    $buffer = New-Object byte[] 65536
    while ($true) {
        $message = New-Object IO.MemoryStream
        do {
            $wait = $socket.ReceiveAsync((New-Object ArraySegment[byte] (, $buffer)), $stop.Token); try { $wait.Wait() } catch { throw "No answer from Firefox to $Method. $($_.Exception.GetBaseException().Message)" }
            $got = $wait.Result
            if ($got.MessageType -eq 'Close') { throw 'Firefox closed the connection.' }
            $message.Write($buffer, 0, $got.Count)
        } until ($got.EndOfMessage)
        $answer = ConvertFrom-Json $Utf8.GetString($message.ToArray())
        if ($answer.PSObject.Properties['id'] -and $answer.id -eq $id) {
            if ($answer.type -eq 'error' -and $answer.error -eq 'unknown command') { throw "This Firefox is too old for these checks: it does not know $Method. Update it." }
            if ($answer.type -eq 'error') { throw "$Method`: $($answer.error) $($answer.message)" }
            return $answer.result
        }
    }
}
# The code says what it gives back as text.
function Get-FromPage([string]$Code) {
    $r = Send-Firefox 'script.evaluate' @{ expression = $Code; target = @{ context = $tab }; awaitPromise = $true }
    if ($r.type -eq 'exception') { throw "In the page: $($r.exceptionDetails.text)" }
    if ($r.result.PSObject.Properties['value']) { return $r.result.value }
}

# ---------- real input ----------
$Keys = @{ Enter = [char]0xE007; Escape = [char]0xE00C; Down = [char]0xE015; Ctrl = [char]0xE009 }
function Send-Keys([string]$Text, [switch]$Ctrl) {
    $do = @(if ($Ctrl) { @{ type = 'keyDown'; value = "$($Keys.Ctrl)" } }) + @($Text.ToCharArray() | ForEach-Object { @{ type = 'keyDown'; value = "$_" }; @{ type = 'keyUp'; value = "$_" } }) + @(if ($Ctrl) { @{ type = 'keyUp'; value = "$($Keys.Ctrl)" } })
    [void](Send-Firefox 'input.performActions' @{ context = $tab; actions = @(@{ type = 'key'; id = 'keys'; actions = @($do) }) }); [void](Get-FromPage "settled(600).then(() => '')")
}
# Presses on something, goes that far with the button held, and lets go. Without a way it is a click.
function Send-Mouse([string]$Selector, [int]$Right = 0, [int]$Down = 0, [int]$AtX = -1, [int]$AtY = -1) {
    $at = ConvertFrom-Json (Get-FromPage "(() => { const e = document.querySelector('$Selector'); if (!e) throw new Error('there is no ' + ``$Selector``); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + ($AtX < 0 ? r.width / 2 : $AtX)), y: Math.round(r.y + ($AtY < 0 ? r.height / 2 : $AtY)) }); })()")
    $do = @(@{ type = 'pointerMove'; x = $at.x; y = $at.y }, @{ type = 'pointerDown'; button = 0 }, @{ type = 'pause'; duration = 90 })
    if ($Right -or $Down) { foreach ($n in 1..5) { $do += @{ type = 'pointerMove'; x = $at.x + [int]($Right * $n / 5); y = $at.y + [int]($Down * $n / 5); duration = 40 } } }
    [void](Send-Firefox 'input.performActions' @{ context = $tab; actions = @(@{ type = 'pointer'; id = 'mouse'; parameters = @{ pointerType = 'mouse' }; actions = @($do + @{ type = 'pointerUp'; button = 0 }) }) }); [void](Get-FromPage "settled(700).then(() => '')")
}
function Test-Hands {
    $has = { param($Code) (Get-FromPage "String($Code)") -eq 'true' }; $task = "state.private.tasks.find(t => t.text === 'Water the plants')"
    [void](Get-FromPage "warpTo('2026-12-29T08:20:00Z'); location.hash = '#'; edit({ profile: d => { d.days = {}; }, private: d => { d.tasks = []; d.blocks = []; d.assignments = [{ id: 'a1', cat: 'a', note: '', hours: { '2026-12': 3000 }, log: {} }]; d.cats = { a: { name: 'Garden', hue: 0 } }; } }).then(() => settled(500)).then(() => '')")
    Send-Mouse '#command'; Send-Keys "Water the plants$($Keys.Enter)"; Check 'a task is typed into the command box' (& $has "!!$task") (Get-FromPage 'JSON.stringify(state.private.tasks)')
    Send-Mouse '.row input[type=checkbox][aria-label*="Water the plants"]'; Check 'and ticked off with the mouse' (& $has "!!$task.done") (Get-FromPage "JSON.stringify($task)")
    Send-Keys 'z' -Ctrl; Check 'Ctrl+Z takes that back' (& $has "!$task.done") (Get-FromPage "JSON.stringify($task)")
    Send-Mouse '.strip [data-key=help]'; Check 'the window with the keys opens with a click' (& $has "document.getElementById('help').matches(':popover-open')"); Send-Mouse '.strip [data-key=help]'; Check 'a second click closes it' (& $has "!document.getElementById('help').matches(':popover-open')"); Send-Mouse '.strip [data-key=help]'; Send-Keys "$($Keys.Escape)"; Check 'and Escape closes it' (& $has "!document.getElementById('help').matches(':popover-open')")
    Send-Mouse '.strip [data-key=schedule]'; $lunch = '.schedule [data-key="lunch:2026-12-31:0"]'; $from = "hoursOn('2026-12-31').find(s => s.kind === 'lunch').from"; $hour = [int](Get-FromPage "String(Math.round(document.querySelector('.axis .scol').clientHeight / document.querySelector('.axis .scol').children.length))")
    Send-Mouse $lunch 0 ([int]($hour * 1.5)); Check 'the mouse drags the lunch break' ((Get-FromPage $from) -eq '14:30') (Get-FromPage $from)
    Send-Keys "$($Keys.Down)$($Keys.Down)$($Keys.Enter)"; Check 'the arrow keys go on from there' ((Get-FromPage $from) -eq '15:00') (Get-FromPage $from)
    Send-Mouse '.sday:nth-child(4) .scol' 0 0 30 ($hour * 2 + 6); Check 'a click into a free time asks what to schedule' (& $has "!!document.querySelector('.card') && document.activeElement.closest('.card') !== null") (Get-FromPage 'document.activeElement.outerHTML.slice(0, 120)')
    Send-Keys "garden$($Keys.Enter)"; Check 'and the keyboard chooses it' (& $has 'state.private.blocks.length === 1') (Get-FromPage "JSON.stringify(state.private.blocks)")
    Send-Mouse '.schedule .sevent.job .more, .schedule .sevent .more'; Check 'a click on an entry opens its card' (& $has "!!document.querySelector('.card')"); Send-Keys "$($Keys.Escape)"; Check 'which Escape closes' (& $has "!document.querySelector('.card')")
    Send-Mouse '.foot .looks label:nth-of-type(3)'; Check 'the themes change with a click' (& $has "document.documentElement.dataset.look === 'paper'") (Get-FromPage "String(document.documentElement.dataset.look)")
    Send-Mouse '.strip [data-key=plan]'; Get-FromPage "[...document.querySelectorAll('.editor button')].find(b => b.textContent === 'Usual week').click(); ''" | Out-Null; Send-Mouse '.editor [name=free1]'; Send-Keys 'a' -Ctrl; Send-Keys "08:00-16:00$($Keys.Enter)"
    Check 'a form is filled in and saved with Enter' (& $has "state.profile.week.some(s => s.day === '1' && s.from === '08:00' && s.to === '16:00')") (Get-FromPage 'JSON.stringify(state.profile.week.slice(0, 2))')
    'end'
}

try {
    $exe = @($env:ProgramFiles, "${env:ProgramFiles(x86)}", $env:LOCALAPPDATA) | ForEach-Object { "$_\Mozilla Firefox\firefox.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $exe) { throw 'Mozilla Firefox was not found.' }
    Copy-Item -LiteralPath $Sample "$Temp\data" -Recurse
    if ($Part -in 'dates', 'looks2', 'looks4') { $env:SITE_DATES = 'M/d/yyyy' }   # as in page-checks.ps1
    $site = Start-Site "$Temp\data"
    [void][IO.Directory]::CreateDirectory($Mine)
    # What colleagues see goes by the language of the browser. The rest keeps it from asking, reporting and updating.
    [IO.File]::WriteAllText("$Mine\user.js", @'
user_pref("intl.accept_languages", "en-GB, en");

user_pref("browser.startup.page", 0);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("toolkit.telemetry.enabled", false);
user_pref("app.update.disabledForTesting", true);
user_pref("app.normandy.enabled", false);
user_pref("extensions.update.enabled", false);
user_pref("network.captive-portal-service.enabled", false);
user_pref("network.connectivity-service.enabled", false);
user_pref("browser.tabs.unloadOnLowMemory", false);
'@)
    $firefox = Start-Process $exe -PassThru -ArgumentList '--headless', '--no-remote', '--profile', "`"$Mine`"", '--remote-debugging-port', '0', '--width', '1440', '--height', '900', 'about:blank'
    $found = "$Mine\WebDriverBiDiServer.json"; $port = 0
    for ($i = 0; $i -lt 200 -and -not $port; $i++) { Start-Sleep -Milliseconds 200; try { $port = (ConvertFrom-Json ([IO.File]::ReadAllText($found))).ws_port } catch { } }
    if (-not $port) { throw 'Firefox did not open. A policy on this computer may forbid it.' }
    # Windows PowerShell closes any connection after a hundred seconds, unless it is told not to.
    [Net.ServicePointManager]::MaxServicePointIdleTime = [int]::MaxValue
    $socket = New-Object Net.WebSockets.ClientWebSocket
    $socket.ConnectAsync([Uri]"ws://127.0.0.1:$port/session", $stop.Token).Wait()
    [void](Send-Firefox 'session.new' @{ capabilities = @{} })
    # A window of its own, because the one that Firefox begins with is not active: its fields would not notice the keyboard.
    $tab = (Send-Firefox 'browsingContext.create' @{ type = 'window' }).context; [void](Send-Firefox 'browsingContext.activate' @{ context = $tab })
    [void](Send-Firefox 'browsingContext.setViewport' @{ context = $tab; viewport = @{ width = 1440; height = 900 } })
    [void](Send-Firefox 'emulation.setLocaleOverride' @{ contexts = @($tab); locale = 'en-GB' })
    foreach ($file in @('page-checks.js') + $(if ($Part -eq 'known') { 'random-checks.js' })) { [void](Send-Firefox 'script.addPreloadScript' @{ functionDeclaration = "() => {`n$([IO.File]::ReadAllText("$PSScriptRoot\$file", $Utf8))`n}" }) }
    function Open-Page([string]$Query = '') {
        [void](Send-Firefox 'browsingContext.navigate' @{ context = $tab; url = "$($site.Url)/$Query"; wait = 'complete' })
        for ($i = 0; (Get-FromPage "String(typeof opened !== 'undefined' && opened)") -ne 'true'; $i++) { if ($i -ge 100) { throw "The page did not load. $(Get-FromPage 'document.body.innerText')" }; Start-Sleep -Milliseconds 100 }
        Start-Sleep -Milliseconds 400
    }
    function Invoke-Checks([string]$Name) { (Get-FromPage "runChecks('$Name').then(list => list.join('\u0000'))") -split "`0" }
    Open-Page $(if ($Part -eq 'colleague') { '?as=guest' })
    if ($Part -eq 'known') { $r = ConvertFrom-Json (Get-FromPage 'JSON.stringify(knownWeeks())'); foreach ($f in $r.faults) { "FAIL  $($f.rule): week $($f.week) of seed $($f.seed)" }; Check "the $($r.weeks) weeks in which a fault was found once: every rule holds" ($r.weeks -gt 0 -and -not @($r.faults).Count); 'end' }
    elseif ($Part -eq 'hands') { Test-Hands }
    elseif ($Part -match '^looks[2-4]$') {
        # The themes in all widths, as in page-checks.ps1. A finger cannot be had here, only the width of a phone.
        foreach ($width in @{ looks2 = 1400, 1190, 1100; looks3 = 1180, 1024, 768, 390; looks4 = 935, 600, 375, 360 }[$Part]) {
            [void](Send-Firefox 'browsingContext.setViewport' @{ context = $tab; viewport = @{ width = $width; height = 900 } }); Open-Page "?width=$width"
            Invoke-Checks 'fits' | Where-Object { $_ -ne 'end' }
        }
        'end'
    }
    else { Invoke-Checks $Part; if ($Part -eq 'dates') { Open-Page '?correct'; Invoke-Checks 'dates2' } }
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)   # run.ps1 says it, with the number of checks
} finally {
    if ($socket -and $socket.State -eq 'Open') { try { [void](Send-Firefox 'browser.close') } catch { } }
    # Firefox hands over to a second process of its own: both have this profile in their command line, and no other has.
    Start-Sleep -Milliseconds 500
    foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Mine) })) { Stop-Process -Id $p.ProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue }
    if ($site) { Stop-Started $site.Process }
    Remove-Temp
}
