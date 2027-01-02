# Opens the real page in a hidden Edge window with an empty profile of its own, and runs one
# part of page-checks.js in it. The part "hands" is here instead: it uses real clicks and key
# presses, because a scripted click misses what happens between pressing and letting go.
#
# Edge is steered over its debugging port. That port is open on this computer only, and only
# while this runs. Your own Edge windows, profile and passwords are not involved.
#
# The part "random" lives through so many random weeks, see random-checks.js. A seed gives the same weeks
# again; without one it takes the time. -From starts with a later week of that seed. If they take more than
# -Minutes, that is a failure as well.
param([Parameter(Mandatory = $true)][string]$Part, [int]$Seed = 0, [int]$Weeks = 1000, [int]$From = 0, [double]$Minutes = 40)
. "$PSScriptRoot\common.ps1"

$site = $null; $edge = $null; $socket = $null
$stop = New-Object Threading.CancellationTokenSource([int]$(if ($Part -eq 'random') { 60000 * $Minutes + 240000 } else { 480000 }))   # nothing here may hang for ever
$Utf8 = New-Object Text.UTF8Encoding($false)

$script:Number = 0
function Send-Edge([string]$Method, $Params = @{}) {
    $script:Number++; $id = $script:Number
    $bytes = $Utf8.GetBytes((ConvertTo-Json -Compress -Depth 8 -InputObject @{ id = $id; method = $Method; params = $Params }))
    $socket.SendAsync((New-Object ArraySegment[byte] (, $bytes)), 'Text', $true, $stop.Token).Wait()
    $buffer = New-Object byte[] 65536
    while ($true) {   # Edge also reports events; only the answer to this call counts
        $message = New-Object IO.MemoryStream
        do {
            $got = $socket.ReceiveAsync((New-Object ArraySegment[byte] (, $buffer)), $stop.Token).Result
            if ($got.MessageType -eq 'Close') { throw 'Edge closed the connection.' }
            $message.Write($buffer, 0, $got.Count)
        } until ($got.EndOfMessage)
        $answer = ConvertFrom-Json $Utf8.GetString($message.ToArray())
        if ($answer.PSObject.Properties['id'] -and $answer.id -eq $id) {
            if ($answer.PSObject.Properties['error']) { throw "$Method`: $($answer.error.message)" }
            return $answer.result
        }
    }
}
function Get-FromPage([string]$Code) {
    $r = Send-Edge 'Runtime.evaluate' @{ expression = $Code; awaitPromise = $true; returnByValue = $true }
    if ($r.PSObject.Properties['exceptionDetails']) { throw "In the page: $($r.exceptionDetails.exception.description)" }
    if ($r.result.PSObject.Properties['value']) { return $r.result.value }
}

function Wait-Page {
    for ($i = 0; -not (Get-FromPage "typeof opened !== 'undefined' && opened"); $i++) {
        if ($i -ge 100) { throw "The page did not load. $(Get-FromPage 'document.body.innerText')" }
        Start-Sleep -Milliseconds 100
    }
    Start-Sleep -Milliseconds 400
}
# The theme of the computer, or a page as it would be printed.
function Set-Media([string]$Theme, [string]$Media = '') { [void](Send-Edge 'Emulation.setEmulatedMedia' @{ media = $Media; features = @(@{ name = 'prefers-color-scheme'; value = $Theme }) }) }
# How bright a spot of the empty desk is on the screen, from 0 to 255.
function Get-Brightness {
    $shot = Send-Edge 'Page.captureScreenshot' @{ format = 'png'; clip = @{ x = 2; y = 600; width = 4; height = 4; scale = 1 } }
    $image = New-Object Drawing.Bitmap (New-Object IO.MemoryStream (, [Convert]::FromBase64String($shot.data)))
    try { return [int]$image.GetPixel(1, 1).G } finally { $image.Dispose() }
}

