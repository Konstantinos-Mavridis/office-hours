# Runs the parts side by side and sums them up. Exit code 0 means every check passed.
# -Topic 'Hours and By week' runs only the parts of one topic: GitHub does every topic on a computer of its own.
# -Random 2000 -Seed 5 lives through random weeks instead, 2000 of each kind, see random-checks.js. With
# -Topic 'Entries that share time' it is three times 2000 of that kind. Each part has a seed of its own: 500,
# 501 and so on. Without its last two digits a seed that is named there gives the same weeks again.
param([switch]$NoBrowser, [string]$Topic = '', [int]$Random = 0, [int]$Seed = 1)
if ($PSBoundParameters.ContainsKey('Random') -and ($Random -lt 1 -or $Seed -lt 1 -or $Seed -gt 20000000)) { throw '-Random needs a number of weeks, and -Seed is between 1 and 20000000.' }
. "$PSScriptRoot\common.ps1"

# The longest first, so that at the end nothing has to wait for one of them. The topics are named in
# .github/workflows/checks.yml as well, and the kinds of random weeks in random.yml and random-checks.js:
# server-checks.ps1 compares them, so that nothing is left out there.
$parts = @(
    @('Forms by hand', 'page-checks.ps1', 'forms', 'Forms, mouse and keyboard'),
    @('What is planned for it', 'page-checks.ps1', 'planned', 'Schedule and scheduled work'),
    @('Hours for each month', 'page-checks.ps1', 'months', 'Hours and By week'),
    @('The themes, narrow', 'page-checks.ps1', 'looks3', 'Themes in all widths'),
    @('The themes, narrower', 'page-checks.ps1', 'looks4', 'Themes in all widths'),
    @('The usual week', 'page-checks.ps1', 'week', 'Hours and By week'),
    @('The themes, less wide', 'page-checks.ps1', 'looks2', 'Themes in all widths'),
    @('Scheduled work', 'page-checks.ps1', 'planning', 'Schedule and scheduled work'),
    @('Deadlines and progress', 'page-checks.ps1', 'plan', 'Desk and tasks'),
    @('Load and broken visitors', 'load-checks.ps1', '', 'Server and several windows'),
    @('Hours entered ahead', 'page-checks.ps1', 'ahead', 'Hours and By week'),
    @('Answers changed later', 'page-checks.ps1', 'ahead2', 'Hours and By week'),
    @('The themes, wide', 'page-checks.ps1', 'looks', 'Themes in all widths'),
    @('Cards in the schedule', 'page-checks.ps1', 'cards', 'Schedule and scheduled work'),
    @('Moving in the schedule', 'page-checks.ps1', 'moving', 'Schedule and scheduled work'),
    @('Undo with two windows', 'page-checks.ps1', 'undoing', 'Server and several windows'),
    @('Assignments in tasks', 'page-checks.ps1', 'pieces', 'Desk and tasks'),
    @('Real mouse and keyboard', 'page-checks.ps1', 'hands', 'Forms, mouse and keyboard'),
    @('Hours, places and desks', 'page-checks.ps1', 'days', 'Hours and By week'),
    @('Holidays and leave', 'page-checks.ps1', 'leave', 'Calendars and holidays'),
    @('Weeks with a fault once', 'page-checks.ps1', 'known', 'Hours and By week'),
    @('The first day of work', 'page-checks.ps1', 'since', 'Hours and By week'),
    @('Plans for weeks to come', 'page-checks.ps1', 'plans', 'Hours and By week'),
    @('Tasks by hand', 'page-checks.ps1', 'tasks', 'Desk and tasks'),
    @('Calendars, schedule', 'page-checks.ps1', 'calendars', 'Calendars and holidays'),
    @('The desk', 'page-checks.ps1', 'desk', 'Desk and tasks'),
    @('Bugs that were fixed', 'page-checks.ps1', 'fixed', 'Server and several windows'),
    @('Categories of tasks', 'page-checks.ps1', 'cats', 'Desk and tasks'),
    @('Correcting past days', 'page-checks.ps1', 'past', 'Public page and past days'),
    @('Editing the public page', 'page-checks.ps1', 'editing', 'Public page and past days'),
    @('Past days in all widths', 'page-checks.ps1', 'past2', 'Public page and past days'),
    @('A colleague', 'page-checks.ps1', 'colleague', 'Public page and past days'),
    @('Who may see and do what', 'server-checks.ps1', '', 'Server and several windows'),
    @('The order of dates', 'page-checks.ps1', 'dates', 'Forms, mouse and keyboard'),
    @('The command box', 'page-checks.ps1', 'commands', 'Desk and tasks'),
    @('Hours entered ahead, in Firefox', 'firefox-checks.ps1', 'ahead', 'Hours and schedule in Firefox'),
    @('Real mouse and keyboard, in Firefox', 'firefox-checks.ps1', 'hands', 'Desk and themes in Firefox')
)
# The same in Firefox, except for the parts that are steered in Edge alone. Here it runs only if it is asked for.
$parts += @($parts | Where-Object { $_[1] -eq 'page-checks.ps1' -and $_[2] -notin 'forms', 'tasks', 'past', 'past2', 'hands', 'ahead' } | ForEach-Object { , @("$($_[0]), in Firefox", 'firefox-checks.ps1', $_[2], $(if ($_[3] -in 'Hours and By week', 'Schedule and scheduled work') { 'Hours and schedule in Firefox' } else { 'Desk and themes in Firefox' })) })
$kinds = @('Ordinary days', 'Evenings with many answers', 'Entries that share time', 'Focus times beside entries', 'Hours typed again and again', 'Moved and changed afterwards', 'Working hours changed later', 'Months planned ahead')

