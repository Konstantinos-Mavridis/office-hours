# Reads busy times from classic Outlook's calendar for office hours. server.ps1 starts
# it every few minutes when SITE_OUTLOOK is 1 (see docs\README.md, "Outlook calendar").
#
# It reads when entries start and end, and how they are shown: busy, out of office or
# working elsewhere. It never reads subjects, people, places or text, and it changes
# nothing in Outlook. It does not start Outlook: while Outlook is closed it does nothing.
# Keep this file ASCII, like server.ps1.
param([string]$Out, [int]$Days = 14)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Everyone who opens the site gets the times this script writes, so what lies wholly
# outside the working hours is left out: evenings and weekends are nobody's business. It
# goes by the clock of this computer. Without a readable profile.json nothing is left out.
# A day with hours of its own is kept under its date, and those replace the weekday's.
function Get-Hours([string]$Path) {
    try {
        $page = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path))
        $list = @($page.week | Where-Object { $_.from -and $_.to } | ForEach-Object { [pscustomobject]@{ Day = [string][int]$_.day; From = [string]$_.from; To = [string]$_.to } })
        if ($page.PSObject.Properties['days'] -and $page.days) {
            foreach ($plan in $page.days.PSObject.Properties) {
                try {
                    if (-not $plan.Value.PSObject.Properties['hours']) { continue }
                    $list += @($plan.Value.hours | Where-Object { $_.from -and $_.to } | ForEach-Object { [pscustomobject]@{ Day = $plan.Name; From = [string]$_.from; To = [string]$_.to } })
                } catch { }   # a damaged day counts as a usual one: it must not open the other evenings
            }
        }
        return $list
    } catch { return @() }
}
function Test-Hours($Hours, [datetime]$Start, [datetime]$End) {
    if (@($Hours).Count -eq 0) { return $true }
    for ($day = $Start.Date; $day -lt $End; $day = $day.AddDays(1)) {
        $from = if ($Start -gt $day) { $Start.ToString('HH:mm') } else { '00:00' }
        $to = if ($End -lt $day.AddDays(1)) { $End.ToString('HH:mm') } else { '24:00' }
        $own = @($Hours | Where-Object { $_.Day -eq $day.ToString('yyyy-MM-dd') })
        if ($own.Count -eq 0) { $own = @($Hours | Where-Object { $_.Day -eq [string][int]$day.DayOfWeek }) }
        foreach ($slot in $own) {
            if ([string]::CompareOrdinal($from, $slot.To) -lt 0 -and [string]::CompareOrdinal($slot.From, $to) -lt 0) { return $true }
        }
    }
    return $false
}
if (-not (Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue)) { exit 0 }

$outlook = $null
try {
    $outlook = New-Object -ComObject Outlook.Application
    $items = $outlook.GetNamespace('MAPI').GetDefaultFolder(9).Items   # 9 = the default calendar
    $items.Sort('[Start]')
    $items.IncludeRecurrences = $true

    $today = (Get-Date).Date
    $until = $today.AddDays($Days)
    $epoch = New-Object DateTime(1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc))
    $busy = New-Object System.Collections.Generic.List[object]
    $whole = New-Object System.Collections.Generic.List[object]   # days marked as a whole
    $wholeDay = @{ 2 = 'busy'; 3 = 'off'; 4 = 'home' }
    $hours = @(Get-Hours (Join-Path (Split-Path -Parent $Out) 'profile.json'))

    # Outlook reads the dates in this filter by the regional settings of the computer.
    $filter = "[Start] < '{0}' AND [End] > '{1}'" -f $until.ToString('g'), $today.ToString('g')
    foreach ($entry in $items.Restrict($filter)) {
        if ($busy.Count + $whole.Count -ge 1000) { break }
        $shown = [int]$entry.BusyStatus   # 0 free, 1 tentative, 2 busy, 3 out of office, 4 working elsewhere
        if ($entry.AllDayEvent) {
            if (-not $wholeDay.ContainsKey($shown)) { continue }
            for ($day = ([datetime]$entry.Start).Date; $day -lt [datetime]$entry.End -and $day -lt $until; $day = $day.AddDays(1)) {
                if ($day -ge $today -and (Test-Hours $hours $day $day.AddDays(1))) { $whole.Add([pscustomobject]@{ day = $day.ToString('yyyy-MM-dd'); kind = $wholeDay[$shown] }) }
            }
        } elseif (($shown -eq 2 -or $shown -eq 3) -and (Test-Hours $hours ([datetime]$entry.Start) ([datetime]$entry.End))) {
            $busy.Add([pscustomobject]@{
                from = [long]([datetime]$entry.StartUTC - $epoch).TotalMilliseconds
                to   = [long]([datetime]$entry.EndUTC - $epoch).TotalMilliseconds
            })
        }
    }

    $result = [pscustomobject]@{
        read = [long]([DateTime]::UtcNow - $epoch).TotalMilliseconds
        busy = $busy.ToArray()
        days = $whole.ToArray()
    }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText("$Out.tmp", (ConvertTo-Json -Compress -Depth 4 -InputObject $result), $utf8)
    if ([IO.File]::Exists($Out)) {
        [IO.File]::Replace("$Out.tmp", $Out, "$Out.bak")
        [IO.File]::Delete("$Out.bak")
    } else {
        [IO.File]::Move("$Out.tmp", $Out)
    }
} catch {
    # server.ps1 shows this line in its window.
    [IO.File]::WriteAllText("$Out.err", $_.Exception.Message.Trim())
    exit 1
} finally {
    if ($outlook) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($outlook) }
}