# ---------- real input ----------
function Send-Key([string]$Key, [string]$Code, [int]$Number, [string]$Text = '', [int]$Modifiers = 0) {
    $p = @{ type = 'keyDown'; key = $Key; code = $Code; windowsVirtualKeyCode = $Number; modifiers = $Modifiers }
    if ($Text) { $p.text = $Text }
    [void](Send-Edge 'Input.dispatchKeyEvent' $p)
    [void](Send-Edge 'Input.dispatchKeyEvent' @{ type = 'keyUp'; key = $Key; code = $Code; windowsVirtualKeyCode = $Number; modifiers = $Modifiers })
}
function Send-Enter { Send-Key 'Enter' 'Enter' 13 "`r"; Get-FromPage 'settled(500)' }
function Send-Text([string]$Text) { [void](Send-Edge 'Input.insertText' @{ text = $Text }) }
function Send-Click([string]$Selector, [int]$Times = 1) {
    $at = Get-FromPage "(() => { const e = document.querySelector('$Selector'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y })
    foreach ($n in 1..$Times) {
        [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = $n })
        Start-Sleep -Milliseconds 90   # as long as a finger takes: a redraw in between must not swallow the click
        [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x; y = $at.y; button = 'left'; clickCount = $n })
    }
    Get-FromPage 'settled(600)'
}
function Send-Pointer([string]$Selector) {
    $at = Get-FromPage "(() => { const r = document.querySelector('$Selector').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y }); Get-FromPage 'settled(200)'
}
# Whether the text stands in the middle of its field, measured in a picture of the page: every
# field gets the same capitals, and their distance to the top and to the bottom has to be alike.
function Test-Level {
    [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 1300; deviceScaleFactor = 1; mobile = $false })
    [void](Get-FromPage @'
window.level = async data => {
  const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'image/png' })), pen_ = new OffscreenCanvas(picture.width, picture.height).getContext('2d'), out = []; pen_.drawImage(picture, 0, 0);
  for (const i of document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=date]), select')) {
    const r = i.getBoundingClientRect(); if (!i.checkVisibility() || i.disabled || r.top < 0 || r.bottom > innerHeight || r.width < 40) continue;
    const top = Math.round(r.top + 3), high = Math.round(r.bottom - 3) - top, wide = Math.round(Math.min(r.width - 34, 60)), d = pen_.getImageData(Math.round(r.left + 8), top, wide, high).data, ground = (high >> 1) * wide * 4, rows = [];
    for (let y = 0; y < high; y++) { let ink = 0; for (let x = 0; x < wide; x++) { const p = (y * wide + x) * 4; if ([0, 1, 2].reduce((n, c) => n + Math.abs(d[p + c] - d[ground + c]), 0) > 200) ink++; } if (ink > 1) rows.push(y); }
    out.push([i.name || i.dataset.key || i.id, rows.length ? Math.round((top + (rows[0] + rows.at(-1) + 1) / 2 - (r.top + r.bottom) / 2) * 10) / 10 : 99]);
  }
  return { fields: out.length, off: out.filter(([, by]) => Math.abs(by) > 1.3).map(o => o.join(' ')).slice(0, 5).join(', ') };
}; 1
'@)
    [void](Get-FromPage "edit({ private: d => { d.assignments = [{ id: 'a1', cat: 'alpha', note: '', hours: { [today_()]: 1800 }, log: {} }]; } }).catch(() => {}); 1".Replace('[today_()]', '[ownerNow().date.slice(0, 7)]'))
    foreach ($face in '#', 'hours') {
        [void](Get-FromPage "(async () => { memory.theme = 'light'; location.hash = '#'; await settled(200); if ('$face' === 'hours') { location.hash = '#plan'; await settled(300); openEditor('hours'); await settled(300); } for (const i of document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=date]), select')) { if (i.disabled) continue; if (i.matches('select')) for (const o of i.options) o.textContent = 'H0H'; else i.value = 'H0H'; } document.activeElement.blur(); scrollTo(0, 0); })()")
        foreach ($look in (Get-FromPage 'Object.keys(LOOKS)')) {
            [void](Get-FromPage "memory.look = '$look'; paintTheme(); settled(100)")
            $seen = Get-FromPage "level('$((Send-Edge 'Page.captureScreenshot' @{ format = 'png' }).data)')"
            Check "${look}: the text stands in the middle of its fields, $(if ($face -eq '#') { 'on the desk' } else { 'in Plan' })" ($seen.fields -ge $(if ($face -eq '#') { 1 } else { 20 }) -and -not $seen.off) "$($seen.fields) fields: $($seen.off)"
        }
    }
}
# Presses on something, goes to another point in steps, and lets go.
function Send-Drag([string]$Selector, [double]$Right, [double]$Down) {
    $at = Get-FromPage "(() => { const r = document.querySelector('$Selector').getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y })
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 })
    foreach ($n in 1..5) { Start-Sleep -Milliseconds 40; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x + $Right * $n / 5; y = $at.y + $Down * $n / 5; button = 'left'; buttons = 1 }) }
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x + $Right; y = $at.y + $Down; button = 'left'; clickCount = 1 })
    Get-FromPage 'settled(600)'
}
# The same moves with a real mouse, real keys and a finger.
function Test-Moving {
    $day = '2026-12-31'; $lunch = ".schedule [data-key=`"lunch:${day}:0`"]"; $now = "(hoursOn('$day').find(s => s.kind === 'lunch').from + ' ' + (state.private.tasks.find(t => t.id === 'dl').deadline))"
    [void](Get-FromPage "warpTo('2026-12-29T08:20:00Z'); edit({ profile: d => { d.days = {}; }, private: d => { d.tasks = [{ id: 'dl', text: 'Review', due: '', done: '', deadline: '$day' }]; } }).then(() => { location.hash = '#schedule'; return settled(500); })")
    $hour = Get-FromPage "document.querySelector('.axis .scol').clientHeight / document.querySelector('.axis .scol').children.length"; $wide = Get-FromPage "document.querySelectorAll('.sday')[2].getBoundingClientRect().width"
    Send-Drag $lunch 15 ($hour * 1.5); Check 'the mouse drags the lunch break' ((Get-FromPage $now) -eq "14:30 $day") (Get-FromPage $now)
    Check 'and the keyboard goes on from there' (Get-FromPage "document.activeElement.dataset.key === 'lunch:${day}:0'") (Get-FromPage 'document.activeElement.outerHTML.slice(0, 120)')
    Check 'and the click after it opens nothing else' (Get-FromPage "document.querySelector('#notice').textContent.startsWith('Colleagues see: Lunch break on Thursday from 14:30 to 15:00.')") (Get-FromPage "document.querySelector('#notice').textContent")
    Send-Drag '.schedule [data-key="deadline:dl"]' (-$wide) 60; Check 'the mouse drags a deadline to the day before' ((Get-FromPage $now) -eq '14:30 2026-12-30') (Get-FromPage $now)
    Send-Drag '.schedule [data-key="deadline:dl"]' (-2 * $wide) 60; Check 'and not to a day that is over' ((Get-FromPage $now) -eq '14:30 2026-12-30') (Get-FromPage $now)
    Send-Click $lunch; Check 'a click opens the card, with the start marked for typing' (Get-FromPage "document.activeElement.name === 'from' && document.activeElement.value === '14:30' && document.activeElement.selectionEnd === 5") (Get-FromPage "document.activeElement.outerHTML.slice(0, 120)")
    Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'; Check 'Escape closes it, and the entry has the keyboard again' (Get-FromPage "!document.querySelector('.card') && document.activeElement.dataset.key === 'lunch:${day}:0'") (Get-FromPage "document.activeElement.outerHTML.slice(0, 120)")
    Send-Key 'ArrowUp' 'ArrowUp' 38; Send-Key 'ArrowUp' 'ArrowUp' 38; Send-Key 'Enter' 'Enter' 13 "`r"; Get-FromPage 'settled(500)'; Check 'the arrow keys and Enter move it at once' ((Get-FromPage $now) -eq '14:00 2026-12-30') (Get-FromPage $now)
    Send-Key 'z' 'KeyZ' 90 '' 2; Get-FromPage 'settled(500)'; Check 'Ctrl+Z takes both steps back' ((Get-FromPage $now) -eq '14:30 2026-12-30') (Get-FromPage $now)
    Send-Key 'ArrowDown' 'ArrowDown' 40; Send-Tab; Get-FromPage 'settled(300)'; Check 'Tab after an arrow key saves and goes on to the next day' (Get-FromPage "/^Fri 1 Jan/.test(document.activeElement.closest('.sday')?.querySelector('h3').textContent) && hoursOn('$day').find(s => s.kind === 'lunch').from === '14:45'") (Get-FromPage "document.activeElement.dataset.key + ' ' + hoursOn('$day').find(s => s.kind === 'lunch').from")
    Send-Key 'z' 'KeyZ' 90 '' 2; Get-FromPage 'settled(400)'
    # A low entry has one row. Under the pointer it opens like the others, and its first row stays where it is.
    $over = '2026-12-28'; [void](Get-FromPage "edit({ private: d => { for (const day of ['$day', '$over']) { const all = hoursOn(day).filter(s => s.kind === 'lunch'); d.remarks[lunchKey(day, all[0], 0, all.length)] = { day, text: 'Table for four, and ask about the open points of the design from last week' }; } } }).then(() => settled(300))")
    foreach ($one in @(@('that can be moved', $lunch), @('of a day that is over', ".schedule .sday:nth-child(2) .sevent.lunch .more"))) {
        $seen = "(() => { const e = document.querySelector('$($one[1])')?.closest('.sevent'); if (!e) return { none: 1 }; const r = e.getBoundingClientRect(), n = e.querySelector('.remark').getBoundingClientRect(), b = e.querySelector('button').getBoundingClientRect(); return { short: e.matches('.short'), high: r.height, row: e.querySelector('.stime').getBoundingClientRect().top, all: n.bottom <= r.bottom && n.right <= r.right && n.top > e.querySelector('strong').getBoundingClientRect().bottom - 2, button: Math.round(r.height - b.height) }; })()"
        [void](Get-FromPage "document.querySelector('$($one[1])')?.scrollIntoView({ block: 'center' }); 1"); [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = 5; y = 5 }); Get-FromPage 'settled(200)'
        $shut = Get-FromPage $seen; Send-Pointer $one[1]; $open = Get-FromPage $seen
        Check "a low entry $($one[0]) opens under the pointer and shows its comment" ($shut.short -and -not $shut.all -and $open.all -and $open.high -gt $shut.high + 20) "$($shut | ConvertTo-Json -Compress) $($open | ConvertTo-Json -Compress)"
        Check 'its first row stays where it was, and a click anywhere on it counts' ([Math]::Abs($open.row - $shut.row) -lt 0.6 -and $open.button -le 2) "$($shut | ConvertTo-Json -Compress) $($open | ConvertTo-Json -Compress)"
        [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = 5; y = 5 }); Get-FromPage 'settled(200)'; $shut = Get-FromPage $seen; Check 'and it closes again' (-not $shut.all -and $shut.high -lt 40) ($shut | ConvertTo-Json -Compress)
    }
    # The wheel turns while the entry is held: it stays under the pointer.
    [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 560; deviceScaleFactor = 1; mobile = $false }); $at = Get-FromPage "(() => { const e = document.querySelector('$lunch'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y }); [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 })
    foreach ($n in 1..3) { [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y - 8 * $n; button = 'left'; buttons = 1 }) }
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseWheel'; x = $at.x; y = $at.y - 24; deltaX = 0; deltaY = -96; buttons = 1 }); Start-Sleep -Milliseconds 500
    $under = Get-FromPage "(() => { const r = document.querySelector('.sevent.moving')?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom } : { top: 0, bottom: 0 }; })()"; Check 'the wheel during a drag leaves the entry under the pointer' ($under.top -le $at.y - 24 + 14 -and $under.bottom -ge $at.y - 24 - 14) "$($at.y - 24): $($under.top) to $($under.bottom)"
    Send-Key 'Escape' 'Escape' 27; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x; y = $at.y - 24; button = 'left'; clickCount = 1 }); Get-FromPage 'settled(400)'; Check 'and Escape lets it stay' ((Get-FromPage $now) -eq '14:30 2026-12-30') (Get-FromPage $now)
    [void](Send-Edge 'Emulation.setEmulatedMedia' @{ features = @(@{ name = 'forced-colors'; value = 'active' }) }); Check 'in a contrast theme of Windows the dots are still there' (Get-FromPage "matchMedia('(forced-colors: active)').matches && getComputedStyle(document.querySelector('$lunch'), '::after').backgroundImage.startsWith('radial')") (Get-FromPage "getComputedStyle(document.querySelector('$lunch'), '::after').backgroundImage"); [void](Send-Edge 'Emulation.setEmulatedMedia' @{ features = @() })
    # A phone: the days are lists, a finger scrolls over the entries, and a tap offers the steps.
    [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $true }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 390; height = 844; deviceScaleFactor = 1; mobile = $true }); Get-FromPage 'settled(500)'
    $all = Get-FromPage "[...document.querySelectorAll('.schedule .sevent.short .remark')].map(n => { const r = n.getBoundingClientRect(), e = n.closest('.sevent').getBoundingClientRect(); return r.bottom <= e.bottom + 1 && r.right <= e.right && r.width > 0; })"; Check 'in the lists of a phone the comment is there in full' (@($all).Count -ge 2 -and @($all) -notcontains $false) ($all -join ',')
    $at = Get-FromPage "(() => { const e = document.querySelector('$lunch'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2, high: r.height }; })()"
    [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchStart'; touchPoints = @(@{ x = $at.x; y = $at.y }) }); foreach ($n in 1..5) { [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchMove'; touchPoints = @(@{ x = $at.x; y = $at.y + 20 * $n }) }) }; [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchEnd'; touchPoints = @() }); Get-FromPage 'settled(500)'
    Check 'there the dots stand on the entry that can be moved' (Get-FromPage "[...document.querySelectorAll('.sevent.moves')].every(e => getComputedStyle(e).position === 'relative') && document.querySelector('$lunch').parentNode.title.endsWith('. Click for another time')") (Get-FromPage "document.querySelector('$lunch').parentNode.title")
    Check 'and no entry lies over another one' (Get-FromPage "(() => { const r = [...document.querySelectorAll('.sevent, .shead h3, .snone')].filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect()).sort((a, b) => a.top - b.top); return r.length > 8 && r.every((x, i) => !i || x.top >= r[i - 1].bottom - 1); })()") (Get-FromPage "[...document.querySelectorAll('.sevent, .shead h3, .snone')].map(e => Math.round(e.getBoundingClientRect().top)).join()")
    Check 'on a phone a finger that scrolls moves nothing' ((Get-FromPage $now) -eq '14:30 2026-12-30') (Get-FromPage $now)
    # Until the page has stopped gliding: a tap before that only stops it.
    Get-FromPage "(async () => { for (let y = -1, n = 0; n < 40 && y !== scrollY; n++) { y = scrollY; await new Promise(r => setTimeout(r, 150)); } })()"
    $at = Get-FromPage "(() => { document.querySelector('#notice').hidden = true; const e = document.querySelector('$lunch'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2, high: r.height }; })()"
    [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchStart'; touchPoints = @(@{ x = $at.x; y = $at.y }) }); [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchEnd'; touchPoints = @() }); Get-FromPage 'settled(500)'
    Check 'a tap opens the card at the bottom, on an entry as high as a finger needs' ($at.high -ge 43 -and (Get-FromPage "(() => { const c = document.querySelector('.card')?.getBoundingClientRect(); return !!c && Math.abs(c.bottom - innerHeight) < 2 && Math.abs(c.width - 390) < 2; })()")) "$($at.high) $(Get-FromPage "document.querySelector('#notice').hidden + ' ' + document.querySelector('#notice').textContent + ' ' + document.elementFromPoint($($at.x), $($at.y))?.outerHTML.slice(0, 90)")"
    'end'
}
# The card of an entry, with a real mouse and real keys.
function Test-Cards {
    [void](Get-FromPage "warpTo('2026-12-29T08:12:00Z'); edit({ profile: d => { d.days = {}; d.where = { 1: 'office', 2: 'office', 3: 'office', 4: 'office', 5: 'office' }; }, private: d => { d.commute = { office: 'A 1', home: 'B 2', by: '', week: {}, days: {} }; d.remarks = {}; d.calendars = []; } }).then(() => { location.hash = '#schedule'; return settled(500); })")
    $back = ".schedule .more[data-key=`"more:way|2026-12-30|back`"]"; $took = "JSON.stringify(state.private.commute.days['2026-12-30'] || {})"
    $at = Get-FromPage "(() => { const r = document.querySelector('$back').closest('.sevent').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 4, hour: document.querySelector('.axis .scol').clientHeight / document.querySelector('.axis .scol').children.length, clear: r.top + 26 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y }); [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 })
    foreach ($n in 1..4) { Start-Sleep -Milliseconds 40; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y + $at.hour * .5 * $n / 4; button = 'left'; buttons = 1 }) }
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x; y = $at.y + $at.hour * .5; button = 'left'; clickCount = 1 }); Get-FromPage 'settled(600)'
    Check 'the mouse drags the end of the way back' ((Get-FromPage $took) -match '"back":(85|90|95)' -and (Get-FromPage "!document.querySelector('.card')")) (Get-FromPage $took)
    Send-Click $back; Check 'a click on the entry opens its card' (Get-FromPage "document.activeElement.name === 'back'") (Get-FromPage "document.activeElement.outerHTML.slice(0, 120)")
    Send-Text '40'; Send-Tab; Send-Text 'late bus'; Send-Key 'Enter' 'Enter' 13 "`r" 2; Get-FromPage 'settled(600)'
    Check 'typed, Tab to the comment, Ctrl+Enter saves' ((Get-FromPage $took) -match '"back":40' -and (Get-FromPage "state.private.remarks['way|2026-12-30|back'].text === 'late bus' && !document.querySelector('.card')")) (Get-FromPage "$took + JSON.stringify(state.private.remarks)")
    Send-Key 'Enter' 'Enter' 13 "`r"; Get-FromPage 'settled(300)'; Check 'Enter on the entry opens it again' (Get-FromPage "document.querySelector('.card textarea')?.value === 'late bus'") (Get-FromPage "document.activeElement.outerHTML.slice(0, 120)")
    Send-Tab; Send-Typed 's'; Check 'a letter typed there is no key of the page' (Get-FromPage "face === 'schedule' && document.querySelector('.card textarea').value.includes('s')") (Get-FromPage 'face'); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(300)'
    # A short commute in a narrower window: the line is taken, and not the link below it. And the card stays in the window when that shrinks.
    [void](Get-FromPage "edit({ private: d => { d.commute.days['2026-12-30'] = { to: 30, back: 30 }; } }).then(() => settled(300))"); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1100; height = 900; deviceScaleFactor = 1; mobile = $false }); Get-FromPage 'settled(300)'
    $at = Get-FromPage "(() => { const e = document.querySelector('$back').closest('.sevent').querySelector('.edge'), r = e.getBoundingClientRect(); return { x: r.right - 12, y: r.y + r.height / 2, hour: document.querySelector('.axis .scol').clientHeight / document.querySelector('.axis .scol').children.length }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y }); Start-Sleep -Milliseconds 150; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 })
    foreach ($n in 1..4) { Start-Sleep -Milliseconds 40; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y + $at.hour * .5 * $n / 4; button = 'left'; buttons = 1 }) }
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x; y = $at.y + $at.hour * .5; button = 'left'; clickCount = 1 }); Get-FromPage 'settled(600)'
    Check 'a short commute can be dragged as well' ((Get-FromPage $took) -match '"back":(55|60|65)') (Get-FromPage $took)
    # The two files of the owner's side arrive in any order: neither may need the other one while it is read.
    foreach ($file in 'calendars', 'desk') {
        $code, $rest = foreach ($name in $file, (@{ calendars = 'desk'; desk = 'calendars' })[$file]) { [IO.File]::ReadAllText("$Source\$name.js") }
        $names = @([regex]::Matches($rest, '(?m)^(?:async )?(?:function|const|let) (\w+)') | ForEach-Object { "'$($_.Groups[1].Value)'" }) -join ','
        $fault = Get-FromPage "(() => { const names = new Set([$names]), none = () => {}; try { (function (missing, addEventListener, document, window) { with (missing) { $code`n} })(new Proxy({}, { has: (_, k) => names.has(k), get: (_, k) => { if (typeof k !== 'symbol') throw new Error('needs ' + k); } }), none, new Proxy({}, { get: () => none }), { addEventListener: none }); } catch (error) { return error.message; } return names.size > 30 ? '' : 'too few names'; })()"
        Check "$file.js can be read before the other file" (-not $fault) $fault
    }
    # The arrows in the field: a click, a longer press, and the keys.
    $value = "document.querySelector('.card [name=back]').value"; $mins = "readWay($value)"
    Send-Click $back; Send-Text '40'; Send-Click '.card .up'; Check 'the arrow goes on from what was typed, and the cursor stays in the field' ((Get-FromPage $value) -eq '45 min' -and (Get-FromPage "document.activeElement.name === 'back'")) (Get-FromPage $value)
    Send-Click '.card .up' 2; Check 'two quick clicks are two steps' ((Get-FromPage $value) -eq '55 min') (Get-FromPage $value)
    $at = Get-FromPage "(() => { const r = document.querySelector('.card .up').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 }); Start-Sleep -Milliseconds 1000; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 })
    $held = Get-FromPage $mins; Get-FromPage 'settled(400)'; Check 'held down it goes on by itself, and stops when it is let go' ($held -ge 70 -and $held % 5 -eq 0 -and (Get-FromPage $mins) -eq $held) "$held $(Get-FromPage $mins)"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $at.x; y = $at.y; button = 'left'; clickCount = 1 }); [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x - 120; y = $at.y; button = 'left'; buttons = 1 }); Start-Sleep -Milliseconds 800; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $at.x - 120; y = $at.y; button = 'left'; clickCount = 1 }); Get-FromPage 'settled(200)'
    Check 'pulled away from it nothing happens' ((Get-FromPage $mins) -eq $held) (Get-FromPage $mins)
    Send-Key 'ArrowDown' 'ArrowDown' 40; Send-Key 'ArrowDown' 'ArrowDown' 40; Send-Enter; Check 'the arrow keys work in the field, and Enter saves' ((Get-FromPage $took) -match "`"back`":$($held - 10)" -and (Get-FromPage "!document.querySelector('.card')")) "$held $(Get-FromPage $took)"
    # With a finger they stand side by side, wide enough, and the keyboard of the phone stays away.
    [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $true }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 390; height = 844; deviceScaleFactor = 1; mobile = $true }); Get-FromPage 'settled(500)'
    [void](Get-FromPage "document.querySelector('$back').click(); document.activeElement.blur(); settled(300)"); $before = Get-FromPage $mins
    $at = Get-FromPage "(() => { const [u, d] = ['.up', '.down'].map(s => document.querySelector('.card ' + s).getBoundingClientRect()); return { x: u.x + u.width / 2, y: u.y + u.height / 2, wide: Math.min(u.width, d.width), high: Math.min(u.height, d.height), beside: d.right <= u.left + 1 }; })()"
    [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchStart'; touchPoints = @(@{ x = $at.x; y = $at.y }) }); [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchEnd'; touchPoints = @() }); Get-FromPage 'settled(400)'
    Check 'on a phone they stand side by side, as large as a finger needs' ($at.beside -and $at.wide -ge 38 -and $at.high -ge 40) "$($at.wide) x $($at.high)"; Check 'a tap is one step, without the keyboard' ((Get-FromPage $mins) -eq $before + 5 -and (Get-FromPage "document.activeElement.name !== 'back'")) "$before $(Get-FromPage $mins)"
    # On a tablet the fields are as wide as their text, but not these: the next tap has to find the same arrow.
    [void](Get-FromPage "closeCard(); 1"); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 900; height = 900; deviceScaleFactor = 1; mobile = $true }); Get-FromPage 'settled(500)'
    [void](Get-FromPage "document.querySelector('$back').click(); const back_ = document.querySelector('.card [name=back]'); back_.value = '1 h'; back_.dispatchEvent(new Event('input', { bubbles: true })); document.activeElement.blur(); settled(300)")
    foreach ($way in 'up', 'down') {
        $at = Get-FromPage "(() => { const r = document.querySelector('.card .$way').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
        foreach ($n in 1..4) { [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchStart'; touchPoints = @(@{ x = $at.x; y = $at.y }) }); [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchEnd'; touchPoints = @() }); Get-FromPage 'settled(250)' }
        Check "on a tablet four taps on the same spot are four steps, $way" ((Get-FromPage $mins) -eq (@{ up = 80; down = 60 })[$way]) (Get-FromPage $mins)
    }
    [void](Get-FromPage "closeCard(); 1");
    # Whatever stands in the usual week can be read as a whole, in every theme, beside the arrows as well.
    $press = "const press_ = text => { [...document.querySelectorAll('.editor button')].find(b => b.textContent === text).click(); return settled(400); }"
    [void](Get-FromPage "(async () => { $press; location.hash = '#plan'; await settled(400); await press_('Usual week'); return 1; })()")
    foreach ($size in @(1440, 0), @(1000, 0), @(1024, 1), @(820, 1), @(390, 1), @(360, 1)) {
        [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = [bool]$size[1] }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $size[0]; height = 900; deviceScaleFactor = 1; mobile = [bool]$size[1] }); Get-FromPage 'settled(300)'
        $cut = Get-FromPage "(async () => { const out = [], was = memory.look, long_ = document.querySelector('.editor [name=long1]'), free_ = document.querySelector('.editor [name=free1]'), kept = [long_.value, free_.value], pen_ = document.createElement('canvas').getContext('2d'); for (const look of ['soft', 'graphite', 'paper', 'clay', 'aegean', 'dusk', 'blueprint', 'console', 'poster', 'clear']) { memory.look = look; paintTheme(); await document.fonts.ready; for (const [field, texts] of [[long_, ['duration', '10:50 h', '10.25 h']], [free_, ['09:00-17:00']]]) { const s = getComputedStyle(field); pen_.font = s.font; const room = field.offsetWidth - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, side) => sum + parseFloat(s[side]), 0); for (const t of texts) if (pen_.measureText(t).width > room + 1) out.push(look + ': ' + t + ' ' + Math.round(pen_.measureText(t).width - room)); } } memory.look = was; paintTheme(); return out.join(', '); })()"
        Check "$($size[0]) wide$(if ($size[1]) { ', with a finger' }): no duration and no finish is cut off in the usual week" (-not $cut) $cut
    }
    [void](Get-FromPage "(async () => { $press; await press_('Cancel'); location.hash = '#schedule'; await settled(400); return 1; })()")
    [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $false }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 900; deviceScaleFactor = 1; mobile = $false }); Get-FromPage 'settled(500)'
    Send-Click $back; Send-Click '.card h2'; Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'; Check 'Escape works after a click on the text of the card' (Get-FromPage "!document.querySelector('.card')")
    Send-Click $back; [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 700; height = 600; deviceScaleFactor = 1; mobile = $false }); Get-FromPage 'settled(300)'; Check 'the card stays in the window when that gets smaller' (Get-FromPage "(() => { const r = document.querySelector('.card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()") (Get-FromPage "JSON.stringify(document.querySelector('.card').getBoundingClientRect())")
    [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 900; deviceScaleFactor = 1; mobile = $false }); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(300)'
    [void](Send-Edge 'Emulation.setEmulatedMedia' @{ features = @(@{ name = 'forced-colors'; value = 'active' }) }); Check 'in a contrast theme the line to drag can be seen' (Get-FromPage "(() => { const line = getComputedStyle(document.querySelector('.edge'), '::after'), probe = document.createElement('i'); probe.style.cssText = 'forced-color-adjust: none; color: CanvasText'; document.body.append(probe); const text = getComputedStyle(probe).color; probe.remove(); return line.backgroundColor === text && line.opacity === '1'; })()") (Get-FromPage "getComputedStyle(document.querySelector('.edge'), '::after').backgroundColor"); [void](Send-Edge 'Emulation.setEmulatedMedia' @{ features = @() })
    $link = Get-FromPage "(() => { let went = ''; document.addEventListener('click', e => { const a = e.target.closest('a'); if (a) { went = a.href; e.preventDefault(); } }, { capture: true, once: true }); window.went = () => went; return 1; })()"
    Send-Click '.sevent.way a'; Check 'the link in an entry still leads to the route, and opens no card' (Get-FromPage "went().startsWith('https://www.google.com/maps/dir/') && !document.querySelector('.card')") (Get-FromPage "(() => { const r = document.querySelector('.sevent.way a').getBoundingClientRect(), e = document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2); return went() + ' ' + [r.x, r.y, r.width, r.height].map(Math.round) + ' ' + e.slice(0, 4).map(n => n.tagName + '.' + n.className).join(' > '); })()")
    'end'
}
# Tasks with a deadline, and what a hand can do to them by accident.
# Correcting days that are over: the data is made on the desk, changed at /?correct, and looked at on the desk.
# With -Wide it is only looked at, in windows of several widths.
function Test-Past([switch]$Wide) {
    $size = { param($Width, $Phone) [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $Phone }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $Width; height = 900; deviceScaleFactor = 1; mobile = $Phone }) }
    $open = { param($Query) [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/$Query" }); Wait-Page }
    & $size 1440 $false
    Get-FromPage "runChecks('before')" | Where-Object { $_ -ne 'end' -and -not ($Wide -and $_ -like 'ok *') }
    if ($Wide) {
        foreach ($width in 1440, 1280, 1100, 900, 768, 737, 700, 641, 600, -390, -360) { & $size ([Math]::Abs($width)) ($width -lt 0); & $open '?correct'; Get-FromPage "runChecks('pastfits')" | Where-Object { $_ -ne 'end' } }
        return 'end'
    }
    & $open '?correct'
    Get-FromPage "runChecks('correcting')" | Where-Object { $_ -ne 'end' }

    # With real keys: type into a field, save with Enter, take it back with Ctrl+Z.
    $hours = "document.querySelector('[name=\`"hours2026-12-28\`"]')".Replace('\', ''); $before = Get-FromPage "$hours.value"
    Send-Click '[data-key=\"2026-12-28:hours\"]'.Replace('\', '')
    Get-FromPage "$hours.select()"; Send-Text '7:45'; Send-Enter
    $now = Get-FromPage "JSON.stringify([$hours.value, state.private.was['2026-12-28'].slots[0], document.activeElement.name])"
    Check 'typed and saved with Enter, and the cursor stays in the field' ($now -like '*07:45-*"from":"07:45"*hours2026-12-28*') $now
    Send-Key 'z' 'KeyZ' 90 '' 2; Get-FromPage 'settled(500)'
    Check 'Ctrl+Z takes it back, also in the field' ((Get-FromPage "$hours.value") -eq $before -and -not (Get-FromPage 'desk.unsaved(document, false)')) (Get-FromPage "$hours.value")
    Send-Click '[data-key=earlier]'; Send-Click '[data-key=later]'
    Check 'the cursor goes on where a button can be pressed no more' ((Get-FromPage 'document.activeElement.dataset.key') -eq 'earlier') (Get-FromPage 'document.activeElement.outerHTML')

    Get-FromPage "sessionStorage.setItem('asitwas', JSON.stringify(state.private.was))"
    & $open ''
    Get-FromPage "runChecks('corrected')"
}

# Planned work with a real mouse: click, pull, move, make longer. The data is that of the part before.
function Test-Planning {
    $go = { param($Type, $At, $Buttons = 0) $p = @{ type = $Type; x = $At.x; y = $At.y; buttons = $Buttons }; if ($Type -ne 'mouseMoved') { $p.button = 'left'; $p.clickCount = 1 } elseif ($Buttons) { $p.button = 'left' }; [void](Send-Edge 'Input.dispatchMouseEvent' $p) }
    # Where a time of a day is on the screen.
    $spot = { param($Date, $Time) Get-FromPage "(() => { const day = [...document.querySelectorAll('.sday:not(.axis)')].find(d => d.getAttribute('aria-label').startsWith(shortDay('$Date'))), r = day.querySelector('.scol').getBoundingClientRect(), begin = Number(document.querySelector('.axis .scol').children[0].textContent.slice(0, 2)), many = document.querySelector('.axis .scol').children.length; return { x: r.x + r.width / 2, y: r.y + (minutes('$Time') / 60 - begin) * r.height / many }; })()" }
    $click = { param($At) & $go 'mouseMoved' $At; & $go 'mousePressed' $At 1; Start-Sleep -Milliseconds 90; & $go 'mouseReleased' $At; Get-FromPage 'settled(300)' }
    $pull = { param($From, $To, $Drop = $true) & $go 'mouseMoved' $From; & $go 'mousePressed' $From 1; foreach ($n in 1..5) { Start-Sleep -Milliseconds 30; & $go 'mouseMoved' @{ x = $From.x + ($To.x - $From.x) * $n / 5; y = $From.y + ($To.y - $From.y) * $n / 5 } 1 }; if ($Drop) { & $go 'mouseReleased' $To; Get-FromPage 'settled(400)' } }
    $draft = "JSON.stringify(draft)"; $last = "JSON.stringify(state.private.blocks.at(-1) || {})"
    [void](Get-FromPage "warpTo('2026-12-30T08:05:00Z'); closeCard(); edit({ private: d => { d.blocks = []; d.tasks.forEach(t => { t.log = {}; }); }, profile: d => { d.days = {}; } }).then(() => { location.hash = '#schedule'; return settled(500); })")
    & $click (& $spot '2026-12-31' '10:20')
    Check 'a click into a day opens the card for that time, with the cursor in its field' ((Get-FromPage $draft) -like '*"2026-12-31","from":"10:15","to":"11:15"*' -and (Get-FromPage "document.activeElement.name === 'what'")) (Get-FromPage $draft)
    & $click (& $spot '2026-12-30' '15:00'); Check 'a click beside the card only closes it' (Get-FromPage "!draft && !document.querySelector('.card') && !state.private.blocks.length") (Get-FromPage $draft)
    & $click (& $spot '2026-12-29' '11:00'); Check 'a click into a day that is over does nothing' (Get-FromPage "!draft && !document.querySelector('.card')") (Get-FromPage $draft)
    & $pull (& $spot '2026-12-31' '14:02') (& $spot '2026-12-31' '15:25') $false
    Check 'pulled with the mouse it shows the time' (Get-FromPage "document.querySelector('.ghost')?.textContent === '14:00 to 15:30, 1 h 30'") (Get-FromPage "document.querySelector('.ghost')?.textContent")
    & $go 'mouseReleased' (& $spot '2026-12-31' '15:25'); Get-FromPage 'settled(300)'; Check 'and the card is for that time' ((Get-FromPage $draft) -like '*"from":"14:00","to":"15:30"*' -and (Get-FromPage "document.querySelectorAll('.card').length === 1 && !document.querySelector('.ghost')")) (Get-FromPage $draft)
    Send-Typed 'badge s'; Check 'letters are typed, and are no keys of the page' (Get-FromPage "face === 'schedule' && document.querySelector('.card [name=what]').value === 'badge s'") (Get-FromPage 'face'); Send-Key 'Backspace' 'Backspace' 8; Send-Key 'Backspace' 'Backspace' 8; Send-Enter
    Check 'Enter plans what was found' ((Get-FromPage $last) -like '*"date":"2026-12-31","from":"14:00","to":"15:30","kind":"task","item":"t2"*') (Get-FromPage $last)
    & $pull (& $spot '2026-12-31' '14:20') (& $spot '2027-01-01' '11:20'); Check 'it is dragged to another day and time, and stays as long' ((Get-FromPage $last) -like '*"date":"2027-01-01","from":"11:00","to":"12:30"*' -and (Get-FromPage "!document.querySelector('.card')")) (Get-FromPage $last)
    $edge = Get-FromPage "(() => { const r = document.querySelector('.sevent.job .edge').getBoundingClientRect(); return { x: r.right - 12, y: r.y + r.height / 2 }; })()"
    & $pull $edge @{ x = $edge.x; y = $edge.y + 25 }; Check 'its end is dragged for longer' ((Get-FromPage $last) -like '*"from":"11:00","to":"13:00"*') (Get-FromPage $last)
    & $pull (& $spot '2027-01-01' '11:30') (& $spot '2026-12-28' '11:30'); Check 'never into a day that is over' ((Get-FromPage $last) -like '*"date":"2027-01-01","from":"11:00"*') (Get-FromPage $last)
    & $click (& $spot '2027-01-01' '12:20'); Check 'a click anywhere on it opens its card' (Get-FromPage "document.querySelector('.card h2')?.textContent === 'Order a badge' && document.activeElement.name === 'from' && !draft") (Get-FromPage "document.querySelector('.card')?.textContent"); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'
    & $pull (& $spot '2026-12-31' '09:30') (& $spot '2026-12-31' '11:00') $false; Send-Key 'Escape' 'Escape' 27; & $go 'mouseReleased' (& $spot '2026-12-31' '11:00'); Get-FromPage 'settled(300)'; Check 'Escape while pulling plans nothing' (Get-FromPage "!draft && !document.querySelector('.card') && !document.querySelector('.ghost')") (Get-FromPage $draft)
    Send-Key 's' 'KeyS' 83 's'; Get-FromPage 'settled(300)'; $toDesk = Get-FromPage 'face'; [void](Get-FromPage "location.hash = '#schedule'; settled(300)"); Check 'and the page goes on as always' ($toDesk -eq 'desk') $toDesk
    # --- what a review found
    $where = { param($Selector) Get-FromPage "(() => { const r = document.querySelector('$Selector').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()" }
    $clean = "edit({ private: d => { d.blocks = []; } }).then(() => settled(300))"; [void](Get-FromPage $clean)
    & $click (& $spot '2026-12-31' '10:20'); Send-Typed 'badge'; & $pull (& $where '.card [name=what]') (& $where '.card .actions .solid') $false; & $go 'mouseReleased' (& $where '.card .actions .solid'); & $click (& $where '.card .actions .solid')
    Check 'the mouse on its way to the button changes nothing of the choice' ((Get-FromPage $last) -like '*"item":"t2"*' -and (Get-FromPage 'state.private.blocks.length === 1')) (Get-FromPage $last); [void](Get-FromPage $clean)
    & $click (& $spot '2026-12-31' '10:20'); foreach ($n in 1..3) { & $go 'mouseMoved' (& $where ".card .opt:nth-of-type($n)") }; & $click (& $where '.card .actions .solid'); Check 'and without a choice nothing is planned' (Get-FromPage "!state.private.blocks.length && /^Choose/.test(document.querySelector('.card .late[role=alert]').textContent)") (Get-FromPage $last); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'
    & $click (& $spot '2026-12-31' '10:20'); & $click (& $where '.schedule [data-key=later]'); Check 'a click on Later beside the card turns the week' (Get-FromPage 'weekAhead === 1 && !draft && !card') (Get-FromPage 'weekAhead'); [void](Get-FromPage "weekAhead = 0; render('schedule'); settled(200)")
    & $click (& $spot '2026-12-31' '10:20'); & $click (& $where '.schedule [data-key="lunch:2026-12-30:0"]'); Check 'and one on another entry opens its card' (Get-FromPage "document.querySelector('.card h2')?.textContent === 'Lunch break' && !document.querySelector('.sevent.draft')") (Get-FromPage "document.querySelector('.card')?.textContent"); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'
    & $click (& $spot '2026-12-31' '10:20'); Send-Typed 'badge'; Send-Enter; [void](Get-FromPage "document.querySelector('[data-key=`"plan:2027-01-01`"]').focus(); 1"); Send-Key 'Enter' 'Enter' 13 "`r"; Get-FromPage 'settled(300)'; Check 'after the mouse the button answers to the keyboard' (Get-FromPage "draft?.date === '2027-01-01'") (Get-FromPage $draft); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'; [void](Get-FromPage $clean)
    $at = & $spot '2026-12-31' '10:20'; & $go 'mouseMoved' $at; foreach ($n in 1, 2) { foreach ($type in 'mousePressed', 'mouseReleased') { [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = $type; x = $at.x; y = $at.y; button = 'left'; buttons = [int]($type -eq 'mousePressed'); clickCount = $n }); Start-Sleep -Milliseconds 40 } }; Get-FromPage 'settled(300)'; Send-Typed 'b'; Check 'a double click opens the card once, with the cursor in it' (Get-FromPage "!!draft && document.querySelector('.card [name=what]')?.value === 'b'") (Get-FromPage "document.activeElement.outerHTML.slice(0, 100)"); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'
    $at = & $spot '2026-12-31' '10:30'; & $pull (& $spot '2026-12-31' '09:30') $at $false; Send-Key 's' 'KeyS' 83 's'; & $go 'mouseReleased' $at; Get-FromPage 'settled(300)'; [void](Get-FromPage "location.hash = '#schedule'; settled(300)"); & $click (& $where '.schedule [data-key="lunch:2026-12-30:0"]'); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'; Check 'leaving the page while pulling leaves nothing behind' (Get-FromPage "!document.querySelector('.card') && !draft") (Get-FromPage "document.querySelector('.card')?.textContent")
    # A double click on a line of the list, or on the button: the second click is not for what lies below.
    foreach ($spot_ in '.card .opt', '.card .actions .solid') {
        [void](Get-FromPage $clean); & $click (& $spot '2026-12-31' '10:20'); Send-Typed 'badge'; $at = & $where $spot_; & $go 'mouseMoved' $at
        foreach ($n in 1, 2) { foreach ($type in 'mousePressed', 'mouseReleased') { [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = $type; x = $at.x; y = $at.y; button = 'left'; buttons = [int]($type -eq 'mousePressed'); clickCount = $n }); Start-Sleep -Milliseconds 50 } }; Get-FromPage 'settled(400)'
        Check "a double click on $spot_ plans once and opens nothing else" (Get-FromPage "state.private.blocks.length === 1 && !draft && !document.querySelector('.card')") (Get-FromPage "state.private.blocks.length + ' ' + (document.querySelector('.card')?.textContent || '').slice(0, 60)")
    }
    & $click (& $spot '2027-01-01' '15:20'); Check 'and the next click works as always' (Get-FromPage "draft?.date === '2027-01-01'") (Get-FromPage $draft); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'
    [void](Get-FromPage "edit({ private: d => { d.blocks = [{ id: 'e1', date: '2027-01-01', from: '11:00', to: '13:00', kind: 'task', item: 't2', text: 'x' }]; } }).then(() => settled(300))")
    # On a phone the days are lists: only the button plans, and a finger needs room.
    [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $true }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 390; height = 844; deviceScaleFactor = 1; mobile = $true }); Get-FromPage 'settled(400)'
    $tap = { param($Selector) $at = Get-FromPage "(() => { const e = document.querySelector('$Selector'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"; [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchStart'; touchPoints = @(@{ x = $at.x; y = $at.y }) }); Start-Sleep -Milliseconds 60; [void](Send-Edge 'Input.dispatchTouchEvent' @{ type = 'touchEnd'; touchPoints = @() }); Get-FromPage 'settled(400)' }
    & $tap '.snone'; Check 'a tap on an empty day in the list does nothing' (Get-FromPage "!document.querySelector('.card')")
    & $tap '[data-key="plan:2026-12-31"]'; $high = Get-FromPage "Math.min(...[...document.querySelectorAll('.card .opt, .card button:not(.up, .down)')].map(n => Math.round(n.getBoundingClientRect().height)))"
    Check 'the button in the head opens the card, large enough for a finger' ((Get-FromPage "!!draft && document.querySelector('.card').getBoundingClientRect().right <= innerWidth") -and $high -ge 44) $high
    & $tap '.card .opt'; Check 'and a tap on a line plans it' ((Get-FromPage "state.private.blocks.length === 2 && !document.querySelector('.card')")) (Get-FromPage $last)
    & $tap '[data-key="plan:2026-12-31"]'; [void](Get-FromPage "(() => { const i = document.querySelector('.card [name=from]'); i.value = 'x'; i.dispatchEvent(new Event('input', { bubbles: true })); })()"); & $tap '.card .opt:last-of-type'; [void](Get-FromPage "(() => { window.tapped_ = document.querySelector('.card .opt[aria-selected=true]')?.textContent; const i = document.querySelector('.card [name=from]'); i.value = '15'; i.dispatchEvent(new Event('input', { bubbles: true })); })()"); & $tap '.card .actions .solid'; Check 'a line that was tapped is still chosen after an error' (Get-FromPage "tapped_ && state.private.blocks.length === 3 && tapped_.includes(nameOf(state.private.blocks.at(-1)))") (Get-FromPage "tapped_ + $last")
    [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $false }); [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 900; deviceScaleFactor = 1; mobile = $false }); Get-FromPage 'settled(300)'
    # In every theme the card is whole in the window, and what is marked can be told from the rest.
    & $click (& $spot '2026-12-31' '16:10'); $bad = Get-FromPage "(async () => { const out = [], was = memory.look; for (const look of Object.keys(LOOKS)) { memory.look = look; paintTheme(); await new Promise(requestAnimationFrame); card.put(); const r = document.querySelector('.card').getBoundingClientRect(), last = document.querySelector('.card .actions').getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth || last.bottom > innerHeight) out.push(look + ' ' + [r.top, r.bottom, r.left, r.right].map(Math.round)); for (const o of document.querySelectorAll('.opt')) if (o.scrollWidth > o.clientWidth + 1) out.push(look + ': ' + o.textContent); } memory.look = was; paintTheme(); return out.join(' | '); })()"
    Check 'the card is whole in the window in every theme' (-not $bad) $bad; Send-Key 'Escape' 'Escape' 27
    'end'
}