$parts_ = $parts
if ($NoBrowser) { $parts = @($parts | Where-Object { $_[1] -notin 'page-checks.ps1', 'firefox-checks.ps1' }) }
$topics = @($parts | ForEach-Object { $_[3] } | Select-Object -Unique)
if ($Random -gt 0) {
    $topics = $kinds
    # Three seeds for every kind: random-checks.js knows the kind by the last two digits.
    $parts = @(for ($i = 0; $i -lt 3 * $kinds.Count; $i++) {
        $kind = $kinds[[Math]::Floor($i / 3)]
        if ($Topic -or $i % 3 -eq 0) { , @("$kind, seed $($Seed * 100 + $i)", 'page-checks.ps1', "random -Seed $($Seed * 100 + $i) -Weeks $(if ($kind -like 'Months*') { [Math]::Ceiling($Random / 4) } else { $Random })", $kind) }   # a month counts as four weeks
    })
}
# On GitHub every topic runs by itself, so each of them compares the lists: one that is missing there would
# never run, and nobody would notice.
$list = { param($File) @([regex]::Matches([IO.File]::ReadAllText($File).Replace("`r", ''), '(?m)^ {10}- (.+)$') | ForEach-Object { $_.Groups[1].Value }) }
if ($Topic -and -not $NoBrowser -and (Test-Path "$Root\.github\workflows")) {
    $there = @{ 'checks.yml' = @($parts_ | ForEach-Object { $_[3] } | Sort-Object -Unique); 'random.yml' = @($kinds | Sort-Object) }
    foreach ($file in $there.Keys) {
        $named = @(& $list "$Root\.github\workflows\$file" | Sort-Object)
        if (($named -join '|') -cne ($there[$file] -join '|')) { Remove-Temp; throw "The topics in .github/workflows/$file are not those of run.ps1: $($named -join '; ')" }
    }
}
if ($Topic) {
    if ($topics -cnotcontains $Topic) { Remove-Temp; throw "There is no topic '$Topic'. There are: $($topics -join '; ')." }
    $parts = @($parts | Where-Object { $_[3] -ceq $Topic })
} else { $parts = @($parts | Where-Object { $_[3] -cnotlike '* in Firefox' }) }

