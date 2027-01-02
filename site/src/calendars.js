'use strict';

// The owner's private schedule: reads calendar files (.ics) and draws the week. server.ps1
// gives this file, and the calendars themselves, to the owner alone. What colleagues may have
// of a calendar is worked out here and written to the public page: times, never titles.

// ---------- reading a calendar file ----------

// Outlook names time zones in its own way.
const WINDOWS_ZONES = {
  'GTB Standard Time': 'Europe/Athens', 'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Helsinki', 'Turkey Standard Time': 'Europe/Istanbul', 'Russian Standard Time': 'Europe/Moscow',
  'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris', 'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'UTC': 'UTC', 'Israel Standard Time': 'Asia/Jerusalem', 'Middle East Standard Time': 'Asia/Beirut', 'Egypt Standard Time': 'Africa/Cairo',
  'South Africa Standard Time': 'Africa/Johannesburg', 'Morocco Standard Time': 'Africa/Casablanca', 'Arab Standard Time': 'Asia/Riyadh', 'Arabian Standard Time': 'Asia/Dubai', 'Pakistan Standard Time': 'Asia/Karachi',
  'India Standard Time': 'Asia/Kolkata', 'SE Asia Standard Time': 'Asia/Bangkok', 'Singapore Standard Time': 'Asia/Singapore', 'China Standard Time': 'Asia/Shanghai', 'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul',
  'AUS Eastern Standard Time': 'Australia/Sydney', 'New Zealand Standard Time': 'Pacific/Auckland', 'Atlantic Standard Time': 'America/Halifax', 'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles', 'E. South America Standard Time': 'America/Sao_Paulo', 'Argentina Standard Time': 'America/Argentina/Buenos_Aires'
};
function zoneNamed(name) {
  // Some programs put a path in front: /citadel.org/20210210_1/Europe/Athens.
  const path = name.split('/');
  for (const zone of [Object.hasOwn(WINDOWS_ZONES, name) && WINDOWS_ZONES[name], name, path.slice(-3).join('/'), path.slice(-2).join('/')]) {
    if (zone) try { new Intl.DateTimeFormat('en', { timeZone: zone }); return zone; } catch { /* the next spelling */ }
  }
  return null;
}

const ICS_LINE = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/;
const plainText = (text, most) => text.replace(/\\([\\;,nN])/g, (_, c) => c === 'n' || c === 'N' ? ' ' : c).replace(/[\s\uFFFE\uFFFF]+/g, ' ').trim().slice(0, most);
// The text of a file. Lines are joined before the letters are read, because some programs
// break a line in the middle of a Greek one. Files are UTF-8, except from some old programs,
// which write Greek in the Windows way: then most of the letters make no sense as UTF-8.
function icsText(bytes) {
  const all = new Uint8Array(bytes), out = new Uint8Array(all.length);
  let n = 0, strange = 0;
  for (let i = 0; i < all.length; i++) {
    const end = all[i] === 13 && all[i + 1] === 10 ? i + 1 : all[i] === 10 ? i : -1;
    if (end >= 0 && (all[end + 1] === 32 || all[end + 1] === 9)) { i = end + 1; continue; }
    if (all[i] > 127) strange++;
    out[n++] = all[i];
  }
  const text = new TextDecoder().decode(out.subarray(0, n)), bad = (text.match(/\uFFFD/g) || []).length;
  return bad * 2 > strange ? new TextDecoder('windows-1253').decode(out.subarray(0, n)) : text;
}
const isDate = date => { const d = utc(date); return !isNaN(d) && d.toISOString().slice(0, 10) === date; };