function Test-Tasks {
    $fill = "edit({ profile: d => { d.waiting = []; d.override = null; }, private: d => { d.running = null; d.lines = {}; d.tasks = ['one', 'two', 'three'].map((id, i) => ({ id, text: 'Illustrated draft ' + id, due: '2026-12-28', deadline: '2027-01-15', effort: 2400 - i, done: '', log: {} })); } }).then(() => settled(300))"
    $places = "JSON.stringify([...document.querySelectorAll('.today .row')].map(r => { const b = r.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)]; }))"
    $start = "(() => { const b = document.querySelector('[data-key=`"one:start`"]').getBoundingClientRect(); return [b.left, b.top].map(Math.round).join(); })()"
    foreach ($width in 1440, 1280, 1024, 960) {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $width; height = 900; deviceScaleFactor = 1; mobile = $false })
        [void](Get-FromPage $fill); [void](Get-FromPage "scrollTo(0, 0); 1"); [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = 5; y = 5 }); Get-FromPage 'settled(200)'
        $still = Get-FromPage $places; $at = Get-FromPage $start; Send-Pointer "[data-key=`"one:start`"]"; $there = Get-FromPage $start; $rows = Get-FromPage $places
        $keys = if ($width -gt 1200) { "'when', 'more', 'edit', 'start'" } else { "'when', 'edit', 'start'" }
        $clear = "(() => { const keys = [$keys], hit = k => { const e = document.querySelector('[data-key=`"one:' + k + '`"]'), r = e.getBoundingClientRect(); return [r.x + 3, r.x + r.width / 2, r.right - 3].every(x => e.contains(document.elementFromPoint(x, r.y + r.height / 2))); }; return keys.filter(k => !hit(k)).join() })()"
        Check "$width pixels wide: Start stays under the pointer, also below a deadline" ($at -eq $there) "$at, $there"
        $covered = Get-FromPage $clear; Check "$width pixels wide: no button of the first row lies on another" ($covered -eq '') $covered
        Send-Pointer '.today .row:nth-child(2) p'; $second = Get-FromPage $places
        Check "$width pixels wide: no row moves or grows when the pointer comes" ($still -eq $rows -and $still -eq $second) "$still, $rows, $second"
        $seen = Get-FromPage "(() => { const row = document.querySelector('.today .row:nth-child(2)'); return Math.round(row.querySelector('.extra').getBoundingClientRect().left - row.querySelector('p').getBoundingClientRect().left); })()"
        Check "$width pixels wide: the title can still be read beside the buttons" ($seen -ge 190) $seen
        Check "$width pixels wide: the buttons of the second row can be reached" (Get-FromPage "[$keys].every(k => { const e = document.querySelector('[data-key=`"two:' + k + '`"]'), r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })")
    }
    foreach ($look in 'paper', 'dusk', 'console', 'poster') { foreach ($width in 1440, 1024, 700, 560) {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $width; height = 900; deviceScaleFactor = 1; mobile = $false })
        [void](Get-FromPage "memory.look = '$look'; paintTheme(); $fill"); $keys = if ($width -gt 1200) { "'when', 'more', 'edit', 'start'" } else { "'when', 'edit', 'start'" }
        $bad = foreach ($id in 'one', 'two') {
            Send-Pointer ".today .row:has([data-key^=$id]) p"
            Get-FromPage "[$keys].filter(k => { const e = document.querySelector('[data-key=`"${id}:' + k + '`"]'), r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || ![r.x + 3, r.x + r.width / 2, r.right - 3].every(x => e.contains(document.elementFromPoint(x, r.y + r.height / 2))); }).map(k => '${id}:' + k).join()"
        }
        Check "$look, $width pixels wide: every button of a row can be reached" (-not ($bad -join '')) ($bad -join ' ')
    } }
    [void](Get-FromPage "memory.look = 'soft'; paintTheme(); 1")
    [void](Send-Edge 'Emulation.clearDeviceMetricsOverride'); [void](Get-FromPage $fill)
    Send-Pointer '.today .row:nth-child(2) p'; Send-Click "[data-key=`"two:edit`"]"; Send-Click '.taskform button.solid'; [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = 5; y = 5 }); Get-FromPage 'settled(300)'
    $free = "(() => { const t = document.querySelector('.today .row:nth-child(2) .extra'), p = document.querySelector('.today .row:nth-child(2) .planline span:last-child').getBoundingClientRect(); return (getComputedStyle(t).display === 'none' || getComputedStyle(t).opacity === '0') && !document.elementFromPoint(p.right - 4, p.y + 4).closest('.extra'); })()"
    Check 'after Save the row can be read, with the cursor on its tick box' (Get-FromPage "document.activeElement.dataset.key === 'two:tick' && $free")
    Send-Tab; Check 'the Tab key goes on to its buttons, and then they show' (Get-FromPage "document.activeElement.dataset.key === 'two:when' && getComputedStyle(document.activeElement.closest('.extra')).opacity === '1'") (Get-FromPage "document.activeElement.dataset.key")
    [void](Get-FromPage "edit({ profile: d => { d.work = [{ id: 'w1', title: 'Parcel tracking', detail: '', column: 'now', updated: '2026-12-28' }]; }, private: d => { d.long = [{ id: 'l1', text: 'Learn Rust', rhythm: 'day', times: 1, goal: 60, since: '2026-12-01', log: [] }]; } }).then(() => settled(300))"); [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = 5; y = 5 }); [void](Get-FromPage "document.activeElement.blur(); settled(200)")
    $all = "(() => { const seen = [...document.querySelectorAll('.desk .row button')].filter(b => b.checkVisibility({ opacityProperty: true })).map(b => b.textContent); return seen.join(); })()"
    $rest = Get-FromPage $all; Check 'Start is on every row, and at rest nothing else is but the daily tick of the long game' ($rest -eq 'Start,Start,Start,Start,Start,Did it') $rest
    $lefts = Get-FromPage "[...new Set([...document.querySelectorAll('.today [data-key`$=`":start`"]')].map(b => Math.round(b.getBoundingClientRect().right)))].length"; Check 'all of them stand in one line below each other' ($lefts -eq 1) $lefts
    foreach ($id in 'w1:done', 'l1:remove') { $row = $id.Split(':')[0]; Send-Pointer "[data-key=`"${row}:start`"]"; $spot = Get-FromPage "(() => { const s = document.querySelector('[data-key=`"${row}:start`"]'), r = s.getBoundingClientRect(), e = document.querySelector('[data-key=`"$id`"]'), q = e.getBoundingClientRect(); return s.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) && e.contains(document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2)) && q.right <= r.left; })()"; Check "$id appears beside Start, not on it" $spot }
    Send-Pointer '.today .row:nth-child(2) p'; Send-Click "[data-key=`"two:more`"]" 2
    Check 'two quick clicks on +30 min are an hour, for the same task' (Get-FromPage "JSON.stringify(state.private.tasks.map(t => sumOf(t.log))) === '[0,60,0]'") (Get-FromPage "JSON.stringify(state.private.tasks.map(t => t.log))")
    Send-Click "[data-key=`"one:start`"]"; $on = Get-FromPage "focusing()"
    # Counted from the panel, because a scroll bar that comes or goes moves the whole page sideways.
    $done = "(() => { const b = document.querySelector('.running [data-key=done]').getBoundingClientRect(), p = document.querySelector('.running').getBoundingClientRect(); return [b.left - p.left, b.top, b.height].map(Math.round).join(); })()"; $rest = "Math.round(document.querySelector('.today').getBoundingClientRect().top)"
    $was = Get-FromPage $done; $below = Get-FromPage $rest; Send-Click '.running [data-key=stop]' 2
    Check 'a double click on Stop only stops' ($on -and (Get-FromPage "!focusing() && state.private.running?.id === 'one' && !state.private.tasks[0].done && !document.querySelector('.taskform')"))
    Check 'Completed is at the same place before and after, and so is the list' ($was -eq (Get-FromPage $done) -and $below -eq (Get-FromPage $rest)) "$was, $(Get-FromPage $done), $below, $(Get-FromPage $rest)"
    Send-Click '.running [data-key=goon]' 2
    Check 'the others keep their Start while one is running' ((Get-FromPage $all) -like 'Start,Start*') (Get-FromPage $all)
    Check 'a double click on Go on only goes on' (Get-FromPage "focusing() && !state.private.tasks[0].done") (Get-FromPage "JSON.stringify(state.private.running)")
    Send-Click '.running [data-key=stop]'; Send-Click '.running [data-key=more]' 2
    Check 'a double click on More work needed touches no other task' (Get-FromPage "!state.private.running && !document.querySelector('.taskform') && state.private.tasks.every(t => !t.done)")
    Send-Pointer '.today .row:nth-child(1) p'; Send-Click '.today .row:nth-child(1) p' 2
    Check 'a double click on a task still opens its form' (Get-FromPage "!!document.querySelector('.taskform')")
    # The form while the page goes on: every redraw used to empty a date typed by half.
    # Month and day are the same number here, so the order in which this computer writes them does not matter.
    [void](Get-FromPage "stopRename(false); changeTask('one', { deadline: '' }).then(() => { rename('one'); return settled(300); })")
    $digits = { param($Text) foreach ($c in $Text.ToCharArray()) { Send-Key "$c" "Digit$c" ([int]$c) "$c" } }
    Send-Click ".taskform [data-key=`"one:text`"]"; Send-Tab; Send-Tab; & $digits '0202'
    [void](Get-FromPage "state.private.tasks[1].text = 'changed elsewhere'; render(); settled(200)"); & $digits '2027'
    Check 'a half-typed deadline survives what the page does meanwhile' (Get-FromPage "document.activeElement.type === 'date' && document.activeElement.value === '2027-02-02'") (Get-FromPage "document.activeElement.dataset.key + ' ' + document.activeElement.value")
    [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 375; height = 800; deviceScaleFactor = 1; mobile = $false }); Get-FromPage 'settled(200)'
    Check 'on a phone the whole deadline can be read' (Get-FromPage "document.querySelector('.taskform [type=date]').clientWidth > 220") (Get-FromPage "document.querySelector('.taskform [type=date]').clientWidth")
    [void](Get-FromPage "stopRename(false); start(taskItem(state.private.tasks[0]), 50); settled(400)"); Send-Click '.running [data-key=stop]'
    Check 'and the question fits, with its field' (Get-FromPage "document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.verdict > *')].every(n => { const r = n.getBoundingClientRect(); return r.right <= innerWidth && r.height < 60; })") (Get-FromPage "JSON.stringify([...document.querySelectorAll('.verdict > *')].map(n => { const r = n.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.height)]; }))")
    'end'
}
function Test-Forms {
    Send-Click '[data-key=plan]' 2
    Check 'a double click on Plan opens the form and leaves it open' (Get-FromPage "!!document.querySelector('.commit') && desk.editing === 'days'")
    [void](Get-FromPage "scrollTo(0, document.querySelector('.editor').getBoundingClientRect().bottom + scrollY - 400); settled(300)")
    $low = Get-FromPage "scrollY"; $spot = Get-FromPage "(() => { const r = document.querySelector('.commit [data-key=cancel]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
    foreach ($n in 1..2) { foreach ($type in 'mousePressed', 'mouseReleased') { [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = $type; x = $spot.x; y = $spot.y; button = 'left'; clickCount = $n }) } }
    Get-FromPage 'settled(500)'
    Check 'Cancel works from the end of the form, and a double click does not open it again' ($low -gt 40 -and (Get-FromPage "!document.querySelector('.commit') && desk.editing === ''")) "scrolled $low"
    Send-Click '[data-key=plan]'; [void](Get-FromPage "(() => { const all = [...document.querySelectorAll('.editor input, .editor select, .editor button, .editor summary')].filter(n => !n.closest('.commit') && !n.disabled && n.checkVisibility()); all.at(-1).focus(); return 1; })()"); Send-Tab
    [void](Get-FromPage "document.querySelector('.commit [data-key=cancel]').click(); document.activeElement.blur(); settled(300)")
    Send-Key 'd' 'KeyD' 68 'd'; Get-FromPage 'settled(300)'; $there = Get-FromPage 'face'; [void](Get-FromPage 'document.activeElement.blur(); 1'); Send-Key 'd' 'KeyD' 68 'd'; Get-FromPage 'settled(300)'
    Check 'the key D goes to Plan and back' ($there -eq 'plan' -and (Get-FromPage "face === 'desk'")) $there
    Send-Click '[data-key=plan]'; [void](Get-FromPage "document.querySelector('[data-key=viewdays]').focus(); 1"); Send-Tab; Send-Key ' ' 'Space' 32 ' '; Get-FromPage 'settled(300)'
    Check 'the switch works with Tab and Space, and the cursor stays on it' (Get-FromPage "!!document.querySelector('[name=long1]') && document.activeElement.dataset.key === 'viewhours'") (Get-FromPage 'document.activeElement.outerHTML.slice(0, 90)')
    [void](Get-FromPage "document.querySelector('.commit [data-key=cancel]').click(); document.querySelector('.commit [data-key=cancel]').click(); settled(300)")
    # --- after Cancel the cursor is where the form was opened
    [void](Get-FromPage "location.hash = '#page'; edit({ profile: d => { d.work = [{ id: 'w9', title: 'Blocked thing', detail: '', column: 'blocked', updated: '2026-12-28' }]; } }).then(() => settled(500))"); Send-Click '[data-key=editwork]'
    [void](Get-FromPage "document.querySelector('.commit [data-key=cancel]').focus(); 1"); Send-Key 'Enter' 'Enter' 13 "`r"; Get-FromPage 'settled(300)'
    Check 'after Cancel by key the cursor is on the button that opened the form' (Get-FromPage "!document.querySelector('.editor') && document.activeElement.dataset.key === 'editwork'") (Get-FromPage 'document.activeElement.outerHTML.slice(0, 90)')
    # --- an overdue task: Escape in its date field
    [void](Get-FromPage "location.hash = '#'; edit({ private: d => { d.running = null; d.tasks = [{ id: 'o1', text: 'Overdue', due: '2026-12-21', deadline: '2026-12-21', done: '' }]; } }).then(() => { rename('o1'); document.querySelector('[data-key=`"o1:deadline`"]').focus(); return settled(300); })"); Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(200)'
    Check 'Escape closes an unchanged form also from the date of an overdue task' (Get-FromPage "!document.querySelector('.taskform')")
    # --- a date typed by half must never be dropped, and what is folded stays folded
    $digits = { param($Text) foreach ($c in $Text.ToCharArray()) { Send-Key "$c" "Digit$c" ([int]$c) "$c" } }
    # The hours of a week, typed one after another. Each Enter saves a field while the next one gets the cursor.
    [void](Get-FromPage "location.hash = '#'; warpTo('2027-01-18T08:00:00Z'); edit({ profile: d => { d.week = [1, 2, 3, 4, 5].map(x => ({ day: String(x), from: '09:00', to: '17:00', kind: 'free', label: '' })); d.daysOff = []; }, private: d => { d.running = null; d.tasks = []; d.elsewhere = {}; d.assignments = ['one', 'two', 'three'].map(id => ({ id: 'as' + id, cat: id, note: '', hours: { '2027-01': 3000 }, log: {} })); d.cats = Object.fromEntries(['one', 'two', 'three'].map((k, i) => [k, { name: k, hue: i }])); } }).then(() => { openWeeks('2027-01'); return settled(500); })")
    Send-Click '[data-key="asone:w2"]'; & $digits '12'; Send-Key 'Enter' 'Enter' 13 "`r"; & $digits '7'; Send-Key 'Enter' 'Enter' 13 "`r"; & $digits '9'; Send-Enter
    Check 'hours typed for a week, with Enter from one to the next, are all kept' (Get-FromPage "['asone', 'astwo', 'asthree'].map(id => monthPlan('2027-01').rows.find(r => r.id === id).by[2] / 60).join() === '12,7,9'") (Get-FromPage "JSON.stringify(state.private.assignments.map(a => a.log))")
    Check 'and the cursor goes on below, to everything else' (Get-FromPage "document.activeElement.dataset.key === 'rest:w2'") (Get-FromPage "document.activeElement.dataset.key")
    Send-Click '[data-key="asone:w1"]'; & $digits '3'; Send-Tab; Get-FromPage 'settled(500)'; Check 'the Tab key saves as well and goes on to the next week' (Get-FromPage "document.activeElement.dataset.key === 'asone:w2' && monthPlan('2027-01').rows[0].by[1] === 180") (Get-FromPage "document.activeElement.dataset.key")
    Send-Click '[data-key="astwo:w2"]'; & $digits '5'; [void](Get-FromPage "render(); 1"); & $digits '5'; Send-Enter
    Check 'the page goes on while someone types there' (Get-FromPage "monthPlan('2027-01').rows[1].by[2] === 3300") (Get-FromPage "monthPlan('2027-01').rows[1].by[2]")
    # The cursor stays where it was put when a minute passes and the page is drawn anew.
    Send-Click '[data-key="astwo:w1"]'; & $digits '3'; Send-Enter; Send-Click '[data-key="astwo:w1"]'; Send-Key 'End' 'End' 35; [void](Get-FromPage "edit({ private: d => { d.elsewhere['2027-01-11'] = 30; } }).then(() => settled(300))"); & $digits '4'; Send-Enter
    Check 'a redraw does not mark the figure again' (Get-FromPage "monthPlan('2027-01').rows[1].by[1] === 34 * 60") (Get-FromPage "monthPlan('2027-01').rows[1].by[1]")
    # One click is enough, also right after typing: it ends the typing and does what it is for.
    foreach ($next in 'monthon', 'tabtasks', 'tabnames', 'viewhours') {
        [void](Get-FromPage "openWeeks('2027-01'); settled(200)"); $n = 4 + @('monthon', 'tabtasks', 'tabnames', 'viewhours').IndexOf($next); Send-Click '[data-key="asthree:w1"]'; & $digits "$n"; Send-Click "[data-key=`"$next`"]"
        $did = Get-FromPage "({ monthon: () => document.querySelector('.month').textContent === 'February', tabtasks: () => !!document.querySelector('.broken'), tabnames: () => !!document.querySelector('.assignform'), viewhours: () => !!document.querySelector('.hoursform') })['$next']()"
        Check "typing and one click on ${next}: both count" ($did -and (Get-FromPage "monthPlan('2027-01').rows[2].by[1] === $n * 60")) "$did, $(Get-FromPage "monthPlan('2027-01').rows[2].by[1]")"
        [void](Get-FromPage "document.querySelector('.assignform [data-key=cancel]')?.click(); settled(300)")
    }
    # The field with the cursor is never behind the message that each figure brings.
    [void](Get-FromPage "warpTo('2027-01-29T08:00:00Z'); edit({ private: d => { for (const id of ['four', 'five', 'six']) { d.assignments.push({ id: 'as' + id, cat: id, note: '', hours: { '2027-01': 3000 }, log: {} }); d.cats[id] = { name: id, hue: 1 }; } } }).then(() => settled(300))")
    $turn = 0   # other figures each time, or nothing would be saved and no message would come
    foreach ($size in @(1440, 900, 'soft'), @(1440, 780, 'soft'), @(1536, 730, 'soft'), @(1280, 720, 'soft'), @(1024, 700, 'soft'), @(1366, 650, 'soft'), @(1280, 650, 'soft'), @(1536, 730, 'clear'), @(1366, 650, 'clear')) {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $size[0]; height = $size[1]; deviceScaleFactor = 1; mobile = $false }); [void](Get-FromPage "memory.look = '$($size[2])'; paintTheme(); openWeeks('2027-01'); scrollTo(0, 0); settled(200)")
        $turn++; Send-Click '[data-key="asone:w4"]'; $hid = foreach ($n in 1..6) { & $digits "$(($n + $turn) % 9 + 1)"; Send-Enter; Get-FromPage "(() => { const e = document.activeElement; if (!e.matches('.byweek input')) return ''; const r = e.getBoundingClientRect(), n = document.getElementById('notice').getBoundingClientRect(); return document.getElementById('notice').hidden || !n.height ? 'no notice' : r.bottom > n.top && r.top < n.bottom && r.right > n.left && r.left < n.right ? e.dataset.key : ''; })()" }
        Check "$($size[0]) x $($size[1]), $($size[2]): the next field is never behind the message" (-not ($hid -join '')) ($hid -join ' ')
    }
    # Nor is one of the buttons with which the next question is answered or promised.
    foreach ($size in @(1366, 650, 'soft'), @(1280, 650, 'clear'), @(1024, 700, 'soft'), @(390, 700, 'soft')) {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $size[0]; height = $size[1]; deviceScaleFactor = 1; mobile = $false }); [void](Get-FromPage "memory.look = '$($size[2])'; paintTheme(); location.hash = '#'; settled(300)")
        foreach ($way in '.question [data-key="plantomorrow"]', '.question [data-key="delete"]') {
            Send-Click $way; $lies = Get-FromPage "settled(500).then(() => { const n = document.getElementById('notice').getBoundingClientRect(), b = [...document.querySelectorAll('.question > .plan button, .question form button')]; return !n.height ? 'no notice' : b.length < 5 ? 'no question' : b.filter(x => { const r = x.getBoundingClientRect(); return r.bottom > n.top && r.top < n.bottom && r.right > n.left && r.left < n.right; }).map(x => x.textContent).join(); })"
            Check "$($size[0]) x $($size[1]), $($size[2]): the buttons of the next question are free after $($way -replace '.*=.|.\]')" ($lies -eq '') $lies
            Send-Click '#notice button'; [void](Get-FromPage 'settled(500)')
        }
    }
    [void](Get-FromPage "memory.look = 'soft'; paintTheme(); openWeeks('2027-01'); settled(200)"); Send-Click '[data-key="assix:w4"]'; & $digits '6'; Send-Enter
    [void](Send-Edge 'Emulation.clearDeviceMetricsOverride')
    # A notice goes away with its cross, and nothing is undone.
    Send-Click '#notice .shut'; Check 'the cross closes the notice and undoes nothing' (Get-FromPage "document.getElementById('notice').hidden && monthPlan('2027-01').rows[5].by[4] === 360") (Get-FromPage "monthPlan('2027-01').rows[5].by[4]"); [void](Get-FromPage "warpTo('2027-01-18T08:00:00Z'); edit({ private: d => { d.assignments = d.assignments.slice(0, 3); } }).then(() => settled(200))")
    [void](Get-FromPage "location.hash = '#'; settled(300)"); Send-Click '[data-key="sumassign"]'; $shut = Get-FromPage "!document.querySelector('.assign > details').open && /January/.test(document.querySelector('.assign h2').textContent)"; Send-Click '[data-key="sumassign"]'; Check 'Assignments folds and opens with one click each' ($shut -and (Get-FromPage "document.querySelector('.assign > details').open"))
    [void](Get-FromPage "document.querySelector('[data-key=sumassign]').focus(); 1"); Send-Enter; Check 'folded with the keyboard it says at once what will lapse' (Get-FromPage "/will lapse|not assigned/.test(document.querySelector('.assign h2').textContent)") (Get-FromPage "document.querySelector('.assign h2').textContent"); Send-Enter
    foreach ($id in 'asone', 'astwo', 'asthree') {
        [void](Get-FromPage "edit({ profile: d => { d.override = null; }, private: d => { d.running = null; } }).then(() => { scrollTo(0, 0); return settled(300); })"); Send-Click "[data-key=`"${id}:start`"]" 2
        Check "a double click on Start of $id only starts it" (Get-FromPage "state.private.running?.id === '$id' && focusing() && face === 'desk' && document.querySelector('.assign > details').open") (Get-FromPage "JSON.stringify([state.private.running, face, memory.shut])")
    }
    # Breaking an assignment down: one task after another, by keys alone.
    [void](Get-FromPage "edit({ profile: d => { d.override = null; }, private: d => { d.running = null; d.tasks = []; } }).then(() => { memory.open = []; openWeeks('2027-01'); return settled(300); })")
    Send-Click '[data-key="tabtasks"]'; Check 'the tab Tasks opens with one click and keeps the cursor' (Get-FromPage "!!document.querySelector('.broken') && document.activeElement.dataset.key === 'tabtasks'") (Get-FromPage "document.activeElement.outerHTML.slice(0, 80)")
    [void](Get-FromPage "document.querySelector('[data-key=\`"sumtasks:asone\`"]').focus(); 1"); Send-Enter; Check 'an assignment opens with Enter' (Get-FromPage "document.querySelector('[data-key=\`"sumtasks:asone\`"]').parentNode.open"); Send-Tab
    foreach ($text in 'First ~2h by 20 jan', 'Second ~3h', 'Third') { Send-Text $text; Send-Enter }
    Check 'three tasks in a row, each with Enter, and the cursor stays' (Get-FromPage "state.private.tasks.map(t => t.text + (t.effort || 0) + t.cat).join() === 'First120one,Second180one,Third0one' && document.activeElement.dataset.key === 'addasone' && document.activeElement.value === ''") (Get-FromPage "JSON.stringify([state.private.tasks, document.activeElement.dataset.key])")
    Check 'and the line can still be seen' (Get-FromPage "(() => { const e = document.activeElement, r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()")
    Send-Text 'half typed'; Send-Click '.broken [data-key$=":tick"]'; Check 'ticking a task beside it loses nothing that is typed' (Get-FromPage "document.querySelector('[data-key=addasone]').value === 'half typed' && state.private.tasks.filter(t => t.done).length === 1") (Get-FromPage "JSON.stringify([document.querySelector('[data-key=addasone]').value, state.private.tasks.map(t => t.done)])")
    # Ticking by keys goes on to the next open task, and a date typed by half outlives a line that is added.
    [void](Get-FromPage "delete adding.asone; edit({ private: d => { d.tasks = ['One', 'Two', 'Three'].map((text, i) => ({ id: 'k' + i, text, cat: 'one', due: '', done: '' })); } }).then(() => { render('today'); document.querySelector('[data-key=\`"k0:tick\`"]').focus(); return settled(200); })")
    foreach ($n in 1..2) { Send-Key ' ' 'Space' 32 ' '; Get-FromPage 'settled(500)' }; Check 'Space twice finishes two tasks' (Get-FromPage "state.private.tasks.filter(t => t.done).length === 2 && document.activeElement.dataset.key === 'k2:tick'") (Get-FromPage "JSON.stringify([state.private.tasks.map(t => t.done), document.activeElement.dataset.key])")
    [void](Get-FromPage "rename('k2'); document.querySelector('[data-key=\`"k2:deadline\`"]').focus(); 1"); & $digits '0202'; $half = Get-FromPage "document.querySelector('[data-key=\`"k2:deadline\`"]').validity.badInput"
    Send-Click '[data-key="addasone"]'; Send-Text 'One more ~1h'; Send-Enter; Check 'a date typed by half outlives a new line, and the line is added' ($half -and (Get-FromPage "document.querySelector('[data-key=\`"k2:deadline\`"]').validity.badInput && state.private.tasks.some(t => t.text === 'One more') && [...document.querySelectorAll('.broken .row')].some(r => /One more/.test(r.textContent))")) (Get-FromPage "JSON.stringify([document.querySelector('[data-key=\`"k2:deadline\`"]').validity.badInput, state.private.tasks.map(t => t.text)])")
    # With that half date, everything else on the page still does what it says.
    Send-Click '[data-key="monthon"]'; Check 'the month can be turned meanwhile' (Get-FromPage "document.querySelector('.month').textContent === 'February' && document.querySelectorAll('.monthline').length === 1"); Send-Click '[data-key="monthback"]'
    # One click into a part of a date, right after typing in the line, and the digits go where the click was.
    [void](Get-FromPage "stopRename(false); edit({ private: d => { d.tasks = [{ id: 'k3', text: 'Dated', cat: 'one', due: '', deadline: '2027-01-31', done: '' }, { id: 'k4', text: 'Other', cat: 'one', due: '', done: '' }]; } }).then(() => { rename('k3'); return settled(300); })")
    Send-Click '[data-key="addasone"]'; Send-Text 'write the test plan ~4h'
    # On the day, which Edge writes first or second, as Windows does.
    $far = if ((Get-Culture).DateTimeFormat.ShortDatePattern -cmatch '^[^dMy]*d') { 18 } else { 44 }
    $spot = Get-FromPage "(() => { const r = document.querySelector('[data-key=\`"k3:deadline\`"]').getBoundingClientRect(); return { x: r.x + $far, y: r.y + r.height / 2 }; })()"
    foreach ($type in 'mousePressed', 'mouseReleased') { [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = $type; x = $spot.x; y = $spot.y; button = 'left'; clickCount = 1 }) }; Get-FromPage 'settled(400)'
    & $digits '28'; Get-FromPage 'settled(200)'; Check 'a click into a date after typing a line puts the digits where it was' (Get-FromPage "document.querySelector('[data-key=\`"k3:deadline\`"]').value === '2027-01-28'") (Get-FromPage "document.querySelector('[data-key=\`"k3:deadline\`"]').value")
    # A date is emptied part by part: the browser tells only about the first part.
    [void](Get-FromPage "stopRename(false); rename('k3'); document.querySelector('[data-key=\`"k3:deadline\`"]').focus(); 1"); foreach ($n in 1..3) { Send-Key 'Delete' 'Delete' 46; Send-Key 'ArrowRight' 'ArrowRight' 39 }
    Send-Click '.taskform button.solid'; Check 'a deadline can be removed by keys' (Get-FromPage "state.private.tasks[0].deadline === '' && !document.querySelector('.taskform')") (Get-FromPage "JSON.stringify([state.private.tasks[0], document.querySelector('.taskform')?.textContent])")
    [void](Get-FromPage "changeTask('k3', { deadline: '2027-01-31' }, '').then(() => { rename('k3'); document.querySelector('[data-key=\`"k3:deadline\`"]').focus(); return settled(200); })"); foreach ($n in 1..3) { Send-Key 'Delete' 'Delete' 46; Send-Key 'ArrowRight' 'ArrowRight' 39 }
    [void](Get-FromPage "document.querySelector('[data-key=\`"k4:edit\`"]').click(); settled(400)"); Check 'also when another form is opened instead of Save' (Get-FromPage "state.private.tasks[0].deadline === '' && !!document.querySelector('[data-key=\`"k4:text\`"]')") (Get-FromPage "JSON.stringify(state.private.tasks[0])")
    [void](Get-FromPage "stopRename(false); changeTask('k3', { deadline: '2027-01-31' }, '').then(() => { rename('k3'); document.querySelector('[data-key=\`"k3:deadline\`"]').focus(); return settled(200); })"); foreach ($n in 1..3) { Send-Key 'Delete' 'Delete' 46; Send-Key 'ArrowRight' 'ArrowRight' 39 }
    Send-Click '.strip a[href="#schedule"]'; [void](Get-FromPage "location.hash = '#plan'; settled(300).then(() => { document.querySelector('[data-key=tabtasks]').click(); return settled(300); })"); Check 'and it stays empty in the form after a look at another page' (Get-FromPage "document.querySelector('[data-key=\`"k3:deadline\`"]')?.value === '' && renaming.deadline === '' && state.private.tasks[0].deadline === '2027-01-31'") (Get-FromPage "JSON.stringify([renaming, state.private.tasks[0]])")
    # Another form is asked for while a date is typed by half: the first one stays and says why.
    [void](Get-FromPage "stopRename(false); rename('k3'); document.querySelector('[data-key=\`"k3:deadline\`"]').focus(); 1"); Send-Key 'Delete' 'Delete' 46; [void](Get-FromPage "document.querySelector('[data-key=\`"k4:edit\`"]').click(); settled(400)")
    Check 'a date typed by half does not empty the deadline when another form is asked for' (Get-FromPage "state.private.tasks[0].deadline === '2027-01-31' && !!document.querySelector('[data-key=\`"k3:text\`"]') && /typed by half/.test(document.querySelector('.taskform').textContent) && document.activeElement.dataset.key === 'k3:deadline'") (Get-FromPage "JSON.stringify([state.private.tasks[0], document.querySelector('.taskform')?.textContent, document.activeElement.dataset.key])")
    [void](Get-FromPage "stopRename(false); delete adding.asone; edit({ private: d => { d.tasks = [{ id: 'k9', text: 'Start me', cat: 'one', due: '', done: '' }]; } }).then(() => { render('today'); return settled(300); })")
    Send-Click '.broken .row:not(.done) [data-key$=":start"]' 2; Check 'a double click on Start of a task only starts it' (Get-FromPage "focusing() && state.private.running.kind === 'task' && face === 'plan' && !document.querySelector('.taskform') && !!document.querySelector('.broken')") (Get-FromPage "JSON.stringify([state.private.running, face])")
    [void](Get-FromPage "memory.open = []; delete adding.asone; edit({ profile: d => { d.override = null; }, private: d => { d.running = null; d.tasks = []; } }).then(() => { openWeeks('2027-01'); openMonth('2027-01', 'names'); return settled(300); })"); Send-Click '.assignform .edit:nth-child(2) button' 2
    Check 'a double click on Remove takes off one line' (Get-FromPage "document.querySelectorAll('.assignform .edit').length === 2") (Get-FromPage "document.querySelectorAll('.assignform .edit').length"); Send-Click '.assignform [data-key="cancel"]'
    [void](Get-FromPage "location.hash = '#'; warpTo('2026-12-28T08:12:00Z'); edit({ profile: d => { d.override = null; }, private: d => { d.running = null; d.assignments = []; d.elsewhere = {}; d.cats = {}; } }).then(() => settled(400))")
    [void](Get-FromPage "location.hash = '#'; edit({ private: d => { d.running = null; d.tasks = [{ id: 'd1', text: 'One', cat: 'aa', due: '2026-12-28', deadline: '2027-01-15', done: '' }, { id: 'd2', text: 'Two', cat: 'bb', due: '2026-12-28', done: '' }]; d.cats = { aa: { name: 'Aa', hue: 0 }, bb: { name: 'Bb', hue: 1 } }; } }).then(() => { rename('d1'); return settled(400); })")
    foreach ($way in 'Tab and Save', 'Enter') {
        [void](Get-FromPage "(() => { const f = document.querySelector('[data-key=`"d1:deadline`"]'); f.focus(); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); f.blur(); document.querySelector('[data-key=`"d1:begin`"]').focus(); return settled(200); })()"); foreach ($n in 1..3) { Send-Tab }
        [void](Get-FromPage "document.querySelector('[data-key=`"d1:deadline`"]').focus(); 1"); & $digits '0202'
        if ($way -eq 'Enter') { Send-Enter } else { foreach ($n in 1..3) { Send-Tab }; Send-Click '.taskform button.solid' }
        Check "a deadline without its year is not saved as none ($way)" (Get-FromPage "!!document.querySelector('.taskform') && document.querySelector('[data-key=`"d1:deadline`"]').validity.badInput && state.private.tasks[0].deadline === '2027-01-15'") (Get-FromPage "JSON.stringify([!!document.querySelector('.taskform'), state.private.tasks[0].deadline])")
    }
    [void](Get-FromPage "stopRename(false); location.hash = '#plan'; settled(500)"); Send-Click '.daysoff > div > button'
    [void](Get-FromPage "(() => { const r = [...document.querySelectorAll('.daysoff .edit')].at(-1); r.querySelector('[name=from]').value = '2027-01-04'; r.querySelector('[name=to]').focus(); return 1; })()"); & $digits '0808'; Send-Click '.commit [data-key=save]'
    Check 'nor is the last day of leave' (Get-FromPage "face === 'plan' && !state.profile.daysOff.some(d => d.from === '2027-01-04')") (Get-FromPage 'JSON.stringify(state.profile.daysOff)')
    [void](Get-FromPage "(() => { [...document.querySelectorAll('.daysoff .edit')].at(-1).querySelector('button').click(); document.querySelector('.commit [data-key=cancel]').click(); memory.group = 'cat'; memory.shut = []; render('today'); return settled(400); })()")
    Send-Click '.group summary'; $shut = Get-FromPage "!document.querySelector('.group').open && memory.shut.length === 1"; [void](Get-FromPage "warpTo('2026-12-28T09:31:00Z'); settled(300)")
    Check 'a group folded with the mouse stays folded when the page is drawn again' ($shut -and (Get-FromPage "!document.querySelector('.group').open && JSON.parse(localStorage.getItem('status-site')).shut.length === 1")) "$shut"
    Send-Click '.group summary'; Check 'and opens with one click' (Get-FromPage "document.querySelector('.group').open && memory.shut.length === 0")
    [void](Get-FromPage "memory.group = ''; render('today'); importFiles([new File([['BEGIN:VCALENDAR','X-WR-CALNAME:Hol','BEGIN:VEVENT','UID:h','SUMMARY:Holiday','DTSTART;VALUE=DATE:20270315','END:VEVENT','END:VCALENDAR'].join('\n')], 'h.ics')]).then(() => settled(500)).then(() => edit({ private: d => { d.calendars.at(-1).use = 'off'; } })).then(() => { location.hash = '#plan'; return settled(500); })")
    Send-Click '.feed summary'; $opened = Get-FromPage "document.querySelector('.feed details').open && memory.open.length === 1"; Send-Click '.feed summary'
    # the page is closed and opened again, as on the next day
    foreach ($way in 'open', 'folded') {
        if ($way -eq 'open') { Send-Click '.feed summary' }
        [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/?again=$way" }); Wait-Page; [void](Get-FromPage "location.hash = '#plan'; settled(500)")
        Check "a list left $way is $way when the page is opened again" (Get-FromPage "document.querySelector('.feed details').open === $(if ($way -eq 'open') { 'true' } else { 'false' })") (Get-FromPage "localStorage.getItem('status-site')")
        if ($way -eq 'open') { Send-Click '.feed summary' }
    }
    [void](Get-FromPage "memory.open = []; 1")
    Check 'a list of holidays opens and closes with one click each, and that is remembered' ($opened -and (Get-FromPage "!document.querySelector('.feed details').open && memory.open.length === 0")) "$opened $(Get-FromPage 'JSON.stringify(memory.open)')"
    [void](Get-FromPage "document.querySelector('.commit [data-key=cancel]').click(); warpTo('2026-12-28T08:12:00Z'); settled(300)")
    # --- the box in the header, with a real mouse and real keys
    $open = "document.querySelector('.command .preview').checkVisibility()"
    [void](Get-FromPage "location.hash = '#schedule'; document.activeElement.blur(); settled(400)"); Send-Key '/' 'Slash' 191 '/'; Send-Typed 'read the ADR ~1h'
    Check 'the key / opens the box in the schedule, without leaving it' (Get-FromPage "face === 'schedule' && $open && document.activeElement.value === 'read the ADR ~1h' && /planned effort 1 h/.test(document.querySelector('.command').textContent)") (Get-FromPage "document.querySelector('.command').textContent")
    Send-Click '.command .preview'; Check 'a click on the line below it does not close it' (Get-FromPage "$open && document.activeElement.id === 'command'")
    Send-Enter; Check 'Enter adds the task and folds it, with the cursor still in it' (Get-FromPage "!$open && document.activeElement.id === 'command' && state.private.tasks.some(t => t.text === 'read the ADR' && t.effort === 60)")
    Send-Click '#command'; Send-Text 'half a line'; $spot = Get-FromPage "(() => { const r = document.querySelector('[data-key=later]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"; $week = Get-FromPage 'weekAhead'
    foreach ($type in 'mousePressed', 'mouseReleased') { [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = $type; x = $spot.x; y = $spot.y; button = 'left'; clickCount = 1 }); Start-Sleep -Milliseconds 60 }; Get-FromPage 'settled(300)'
    Check 'a click beside it folds it, keeps the text and does what it is for' (Get-FromPage "!$open && document.querySelector('#command').value === 'half a line' && weekAhead === $week + 1") (Get-FromPage "document.querySelector('#command').value + ' ' + weekAhead")
    [void](Get-FromPage "document.querySelector('#command').value = ''; command.update(); location.hash = '#schedule'; settled(200)")
    [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1000; height = 480; deviceScaleFactor = 1; mobile = $false }); [void](Get-FromPage "scrollTo(0, 400); settled(300)")
    Check 'in a low window the header scrolls away' (Get-FromPage "document.querySelector('.strip').getBoundingClientRect().bottom < 0") (Get-FromPage "document.querySelector('.strip').getBoundingClientRect().bottom")
    Check 'and the foot stays, also in a window that is zoomed in' (Get-FromPage "Math.round(document.querySelector('.foot').getBoundingClientRect().bottom) === innerHeight") (Get-FromPage "document.querySelector('.foot').getBoundingClientRect().bottom"); [void](Send-Edge 'Emulation.clearDeviceMetricsOverride')
    [void](Get-FromPage "location.hash = '#schedule'; settled(400)"); Send-Click '[data-key=plan]'; Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(300)'
    Check 'Escape in a form without changes leads back as well' (Get-FromPage "face === 'schedule'") (Get-FromPage 'face')
    Send-Click '[data-key=plan]'; [void](Get-FromPage "(() => { const all = [...document.querySelectorAll('.editor input, .editor select, .editor button, .editor summary')].filter(n => !n.closest('.commit') && !n.disabled && n.checkVisibility()); all.at(-1).focus(); return 1; })()"); Send-Tab
    Check 'the Tab key goes from the last field to Save' (Get-FromPage "document.activeElement.dataset.key === 'save'") (Get-FromPage "document.activeElement.outerHTML.slice(0, 120)")
    'end'
}
# One key after the other, because a field can hold something else for a moment.
function Send-Typed([string]$Text) { foreach ($c in $Text.ToCharArray()) { Send-Text "$c" } }
function Send-Tab { Send-Key 'Tab' 'Tab' 9; Get-FromPage 'settled(200)' }
function Test-Hands {
    Check 'the desk opens with the cursor in the box' (Get-FromPage "document.activeElement.id === 'command'")
    $edges = "(() => { const b = document.querySelector('.today .tools [data-key`$=`":start`"]').getBoundingClientRect(); return [b.left, b.right, b.top].map(Math.round).join(); })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = 5; y = 5 }); Get-FromPage 'settled(200)'; $before = Get-FromPage $edges
    $at = Get-FromPage "(() => { const r = document.querySelector('.today .tools [data-key`$=`":start`"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
    [void](Send-Edge 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $at.x; y = $at.y }); Get-FromPage 'settled(200)'
    $under = Get-FromPage "document.elementFromPoint($([Math]::Round($at.x)), $([Math]::Round($at.y))).textContent"
    Check 'Start stays where it is when the pointer comes' ($before -and $before -eq (Get-FromPage $edges) -and $under -eq 'Start') "$before, $(Get-FromPage $edges), $under"
    Send-Text 'Draft the ADR on event versions'; Send-Enter
    Check 'typing a line and Enter adds a task' (Get-FromPage "state.private.tasks.some(t => t.text === 'Draft the ADR on event versions')")
    Send-Key 'ArrowDown' 'ArrowDown' 40; Send-Key 'ArrowDown' 'ArrowDown' 40
    $row = Get-FromPage "(document.activeElement.dataset.key.match(/^(.+):tick`$/) || [])[1]"
    Check 'Down goes from the box into the list' ($row -and (Get-FromPage "state.private.tasks.some(t => t.id === '$row')")) $row
    Send-Key 'F2' 'F2' 113; Send-Text 'RENAMED by key'; Send-Enter
    Check 'F2 renames the row, and the cursor stays on it' (Get-FromPage "state.private.tasks.find(t => t.id === '$row').text === 'RENAMED by key' && document.activeElement.dataset.key === '${row}:tick'")
    Send-Enter
    Check 'Enter starts it' (Get-FromPage "state.private.running?.text === 'RENAMED by key' && state.profile.override?.kind === 'focus'")
    Send-Key 'z' 'KeyZ' 90 '' 2; Get-FromPage 'settled(500)'
    Check 'Ctrl+Z takes the start back' (Get-FromPage "!state.private.running && !state.profile.override")
    [void](Get-FromPage "document.activeElement.blur(); 1")
    Send-Key 'p' 'KeyP' 80 'p'; $there = Get-FromPage 'face'
    Send-Key 'p' 'KeyP' 80 'p'; Send-Key '/' 'Slash' 191 '/'
    Check 'P goes to the public page and back, and / right after it works' ($there -eq 'public' -and (Get-FromPage "face === 'desk' && document.activeElement.id === 'command' && document.activeElement.value === ''"))

    Send-Text 'focus 50 on slides'; Send-Enter
    Send-Click '.running input'; Send-Text 'half done'; Send-Click '.running [data-key=done]'
    Check 'one click on Done is enough after typing in the line' (Get-FromPage "!state.private.running && state.private.tasks.some(t => t.text === 'Prepare the steering slides' && t.done)")
    Send-Click '#notice button'
    Check 'Undo brings it back, with the line that was just typed' (Get-FromPage "state.private.running?.text === 'Prepare the steering slides' && Object.values(state.private.lines).includes('half done')")
    $before = Get-FromPage "state.private.tasks.filter(t => t.done).length + state.profile.waiting.length * 100"
    $target = Get-FromPage "document.querySelector('.today .row:not(.promise) [data-key`$=`":tick`"]').dataset.key"
    Send-Click "[data-key=`"$target`"]" 2
    $after = Get-FromPage "state.private.tasks.filter(t => t.done).length + state.profile.waiting.length * 100"
    Check 'a double click ticks one row, not the next one as well' ($after -eq $before + 1) "$before, then $after"


    # --- the real start, and the desk number, on top
    Send-Click '.where [data-key=startat]' 3; Send-Text '9:15'; Send-Enter; Get-FromPage 'settled(400)'
    Check 'a start time and Enter is enough' (Get-FromPage "document.querySelector('.where [data-key=startat]').value === '09:15' && /^until \d\d:15$/.test(document.querySelector('.began .meta').textContent) && document.activeElement !== document.querySelector('.where [data-key=startat]')") (Get-FromPage "document.querySelector('.began').textContent")
    Send-Click '.where [data-key=startat]' 3; Send-Text '7'; Send-Key 'Escape' 'Escape' 27; Get-FromPage 'settled(300)'; Check 'Escape leaves it as it was' (Get-FromPage "document.querySelector('.where [data-key=startat]').value === '09:15'")
    Send-Click '.where [data-key=startat]' 3; Send-Key 'Delete' 'Delete' 46; Send-Enter; Get-FromPage 'settled(400)'
    Send-Click '.where [data-key=deskno]'; Send-Text '4.127'; Send-Enter
    Check 'a desk number and Enter is enough' (Get-FromPage "deskOn(ownerNow().date) === '4.127' && document.activeElement !== document.querySelector('.where [data-key=deskno]')")
    Send-Click '.where [data-key=deskno]' 3; Send-Text '4.200'; Send-Click '.where [data-key=home]'
    Check 'one click on Home is enough, right after typing' (Get-FromPage "placeOn(ownerNow().date) === 'home' && !document.querySelector('.where [data-key=deskno]')")
    Send-Click '.where [data-key=office]'
    Send-Click '.where [data-key=deskno]'; Send-Text '4.300'; Send-Key 'Tab' 'Tab' 9; Get-FromPage 'settled(500)'
    Check 'Tab saves it and goes on to the next control' (Get-FromPage "deskOn(ownerNow().date) === '4.300' && !!document.activeElement.closest('main') && !document.activeElement.closest('.where')") (Get-FromPage 'document.activeElement.outerHTML.slice(0, 80)')
    # --- the usual week, inside Plan
    Send-Click '[data-key=plan]'; Send-Click '[data-key=viewhours]'; Send-Click '[name=long1]' 3; Send-Text '6.5'; Send-Enter
    Check 'a duration and Enter saves the usual week, and Plan is back' (Get-FromPage "state.profile.week.some(w => w.day === '1' && w.kind === 'free' && w.to === '15:30') && !!document.querySelector('.planform') && document.activeElement.dataset.key === 'viewdays'") (Get-FromPage 'document.activeElement.outerHTML.slice(0, 80)')
    Send-Click '[data-key=viewhours]'; Send-Click '[name=free1]'; Send-Key 'End' 'End' 35
    foreach ($n in 1..11) { Send-Key 'Backspace' 'Backspace' 8 }; Send-Typed '9:15'; Send-Tab
    Check 'hours erased key by key and a new start keep the duration' ((Get-FromPage "document.querySelector('[name=free1]').value") -eq '09:15-15:45') (Get-FromPage "document.querySelector('[name=free1]').value")
    Send-Click '[name=free3]' 3; Send-Typed '9-13, 13:30-17'; Send-Tab; $first = Get-FromPage 'document.activeElement.name'; Send-Tab; $first += ", $(Get-FromPage 'document.activeElement.name')"; Send-Click '[name=long3]' 3; Send-Typed '10'; Send-Tab; Check 'the Tab key goes from the duration to the hours, the place and the commute' ("$(Get-FromPage 'document.activeElement.name'), $first" -eq 'free3, where3, ways3') "$(Get-FromPage 'document.activeElement.name'), $first"
    Check 'a duration typed digit by digit leaves the break alone' ((Get-FromPage "document.querySelector('[name=free3]').value") -eq '09:00-13:00, 13:30-19:30') (Get-FromPage "document.querySelector('[name=free3]').value")
    Send-Click '[name=long3]'; Send-Key 'End' 'End' 35; foreach ($n in 1..4) { Send-Key 'Backspace' 'Backspace' 8 }; Send-Tab
    Check 'and one that is erased comes back' ((Get-FromPage "document.querySelector('[name=free3]').value + ' ' + document.querySelector('[name=long3]').value") -eq '09:00-13:00, 13:30-19:30 10 h')
    [void](Get-FromPage "document.querySelector('[name=where6]').focus(); 1"); Send-Key 'ArrowDown' 'ArrowDown' 40; Check 'an arrow key opens the choice and picks nothing' (Get-FromPage "document.querySelector('[name=where6]').value === 'off' && document.activeElement.name === 'where6'") (Get-FromPage "document.querySelector('[name=where6]').value + ' ' + document.activeElement.name"); Send-Key 'Escape' 'Escape' 27
    [void](Get-FromPage "(() => { const w = document.querySelector('[name=where6]'); w.value = 'office'; w.dispatchEvent(new Event('change')); return 1; })()"); Check 'choosing a place on a day off opens it, with the cursor in the hours' (Get-FromPage "document.activeElement.name === 'free6'"); Send-Click '[name=free6]'; Send-Typed '10'; Send-Click '[name=long6]' 3; Send-Typed '4.5'; Send-Tab
    Check 'first the start, then the duration works on an empty day' ((Get-FromPage "document.querySelector('[name=free6]').value") -eq '10:00-14:30') (Get-FromPage "document.querySelector('[name=free6]').value")
    [void](Get-FromPage "[...document.querySelectorAll('.editor button')].find(b => b.textContent === 'Cancel').click(); settled(300)")
    Send-Click '[name="hours2026-12-29"]'; Send-Text '10'; Send-Enter
    Check 'a start and Enter in Plan gives that day its finish' (Get-FromPage "JSON.stringify(state.profile.days['2026-12-29'].hours) === '[{\`"from\`":\`"10:00\`",\`"to\`":\`"18:00\`"}]' && !document.querySelector('.editor')") (Get-FromPage 'JSON.stringify(state.profile.days)')

    # --- what colleagues see of a calendar, with the keys
    [void](Get-FromPage "importFiles([new File([['BEGIN:VCALENDAR','X-WR-CALNAME:Keys','BEGIN:VEVENT','UID:1','SUMMARY:x','DTSTART:20261229T100000','END:VEVENT','END:VCALENDAR'].join('\n')], 'k.ics')]).then(() => settled(300))")
    Send-Key 's' 'KeyS' 83 's'; Get-FromPage "document.querySelector('.crow select').focus()"; $uses = @()
    foreach ($k in @(@('End', 'End', 35, ''), @('PageDown', 'PageDown', 34, ''), @('c', 'KeyC', 67, 'c'))) { Send-Key $k[0] $k[1] $k[2] $k[3]; Get-FromPage 'settled(250)'; $uses += Get-FromPage "state.private.calendars[0].use + document.querySelector('.crow select').value" }
    Check 'End, Page Down or a letter on a closed list makes nothing public' (($uses -join '') -eq '') ($uses -join ', ')
    $stopped = Get-FromPage "(() => { const s = document.querySelector('.crow select'), hit = key => !s.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); return ['F5', 'F12', 'Tab', 'Escape'].filter(hit).join(); })()"
    Check 'F5 and the other function keys still work there' ($stopped -eq '') $stopped
    Get-FromPage "document.querySelector('.crow select').focus()"; Send-Key 'ArrowDown' 'ArrowDown' 40; Get-FromPage 'settled(300)'
    Check 'an arrow key on the way makes nothing public' (Get-FromPage "face === 'schedule' && state.private.calendars[0].use === ''") (Get-FromPage 'JSON.stringify(state.private.calendars)')
    Send-Key 'Escape' 'Escape' 27; Send-Key 'Tab' 'Tab' 9; Send-Key 's' 'KeyS' 83 's'; Get-FromPage 'settled(200)'

    # --- light or dark
    Add-Type -AssemblyName System.Drawing
    Set-Media 'dark'; $dark = Get-Brightness; Set-Media 'light'; $light = Get-Brightness
    Check 'Auto follows the computer, also while the page is open' ($dark -lt 60 -and $light -gt 200) "$dark, $light"
    Send-Click '.foot [value=dark]'; $dark = Get-Brightness
    Check 'one click on Dark is enough' ($dark -lt 60) $dark
    Send-Key 'ArrowLeft' 'ArrowLeft' 37; $light = Get-Brightness; Send-Key 'ArrowRight' 'ArrowRight' 39; $dark = Get-Brightness
    Check 'the arrow keys choose as well' ($dark -lt 60 -and $light -gt 200) "$dark, $light"
    Send-Key 'p' 'KeyP' 80 'p'
    Check 'the public page has the same choice' (Get-FromPage "face === 'public' && document.querySelector('.foot [name=theme]:checked').value === 'dark'")
    Set-Media 'light' 'print'
    Check 'on paper it is light, without the switch' (Get-FromPage "getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)' && !document.querySelector('.foot').checkVisibility()")
    Set-Media 'light'; Send-Key 'p' 'KeyP' 80 'p'
    [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 1600; deviceScaleFactor = 1; mobile = $false })
    $short = Get-FromPage "JSON.stringify([document.documentElement.scrollHeight, Math.round(document.querySelector('.foot').getBoundingClientRect().bottom)])"
    Check 'in a high window the switch stands at the bottom, without a scroll bar' ($short -eq '[1600,1600]') $short
    [void](Send-Edge 'Emulation.clearDeviceMetricsOverride')
    # Over a slow line there is time to see what the window shows before the page is there.
    # Edge takes the picture with the first frame of the new page, not earlier.
    [void](Send-Edge 'Network.enable')
    [void](Send-Edge 'Network.emulateNetworkConditions' @{ offline = $false; latency = 0; downloadThroughput = 80000; uploadThroughput = -1 })
    [void](Get-FromPage 'window.before = true; 1'); [void](Send-Edge 'Page.reload')
    for ($i = 0; $i -lt 50 -and (Get-FromPage 'window.before === true'); $i++) { Start-Sleep -Milliseconds 20 }
    $first = Get-Brightness
    [void](Send-Edge 'Network.emulateNetworkConditions' @{ offline = $false; latency = 0; downloadThroughput = -1; uploadThroughput = -1 })
    Wait-Page
    Check 'a page chosen dark never flashes white while it loads' ($first -lt 60) $first
    Check 'and is dark after loading again' ((Get-Brightness) -lt 60 -and (Get-FromPage "document.querySelector('.foot [name=theme]:checked').value === 'dark'"))
    'end'
}

function Test-Random {
    if (-not $Seed) { $Seed = [int]((Get-Date) - [datetime]'2026-01-01').TotalMinutes }
    "seed  $Seed"
    $clock = [Diagnostics.Stopwatch]::StartNew(); $next = $From; $end = $From + $Weeks; $steps = 0; $r = $null
    # In turns of ten seconds, so that Edge is asked again and again and nothing waits for minutes.
    while ($next -lt $end -and $clock.Elapsed.TotalMinutes -lt $Minutes) {
        $r = Get-FromPage "JSON.stringify(randomWeeks($Seed, $next, $end, 10))" | ConvertFrom-Json; $next = $r.next; $steps += $r.steps
    }
    if (-not $r) { throw 'Not a single week was asked for.' }
    Show-Faults $r
    Check "$($next - $From) random $(if ($Seed % 100 -in 21..23) { 'months' } else { 'weeks' }) with $steps steps: every rule holds" (-not @($r.faults).Count) "seed $Seed"
    if ($next -lt $end) { "FAIL  Only $($next - $From) of $Weeks in $Minutes minutes." }
    'end'
}
# The weeks in which a fault was found once: they are part of the normal checks.
function Test-Known {
    $r = Get-FromPage 'JSON.stringify(knownWeeks())' | ConvertFrom-Json
    Show-Faults $r
    Check "the $($r.weeks) weeks in which a fault was found once: every rule holds" ($r.weeks -gt 0 -and -not @($r.faults).Count)
    'end'
}
function Show-Faults($r) {
    foreach ($f in $r.faults) {
        "FAIL  $($f.rule): $($r.counts.($f.rule)) times. Shortest: week $($f.week) of seed $($f.seed), at $($f.at)"
        "      seen: $($f.seen | ConvertTo-Json -Compress -Depth 9)"; "      entries: $($f.entries -join ' | ')"; $f.trace | ForEach-Object { "      $_" }
    }
}

try {
    $exe = @("${env:ProgramFiles(x86)}", $env:ProgramFiles, $env:LOCALAPPDATA) | ForEach-Object { "$_\Microsoft\Edge\Application\msedge.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $exe) { throw 'Microsoft Edge was not found. Use -NoBrowser to leave these checks out.' }
    Copy-Item -LiteralPath $Sample "$Temp\data" -Recurse
    # Two of the parts that measure widths have the month first, where a date is a little longer.
    if ($Part -in 'dates', 'looks2', 'looks4') { $env:SITE_DATES = 'M/d/yyyy' }
    $site = Start-Site "$Temp\data"
    $edge = Start-Process $exe -PassThru -ArgumentList '--headless=new', '--remote-debugging-port=0', "`"--user-data-dir=$Temp\edge`"", '--no-first-run', '--no-default-browser-check',
        '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--window-size=1440,900', 'about:blank'
    $found = "$Temp\edge\DevToolsActivePort"; $page = $null
    for ($i = 0; $i -lt 150 -and -not $page; $i++) {
        Start-Sleep -Milliseconds 200
        try { $page = @((Invoke-RestMethod "http://127.0.0.1:$([IO.File]::ReadAllLines($found)[0])/json/list") | Where-Object { $_.type -eq 'page' })[0] } catch { }
    }
    if (-not $page) { throw 'Edge did not open. A policy on this computer may forbid it. Use -NoBrowser to leave these checks out.' }
    $socket = New-Object Net.WebSockets.ClientWebSocket
    $socket.ConnectAsync([Uri]$page.webSocketDebuggerUrl, $stop.Token).Wait()

    [void](Send-Edge 'Page.enable')
    [void](Send-Edge 'Emulation.setFocusEmulationEnabled' @{ enabled = $true })
    [void](Send-Edge 'Emulation.setLocaleOverride' @{ locale = 'en-GB' })   # what colleagues see goes by the browser
    [void](Send-Edge 'Page.addScriptToEvaluateOnNewDocument' @{ source = [IO.File]::ReadAllText("$PSScriptRoot\page-checks.js", $Utf8) })
    if ($Part -in 'random', 'known') { [void](Send-Edge 'Page.addScriptToEvaluateOnNewDocument' @{ source = [IO.File]::ReadAllText("$PSScriptRoot\random-checks.js", $Utf8) }) }
    [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/$(if ($Part -eq 'colleague') { '?as=guest' })" })
    Wait-Page
    if ($Part -eq 'cards') {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 900; deviceScaleFactor = 1; mobile = $false })
        Get-FromPage "runChecks('cards')" | Where-Object { $_ -ne 'end' }
        Test-Cards
    }
    elseif ($Part -eq 'moving') {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 900; deviceScaleFactor = 1; mobile = $false })
        Get-FromPage "runChecks('moving')" | Where-Object { $_ -ne 'end' }
        Test-Moving
    }
    elseif ($Part -eq 'planning') {
        [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = 1440; height = 900; deviceScaleFactor = 1; mobile = $false })
        Get-FromPage "runChecks('planning')" | Where-Object { $_ -ne 'end' }
        Test-Planning
    }
    elseif ($Part -eq 'random') { Test-Random }
    elseif ($Part -eq 'known') { Test-Known }
    elseif ($Part -eq 'past') { Test-Past }
    elseif ($Part -eq 'past2') { Test-Past -Wide }
    elseif ($Part -eq 'hands') { Test-Hands }
    elseif ($Part -eq 'dates') {
        Get-FromPage "runChecks('dates')" | Where-Object { $_ -ne 'end' }
        [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/?correct" }); Wait-Page; Get-FromPage "runChecks('dates2')" | Where-Object { $_ -ne 'end' }
        # A colleague: the order of Windows is for the owner alone, and here the browser says it.
        foreach ($locale in @('en-US', 'md'), @('en-GB', 'dm'), @('el-GR', 'dm'), @('ja-JP', 'md'), @('sv-SE', 'dm')) {
            [void](Send-Edge 'Emulation.setLocaleOverride' @{}); [void](Send-Edge 'Emulation.setLocaleOverride' @{ locale = $locale[0] }); [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/?as=guest" }); Wait-Page
            $seen = Get-FromPage "JSON.stringify([browserOrder, showDate('2026-09-23'), state.dateOrder ?? 'none', document.getElementById('days')?.textContent.slice(0, 60)])"
            Check "a colleague sees dates as their browser writes them: $($locale[0])" ($seen -like $(if ($locale[1] -eq 'md') { '`["md","Sep 23","none",*' } else { '`["dm","23 Sept","none",*' })) $seen
        }
        # The short date of Windows goes before the browser, unless it begins with the year.
        [void](Send-Edge 'Emulation.setLocaleOverride' @{}); [void](Send-Edge 'Emulation.setLocaleOverride' @{ locale = 'en-US' }); [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/" }); Wait-Page
        $seen = Get-FromPage "['mdy', 'dmy', 'ymd', ''].map(o => { state.dateOrder = o; return showDate('2026-09-23'); }).join()"
        Check 'Windows goes before the browser, and with the year first the browser counts' ($seen -ceq 'Sep 23,23 Sept,Sep 23,Sep 23') $seen
        'end'
    }
    elseif ($Part -eq 'tasks') { Test-Tasks }
    elseif ($Part -eq 'forms') { Test-Forms }
    elseif ($Part -like 'looks*') {
        if ($Part -eq 'looks') { Get-FromPage "runChecks('looks')" | Where-Object { $_ -ne 'end' } }
        if ($Part -eq 'looks2') { Test-Level }
        # Below zero: a phone, where nothing can be pointed at.
        foreach ($size in @{ looks = 1440, 1280; looks2 = 1400, 1190, 1100; looks3 = 1180, 1024, 768, -390; looks4 = 935, 600, 375, -360 }[$Part]) {
            $width = [Math]::Abs($size); $phone = $size -lt 0
            [void](Send-Edge 'Emulation.setTouchEmulationEnabled' @{ enabled = $phone })
            [void](Send-Edge 'Emulation.setDeviceMetricsOverride' @{ width = $width; height = 900; deviceScaleFactor = 1; mobile = $phone })
            [void](Send-Edge 'Page.navigate' @{ url = "$($site.Url)/?width=$width" }); Wait-Page
            Get-FromPage "runChecks('fits')" | Where-Object { $_ -ne 'end' }
        }
        'end'
    }
    else { Get-FromPage "runChecks('$Part')" }
} finally {
    if ($socket -and $socket.State -eq 'Open') { try { [void](Send-Edge 'Browser.close') } catch { } }
    if ($edge) { [void]$edge.WaitForExit(3000) }
    Stop-Started $edge
    if ($site) { Stop-Started $site.Process }
    Remove-Temp
}