# Ends a part that hangs, together with the server and browser it started.
function Stop-Tree([int]$Id) {
    foreach ($child in @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$Id")) { Stop-Tree $child.ProcessId }
    Stop-Process -Id $Id -Force -ErrorAction SilentlyContinue
}

# On GitHub a line that begins like this stands on the page of the run as well, not only in its log.
function Write-Note([string]$Kind, [string]$Title, [string]$Text) {
    if ($env:GITHUB_ACTIONS -ne 'true') { return }
    $safe = { param($s) $s.Replace('%', '%25').Replace("`r", '%0D').Replace("`n", '%0A') }
    Write-Host "::$Kind title=$((& $safe $Title).Replace(':', '%3A').Replace(',', '%2C'))::$(& $safe $Text)"
}

$clock = [Diagnostics.Stopwatch]::StartNew()
$bad = 0; $good = 0
$running = @(); $began = @()
# As many at once as the computer has processors. With more they only wait for each other, until
# a page gets no answer in time and a check fails that has nothing wrong with it.
$most = [Math]::Max($(if ($Topic) { 2 } else { 3 }), [Environment]::ProcessorCount)
try {
    Write-Host "Running $($parts.Count) parts$(if ($Topic) { " of the topic: $Topic" }), $([Math]::Min($most, $parts.Count)) at the same time. This takes $(if ($NoBrowser) { 'about a minute' } else { 'a few minutes' })."
    Write-Host ''
    for ($i = 0; $i -lt $parts.Count; $i++) {
        while (@($running | Where-Object { -not $_.HasExited }).Count -ge $most -and $clock.ElapsedMilliseconds -lt 540000) { Start-Sleep -Milliseconds 200 }
        $began += Get-Date
        $process = Start-Process powershell.exe -WindowStyle Hidden -PassThru -RedirectStandardOutput "$Temp\$i.txt" -RedirectStandardError "$Temp\$i-errors.txt" `
            -ArgumentList "-NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File `"$PSScriptRoot\$($parts[$i][1])`" $($parts[$i][2])"
        $running += $process
    }
    for ($i = 0; $i -lt $parts.Count; $i++) {
        $left = [Math]::Max(0, $(if ($Random -gt 0) { 2880000 } else { 1080000 }) - $clock.ElapsedMilliseconds)
        $inTime = $running[$i].WaitForExit([int]$left)
        if (-not $inTime) { Stop-Tree $running[$i].Id; Start-Sleep -Milliseconds 300 }
        $lines = @([IO.File]::ReadAllLines("$Temp\$i.txt") | Where-Object { $_ -ne '' })
        $passed = @($lines | Where-Object { $_ -clike 'ok *' }).Count
        $failed = @($lines | Where-Object { $_ -clike 'FAIL *' })
        # The last line of a part says that it got to its end. Without it, checks are missing.
        if ($lines -cnotcontains 'end') {
            $why = if ($inTime) { [IO.File]::ReadAllText("$Temp\$i-errors.txt").Trim() } else { 'It took too long and was stopped.' }
            $failed += "FAIL  This part broke off after $($passed + $failed.Count) checks. $why"
        }
        if (-not ($passed + $failed.Count)) { $failed += 'FAIL  This part made no checks.' }
        $good += $passed; $bad += $failed.Count
        $took = [int]([IO.File]::GetLastWriteTime("$Temp\$i.txt") - $began[$i]).TotalSeconds
        Write-Host ('{0,-42} {1,3} passed, {2,3} s{3}' -f $parts[$i][0], $passed, $took, $(if ($failed.Count) { ", $($failed.Count) FAILED" }))
        foreach ($line in $failed) { Write-Host "    $line"; Write-Note 'error' $parts[$i][0] $line }
        if ($Random -gt 0) { $lines | Where-Object { $_ -match '^(ok|      )' } | ForEach-Object { Write-Host "    $_"; if ($_ -like 'ok *') { Write-Note 'notice' $parts[$i][0] $_.Substring(2).Trim() } } }   # how many weeks, and the steps that led to a fault
    }
} finally {
    foreach ($process in $running) { if (-not $process.HasExited) { Stop-Tree $process.Id } }
    Remove-Temp
}
Write-Host ''
$sum = if ($bad) { "$bad FAILED, $good passed, in $([int]$clock.Elapsed.TotalSeconds) seconds." } else { "All $good checks passed, in $([int]$clock.Elapsed.TotalSeconds) seconds." }
Write-Host $sum
Write-Note 'notice' $(if ($Topic) { $Topic } else { 'All checks' }) $sum   # never as an error: GitHub keeps only ten of those
if ($Topic) { Write-Host "Only this topic was checked here: $Topic." }
if ($NoBrowser) { Write-Host 'The page itself was NOT checked (-NoBrowser).' }
elseif (-not $Topic -and $Random -eq 0) { Write-Host "The page was checked in Edge. In Firefox: run-tests.bat -Topic `"Hours and schedule in Firefox`", and `"Desk and themes in Firefox`"" }
exit [int]($bad -gt 0)