// The entries of a file as name -> { value, params }, with their exceptions as lists.
function icsEntries(text) {
  const entries = [];
  let entry = null, inside = 0, name = '';
  for (const line of text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    const m = line.match(ICS_LINE);
    if (!m) continue;
    const key = m[1].toUpperCase(), value = m[3];
    if (key === 'BEGIN') { if (value.trim().toUpperCase() === 'VEVENT') { entry = { EXDATE: [], RDATE: [] }; inside = 0; } else inside++; continue; }
    if (key === 'END') { if (value.trim().toUpperCase() === 'VEVENT') { if (entry) entries.push(entry); entry = null; } else inside--; continue; }
    if (!entry) { if (key === 'X-WR-CALNAME') name = plainText(value, 60); continue; }
    if (inside > 0) continue;   // an alarm has times of its own
    const params = Object.fromEntries((m[2].match(/;[^=]+=(?:"[^"]*"|[^";])*/g) || []).map(p => { const at = p.indexOf('='); return [p.slice(1, at).toUpperCase(), p.slice(at + 1).replace(/"/g, '')]; }));
    if (key === 'EXDATE' || key === 'RDATE') entry[key].push(...value.split(',').map(v => ({ value: v, params })));
    else if (!Object.hasOwn(entry, key)) entry[key] = { value, params };
  }
  return { entries, name };
}

const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
// The dates on which something repeats, from its first day up to stop. null if the rule uses
// something rare that is not understood here.
function repeats(rule, first, stop) {
  const part = Object.fromEntries(rule.toUpperCase().split(';').map(p => p.trim().split('=')).filter(p => p.length === 2));
  const list = key => part[key] ? part[key].split(',') : null, numbers = key => list(key)?.map(Number);
  const days = list('BYDAY')?.map(d => { const m = d.match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/); return m && { nth: Number(m[1] || 0), day: ICS_DAYS.indexOf(m[2]) }; });
  const months = numbers('BYMONTH'), monthDays = numbers('BYMONTHDAY'), places = numbers('BYSETPOS'), every = Math.max(1, Number(part.INTERVAL) || 1), most = Number(part.COUNT) || Infinity;
  const kind = part.FREQ;
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(kind) || part.BYWEEKNO || part.BYYEARDAY || (days && days.includes(null)) || (kind === 'YEARLY' && days && !months) || ['BYHOUR', 'BYMINUTE', 'BYSECOND'].some(k => (part[k] || '').includes(','))) return null;
  const onDays = date => !days || days.some(d => d.day === weekday(date)), inMonths = date => !months || months.includes(Number(date.slice(5, 7)));
  const inMonth = (year, month) => {
    const start = `${year}-${String(month).padStart(2, '0')}-01`, length = new Date(Date.UTC(year, month, 0)).getUTCDate(), all = Array.from({ length }, (_, i) => addDays(start, i));
    if (monthDays) return monthDays.map(n => all.at(n > 0 ? n - 1 : n)).filter((d, i) => d && Math.abs(monthDays[i]) <= length && onDays(d));
    if (days) return days.flatMap(({ nth, day }) => { const fit = all.filter(d => weekday(d) === day); return nth ? [Math.abs(nth) <= fit.length ? fit.at(nth > 0 ? nth - 1 : nth) : null] : fit; }).filter(Boolean);
    return all.filter(d => d.slice(8) === first.slice(8));
  };
  const weekBegin = Math.max(0, ICS_DAYS.indexOf(part.WKST || 'MO')), week = addDays(first, -((weekday(first) - weekBegin + 7) % 7));
  const year = Number(first.slice(0, 4)), month = Number(first.slice(5, 7));
  const out = [];
  for (let i = 0; i < 40000; i++) {
    let from, set;
    if (kind === 'DAILY') { from = addDays(first, i * every); set = [from].filter(d => onDays(d) && inMonths(d) && (!monthDays || inMonth(Number(d.slice(0, 4)), Number(d.slice(5, 7))).includes(d))); }
    else if (kind === 'WEEKLY') { from = addDays(week, 7 * i * every); set = (days ? days.map(d => d.day) : [weekday(first)]).map(d => addDays(from, (d - weekBegin + 7) % 7)).filter(inMonths); }
    else if (kind === 'MONTHLY') { const n = month - 1 + i * every, y = year + Math.floor(n / 12), m = n % 12 + 1; from = `${y}-${String(m).padStart(2, '0')}-01`; set = !months || months.includes(m) ? inMonth(y, m) : []; }
    else { const y = year + i * every; from = `${y}-01-01`; set = (months || [month]).flatMap(m => inMonth(y, m)); }
    if (from > stop) break;
    set = [...new Set(set)].sort();
    if (places) set = places.map(p => set.at(p > 0 ? p - 1 : p)).filter(Boolean).sort();
    for (const date of set) { if (date < first) continue; if (out.length >= most) return out; out.push(date); }
  }
  return out.filter(d => d <= stop);
}

// Everything in a file from a month ago (or from the day since) to a good year ahead, repeated entries one by one.
// Kept are title, place, times and how an entry is shown. Descriptions, people, links and
// attachments are not read. notes says what could not be understood.
const PAST = 31, AHEAD = 400, MOST = 6000;
function readIcs(text, since = '') {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error(text.startsWith('PK') ? 'is a zip file. Open it and choose the .ics file inside' : 'is not a calendar file (.ics)');
  const { entries, name } = icsEntries(text), today = ownerNow().date, month = addDays(today, -PAST), begin = since && since < month ? since : month, stop = addDays(today, AHEAD);
  const zones = new Set(), out = [];
  let odd = 0, lost = 0;   // rules that are not understood, and entries that cannot be read at all
  const readTime = part => {
    const m = part?.value.split('/')[0].trim().match(/(?:^|:)(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)\d{0,2}(Z)?)?$/), date = m && `${m[1]}-${m[2]}-${m[3]}`;
    if (!m || !isDate(date) || m[4] > '23' || m[5] > '59') return null;
    if (!m[4]) return { date };
    const named = part.params.TZID, zone = m[6] ? 'UTC' : named ? zoneNamed(named) : ownZone();
    if (!zone) zones.add(named);
    const time = `${m[4]}:${m[5]}`;
    return { date, time, zone: zone || ownZone(), ms: instant(date, time, zone || ownZone()) };
  };
  const word = (e, key) => (e[key]?.value || '').trim().toUpperCase(), id = e => (e.UID?.value || '').trim();
  // The day that a time means for an entry of whole days. Outlook writes midnight here as
  // 22:00 of the day before in UTC; the last second of a day stands for that day.
  const dayAt = x => x.zone === 'UTC' && x.time !== '23:59' ? zoned(x.ms).date : x.date;
  // One day of a series that was moved or called off is an entry of its own.
  const moved = new Map();
  for (const e of entries) { const at = e['RECURRENCE-ID'] && readTime(e['RECURRENCE-ID']); if (at) moved.set(id(e), [...(moved.get(id(e)) || []), at]); }

  const add = e => {
    const start = readTime(e.DTSTART);
    if (!start) { lost++; return; }
    if (word(e, 'STATUS') === 'CANCELLED') return;
    const end = readTime(e.DTEND), [, minus, w, d, h, min, sec] = word(e, 'DURATION').match(/^(-)?\+?P(?:(\d+)W)?(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/) || [];
    const span = minus ? 0 : ((Number(w || 0) * 7 + Number(d || 0)) * 24 + Number(h || 0)) * 60 + Number(min || 0) + Number(sec || 0) / 60;
    // Outlook also writes whole days as midnight to midnight.
    const whole = !start.time || (start.time === '00:00' && end?.time === '00:00' && end.date > start.date && word(e, 'X-MICROSOFT-CDO-ALLDAYEVENT') === 'TRUE');
    const length = whole ? Math.max(1, end ? daysBetween(start.date, end.date) : Math.round(span / 1440)) : Math.max(0, end?.ms ? end.ms - start.ms : span * 60000);
    const shown = word(e, 'X-MICROSOFT-CDO-BUSYSTATUS') || word(e, 'X-MICROSOFT-CDO-INTENDEDSTATUS');
    const kind = { FREE: 'free', TENTATIVE: 'maybe', OOF: 'off', WORKINGELSEWHERE: 'home', BUSY: 'busy' }[shown] || (word(e, 'TRANSP') === 'TRANSPARENT' ? 'free' : word(e, 'STATUS') === 'TENTATIVE' ? 'maybe'
      : whole && word(e, 'TRANSP') !== 'OPAQUE' ? '' : 'busy');   // a whole day without a mark, such as a birthday, says nothing about being busy
    let dates = [start.date];
    if (e.RRULE && !e['RECURRENCE-ID']) {
      const until = readTime({ value: e.RRULE.value.match(/UNTIL=([^;]+)/i)?.[1] || '', params: {} }), exact = until && until.ms !== undefined && start.time;
      const last = until ? (exact ? addDays(until.date, 1) : start.time ? until.date : dayAt(until)) : stop, found = repeats(e.RRULE.value, start.date, last < stop ? last : stop);
      if (!found) odd++;
      else dates = found.filter(date => !exact || date < addDays(until.date, -1) || instant(date, start.time, start.zone) <= until.ms);
    }
    const without = new Set([...(e['RECURRENCE-ID'] ? [] : moved.get(id(e)) || []), ...e.EXDATE.map(readTime)].filter(Boolean).map(x => start.time ? x.ms ?? x.date : dayAt(x)));
    // An extra date can have a time of its own, which is then kept as a moment.
    for (const x of e.RDATE.map(readTime)) if (x) { const day = start.time && x.ms !== undefined ? x.ms : dayAt(x); if (!dates.includes(day)) dates.push(day); }
    const title = plainText(e.SUMMARY?.value || '', 200) || 'No title', where = plainText(e.LOCATION?.value || '', 100);
    for (const day of dates) {
      const date = typeof day === 'number' ? zoned(day, start.zone).date : day;
      if (whole) {
        const to = addDays(date, length - 1);
        // One that began long ago is kept from the first day that is shown.
        if (!without.has(date) && !(start.time && without.has(instant(date, start.time, start.zone))) && to >= begin && date <= stop) out.push({ day: date > begin ? date : begin, to, title, where, kind, ...(date < begin && { first: date }) });   // first: when it really began
      } else {
        // since is about days off, so appointments go back a month in any case.
        if (date < addDays(month, -2 - Math.ceil(length / 864e5)) || date > addDays(stop, 1)) continue;   // before the slower part
        const from = typeof day === 'number' ? day : instant(date, start.time, start.zone), to = from + length, first = instant(month, '00:00');
        if (without.has(from) || without.has(date) || to < first || from > instant(stop, '00:00')) continue;
        without.add(from);   // an extra date that the rule has as well
        out.push({ from: Math.max(from, first), to, title, where, kind, ...(from < first && { first: zoned(from).date }) });
      }
    }
  };
  // An entry that makes no sense must not keep the others out.
  for (const e of entries) try { add(e); } catch { lost++; }
  const at = x => x.from ?? Date.parse(x.day);
  out.sort((a, b) => at(a) - at(b));
  // Of too many, the oldest days that are over go first, and nothing that is still to come because of them.
  const over = out.filter(x => x.day && x.to < month), rest = out.filter(x => !(x.day && x.to < month)), room = Math.max(0, MOST - rest.length);
  return { name, events: [...over.slice(Math.max(0, over.length - room)), ...rest].slice(0, MOST), cut: out.length > MOST, zones: [...zones], odd, lost, until: stop };
}

// ---------- the calendars that were imported ----------

// private.calendars lists them: { id, file, name, read, count, until, use, url, skip, news }.
// The entries are in a file of their own each, which never changes: a newer version gets a
// new file, while the id stays, so that a button always finds its calendar. use says what
// colleagues get of it. One with a url is followed: it is fetched again by itself. skip names
// its days off on which the owner works, news is a change not yet seen. since is the day from which
// its days off are shown, also when they are over, and from is what the file has of that. apart means that its
// entries take no time from tasks: an entry like "Commute" is in the calendar, but no work.
const USES = { '': 'Colleagues see nothing of it', busy: 'Colleagues see its times as Busy', off: 'Colleagues see its whole days as days off, by name' };
const HUES = 6;
const loaded = new Map();   // file -> Map of date -> { whole: [], timed: [] }, or 'coming', 'gone' or 'failed'

// The entries sorted by day on the owner's clock.
function indexed(events) {
  // A calendar says nothing that would name an entry for good. So its name is the day on which it
  // begins and its title, with a number for further ones; a comment goes by that, on all its days.
  const named = {}, name = (e, day) => { const id = `${day}|${e.title}`; named[id] = (named[id] || 0) + 1; return named[id] > 1 ? `${id}|${named[id]}` : id; };
  const far = addDays(ownerNow().date, AHEAD), days = new Map(), on = date => { if (!days.has(date)) days.set(date, { whole: [], timed: [] }); return days.get(date); };
  for (const e of events) {
    if (e.day) { const id = name(e, e.first || e.day); for (let date = e.day; date <= e.to && date <= far; date = addDays(date, 1)) on(date).whole.push({ ...e, id }); }
    else {
      const parts = byDay(e.from, e.to);
      if (!parts.length) { const at = zoned(e.from); parts.push({ date: at.date, from: at.time, to: at.time }); }   // an entry without a length
      const id = name(e, e.first || parts[0].date);
      for (const p of parts) on(p.date).timed.push({ ...e, id, from: p.from, to: p.to });
    }
  }
  return days;
}

const calendars = () => state.private.calendars || [];
// Fetches what is not here yet, and says when it is.
async function fetchCalendars() {
  const missing = calendars().filter(c => !loaded.has(c.file) || loaded.get(c.file) === 'failed');
  if (!missing.length) return;
  for (const c of missing) if (!loaded.has(c.file)) loaded.set(c.file, 'coming');
  await Promise.all(missing.map(async c => {
    try { loaded.set(c.file, indexed((await call('GET', `/api/calendars/${c.file}`)).events)); }
    catch (error) { loaded.set(c.file, error.status === 404 ? 'gone' : 'failed'); }   // one that failed is tried again after the next load
  }));
  desk.keepDays(); desk.keepSpans();   // before what is over is taken out of the shared part
  shareCalendars();
  render();
}

// Puts what was read in its place: the entries into a file, and the calendar into the list,
// or in the place of the one it renews.
async function keep(found, entry, old, say = '') {
  const file = newId(), next = { ...entry, file, read: Date.now(), count: found.events.length, until: found.until }, days = indexed(found.events);
  const id = old ? old.id : newId(), touched = say ? [['private', 'calendars', id]] : null;
  await putEvents(file, found.events, days);
  if (!old && !next.use) showCalendars();   // what colleagues may see of a new one is chosen there
  const parts = { private: d => {
    // Another window may have followed the same address a moment ago: it is there only once.
    const at = d.calendars.findIndex(c => old ? c.id === old.id : next.url && c.url === next.url);
    if (at >= 0) d.calendars[at] = { ...d.calendars[at], ...next, use: d.calendars[at].use }; else if (!old) d.calendars.push({ id, use: '', ...next });   // one that was removed meanwhile stays away
  } };
  // Days off typed in by hand that the new calendar has as well are not needed twice.
  if (!old && next.use === 'off') {
    const covered = d => { for (let date = d.from; date <= (d.to || d.from); date = addDays(date, 1)) if (!days.get(date)?.whole.length) return false; return true; };
    parts.profile = d => { d.daysOff = d.daysOff.filter(x => !covered(x)); };
    if (touched) touched.push(['profile', 'daysOff']);
  }
  return edit(parts, say, touched);
}
async function putEvents(file, events, days) {
  await call('PUT', `/api/calendars/${file}`, { events });
  loaded.set(file, days);
  saved.calendars = [...saved.calendars, file];
}
const notesOn = found => {
  const notes = [found.lost > 0 && `${count(found.lost, 'entry', 'entries')} could not be read and ${found.lost === 1 ? 'is' : 'are'} left out`, found.cut && `only the first ${MOST} entries were taken`, found.odd > 0 && `${count(found.odd, 'entry repeats', 'entries repeat')} in a way this page cannot read, so only the first time is shown`,
    found.zones.length > 0 && `the time zone "${found.zones[0]}" is not known, so those times count as yours`].filter(Boolean);
  return notes.length ? ` Note: ${notes.join('; ')}.` : '';
};

// ---------- calendars that are followed by their address ----------

// The public holidays of Greece as Google keeps them. The page has no list of its own: when a
// holiday is moved, as May Day often is, the new day arrives from there.
const GREEK_HOLIDAYS = 'https://calendar.google.com/calendar/ical/en.greek.official%23holiday%40group.v.calendar.google.com/public/basic.ics';
const asked_ = new Map();   // url -> { at, problem, since, tries } of the last try from this page

async function fetchCalendar(url, old = null) {
  const response = await fetch('/api/fetch', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Status-Site': '1' }, body: JSON.stringify({ url }), signal: AbortSignal.timeout(30000) })
    .catch(() => { throw new Error('This site did not answer in time.'); });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `The server answered ${response.status}.`);
  let found;
  const text = icsText(await response.arrayBuffer());
  try { found = readIcs(text, old?.since); } catch (error) { throw new Error(`What is at that address ${error.message}.`); }
  // One that arrived only in part must not take the place of a whole one. But one that is
  // followed can become empty, when its last entry is called off.
  if (!/END:VCALENDAR\s*$/i.test(text)) throw new Error('The calendar there broke off before its end.');
  if (!found.events.length && !old) throw new Error('The calendar there has no entries from the last month or the year ahead.');
  return found;
}
// The address of the file behind what somebody pastes. Google's sharing links hold only the id
// of a calendar (?cid= in base64, or ?src=); its file has a public address made from that.
function fileAddress(text) {
  const url = text.trim().replace(/^webcal:/i, 'https:');
  try {
    const link = new URL(url), cid = link.searchParams.get('cid') || '', plain = link.searchParams.get('src') || cid;
    if (link.hostname !== 'calendar.google.com') return url;
    const id = plain.includes('@') ? plain : atob(cid.replace(/-/g, '+').replace(/_/g, '/'));
    return /^[^\s@]+@[^\s@]+$/.test(id) ? `https://calendar.google.com/calendar/ical/${encodeURIComponent(id)}/public/basic.ics` : url;
  } catch { return url; }
}
const GOOGLE_SECRET = 'In Google Calendar on a computer, point to the calendar in the list, then More, Settings and sharing, Integrate calendar, and copy the "Secret address in iCal format".';
const underWay = new Set();   // addresses that are being fetched, so that a second press does nothing
async function follow(address, use = '') {
  const url = fileAddress(address), known = calendars().find(c => c.url === url);
  if (underWay.has(url)) return false;
  if (known) {
    if (use && known.use !== use) await edit({ private: d => { Object.assign(d.calendars.find(c => c.id === known.id) || {}, { use }); } });
    return renew(known, true);
  }
  tell('Fetching the calendar.');
  underWay.add(url);
  try {
    const found = await fetchCalendar(url), name = found.name || new URL(url).hostname;
    asked_.set(url, { at: Date.now() });
    return await keep(found, { name, url, use }, null, `You follow ${name}: ${count(found.events.length, 'entry', 'entries')}.${notesOn(found)} ${use ? '' : 'Only you see it.'}`.trim());
  } catch (error) {
    const closed = /^https:\/\/calendar\.google\.com\/calendar\/ical\/[^/]+\/public\//.test(url) && /answered 404/.test(error.message);
    tell(closed ? `This Google calendar is private, so its link is not enough. ${GOOGLE_SECRET} Then paste that here.` : because('The calendar was not added.', error), [], true);
    return false;
  } finally { underWay.delete(url); }
}

// What a calendar has from today to before the last day that both versions cover: every
// entry, to see whether there is something to save, or only the whole days with their names,
// which are the days off.
function linesOf(days, last, offOnly = false) {
  const today = ownerNow().date, out = new Map();
  for (const [date, { whole, timed }] of days) if (date >= today && date < last) for (const e of offOnly ? whole : [...whole, ...timed])
    out.set(offOnly ? `${date} ${e.title}` : JSON.stringify([date, e.day ? '' : e.from, e.day ? '' : e.to, e.title, e.where, e.kind]), `${e.title} on ${shortDay(date)}`);
  return out;
}
// Fetches a followed calendar again. If its days are days off and one was moved, the desk says
// so until the owner has seen it.
async function renew(c, byHand = false) {
  if (underWay.has(c.url)) return;
  underWay.add(c.url);
  const problem = (what, error) => { const last = asked_.get(c.url); asked_.set(c.url, { at: Date.now(), problem: error.message, since: c.since, tries: last?.tries && last.since === c.since ? last.tries + 1 : 1 }); if (byHand) tell(because(what, error), [], true); };
  try {
    asked_.set(c.url, { ...asked_.get(c.url), at: Date.now() });
    let found;
    try { found = await fetchCalendar(c.url, c); } catch (error) { return problem(`${c.name} could not be fetched.`, error); }
    const now = calendars().find(x => x.id === c.id);
    if (!now) return;   // removed meanwhile
    const old = loaded.get(now.file), last = now.until < found.until ? now.until : found.until, days = indexed(found.events);
    const compare = offOnly => {
      const before = old instanceof Map ? linesOf(old, last, offOnly) : new Map(), after = linesOf(days, last, offOnly);
      return { fresh: [...after].filter(([key]) => !before.has(key)).map(([, text]) => text), gone: [...before].filter(([key]) => !after.has(key)).map(([, text]) => text) };
    };
    const any = compare(false), off = compare(true), changed = any.fresh.length + any.gone.length > 0, some = list => list.slice(0, 3).join('; ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
    const news = now.use === 'off' && old instanceof Map && off.fresh.length + off.gone.length > 0
      ? [`${now.name} has changed.`, off.fresh.length > 0 && `New: ${some(off.fresh)}.`, off.gone.length > 0 && `Gone: ${some(off.gone)}.`].filter(Boolean).join(' ') : '';
    // Without a change the file is written anew once a day, because the year ahead moves on.
    // News that the owner has not seen yet stay in front of the new ones.
    if (changed || !(old instanceof Map) || pastDue(now) || Date.now() - now.read > 23 * 36e5) {
      try { if (!await keep(found, { from: c.since, ...(news && { news: [now.news, news].filter(Boolean).join(' ') }) }, now)) throw new Error('It was fetched, but could not be saved.'); }
      catch (error) { return problem(`${now.name} is not up to date.`, error); }
    }
    asked_.set(c.url, { at: Date.now() });
    if (byHand) tell((news || (changed ? `${now.name} is renewed.` : `${now.name} is up to date.`)) + notesOn(found));
    return true;
  } finally { underWay.delete(c.url); render(); }
}
// True if the owner has chosen since when its days off are shown, and its file does not have them yet.
const pastDue = c => (c.since || '') !== (c.from || '');
// Days off once a day, other calendars every hour, while the page is open. One whose file is
// gone is fetched at once, and so is one that has to go further back. They go one after the other, and in one window only, because a
// browser has few lines to a site and the owner's own changes need them too.
let renewing = false;
async function renewDue() {
  const due = calendars().filter(c => {
    if (!c.url || loaded.get(c.file) === 'coming') return false;
    const { at = 0, problem, since, tries } = asked_.get(c.url) || {};
    if (loaded.get(c.file) === 'gone') return Date.now() - at > 60000;
    // While the address fails it is asked less and less often, down to once an hour.
    if (pastDue(c)) return !problem || since !== c.since || Date.now() - at > Math.min(36e5, 6e4 * 2 ** (tries - 1));
    return Date.now() - Math.max(at, c.read) > (c.use === 'off' && !problem ? 24 * 36e5 : 36e5);
  });
  if (!due.length || renewing) return;
  renewing = true;
  const all = async () => { for (const c of due) await renew(c); };
  try { await (navigator.locks ? navigator.locks.request('status-site-renew', { ifAvailable: true }, lock => lock && all()) : all()); } finally { renewing = false; }
}
// How new a calendar is, and where it comes from.
function freshness(c) {
  const at = Math.max(c.read, asked_.get(c.url)?.problem ? 0 : asked_.get(c.url)?.at || 0), age = daysBetween(zoned(at).date, ownerNow().date), problem = c.url && asked_.get(c.url)?.problem;
  const text = age === 0 ? `today at ${zoned(at).time}` : age === 1 ? 'yesterday' : `${showDate(zoned(at).date)}, ${age} days ago`;
  if (loaded.get(c.file) === 'failed') return { late: true, text: 'Its file could not be read. If that stays so, fetch or renew it.' };
  return { late: loaded.get(c.file) === 'gone' || age > (c.url ? 7 : 30), text: loaded.get(c.file) === 'gone' ? (c.url ? 'Its file is missing. Fetch it again.' : 'Its file is missing. Import it again.')
    : `${count(c.count, 'entry', 'entries')}, ${c.url ? `from ${new URL(c.url).hostname}, ` : ''}as of ${text}${problem ? `. The last try failed: ${problem}` : ''}` };
}

// The part of Plan with the calendars whose days are days off. A tick that is taken away
// makes a day a working day, in every year.
const showAtOnce = () => { if (!document.querySelector('.editor')?.unsaved()) render(...EDITED); };   // also under a cursor that only stands in the form
function makeHolidays() {
  const today = ownerNow().date, list = calendars().filter(c => c.use === 'off'), ticks = [], sinces = [];
  const blocks = list.map(c => {
    const days = loaded.get(c.file), firsts = new Map();
    if (days instanceof Map) for (const date of [...days.keys()].sort()) if (date >= today) for (const e of days.get(date).whole) if (!firsts.has(e.title)) firsts.set(e.title, date);
    const state_ = freshness(c), problem = c.url && asked_.get(c.url)?.problem, mine = [], sum = el('span', { class: 'meta' });
    const recount = () => { const off = mine.filter(i => !i.checked).length; sum.textContent = ` ${count(mine.length, 'day')}${off ? `, ${off} unticked` : ''}`; };
    const each = [...firsts].map(([title, date]) => {
      const on = !(c.skip || []).includes(title), input = el('input', { type: 'checkbox', checked: on, defaultChecked: on, onchange: recount });
      ticks.push({ c, title, input }); mine.push(input);
      return el('li', {}, el('label', { class: 'tick' }, input, el('span', {}, `${title}, ${date.slice(0, 4) === today.slice(0, 4) ? shortDay(date) : withYear(shortDay(date), date.slice(0, 4))}`)));
    });
    recount();
    // Those that are over: the Schedule shows them from this day on. An imported file is not here any more to be read again.
    const since = c.url && el('input', { type: 'date', defaultValue: c.since || '', name: `since${c.id}` });
    if (since) sinces.push({ c, input: since });
    // The list folds into one line, and this browser remembers whether it was left open. What is
    // wrong with a calendar is said in either case.
    const wrong = state_.late || problem, about = el('p', { class: state_.late ? 'meta late' : 'meta' }, state_.text);
    return el('div', { class: 'feed' }, el('details', { key: `days${c.id}`, open: memory.open.includes(c.id) }, el('summary', { key: `sumdays${c.id}`, onclick: event => {
      if (event.target.closest('button')) return;   // the button in this line does not fold it
      memory.open = [...memory.open.filter(id => id !== c.id), ...(folds(event) ? [] : [c.id])]; remember();
    } }, el('strong', {}, c.name), c.url && button('Fetch now', async () => { await renew(c, true); showAtOnce(); }, { class: 'small', key: `${c.id}:now`, 'aria-label': `Fetch ${c.name} now` }), sum), !wrong && about,
      each.length > 0 && el('p', { class: 'meta' }, 'Untick a day on which you work.'), el('ul', {}, each), since && el('label', { class: 'since', title: 'For the Schedule, By week and correcting past days. Without a date only the last month is there.' }, 'Past ones since', since)), wrong && about);
  });
  return {
    node: el('div', {}, el('h3', {}, 'Holidays'), blocks, !list.some(c => c.url === GREEK_HOLIDAYS) && [
      el('p', { class: 'meta' }, 'The Greek public holidays can come from the calendar that Google keeps of them. It is fetched again every day, so when a day is moved, that arrives by itself. This computer asks calendar.google.com for it and sends nothing about you.'),
      button('Follow the Greek public holidays', async () => { if (!desk.unsaved() && await follow(GREEK_HOLIDAYS, 'off')) { memory.open = [...memory.open, ...calendars().filter(c => c.url === GREEK_HOLIDAYS).map(c => c.id)]; remember(); showAtOnce(); } }, { key: 'greek' })]),   // open the first time, to see what is in it
    check() { for (const { c, input } of sinces) if (input.validity.badInput || input.value > today || (input.value && input.value < '2000')) throw new Error(`${c.name}: check the date since when past ones are shown.`); },
    put(d) {
      for (const { c, input } of sinces) { const now = d.calendars.find(x => x.id === c.id); if (now && input.value !== input.defaultValue) { if (input.value) now.since = input.value; else delete now.since; } }
      for (const c of list) {
        const now = d.calendars.find(x => x.id === c.id), mine = ticks.filter(t => t.c === c);
        if (now) now.skip = [...(now.skip || []).filter(title => !mine.some(t => t.title === title)), ...mine.filter(t => !t.input.checked).map(t => t.title)];
      }
    }
  };
}

// Reads files the owner picked. Each becomes a calendar of its own, which only the owner sees,
// also if one of that name is there. Only with instead does a file take the place of another,
// and then what colleagues see of that one stays as it was chosen.
async function importFiles(files, instead = null) {
  const refused = [], done = [], entries = [];
  for (const file of files) {
    try {
      let found;
      try { found = readIcs(icsText(await file.arrayBuffer())); } catch (error) { throw new Error(`${file.name} ${error.message || 'could not be read'}.`); }
      if (!found.events.length) throw new Error(`${file.name} has no entries from the last month or the year ahead.${notesOn(found)}`);
      const said = `: ${count(found.events.length, 'entry', 'entries')}.${notesOn(found)}`;
      try {
        if (instead) return void await keep(found, {}, instead, `Renewed ${instead.name}${said} ${instead.use ? `${USES[instead.use]}.` : 'Only you see it.'}`);
        const wish = found.name || file.name.replace(/\.ics$/i, '').slice(0, 60), taken = new Set([...calendars(), ...entries].map(c => c.name)), id = newId();
        let name = wish;
        for (let n = 2; taken.has(name); n++) name = `${wish} ${n}`;
        await putEvents(id, found.events, indexed(found.events));
        entries.push({ id, file: id, name, read: Date.now(), count: found.events.length, until: found.until, use: '' });
        done.push(`Imported ${name}${said}`);
      } catch (error) { throw new Error(because(`${file.name} was not saved.`, error)); }
    } catch (error) { refused.push(error.message); }
  }
  if (!entries.length) return tell(refused.join(' '), [], true);
  showCalendars();
  return edit({ private: d => { d.calendars.push(...entries); } }, [...refused, ...done, 'Only you see it.'].join(' '), entries.map(c => ['private', 'calendars', c.id]));
}
function pickFile(instead = null) {
  const input = el('input', { type: 'file', accept: '.ics,text/calendar', multiple: !instead, onchange: () => importFiles([...input.files], instead) });
  input.click();
}

// What colleagues get of the calendars: the days off with their names, and for two months, as
// far as the page looks ahead, the busy times, cut to the working hours. Titles stay here,
// except those of days off, because their name is what the owner chose to show. undefined
// while a calendar is still on its way.
function sharedPart() {
  const today = ownerNow().date, far = addDays(today, 60), busy = {}, off = {}, home = [];
  for (const c of calendars().filter(x => x.use)) {
    const days = loaded.get(c.file);
    if (days === 'gone' || days === 'failed') continue;
    if (!(days instanceof Map)) return undefined;
    for (const [date, { whole, timed }] of days) {
      if (date < today || (c.use !== 'off' && (date > far || !(weekOn(date).length || planOn(date).hours)))) continue;
      if (c.use === 'off') { for (const e of whole) if (!(c.skip || []).includes(e.title) && !(off[date] || '').split(', ').includes(e.title)) off[date] = off[date] ? `${off[date]}, ${e.title}` : e.title; continue; }
      if (whole.some(e => e.kind === 'off')) off[date] = off[date] || 'Out of office';
      else if (whole.some(e => e.kind === 'home') && !home.includes(date)) home.push(date);
      const mine = timed.filter(e => e.kind === 'busy' || e.kind === 'off').map(({ from, to }) => ({ from, to }));
      if (whole.some(e => e.kind === 'busy')) mine.push({ from: '00:00', to: '24:00' });
      if (mine.length) (busy[date] = busy[date] || []).push(...mine);
    }
  }
  const out = { busy: {}, off: {}, home: home.sort() };
  for (const date of Object.keys(off).sort()) out.off[date] = off[date];
  for (const date of Object.keys(busy).sort()) {
    const joined = [];
    for (const s of within(busy[date], hoursOn(date)).sort((a, b) => a.from.localeCompare(b.from))) { const last = joined.at(-1); if (last && s.from <= last[1]) last[1] = s.to > last[1] ? s.to : last[1]; else joined.push([s.from, s.to]); }
    if (joined.length) out.busy[date] = joined;
  }
  return Object.keys(out.busy).length || Object.keys(out.off).length || out.home.length ? out : null;
}
// Brings the public page in line with the calendars. It runs with every change to them, so
// that "Colleagues see nothing of it" is true at once, and after every load, for a change of
// hours or a new day. Days that are over are then no reason to save.
function shareCalendars(exact = false) {
  if (!state.calendars || fixing) return;
  for (const c of calendars()) delete strays[c.file];   // Undo may have brought it back
  const next = sharedPart(), now = state.profile.imported;
  if (next === undefined) return;
  const today = exact ? '' : ownerNow().date, ahead = list => Object.fromEntries(Object.entries(list || {}).filter(([date]) => date >= today));
  const current = now && next ? { busy: ahead(now.busy), off: ahead(now.off), home: (now.home || []).filter(date => date >= today) } : now;
  if (JSON.stringify(current || null) !== JSON.stringify(next)) return edit({ profile: d => { if (next) d.imported = next; else delete d.imported; } });
}
const strays = {};
function tendCalendars() {
  if (!state.calendars || jobs.length) return;
  // A file that is not there any more counts as gone in every tab, also where it is still remembered.
  for (const c of calendars()) if (loaded.get(c.file) instanceof Map && !state.calendars.includes(c.file)) loaded.set(c.file, 'gone');
  shareCalendars();
  // A calendar that was removed or renewed is deleted from the disk once Undo is over.
  for (const file of state.calendars) {
    if (calendars().some(c => c.file === file)) continue;
    strays[file] = strays[file] || Date.now();
    if (Date.now() - strays[file] > 12000) { delete strays[file]; call('DELETE', `/api/calendars/${file}`).catch(() => { /* tried again after the next load */ }); }
  }
  fetchCalendars();
  renewDue();
}

// ---------- the schedule ----------

// Everything the owner has on a day, from all calendars, with agreed and requested talks.

// The ways to the office and back, on a day the owner works there: the first ends when the hours
// begin, the second begins when they end. So they follow a start that was corrected on the desk.
// They are private and no working time. A day can have its own minutes, see waysOn; a day that is over
// keeps those of its note.
// What a day that is over was like is only shown if it was noted: nothing is made up.
// The plan of such a day counts until it is noted, which does not happen with the link to Outlook.
const knownDay = date => !!wasOn(date) || date >= ownerNow().date || (!!state.profile.days[date] && !state.cal.on);
const USUAL_WAYS = { to: 60, back: 60 };   // minutes there and back, for a weekday that says nothing else
const usualWays = day => state.private.commute.week[day] || USUAL_WAYS;
const waysOn = date => wasOn(date)?.ways || state.private.commute.days[date] || usualWays(weekday(date));
function trips(date) {
  const work = placeOn(date) === 'office' ? inOrder(hoursOn(date).filter(s => s.kind === 'free')) : [];
  if (!work.length || !knownDay(date)) return [];
  const { to, back } = waysOn(date), begin = minutes(work[0].from), end = Math.max(...work.map(s => minutes(s.to))), { office, home } = state.private.commute;
  return [to > 0 && { side: 'to', begin: begin - to, end: begin, title: 'To the office', arrive: true, href: office && route(home, office, date, begin, true) }, back > 0 && { side: 'back', begin: end, end: end + back, title: 'Back from the office', href: (office || home) && route(office, home, date, end, false) }].filter(Boolean);
}
// A way that crosses midnight stands on both days, on each with its part.
function commutes(date) {
  return [-1, 0, 1].flatMap(n => trips(addDays(date, n)).map(w => ({ ...w, id: `way|${addDays(date, n)}|${w.side}`, on: addDays(date, n), mins: w.end - w.begin, whole: w.begin + n * 1440 >= 0 && w.end + n * 1440 <= 1440, begin: w.begin + n * 1440, end: w.end + n * 1440 })))
    .filter(w => w.end > 0 && w.begin < 1440).map(({ begin, end, title, href, arrive, ...way }) => ({ ...way, from: clockTime(Math.max(0, begin)), to: clockTime(Math.min(1440, end)), title, where: '', kind: 'way', hue: 'own', from_: 'planned here', href, arrive }));
}
// The addresses leave this computer only if the owner opens such a link. Without a start Google
// Maps begins where the computer is.
// The end of the address says when: to arrive by that minute of the day (6e1), or to leave then
// (6e0), in the time of the place (7e2). Google does not document it, but uses it in its own
// links; without it the route would open as well, for the present time.
// The owner's way of travelling (3e) is left out if none was chosen: then all of them are shown.
const route = (from, to, date, minute, arrive, by = state.private.commute.by) => {
  const when = `!2m3!6e${arrive ? 1 : 0}!7e2!8j${Date.parse(`${date}T00:00:00Z`) / 1000 + minute * 60}`;
  return `https://www.google.com/maps/dir/${encodeURIComponent(from)}/${encodeURIComponent(to)}/data=${TRAVEL[by]?.[1] ? `!4m6!4m5${when}!3e${TRAVEL[by][2]}` : `!4m5!4m4${when}`}`;
};
// Ways of travelling: the name, how a tooltip says it, Google's number, and a drawing.
const TRAVEL = {
  '': ['All of them', '', 0, ['path', { d: 'M12 3.25l8.75 8.75L12 20.75 3.25 12z' }], ['path', { d: 'M9.5 14.75V12a1 1 0 0 1 1-1h4M12.75 8.75L15 11l-2.25 2.25' }]],
  car: ['Car', 'by car', 0, ['path', { d: 'M3.75 16.75v-4l2.25-6h12l2.25 6v4zM3.75 12.75h16.5' }], ['circle', { cx: 7.5, cy: 17, r: 1.75 }], ['circle', { cx: 16.5, cy: 17, r: 1.75 }]],
  transit: ['Public transport', 'by public transport', 3, ['path', { d: 'M6.5 4h11A1.75 1.75 0 0 1 19.25 5.75v11.5H4.75V5.75A1.75 1.75 0 0 1 6.5 4zM4.75 11.75h14.5M7.25 17.25V20M16.75 17.25V20M8 14.5h.01M16 14.5h.01' }]],
  walk: ['Walking', 'on foot', 2, ['circle', { cx: 13, cy: 4.25, r: 1.75 }], ['path', { d: 'M12.5 8.5l-1.25 6 3.25 2.75 1 4.25M11.25 14.5l-1.25 3.75-2.75 3.25M12.5 8.5l-3.75 2-.75 3.25M12.5 8.5l2.25 2.75 3.25.75' }]],
  bike: ['Cycling', 'by bicycle', 1, ['circle', { cx: 5.75, cy: 16, r: 3.5 }], ['circle', { cx: 18.25, cy: 16, r: 3.5 }], ['path', { d: 'M5.75 16l4-7.25h5.5L18.25 16M9.75 8.75l3 7.25h-7M12.75 16l2.5-7.25-1-2.5h2.25M8.25 8.75h3' }]]
};
function agenda(date) {
  const whole = [], timed = [], off = dayOff(date);
  if (off) whole.push({ id: `off|${date}`, title: off.label || 'Day off', hue: 'own' });
  for (const t of openTasks()) if (t.deadline === date) whole.push({ id: `task|${t.id}`, title: `Deadline: ${t.text}`, hue: 'own', task: t });
  calendars().forEach((c, i) => {
    const days = loaded.get(c.file), on = days instanceof Map && days.get(date);
    if (!on) return;
    // working: a day off that was unticked in Plan, because the owner works then, or corrected afterwards.
    whole.push(...on.whole.filter(e => !(off && off.label === e.title)).map(e => ({ ...e, id: `cal|${c.id}|${e.id}`, hue: i % HUES, from_: c.name, apart: !!c.apart, free: c.use === 'off', working: c.use === 'off' && ((c.skip || []).includes(e.title) || (!off && !!wasOn(date)?.corrected)) })));
    timed.push(...on.timed.map(e => ({ ...e, id: `cal|${c.id}|${e.id}`, hue: i % HUES, from_: c.name, apart: !!c.apart })));
  });
  for (const a of state.asks) if (a.slot && a.status !== 'no' && a.slot.slice(0, 10) === date) {
    const from = a.slot.slice(11);
    timed.push({ id: `ask|${a.id}`, from, to: clockTime(Math.min(1440, minutes(from) + a.mins)), title: `${a.status === 'done' ? 'Talk with' : 'Asks for a talk:'} ${a.from}`, where: '', kind: a.status === 'done' ? 'busy' : 'maybe', hue: 'own', from_: 'This page' });
  }
  timed.push(...commutes(date));
  return { whole, timed: timed.sort((a, b) => a.from.localeCompare(b.from) || b.to.localeCompare(a.to)) };
}
const eventTip = e => [e.from && (e.from === e.to ? tipTime(e.from) : `${tipTime(e.from)} to ${tipTime(e.to)}`), e.title, e.where, e.from_, { free: 'shown as available', maybe: 'tentative' }[e.kind]].filter(Boolean).join(', ');

const SHORT = 25;   // minutes: a shorter entry is drawn this high, so that its title can be read
// Entries at the same time stand side by side. Gives each its place: column and of how many.
function sideBySide(events) {
  let group = [], end = '';
  const close = () => { const wide = Math.max(0, ...group.map(e => e.column + 1)); for (const e of group) e.columns = wide; group = []; };
  for (const e of events) {
    const last = clockTime(Math.min(1440, Math.max(minutes(e.to), minutes(e.from) + SHORT)));
    if (e.from >= end) { close(); end = ''; }
    let column = 0;
    while (group.some(x => x.column === column && x.last > e.from)) column++;
    Object.assign(e, { column, last });
    group.push(e);
    if (last > end) end = last;
  }
  close();
  return events;
}

// The number of a week as calendars here count it (ISO 8601): it belongs to the year that has
// its Thursday, so 28 December can be in week 53 and 1 January as well.
const weekNumber = date => { const thursday = addDays(weekStart(date), 3); return 1 + Math.floor(daysBetween(`${thursday.slice(0, 4)}-01-01`, thursday) / 7); };

// What kind of day without work it is, for its shading: a holiday comes from a calendar, leave
// was entered by the owner. A holiday within leave stays one, since it takes no day of leave.
// free is a day without working hours, such as the weekend, if the owner has any hours at all.
function restOn(date) {
  // Whole days marked "out of office" in the owner's own calendar are leave, not a holiday.
  const off = calendarOff(date);
  if (off) return off.label === 'Out of office' ? 'leave' : 'holiday';
  if (ownOff(date)) return 'leave';
  if (!knownDay(date) && weekOn(date).length) return '';
  return !hoursOn(date).length && state.profile.week.some(s => s.kind === 'free' && isSlot(s)) ? 'free' : '';
}
const REST = { holiday: ', holiday', leave: ', leave', free: '', '': '' };

let weekAhead = 0;   // which week is shown, counted from this one
// ---------- moving entries ----------

// What the owner planned here can be moved with the mouse, a finger or the arrow keys: the lunch
// break within its day, a deadline to another day of the week. Commutes follow the hours, and what
// comes from a calendar or was agreed with a colleague stays where it is.
//
// Such an entry is a button (class grip). how says what its places are:
//   places()        all it can have now, in order, with the present one
//   at              the present one
//   under(x, y)     the one for a pointer that has moved that far, or null if there is none
//   show(place, x)  shows it there, without changing anything; without a place, as it was
//   say(place)      in words
//   save(place)     moves it
//   ask()           after a click: offers small steps, which works on a phone as well
//   step(place, key) the next place for an arrow key, if they do not all stand in one line
function gripOf(key, label, how, ...children) {
  let start = null, moved = false, place = null, timer = 0, last = null;
  const node = el('button', { type: 'button', class: 'grip', key, 'aria-label': `${label}${label.endsWith('?') ? '' : '.'} The arrow keys move it.` }, el('span', {}, children));
  const says = text => { const live = document.querySelector('.schedule .moves-to'); if (live) live.textContent = text; };
  const preview = (to, x) => { place = to; node.parentNode.classList.toggle('moving', to !== undefined); how.show(to, x); };
  const stop = () => { clearTimeout(timer); timer = 0; start = null; removeEventListener('scroll', follow); preview(undefined); };
  // Where the pointer is now, seen from where it took the entry: the page may have been scrolled meanwhile.
  const follow = () => { const by = { x: last.clientX + scrollX - start.x, y: last.clientY + scrollY - start.y }; preview(how.under(by.x, by.y, last), by); };
  const drop = () => { const to = place; stop(); if (to && to !== how.at) how.save(to); };
  node.addEventListener('pointerdown', event => {
    if (start || event.button || !event.isPrimary || !matchMedia('(min-width: 58.01rem)').matches) return;   // narrower, the days are lists
    // Steps that were taken with the keys are saved first, and the entry is drawn anew: this press ends with that.
    if (timer) { node.setPointerCapture(event.pointerId); moved = true; return drop(); }
    moved = false; start = { x: event.clientX + scrollX, y: event.clientY + scrollY, id: event.pointerId };
    node.setPointerCapture(event.pointerId);
  });
  node.addEventListener('pointermove', event => {
    if (!start || event.pointerId !== start.id) return;
    last = event;
    if (!moved && Math.hypot(event.clientX + scrollX - start.x, event.clientY + scrollY - start.y) < 5) return;
    if (!moved) addEventListener('scroll', follow, { passive: true });
    moved = true;
    follow();
  });
  node.addEventListener('pointerup', event => { if (start && event.pointerId !== start.id) return; if (start && moved) drop(); else start = null; setTimeout(() => { moved = false; }); });   // after the click that follows a drag
  for (const type of ['pointercancel', 'lostpointercapture']) node.addEventListener(type, event => { if (start && event.pointerId === start.id) stop(); });
  node.addEventListener('click', () => { if (moved) return; if (timer) drop(); else how.ask(); });
  node.addEventListener('keydown', event => {
    const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    if ((event.key === 'Escape' || (event.ctrlKey && event.code === 'KeyZ' && timer)) && (start || timer)) { event.preventDefault(); event.stopPropagation(); says('Not moved.'); return stop(); }
    if (!step || event.ctrlKey || event.altKey || event.metaKey || start) return;
    event.preventDefault(); event.stopPropagation();
    const all = how.step ? [] : how.places(), to = how.step ? how.step(timer ? place : how.at, event.key) : all[all.indexOf(timer ? place : how.at) + step];
    if (!to) return says('It cannot go further.');
    if (!timer) requestAnimationFrame(gone);
    clearTimeout(timer);
    timer = setTimeout(drop, 1200);   // several steps are one change, and one Undo
    preview(to); says(how.say(to));
  });
  // Not at once: the browser is still moving the focus, or the page is being drawn anew.
  node.addEventListener('blur', () => { if (timer) setTimeout(() => { if (timer) drop(); }); });
  // Firefox does not say that something lost the keyboard because it was taken out of the page.
  const gone = () => { if (!timer) return; if (node.isConnected) requestAnimationFrame(gone); else drop(); };
  return node;
}

// ---------- the card of an entry ----------

// A click on an entry opens a small card beside it, on a phone at the bottom: with a comment, and
// with what can be set for that kind of entry. It stands apart from the schedule, so a redraw of
// that takes nothing away. A click elsewhere saves, Escape leaves everything as it was.
// what: { title, line, fields: [{ name, label, value, hint, type, min, live(text) }], quick: [text,
//   value of the first field], link, remark: its key, day, from: when a lunch break usually begins,
//   save(values, whether there is a new comment as well, whether the button was pressed) → { private, profile, touched, say } }
// and for planned work: body, a node above the fields, focus, the field for the cursor, or cursor, its name, typed(), true
// if something is typed in the body, yes, the text of the button that saves, always: it also saves if
// nothing was changed, more: [[text, function, properties, true if a typed comment is kept]] further
// or 'all' if everything is saved first] further buttons, next: the key of the entry that has the cursor afterwards, closed() and shown(), called when
// the card goes and comes back.
let card = null;
let pressed = false;   // a card was open when the mouse button went down, so that click only closes it
const unsaved_ = new Map();   // cards that could not be saved while another one was open, by their entry
const showCard = was => { card = was; was.what.shown?.(); document.body.append(was.box); was.box.showPopover(); was.put(); };
function openCard(opener, what) {
  if (card && !leaveCard()) return;
  const key = opener.dataset.key, find = () => { const all = [...document.querySelectorAll('.schedule [data-key], .planned [data-key]')]; return (what.next && all.find(n => n.dataset.key === what.next)) || all.find(n => n.dataset.key === key); }, waiting = unsaved_.get(key);
  if (waiting) { unsaved_.delete(key); return showCard(waiting); }
  const placeOf = n => (n.closest('.sevent') || n).getBoundingClientRect(), opened = placeOf(opener), problem = el('p', { class: 'late', role: 'alert' }), live = el('p', { class: 'meta', 'aria-live': 'polite' });
  const inputs = (what.fields || []).map(f => el('input', { type: f.type || 'text', name: f.name, maxLength: f.type ? undefined : 20, min: f.min, autocomplete: 'off', defaultValue: f.value, placeholder: f.hint, oninput: () => tellLive() }));
  const tellLive = () => { problem.textContent = ''; live.textContent = (what.fields || []).map((f, i) => f.live?.(inputs[i].value)).filter(Boolean).join(' '); };
  const comment = what.remark && el('textarea', { name: 'comment', rows: 2, maxLength: 1000, defaultValue: remarkOf(what.remark), placeholder: 'Only you see this' });
  const box = el('form', { class: 'card', popover: 'manual', role: 'dialog', tabIndex: -1, noValidate: true, 'aria-label': what.title, onsubmit: event => { event.preventDefault(); if (leaveCard(true)) refocus(); } },
    el('h2', {}, what.title), what.line && el('p', { class: 'meta' }, what.line), what.body,
    inputs.length > 0 && el('div', { class: 'edit' }, inputs.map((input, i) => el('label', {}, what.fields[i].label, what.fields[i].steps ? stepped(input, what.fields[i].steps) : input)), (what.quick || []).map(([text, value]) => button(text, () => { inputs[0].value = value; tellLive(); }, { class: 'small' }))), live,
    comment && el('label', { class: 'comment' }, 'Comment', comment), problem,
    el('div', { class: 'actions' }, el('button', { class: 'solid' }, what.yes || 'Save'), button('Cancel', () => { closeCard(); refocus(); }), (what.more || []).map(([text, run, props, keeps]) => button(text, () => {
        if (keeps === 'all') { if (leaveCard()) { run(); refocus(); } return; }   // with everything that was changed
        const said = card.text(); closeCard(); run(); if (keeps && said !== undefined) edit({ private: d => putRemark(d, what.remark, said, what.day) });
        refocus();
      }, props)), what.link && el('a', { class: 'button', href: what.link, target: '_blank', rel: 'noreferrer' }, 'Route')));
  // The cursor goes back to the entry, or to what stands in its place.
  const keyed = k => [...document.querySelectorAll('.schedule [data-key]')].find(n => n.dataset.key === k), refocus = () => (find() || (what.next && keyed(`more:${what.next.replace(':', '|')}`)) || keyed(`plan:${what.day}`) || document.querySelector('.planned button'))?.focus({ preventScroll: true });
  box.addEventListener('keydown', event => {
    event.stopPropagation();   // the keys of the page, such as S, are not meant here
    if (event.key === 'Enter' && event.ctrlKey) { event.preventDefault(); box.requestSubmit(); }
    // Tab goes round in the card.
    const all = [...box.querySelectorAll('input, textarea, button, a')], end = event.shiftKey ? all[0] : all.at(-1);
    if (event.key === 'Tab' && (document.activeElement === end || (event.shiftKey && document.activeElement === box))) { event.preventDefault(); (event.shiftKey ? all.at(-1) : all[0]).focus(); }
  });
  // Beside the entry, on the side with more room, and always whole in the window, also when a long
  // comment makes it higher or the window changes. In a narrow window style.css puts it at the bottom.
  const put = () => {
    if (!box.isConnected) return;
    if (!matchMedia('(min-width: 40.01rem)').matches) { box.style.left = box.style.top = ''; return; }
    const { width, height } = box.getBoundingClientRect(), entry = find() ? placeOf(find()) : opened, right = entry.right + 8 + width <= innerWidth - 16, left = right ? entry.right + 8 : entry.left - 8 - width;
    box.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 16))}px`; box.style.top = `${Math.max(8, Math.min(entry.top, innerHeight - height - 56))}px`;
  };
  new ResizeObserver(put).observe(box);
  card = { box, key, what, problem, refocus, put, changed: () => [...inputs, ...(comment ? [comment] : [])].some(i => i.value !== i.defaultValue) || !!what.typed?.(), values: () => Object.fromEntries(inputs.map(i => [i.name, i.value !== i.defaultValue ? i.value.trim() : undefined])), text: () => comment && comment.value !== comment.defaultValue ? comment.value.trim() : undefined };
  document.body.append(box); box.showPopover(); tellLive(); put();
  if (matchMedia('(pointer: fine)').matches) { const first = what.focus || inputs.find(i => i.name === what.cursor) || inputs[0] || comment, at = inputs.indexOf(first); first?.focus(); if (at >= 0 && !what.fields[at].type) first.select(); } else box.querySelector('h2').scrollIntoView({ block: 'nearest' });
}
function closeCard() { const was = card; card = null; shut = lastPress; was?.box.remove(); was?.what.closed?.(); }
// Saves what was changed and closes the card. False if something in it makes no sense: then it stays.
function leaveCard(byHand = false) {
  if (!card) return true;
  const was = card, { what, problem } = was;
  if (!card.changed() && !(byHand && what.always)) { closeCard(); return true; }
  try {
    const text = card.text(), to = what.save?.(card.values(), text !== undefined, byHand) || {}, own = to.private;
    if (text !== undefined) to.private = d => { if (own) own(d); putRemark(d, what.remark, text, what.day, what.from); };
    if (!to.private && !to.profile) { closeCard(); return true; }
    const saving = edit({ ...(to.private && { private: to.private }), ...(to.profile && { profile: to.profile }) }, to.say || (text ? 'Comment saved. Only you see it.' : 'Comment removed.'), [...(to.touched || []), ...(text !== undefined ? [remarkPath(what.remark)] : [])]);
    closeCard();
    // If it could not be saved, the card comes back with everything that was typed.
    saving.then(okay => { if (okay) return; if (card) unsaved_.set(was.key, was); else showCard(was); });
    return true;
  } catch (error) { problem.textContent = error.message; return false; }
}
// The second click of a double click belongs to the first, which has just opened the card.
let lastPress = { x: 0, y: 0, time: -1e9 }, shut = null, stray = false;   // shut: the press that closed a card
const again = event => event.timeStamp - lastPress.time < 500 && Math.hypot(event.clientX - lastPress.x, event.clientY - lastPress.y) < 6, twice = event => !!card && again(event) && !card.box.contains(event.target);
// And the second click of one that has just closed the card is not meant for what lies below it.
document.addEventListener('click', event => { if (stray && event.detail) { event.preventDefault(); event.stopPropagation(); } stray = false; }, true);
document.addEventListener('pointerdown', event => { stray = !card && shut === lastPress && again(event); pressed = !!card || stray; if (card && !card.box.contains(event.target) && !event.target.closest('#notice') && !twice(event)) leaveCard(); }, true);
document.addEventListener('mousedown', event => { if (twice(event)) event.preventDefault(); lastPress = { x: event.clientX, y: event.clientY, time: event.timeStamp }; }, true);
addEventListener('hashchange', () => leaveCard());   // if something in it makes no sense, it stays open over the other page
addEventListener('resize', () => card?.put());
// Also if the cursor is not in the card at the moment.
document.addEventListener('keydown', event => { if (card && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); const { refocus } = card; closeCard(); refocus(); } }, true);

// Minutes as they are typed, or an error.
function readMinutes(text, name) {
  const mins = readWay(text);
  if (mins < 0) throw new Error(`"${text}" is not a time for ${name}. Write it like 75, 1:15 or 1 h 15.`);
  return mins;
}
const wayName = side => side === 'to' ? 'the way there' : 'the way back';
// The card of one commute. The way there ends when work begins, and the way back begins when it
// ends: that is fixed, and the duration moves the other end. Once the day is over the commute stays
// as it was, and only a comment can be added: see makePast in desk.js for correcting it.
// Like dragging its end. readWay() is in desk.js, which may be loaded after this file.
const WAY_STEPS = { step: 5, read: text => readWay(text), none: '0 min', most: () => 300 };
function wayCard(date, side) {
  const trip = trips(date).find(w => w.side === side), mins = trip.end - trip.begin, fixed = clockTime((side === 'to' ? trip.end : trip.begin) % 1440), when = capital(dayName(date, ownerNow().date)), over = isOver(date);
  return { title: trip.title, line: `${when}. Work ${side === 'to' ? (over ? 'began' : 'begins') : over ? 'ended' : 'ends'} at ${fixed}.${over ? ` It took ${long(mins)}.` : ''}`, remark: `way|${date}|${side}`, day: date, link: trip.href,
    fields: over ? [] : [{ name: side, label: 'Duration', value: long(mins), hint: 'like 75 or 1 h 15', steps: WAY_STEPS, live: text => { const n = readWay(text); return n <= 0 ? n < 0 ? '' : 'No commute: the entry disappears.' : side === 'to' ? `You leave at ${clockTime((trip.end - n + 1440) % 1440)}.` : `You are home at ${clockTime((trip.begin + n) % 1440)}.`; } }],
    save(values, said) {
      if (values[side] === undefined) return {};
      if (said && isOver(date)) return { say: 'The comment is saved. That day is over now, so its commute stays as it is.' };
      return waysChange(date, { [side]: readMinutes(values[side], wayName(side)) });
    } };
}
const isOver = date => date < ownerNow().date;
function waysChange(date, ways) {
  // A card or a drag that began before midnight.
  if (isOver(date)) throw new Error('That day is over now, so its commute stays as it is. The file correct-past-days.bat corrects it.');
  const said = Object.entries(ways).map(([side, mins]) => `${side === 'to' ? 'to the office' : 'back from the office'} ${mins ? long(mins) : 'no commute'}`).join(', ');
  return { private: d => putWays(d, date, ways), touched: waysPaths(date), say: `${capital(dayName(date, ownerNow().date))}: ${said}. Only you see it.` };
}
// Both commutes of a day at the office, also if it has none so far.
function dayCard(date) {
  const now = waysOn(date), value = n => n ? long(n) : '0 min';
  return { title: 'Commute', line: capital(dayName(date, ownerNow().date)), day: date,
    fields: [['to', 'To the office'], ['back', 'Back from it']].map(([name, label]) => ({ name, label, value: value(now[name]), hint: 'like 75', steps: WAY_STEPS })),
    save: values => waysChange(date, Object.fromEntries(Object.entries(values).filter(([, text]) => text !== undefined).map(([side, text]) => [side, readMinutes(text, wayName(side))]))) };
}
function lunchCard(date, old, moves) {
  const e = { ...old, ...(moves && lunchOf(date)[old.nth]) };   // it may have been moved since the schedule was drawn
  const lunch = { from: e.from, to: e.to }, usual = usualLunch(date)[e.nth], mins = minutes(e.to) - minutes(e.from);
  return { title: e.title, line: `${capital(dayName(date, ownerNow().date))}, ${long(mins)}.`, remark: e.id, day: date, from: (usual || lunch).from,
    fields: moves && [{ name: 'from', label: 'Start', value: e.from, hint: 'like 13:15', live: text => { const from = readClock(text); return from ? `Until ${clockTime((minutes(from) + mins) % 1440)}.` : ''; } }], quick: moves && usual && usual.from !== e.from && [[`Usual, ${usual.from}`, usual.from]],
    save({ from }) {
      if (from === undefined) return {};
      const start = readClock(from), to = start && lunchMove(date, lunch, start);
      if (!to) throw new Error(start ? `${start} does not fit: the break lies inside your hours, with work before and after it.` : `"${from}" is not a time. Write it like 13:15.`);
      return { profile: to.change, say: to.say, touched: [['profile', 'days', date]] };
    } };
}
// The key of a break. With several on a day it goes by the usual start, so that a comment stays
// with its own break if another is taken out; if there are not as many as usual, by its own start.
// The break that was the only one keeps its comment: the comment knows when that one begins.
function lunchKey(date, s, nth, count) {
  const usual = usualLunch(date), at = (usual.length === count && usual[nth] || s).from, only = `lunch|${date}`, own = `${only}|${at}`, { remarks } = state.private;
  if (count < 2) return remarks[own] ? own : only;
  return !remarks[own] && remarks[only] && at === (remarks[only].from || (usual[0] || s).from) ? only : own;
}
// ---------- planned work in the schedule ----------

// The time that is being planned while its card is open: { date, from, to }. The schedule shows it.
let draft = null;
const redraft = to => { if (JSON.stringify(to) !== JSON.stringify(draft)) { draft = to; render('schedule'); } };
// What stands in a day already, in minutes. What is shown as available there does not count.
const takenOn = date => [...agenda(date).timed.filter(e => e.kind !== 'free'), ...hoursOn(date).filter(s => s.kind === 'lunch'), ...blocksOn(date)].map(e => [minutes(e.from), minutes(e.to)]).sort((a, b) => a[0] - b[0]);
// The time that a click into a day means: from the quarter of an hour that was clicked, for an hour,
// or up to the next entry or the end of the hours. Nothing that stands there is covered. Without a
// minute it is the first gap of the day, today from now on.
function freeTime(date, minute) {
  const taken = takenOn(date), work = inOrder(hoursOn(date).filter(s => s.kind === 'free')).map(s => [minutes(s.from), minutes(s.to)]), now = ownerNow();
  if (minute === undefined) {
    const first = Math.max(work[0]?.[0] ?? 540, date === now.date ? Math.ceil(minutes(now.time) / 15) * 15 : 0), ends = [first, ...taken.map(t => t[1]), ...work.map(w => w[0])].filter(n => n >= first).sort((a, b) => a - b);
    const open = (n, long) => !taken.some(t => t[0] < n + long && t[1] > n) && (!work.length || work.some(w => w[0] <= n && n + long <= w[1]));
    minute = ends.find(n => open(n, 30)) ?? ends.find(n => open(n, 15)) ?? Math.min(first, 1380);
  }
  const inside = work.find(w => w[0] <= minute && minute < w[1]), begin = Math.min(1425, Math.max(Math.floor(minute / 15) * 15, inside ? inside[0] : 0, ...taken.filter(t => t[1] <= minute).map(t => t[1])));
  const end = Math.min(1440, inside ? inside[1] : 1440, Math.floor((begin + 60) / 15) * 15, ...taken.filter(t => t[0] > begin).map(t => t[0]));
  return { date, from: clockTime(begin), to: clockTime(Math.max(end, begin + 15)) };
}
// Opens the card for new work at that time.
function planAt(at) {
  if (card && !leaveCard()) return;
  redraft(at);
  const opener = document.querySelector('.schedule [data-key=draft]');
  if (opener) openCard(opener, planCard());
}
// The start and the duration of planned work, two fields that every such card has. then is called with
// the time they mean, as far as it makes sense.
const clockOf = text => readClock(text.trim().replace(/^(\d{1,2})(\d\d)$/, '$1:$2'));
const timeFields = (at, then = () => {}, until = 'Until', said = {}, live = (name, text) => { said[name] = text; try { const to = timeOf(at, said.from, said.long); then(to); return to.to; } catch { return ''; } }) => [
  { name: 'from', label: 'Start', value: at.from, hint: 'like 10:15', live: text => { live('from', text); return ''; } },
  { name: 'long', label: 'Duration', value: long(minsOf(at)), hint: 'like 1 h 30', steps: { read: text => readWork(text), none: null, most: () => 1440 - minutes(clockOf(document.querySelector('.card [name=from]')?.value || '') || at.from), empty: () => 60 }, live: text => { const to = live('long', text); return to ? `${until} ${to}.` : ''; } }];
// What is planned for the work, a third field. It follows the duration until the owner enters another
// figure: follow(minutes) fills it in, own(text) says what the owner entered, null for as long as the
// entry is and undefined for nothing.
function planField(mins, whole, length) {
  let auto = long(mins), seen = auto, mine = false;
  return {
    follow(next) {
      const field = document.querySelector('.card [name=plan]');
      if (field) field.placeholder = long(next);   // empty, it is the duration, and says so faintly
      if (!field || !whole) return;
      if (field.value !== seen) mine = field.value !== auto;
      field.defaultValue = auto = long(next);
      if (!mine) field.value = auto;
      seen = field.value;
    },
    own(text) { if (text === undefined || text === auto) return undefined; if (!text) return null; const n = readWork(text); if (!(n > 0 && n <= 1440)) throw new Error(`"${text}" is no time that can be planned. Write it like 45 min or 1 h 30.`); return n; },
    field: { name: 'plan', label: 'Planned', value: auto, hint: long(length), steps: { read: text => readWork(text), none: null, most: () => 1440, empty: () => 60 } }
  };
}
// The time that two such texts mean. Throws what is wrong with them.
function timeOf(at, from = at.from, mins = '') {
  const begin = clockOf(from), many = mins ? readWork(mins) : minsOf(at);
  if (!begin || begin === '24:00') throw new Error(`"${from}" is not a time. Write it like 10:15.`);
  if (!(many > 0)) throw new Error(`"${mins}" is not a duration. Write it like 45 min or 1 h 30.`);
  if (minutes(begin) + many > 1440) throw new Error('That would end after midnight.');
  return { from: begin, to: clockTime(minutes(begin) + many) };
}
// The card for new work. One field finds the open tasks and the assignments that still have hours for
// that month, and what is not among them becomes a new task. Up and Down go through the list, and
// Enter or a click takes the marked one.
function planCard() {
  const day = draft.date, today = ownerNow().date, plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ'), at = draft;
  let list = [], marked = -1, kept = -1, chosen = null, last = at;   // kept: what is marked by the keys or by typing
  const plan_ = planField(minsOf(at), true, minsOf(at));
  const tasks = openTasks().map(taskItem), order = [...tasks.filter(i => i.day).sort(byUrgency(today)), ...tasks.filter(i => !i.day).reverse()];
  const loads = state.private.assignments.filter(a => !hasEnded(a, monthOf(day))).map(a => ({ kind: 'assignment', id: a.id, text: catOf(a).name, more: a.note || '', left: hoursLeft(a, day, undefined, at) })), full = loads.filter(i => i.left !== null && i.left < 15);
  const planned = i => blocks().filter(b => b.item === i.id && b.mins === undefined && !isPast(b)).map(b => b.date).sort()[0];
  const about = i => i.kind === 'assignment' ? (i.left === null ? 'no limit' : `${long(Math.floor(i.left / 5) * 5)} left`) : [i.task.deadline && `due ${dayName(i.task.deadline, today)}`, leftOf(i.task) > 0 && `${long(leftOf(i.task))} to go`, planned(i) && `scheduled ${dayName(planned(i), today)}`].filter(Boolean).join(', ');
  // The mouse marks what it is on. When it leaves the list, on its way to "Schedule it", the mark goes back.
  const box = el('div', { id: 'choices', class: 'choices', role: 'listbox', 'aria-label': 'What to work on', onpointerleave: () => mark(kept, true) });
  const field = el('input', { type: 'text', name: 'what', maxLength: 300, autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-label': 'What to work on', 'aria-controls': 'choices', 'aria-expanded': 'true', 'aria-autocomplete': 'list', placeholder: 'Find a task, or type a new one', oninput: () => { chosen = null; show(); }, onkeydown: event => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && list.length) { event.preventDefault(); mark((marked + (event.key === 'ArrowDown' ? 1 : -1) + list.length + (marked < 0 && event.key === 'ArrowUp' ? 1 : 0)) % list.length); }
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); chosen = list[marked] || null; card.box.requestSubmit(); }
  } });
  const mark = (n, over) => { marked = n; if (!over) kept = n; list.forEach((i, k) => { i.node.setAttribute('aria-selected', String(k === n)); if (k === n && !over) i.node.scrollIntoView({ block: 'nearest' }); }); if (list[n]) field.setAttribute('aria-activedescendant', list[n].node.id); else field.removeAttribute('aria-activedescendant'); };
  const show = () => {
    const text = field.value.trim(), words = plain(text).split(/\s+/).filter(Boolean), fits = i => words.every(w => plain(`${i.text} ${i.more || ''} ${i.task ? catOf(i.task)?.name || '' : ''}`).includes(w));
    const found = order.filter(fits), shown = found.slice(0, text ? 8 : 4), open = loads.filter(i => !full.includes(i) && fits(i)), none = full.filter(fits), plan = text ? readTask(text, today) : null;
    list = [...shown, ...open, ...(plan ? [{ kind: 'new', text, plan }] : [])];
    list.forEach((i, n) => { i.node = el('div', { id: `choice${n}`, class: 'opt', role: 'option', 'aria-selected': 'false', onclick: () => { mark(n); chosen = i; card.box.requestSubmit(); }, onpointermove: () => { if (marked !== n) mark(n, true); } },
      i.kind === 'new' ? [el('strong', {}, 'New task'), el('span', { class: i.plan.bad ? 'late' : 'meta' }, i.plan.bad || explain(i.plan)[1])] : [el('span', {}, i.task && pill(catOf(i.task)), i.text), el('span', { class: 'meta' }, about(i))]); });
    const group = (title, items) => items.length > 0 && el('div', { role: 'group', 'aria-label': title }, el('p', { class: 'meta', 'aria-hidden': 'true' }, title), items.map(i => i.node));
    box.replaceChildren(...[group('Tasks', shown), found.length > shown.length && el('p', { class: 'meta' }, `${found.length - shown.length} more: type a part of the name.`), group('Assignments', open),
      none.length > 0 && el('p', { class: 'meta' }, `No hours left in ${monthName(monthOf(day))}: ${none.map(i => i.text).join(', ')}.`), plan && list.at(-1).node, !list.length && el('p', { class: 'meta' }, 'Type what you want to work on.')].filter(Boolean));
    mark(text ? 0 : -1);
    card?.put();
  };
  show();
  return { title: 'Schedule Work', line: capital(dayName(day, today)), body: el('div', { class: 'choose' }, field, box), focus: field, typed: () => !!field.value.trim(), always: true, yes: 'Schedule it', fields: [...timeFields(at, to => { last = to; plan_.follow(minsOf(to)); if (draft) redraft({ date: day, ...to }); }, 'In the Schedule until'), plan_.field], day,
    // While a mouse button is down nothing is drawn anew, or what is being clicked would be gone.
    closed() { if (held) draft = null; else redraft(null); }, shown() { redraft({ date: day, from: last.from, to: last.to }); },
    save(values) {
      if (isOver(day)) throw new Error('That day is over now.');
      const i = chosen || list[marked]; chosen = null;
      if (!i) { field.focus(); throw new Error('Choose a task or an assignment, or type what to work on.'); }
      if (i.kind === 'new' && i.plan.bad) throw new Error(i.plan.bad);
      let when = timeOf(at, values.from, values.long), cut = '', plan = plan_.own(values.plan) ?? undefined;
      // No more than the month still has for it.
      // What is measured of that time already takes nothing more.
      const begin = minutes(when.from), a = i.kind === 'assignment' && i.left !== null && state.private.assignments.find(x => x.id === i.id), fits = (end, want) => fitsIn(a, { date: day, from: when.from, to: clockTime(end), kind: 'assignment', item: i.id, plan: want });
      if (a && plan !== undefined) {
        // The owner has said how much of it is planned, so only that is less, and not the entry.
        if (!fits(minutes(when.to), plan)) {
          const { counted } = askFor({ date: day, ...when, kind: 'assignment', item: i.id });
          plan = Math.min(plan, Math.max(5, Math.floor(i.left / 5) * 5) + counted);
          while (plan > 5 && !fits(minutes(when.to), plan)) plan -= 5;
          cut = ` Planned is ${long(plan)}: that is all ${i.text} has left in ${monthName(monthOf(day))}${counted ? `, with the ${long(counted)} that counted already` : ''}.`;
        }
      } else if (a && !fits(minutes(when.to))) {
        // The longest that fits, 5 minutes less each time, found by halving: each look goes through the whole month.
        const end_ = Math.floor(minutes(when.to) / 5) * 5; let less = 0, most = Math.max(0, Math.ceil((end_ - begin) / 5) - 1);
        while (less < most) { const n = (less + most) >> 1; if (fits(end_ - n * 5)) most = n; else less = n + 1; }
        const end = end_ - less * 5;
        when = { ...when, to: clockTime(end) }; cut = ` That is all ${i.text} has left in ${monthName(monthOf(day))}.`;
      }
      const id = newId(), fresh = i.kind === 'new' && newTask(i.plan), block = withPlan({ id, date: day, ...when, kind: i.kind === 'assignment' ? 'assignment' : 'task', item: fresh ? fresh.task.id : i.id, text: fresh ? fresh.task.text : i.text }, plan);
      this.next = `job:${id}`;
      return { private: d => { if (fresh) fresh.put(d); d.blocks.push(block); }, touched: [['private', 'blocks', id], ...(fresh ? [['private', 'tasks', fresh.task.id]] : [])],
        say: `${fresh ? 'New task. ' : ''}Scheduled ${onDay(day, today)}, ${when.from} to ${when.to}: ${block.text}.${cut || (block.plan ? ` Planned is ${long(block.plan)}.` : '')} Only you see it.` };
    } };
}
// The card of planned work: its time and what can be done with it, and once it is over the question
// whether it was worked on. Until midnight all of that can still be changed, also the answer.
function jobCard(id) {
  const b = blocks().find(x => x.id === id), today = ownerNow().date, name = nameOf(b), line = `${capital(dayName(b.date, today))}, ${b.from} to ${b.to}, ${long(minsOf(b))}.`, base = { title: name, remark: `job|${id}`, day: b.date, next: `job:${id}` };
  const done = b.mins !== undefined, open = b.date >= today;
  if (done && !open) return { ...base, line: `${line} ${toldOf(b)}` };
  if (done || asksFor(b)) {
    // The field has all that is planned for it, also what counts already, before the answer and after it.
    const had = countedIn(b), figure = figureOf(b), text = mins => mins ? long(mins) : '0 min', whole = !done || allOf(b), over = next => isPast({ ...b, ...next });
    let fill = figure, auto = text(figure), to = null, seen = auto, mine = false;   // to: the time that the fields mean, if it is another one
    const anew = (next, want = ownPlan(b)) => withPlan({ ...b, ...next, mins: undefined, ...(done && { told: b.told || 0 }) }, want), countsIn = next => next ? countedIn(anew(next)) : had;
    // It follows the duration, until the owner says something else. What the page fills in becomes the
    // default of the field, so that everything else in it is what the owner typed.
    const follow = next => {
      to = next.from !== b.from || next.to !== b.to ? next : null;
      const field = document.querySelector('.card [name=mins]');
      if (!field) return;
      // For a time that is still to come it is what the entry will have as its plan again.
      if (field.value !== seen) mine = field.value !== auto;
      fill = !to ? figure : notWorked(b) && over(to) ? askFor(anew(to)).counted : figureOf(anew(to));
      field.defaultValue = auto = text(fill);
      if (!mine) field.value = auto;
      seen = field.value;
    };
    const worked = { name: 'mins', label: 'Planned', value: auto, hint: 'like 45 min', steps: { read: typed => readWork(typed), none: '0 min', most: () => 1440, empty: () => 15 }, live: typed => {
      if (to && !over(to)) return `That time is not over yet, so ${done && b.had ? 'only what was measured counts until you answer again' : done && b.mins ? 'nothing counts until you answer again' : 'it asks again afterwards'}.`;
      const own = typed.trim() && typed.trim() !== auto ? readWork(typed) : undefined;
      if ((!to && own === undefined && done) || (own !== undefined && !(own > 0 && own <= 1440))) return '';
      // After the answer it is what the change will do, also with what others that share time with it have.
      const as = () => { if (!done) { const { counted, cover, offer } = askFor(anew(to || {}, own)); return [counted + cover, offer]; } if (own && own < askFor(anew(to || {}, own)).counted) return []; try { const { after, by, other } = blockChange(id, to || {}, own), x = after.blocks.find(y => y.id === id); return [x.had || 0, x.mins, other && Math.abs(by) >= 3 ? by : 0]; } catch { return []; } };
      const [n, more, by = 0] = as(); if (n === undefined) return '';   // it cannot be that little, or another window has changed it: that is said when it is saved
      // By week changes by something else than the figure: the same is said then, see blockChange.
      const there = to && n !== had, week = by && (there || Math.abs(by - more + b.mins) >= 3) && `By week has ${long(Math.abs(by))} ${by > 0 ? 'more' : 'less'} then.`;
      if (week) return `${there ? `${n ? long(n) : 'Nothing'} of that time counts already. ` : ''}${week}`;
      return there ? `${n ? long(n) : 'Nothing'} of that time counts already${n ? more ? ', so only the rest is added' : ', so nothing more is added' : ''}.` : n ? more ? `${long(more)} of it ${more === 1 ? 'is' : 'are'} added.` : 'Nothing more is added.' : '';
    } };
    return { ...base, line: done ? toldOf(b) : `${line} Worked on it?${hadText(b, false)}`, always: !done, ...(!done && { yes: 'Yes' }), cursor: done ? 'from' : 'mins',
      fields: [...(open ? timeFields(b, follow, 'In the Schedule until') : []), ...(itemOf(b) ? [worked] : [])],
      more: [...(done ? [] : [['No, not worked on it', () => answerBlock(id, 0, to && over(to) ? to : {}, true), {}, true]]), ...(open ? [['Remove', () => dropBlock(id)]] : [])],
      save({ from, long: span, mins: entered }, said, byHand) {
        const next = from === undefined && span === undefined ? null : timeOf(blocks().find(x => x.id === id) || b, from, span), ahead = next && !over(next), none = entered === '';
        if (none && !done && byHand && !ahead) throw new Error('Enter how much time is planned for it, or press "No, not worked on it".');
        const typed = entered || undefined, own = typed !== undefined && typed !== auto, want = own ? readWork(typed) : fill;
        if (want < 0 || want > 1440) throw new Error(`"${typed}" is not a duration. Write it like 45 min or 1 h 30.`);
        const least = own && !ahead ? askFor(anew(next, want)).counted : 0;
        if (ahead && own && !want) throw new Error(`"${typed}" is no time that can be planned. Write it like 45 min or 1 h 30.`);
        if (own && want && want < least) throw new Error(`${long(least)} of that time ${least === 1 ? 'counts' : 'count'} already, from a focus time or another entry, so it cannot be less.`);
        if (done) return next || own || none ? blockChange(id, next || {}, own ? want : none ? minsOf({ ...b, ...next }) : undefined) : {};
        // Another time alone is no answer, and nor is a comment: the question stays.
        return next && (!over(next) || !(byHand || own)) ? blockMove(id, next, ahead && own ? want : ahead && none ? null : undefined) : byHand || own ? blockDone(id, want, next || {}) : {};
      } };
  }
  const plan_ = planField(wantOf(b), b.plan === undefined, minsOf(b));
  return { ...base, line, fields: [...timeFields(b, to => plan_.follow(minsOf(to)), 'In the Schedule until'), plan_.field],
    more: [...(b.date === today ? [['Start', () => startBlock(blocks().find(x => x.id === id)), { title: `Focus on this for ${focusFor(b)} minutes` }, 'all']] : []), ['Remove', () => dropBlock(id)]],
    save({ from, long: span, plan: text }) {
      const plan = plan_.own(text), time = from !== undefined || span !== undefined;
      return time || plan !== undefined ? blockMove(id, time ? timeOf(blocks().find(x => x.id === id) || b, from, span) : {}, plan) : {};   // the other of the two times as it is by now
    } };
}
// What the answer was: on the entry, and as a sentence. had counted already, from a focus time or from
// another entry for the same work at that time. The figure is called planned: it is the time that the
// owner allots to the work, and what By week counts. How long the entry is says the Schedule itself.
const saidOf = b => b.mins || b.in ? `${long(b.mins + (b.had || 0))} planned` : b.had ? `${long(b.had)} counted already` : 'Not worked on';
const toldOf = b => b.in && !b.mins && b.in >= b.had ? `Planned for it: ${long(b.had)}. It is in the hours that you entered for that week in By week, so nothing was added.`
  : b.mins || b.in ? `Planned for it: ${long(b.mins + (b.had || 0))}${b.in ? `, ${long(b.in)} of that in the hours that you entered for that week` : ''}${b.had > (b.in || 0) ? `, ${long(b.had - (b.in || 0))} of that counted already from a focus time or another entry` : ''}. ${b.mins && stillOf(state.private, b, b.mins) < b.mins - 2 ? 'You have typed fewer hours for that week since, and those count.' : `By week counts that${!allOf(b) ? `, not the ${long(minsOf(b))} it takes up in the Schedule.` : isOver(b.date) || !itemOf(b) ? '.' : '. If you change the duration, this changes too, unless you enter another figure.'}`}`
  : b.had ? `${long(b.had)} of this time counted already, from a focus time or another entry, so nothing was added.` : 'Not worked on, so nothing counts.';

function deadlineCard(e) {
  const t = openTasks().find(x => x.id === e.task.id) || e.task, today = ownerNow().date;
  return { title: t.text, line: 'Deadline of a task.', remark: e.id, day: t.deadline, fields: [{ name: 'deadline', label: 'Deadline', type: 'date', value: t.deadline, min: firstDeadline(t) }],
    save({ deadline: day }) {
      if (day === undefined) return {};
      if (!day) throw new Error('Choose a day, or remove the deadline in the form of the task on the desk.');
      if (day < firstDeadline(t)) throw new Error(day < today ? 'That day is over.' : `The task starts ${onDay(t.due, today)}, so its deadline cannot be earlier.`);
      return { private: d => { Object.assign(d.tasks.find(x => x.id === t.id) || {}, { deadline: day }); }, touched: [['private', 'tasks', t.id]], say: `The deadline is ${dayName(day, today)} now.` };
    } };
}
const plainCard = (date, e) => ({ title: e.title, line: [`${capital(dayName(date, ownerNow().date))}${e.from ? `, ${e.from} to ${e.to}` : ''}`, e.where, e.from_].filter(Boolean).join('. '), remark: e.id, day: date });

// The button that opens the card. It lies under the whole entry, so that a click anywhere does it;
// a link in the entry stays above it.
const moreOf = (e, what, name) => el('button', { type: 'button', class: 'more', key: `more:${e.id}`, 'aria-label': e.asks ? name : `${name}. ${e.kind === 'way' && !isOver(e.on) ? 'Duration and comment' : 'Comment'}`, onclick: event => openCard(event.currentTarget, what()) });
const remarkIn = e => { const text = remarkOf(e.id); return text && el('span', { class: 'remark' }, drawing(['path', { d: 'M4 5h16v11.5h-9.5L5.5 20.5v-4H4z' }]), ` ${text}`); };

// The outer end of a commute can be dragged, in steps of five minutes. With the keyboard the same
// is done in the card. perHour: how many pixels an hour is high; show(mins) draws it. The end of
// planned work moves in larger steps, to the full quarter of an hour: snap(mins).
function edgeOf(side, mins, how) {
  const snap = how.snap || (n => Math.round(n / 5) * 5), node = el('span', { class: `edge ${side}`, 'aria-hidden': 'true' });
  let start = null, now = mins;
  const stop = () => { start = null; removeEventListener('keydown', leave, true); node.parentNode?.classList.remove('moving'); };
  const leave = event => { if (event.key === 'Escape' && start) { event.preventDefault(); event.stopPropagation(); stop(); how.show(mins); } };
  node.addEventListener('pointerdown', event => { if (start || event.button || !event.isPrimary) return; start = { y: event.clientY + scrollY, id: event.pointerId }; now = mins; node.setPointerCapture(event.pointerId); addEventListener('keydown', leave, true); });
  node.addEventListener('pointermove', event => {
    if (!start || event.pointerId !== start.id) return;
    const by = (event.clientY + scrollY - start.y) * (side === 'to' ? -1 : 1), next = Math.max(5, Math.min(how.most, how.snap ? 1440 : 300, by ? snap(mins + by / how.perHour() * 60) : mins));
    if (next !== now) { now = next; node.parentNode.classList.add('moving'); how.show(now); }
  });
  node.addEventListener('pointerup', event => { if (!start || event.pointerId !== start.id) return; const to = now; stop(); if (to !== mins) how.save(to); });
  for (const type of ['pointercancel', 'lostpointercapture']) node.addEventListener(type, () => { if (start) { stop(); how.show(mins); } });
  node.addEventListener('dragstart', event => event.preventDefault());
  node.addEventListener('click', event => { event.stopPropagation(); if (now === mins) node.parentNode.querySelector('.more, .grip')?.click(); });
  return node;
}

function renderSchedule() {

  const now = ownerNow(), monday = addDays(weekStart(now.date), 7 * weekAhead), dates = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const days = dates.map(date => ({ date, ...agenda(date), work: knownDay(date) ? hoursOn(date) : [] }));
  const all = days.flatMap(d => [...d.timed, ...d.work, ...blocksOn(d.date), ...(draft?.date === d.date ? [draft] : [])]);
  const start = Math.floor(Math.min(480, ...all.map(s => minutes(s.from))) / 60), end = Math.ceil(Math.max(1080, ...all.map(s => minutes(s.to))) / 60);
  const place = (node, from, to) => { node.style.setProperty('--from', minutes(from) / 60 - start); node.style.setProperty('--long', Math.max(SHORT, minutes(to) - minutes(from)) / 60); return node; };
  const go = n => { weekAhead = n; render('schedule'); }, byHand = matchMedia('(min-width: 58.01rem)').matches ? 'Drag it, or c' : 'C';
  const lunchGrip = (date, e) => {
    const time = el('span', { class: 'stime' }, e.from), lunch = { from: e.from, to: e.to }, day = shortDay(date), until = from => clockTime(minutes(from) + minutes(e.to) - minutes(e.from));
    const places = () => lunchStarts(date, lunch), move = from => moveLunch(date, lunch, from);
    const grip = gripOf(`lunch:${date}:${e.nth}`, `${e.title}, ${day}, ${e.from} to ${e.to}`, {
      at: e.from, places, save: move,
      under: (x, y) => { const want = minutes(e.from) + y / (grip.closest('.scol').clientHeight / ((end - start) * 60)); return places().reduce((best, p) => Math.abs(minutes(p) - want) < Math.abs(minutes(best) - want) ? p : best, e.from); },
      show(from = e.from) { time.textContent = from; grip.parentNode.style.setProperty('--from', minutes(from) / 60 - start); },
      say: from => `${from} to ${until(from)}`,
      ask: () => openCard(grip, lunchCard(date, e, true))
    }, time, ' ', el('strong', {}, e.title), remarkIn(e));
    return grip;
  };
  // Planned work moves to any time of the days shown, from today on, in steps of a quarter of an hour:
  // Up and Down change the time, Left and Right the day.
  const jobGrip = (date, e) => {
    const { block: b } = e, mins = minsOf(b), time = el('span', { class: 'stime' }, e.from), at = `${b.date} ${b.from}`, columns = () => [...grip.closest('.sweek').querySelectorAll('.sday:not(.axis)')], until = from => clockTime(minutes(from) + mins);
    const place_ = (day, minute) => day >= now.date && dates.includes(day) ? `${day} ${clockTime(Math.max(0, Math.min(1440 - mins, minute)))}` : null;
    const grip = gripOf(`job:${b.id}`, `${e.title}, ${shortDay(date)}, ${e.from} to ${e.to}${e.asks ? '. Worked on it?' : e.status ? `. ${e.status}` : ''}`, {
      at, save: to => { const [day, from] = to.split(' '); return moveBlock(b.id, { date: day, from, to: until(from) }); },
      step(to, key) {
        const [day, from] = to.split(' '), n = minutes(from), quarter = key === 'ArrowUp' ? Math.ceil(n / 15) * 15 - 15 : Math.floor(n / 15) * 15 + 15;
        const next = ['ArrowLeft', 'ArrowRight'].includes(key) ? place_(addDays(day, key === 'ArrowLeft' ? -1 : 1), n) : quarter >= 0 && quarter + mins <= 1440 ? place_(day, quarter) : null;
        return next === to ? null : next;
      },
      under(x, y, event) {
        const i = columns().findIndex(c => { const r = c.getBoundingClientRect(); return r.left <= event.clientX && event.clientX < r.right; }), by = y / (grip.closest('.scol').clientHeight / ((end - start) * 60));
        return i < 0 ? null : place_(dates[i], Math.abs(by) < 7.5 ? minutes(b.from) : Math.round((minutes(b.from) + by) / 15) * 15);
      },
      show(to, by) {
        const all = columns(), li = grip.parentNode, [day, from] = to ? to.split(' ') : [b.date, b.from];
        for (const c of all) c.classList.remove('target');
        time.textContent = from; li.style.setProperty('--from', minutes(from) / 60 - start);
        li.style.transform = to || by ? `translateX(${all[dates.indexOf(day)].getBoundingClientRect().left - all[dates.indexOf(b.date)].getBoundingClientRect().left}px)` : '';
        if (to) all[dates.indexOf(day)].classList.add('target');
      },
      say: to => { const [day, from] = to.split(' '); return `${shortDay(day)}, ${from} to ${until(from)}`; },
      ask: () => openCard(grip, jobCard(b.id))
    }, time, ' ', el('strong', {}, e.title), e.status && ' ', e.status && el('span', { class: 'took' }, e.status), remarkIn(e));
    const longer = edgeOf('back', mins, { most: 1440 - minutes(b.from), perHour: () => longer.closest('.scol').clientHeight / (end - start), snap: n => Math.max(15, Math.round((minutes(b.from) + n) / 15) * 15 - minutes(b.from)),
      show(to) { place(longer.parentNode, b.from, clockTime(minutes(b.from) + to)); }, save: to => moveBlock(b.id, { date, from: b.from, to: clockTime(minutes(b.from) + to) }) });
    return [grip, longer];
  };
  // A click into the ground of a day plans work there, for an hour or up to the next entry; pulled with
  // the mouse, for as long as that. A finger only taps, because pulling scrolls the page.
  const sketch = (node, date) => {
    let begun = null, from = 0, to = 0, ghost = null;
    const minuteAt = event => { const r = node.getBoundingClientRect(); return Math.max(0, Math.min(1439, start * 60 + (event.clientY - r.top) / r.height * (end - start) * 60)); }, wide = () => matchMedia('(min-width: 58.01rem)').matches;
    const stop = () => { begun = null; ghost?.remove(); ghost = null; removeEventListener('keydown', leave, true); };
    const leave = event => { if (!node.isConnected) return stop(); if (event.key === 'Escape' && begun !== null) { event.preventDefault(); event.stopPropagation(); stop(); pressed = true; } };   // the click that follows does nothing
    node.addEventListener('pointerdown', event => { if (event.button || !event.isPrimary || event.pointerType === 'touch' || pressed || !wide() || event.target.closest('.sevent')) return; begun = minuteAt(event); node.setPointerCapture(event.pointerId); addEventListener('keydown', leave, true); });
    node.addEventListener('pointermove', event => {
      if (begun === null) return;
      const at = minuteAt(event);
      if (!ghost && Math.abs(at - begun) < 7) return;
      from = Math.floor(Math.min(begun, at) / 15) * 15; to = Math.min(1440, Math.max(from + 15, Math.ceil(Math.max(begun, at) / 15) * 15));
      if (!ghost) node.append(ghost = el('div', { class: 'sevent job draft hue-own ghost' }));
      ghost.textContent = `${clockTime(from)} to ${clockTime(to)}, ${long(to - from)}`; place(ghost, clockTime(from), clockTime(to)); ghost.style.setProperty('--column', 0); ghost.style.setProperty('--columns', 1);
    });
    node.addEventListener('pointerup', () => { if (begun === null) return; const drawn = !!ghost; stop(); if (drawn) { pressed = true; setTimeout(() => planAt({ date, from: clockTime(from), to: clockTime(to) })); } });
    for (const type of ['pointercancel', 'lostpointercapture']) node.addEventListener(type, () => { if (begun !== null) stop(); });
    node.addEventListener('click', event => { if (pressed || !wide() || event.target.closest('.sevent')) return; planAt(freeTime(date, minuteAt(event))); });
    return node;
  };
  const deadlineGrip = e => {
    const { title, task } = e, at = task.deadline, columns = () => [...grip.closest('.sweek').querySelectorAll('.sday:not(.axis)')];
    const grip = gripOf(`deadline:${task.id}`, `${title}, ${shortDay(at)}`, {
      at, places: () => dates.filter(d => d === at || d >= firstDeadline(task)), save: day => moveDeadline(task.id, day),
      under(x, y, event) { const i = columns().findIndex(c => { const r = c.getBoundingClientRect(); return r.left <= event.clientX && event.clientX < r.right; }); return i >= 0 && (dates[i] === at || dates[i] >= firstDeadline(task)) ? dates[i] : null; },
      show(day, by) {
        const all = columns(), own = all[dates.indexOf(at)];
        for (const c of all) c.classList.remove('target');
        grip.parentNode.style.transform = day === undefined ? '' : by ? `translate(${by.x}px, ${by.y}px)` : `translateX(${all[dates.indexOf(day)].getBoundingClientRect().left - own.getBoundingClientRect().left}px)`;
        if (day) all[dates.indexOf(day)].classList.add('target');
      },
      say: day => shortDay(day),
      ask: () => openCard(grip, deadlineCard(e))
    }, title, remarkIn(e));
    return grip;
  };
  // An entry that stays where it is. The outer end of a commute can be dragged until its day is over,
  // the other is fixed.
  const fixed = (date, e) => {
    const name = `${e.title}, ${shortDay(date)}, ${e.from} to ${e.to}${e.asks ? '. Worked on it?' : ''}`, time = el('span', { class: 'stime' }, e.from), took = e.kind === 'way' ? el('span', { class: 'took' }, long(e.mins)) : e.status && el('span', { class: 'took' }, e.status);
    const text = [time, ' ', e.href ? el('a', { href: e.href, target: '_blank', rel: 'noreferrer', ondragstart: event => event.preventDefault(), title: `Shows the route ${[TRAVEL[state.private.commute.by]?.[1], 'in Google Maps'].filter(Boolean).join(' ')}, ${e.arrive ? `to arrive by ${tipTime(e.to)}` : `leaving at ${tipTime(e.from)}`}` }, e.title) : el('strong', {}, e.title), took && ' ', took, e.where && el('span', { class: 'meta' }, ` ${e.where}`), remarkIn(e)];
    const edge = e.kind === 'way' && e.whole && !isOver(e.on) && edgeOf(e.side, e.mins, { most: e.side === 'to' ? minutes(e.to) : 1440 - minutes(e.from), perHour: () => edge.closest('.scol').clientHeight / (end - start),
      show(mins) { const from = e.side === 'to' ? clockTime(minutes(e.to) - mins) : e.from; time.textContent = from; took.textContent = long(mins); place(edge.parentNode, from, e.side === 'to' ? e.to : clockTime(minutes(e.from) + mins)); },
      save: mins => { try { const { private: put, say, touched } = waysChange(e.on, { [e.side]: mins }); edit({ private: put }, say, touched); } catch (error) { tell(error.message, [], true); render('schedule'); } } });
    return [moreOf(e, () => e.kind === 'way' ? wayCard(e.on, e.side) : e.kind === 'lunch' ? lunchCard(date, e, false) : e.block ? jobCard(e.block.id) : plainCard(date, e), name), el('span', { class: 'said' }, text), edge];
  };
  const grid = el('div', { class: 'sweek' }, el('div', { class: 'sday axis', 'aria-hidden': 'true' }, el('div'), el('div', { class: 'scol' }, Array.from({ length: end - start }, (_, i) => el('span', {}, clockTime((start + i) * 60))))),
    days.map(({ date, whole, timed, work }) => {
      const today = date === now.date, rest = restOn(date), line = knownDay(date) && PLACES[placeOn(date)] ? `${PLACES[placeOn(date)]}${deskOn(date) ? `, desk ${deskOn(date)}` : ''}` : '';
      // The lunch break stands among the entries, so that one sees when something is planned over it.
      const lunch = work.filter(s => s.kind === 'lunch').sort((a, b) => a.from.localeCompare(b.from)).map((s, nth, all) => ({ nth, id: lunchKey(date, s, nth, all.length), from: s.from, to: s.to, title: s.label || LUNCH, where: '', kind: 'lunch', hue: 'own', from_: state.profile.days[date]?.lunch?.some(l => l.from === s.from) && !usualLunch(date).some(u => u.from === s.from) ? 'moved on this day' : 'from your usual week', moves: date >= now.date }));
      // Planned work can be moved until its day is over. When its time is over it asks, and then says what it was.
      const jobs = blocksOn(date).map(b => ({ block: b, id: `job|${b.id}`, from: b.from, to: b.to, title: nameOf(b), where: '', kind: 'job', hue: (b.kind === 'task' ? catOf(itemOf(b) || {}) : catOf(itemOf(b) || {}))?.hue ?? 'own', asks: asksFor(b), moves: date >= now.date, from_: b.mins !== undefined ? saidOf(b).toLowerCase() : b.plan !== undefined ? `${long(b.plan)} planned` : 'scheduled here', status: asksFor(b) ? 'Worked on it?' : b.mins !== undefined ? saidOf(b) : b.plan !== undefined ? `${long(b.plan)} planned` : '', look: asksFor(b) ? ' asks' : b.mins === 0 && !b.had ? ' not' : '' }));
      const entries = [...timed, ...lunch, ...jobs, ...(draft?.date === date ? [{ ...draft, id: 'draft', title: 'New', kind: 'job', hue: 'own', where: '', from_: '', draft: true, look: ' draft' }] : [])].sort((a, b) => a.from.localeCompare(b.from) || b.to.localeCompare(a.to));
      return el('section', { class: `sday${today ? ' today' : ''}${date < now.date ? ' gone' : ''}${rest && ` rest ${rest}`}`, 'aria-label': `${shortDay(date)}${REST[rest]}` },
        // In a narrow window the head breaks after the weekday, and not within the date.
        el('div', { class: 'shead' }, el('h3', {}, shortDay(date).slice(0, -showDate(date).length), el('span', { class: 'whole' }, showDate(date)), today && ' ', today && el('span', { class: 'tag' }, 'Today')), line && (placeOn(date) === 'office' && hoursOn(date).length && !isOver(date) ? button(line, event => openCard(event.currentTarget, dayCard(date)), { class: 'placeline', key: `place:${date}`, title: 'Commute of this day' }) : el('p', { class: 'meta' }, line)),
          !isOver(date) && button('+', event => { if (!pressed || !event.detail) planAt(freeTime(date)); }, { class: 'small plan', key: `plan:${date}`, 'aria-label': `Schedule work on ${shortDay(date)}`, title: 'Schedule work on this day' }),
          whole.length > 0 && el('ul', {}, whole.map(e => el('li', { class: `sevent whole hue-${e.hue} ${e.kind || ''}${e.task ? ' moves' : ''}`, title: `${eventTip(e)}${e.task ? `. ${byHand}lick for another day` : ''}` }, e.task ? deadlineGrip(e) : [moreOf(e, () => plainCard(date, e), `${e.title}, ${shortDay(date)}`), el('span', { class: 'said' }, e.title, remarkIn(e))])))),
        // Hours with a gap in them say how long they are together as well.
        (isOver(date) ? node => node : node => sketch(node, date))(el('div', { class: isOver(date) ? 'scol' : 'scol open' }, work.filter(s => s.kind === 'free').map((s, i, hours) => place(el('div', { class: 'swork', 'aria-hidden': 'true', title: `${BLOCKS.free}, ${tipTime(s.from)} to ${tipTime(s.to)}, ${long(minutes(s.to) - minutes(s.from))}${hours.length > 1 ? ` (${long(lengthOf(inOrder(hours)))} in all)` : ''}${isOver(date) ? '' : '. Click to schedule work'}` }), s.from, s.to)),
          entries.length ? el('ul', {}, sideBySide(entries).map(e => { const node = place(el('li', { class: `sevent hue-${e.hue} ${e.kind}${minutes(e.to) - minutes(e.from) < 45 ? ' short' : ''}${e.moves ? ' moves' : ''}${e.look || ''}`, title: `${eventTip(e)}${e.moves ? `. ${byHand}lick ${e.block ? 'to change it' : 'for another time'}` : ''}` }, e.draft ? [el('button', { type: 'button', class: 'more', key: 'draft', 'aria-label': 'New scheduled work' }), el('span', { class: 'said' }, el('span', { class: 'stime' }, e.from), ' ', el('strong', {}, 'New'), el('span', { class: 'took' }, long(minsOf(e))))] : e.moves ? (e.block ? jobGrip(date, e) : lunchGrip(date, e)) : fixed(date, e)), e.from, e.to); node.style.setProperty('--column', e.column); node.style.setProperty('--columns', e.columns); return node; }))
            : !whole.length && el('p', { class: 'snone meta' }, 'Nothing planned.'),
          today && now.time >= clockTime(start * 60) && now.time <= clockTime(end * 60) && place(el('div', { class: 'sline', 'aria-hidden': 'true' }), now.time, now.time))));
    }));
  grid.style.setProperty('--hours', end - start);
  return el('section', { class: 'schedule' },
    // The title changes its length from week to week. The buttons stand in the middle of the
    // line, between two sides of equal width: so they stay under the pointer, however often
    // they are pressed.
    el('h2', {}, el('span', { class: 'title' }, `Week ${weekNumber(monday)} `, el('span', { class: 'dates' }, `${showDate(monday)} to ${fullDate(dates[6])}`)),
      el('span', { class: 'joined' }, button('Earlier', () => go(weekAhead - 1), { class: 'small', key: 'earlier' }), button('This week', () => go(0), { class: 'small', key: 'thisweek', 'aria-pressed': String(weekAhead === 0) }), button('Later', () => go(weekAhead + 1), { class: 'small', key: 'later' })),
      el('span', { class: 'tag' }, 'Only you')),
    grid, el('p', { class: 'sr moves-to', role: 'status' }));
}

let following = false;   // the field for an address is open
// The section folds to its heading, and this browser remembers that.
const showCalendars = () => { memory.shut = memory.shut.filter(k => k !== ':calendars'); remember(); };
function renderCalendars() {
  if (!state.calendars) return el('section', {}, el('h2', {}, 'Calendars'), el('p', { class: 'late' }, OLD_SERVER));
  const list = calendars();
  const change = (c, use, say) => edit({ private: d => { Object.assign(d.calendars.find(x => x.id === c.id) || {}, { use }); } }, say, [['private', 'calendars', c.id, 'use']], 'calendars');
  const shut = memory.shut.includes(':calendars'), old = list.filter(c => freshness(c).late || (c.url && asked_.get(c.url)?.problem)).length;
  const folding = event => { if (event.target.closest('button')) return; memory.shut = [...memory.shut.filter(k => k !== ':calendars'), ...(folds(event) ? [':calendars'] : [])]; remember(); setTimeout(() => render('calendars')); };
  return el('section', { class: 'calendars' }, el('details', { key: 'calendars', open: !shut }, el('summary', { key: 'sumcalendars', onclick: folding },
    // Folded, the heading says if something is wrong with one of them.
    el('h2', {}, el('span', { class: 'title' }, 'Calendars'), el('span', { class: 'meta' }, list.length ? `${count(list.length, 'calendar')}${shut && old ? `, ${old} not up to date` : ''}` : 'none yet'), button('Import a calendar file', () => pickFile(), { class: 'small', key: 'import' }),
      button('Follow a calendar', () => { following = shut || !following; if (shut) showCalendars(); render('calendars'); document.querySelector('.follow input')?.focus(); }, { class: 'small', key: 'follow', 'aria-pressed': String(following && !shut) }))),
    following && el('form', { class: 'follow', onsubmit: async event => {
      event.preventDefault();
      const input = event.target.querySelector('input');
      if (input.value.trim() && await follow(input.value)) { following = false; render('calendars'); document.querySelector('[data-key=follow]')?.focus(); }
    } }, el('label', {}, 'Address of the calendar (https:// or webcal://)', el('input', { type: 'text', maxLength: 2000, autocomplete: 'off', spellcheck: false, key: 'address' })), el('button', { class: 'solid' }, 'Follow'),
      el('p', { class: 'meta' }, `Your own Google calendar: ${GOOGLE_SECRET[0].toLowerCase()}${GOOGLE_SECRET.slice(1)} Whoever has that address can read the calendar, so give it to nobody. It stays on this computer.`),
      el('p', { class: 'meta' }, 'A calendar is fetched again every hour while this page is open.')),
    list.length ? el('ul', {}, list.map((c, i) => {
      const state_ = freshness(c);
      // A closed list would jump to another choice with the arrows, End, Page Down or a letter,
      // and make something public on the way. So the arrows open it, and the others do nothing.
      const use = el('select', { 'aria-label': `What colleagues see of ${c.name}`, key: `${c.id}:use`, onkeydown: event => {
        const { key } = event;
        if (event.ctrlKey || event.altKey || event.metaKey || !(/^(?:Arrow|Page|Home|End)/.test(key) || (key.length === 1 && key !== ' '))) return;
        event.preventDefault();
        if (key.startsWith('Arrow') && use.showPicker) use.showPicker();
      }, onchange: () => change(c, use.value, use.value ? `${USES[use.value]}.` : `Colleagues see nothing of ${c.name}.`) }, Object.entries(USES).map(([v, text]) => el('option', { value: v, defaultSelected: v === (c.use || '') }, text)));
      // Days off are no working time in any case, so there is nothing to choose for them.
      const takes = c.use !== 'off' && el('label', { class: 'tick', title: 'Ticked: its entries are taken off the time you have for tasks with a deadline. Colleagues see no difference.' },
        el('input', { type: 'checkbox', checked: !c.apart, defaultChecked: !c.apart, key: `${c.id}:takes`, onchange: event => { const apart = !event.target.checked;
          edit({ private: d => { Object.assign(d.calendars.find(x => x.id === c.id) || {}, { apart }); } }, apart ? `${c.name} takes no time from your tasks.` : `Entries of ${c.name} take time from your tasks.`, [['private', 'calendars', c.id, 'apart']], 'calendars'); } }), el('span', {}, 'Takes time from tasks'));
      return el('li', { class: 'crow' }, el('span', { class: `swatch hue-${i % HUES}`, 'aria-hidden': 'true' }), el('div', { class: 'grow' }, el('p', { class: 'cname' }, el('strong', {}, c.name),
          c.url ? button('Fetch now', () => renew(c, true), { class: 'small', key: `${c.id}:renew`, 'aria-label': `Fetch ${c.name} now` }) : button('Renew', () => pickFile(c), { class: 'small', key: `${c.id}:renew`, 'aria-label': `Renew ${c.name} from a newer file`, title: 'Pick a newer file of this calendar' })),
        el('p', { class: state_.late ? 'meta late' : 'meta' }, state_.text)),
        takes, use,
        button('Remove', () => edit({ private: d => { d.calendars = d.calendars.filter(x => x.id !== c.id); } }, `${c.name} is removed.`, [['private', 'calendars', c.id]]), { class: 'small', key: `${c.id}:remove`, 'aria-label': `Remove ${c.name}` }));
    })) : el('p', { class: 'meta' }, 'Import the calendars you use, or follow them by their address, and this page shows them together. They stay on this computer, and only you see them.'),
    el('details', { key: 'how' }, el('summary', { key: 'sumhow' }, 'Where do I get such a file?'),
      el('p', {}, el('strong', {}, 'Outlook, classic: '), 'open the calendar, then File, Save Calendar. Under More options choose the dates and Full details.'),
      el('p', {}, el('strong', {}, 'Google Calendar, on a computer: '), 'point to the calendar in the list, More, Settings and sharing, Export calendar.'),
      el('p', {}, el('strong', {}, 'Others: '), 'look for "Export" or "iCalendar (.ics)".'),
      el('p', { class: 'meta' }, 'A file shows the calendar as it was when it was saved, so renew it now and then. Many calendars also have an address: follow that, and it stays up to date. Taken are the last month and the year ahead: titles, places and times, no descriptions and no people.'))));
}

// What is still to come on the day the desk shows, in one line.
function renderComing(date) {
  const now = ownerNow(), { timed, whole } = agenda(date), left = [...whole.filter(e => e.hue !== 'own'), ...timed.filter(e => e.kind !== 'free' && e.kind !== 'way' && (date > now.date || e.to > now.time || e.from >= now.time))];
  return left.length ? el('ul', { class: 'coming', 'aria-label': 'Your calendars, only for you' }, left.slice(0, 6).map(e => el('li', { class: `sevent hue-${e.hue} ${e.kind}`, title: eventTip(e) }, e.from && el('span', { class: 'stime' }, e.from), ' ', el('strong', {}, e.title))),
    left.length > 6 && el('li', { class: 'meta' }, `${left.length - 6} more`)) : null;
}
