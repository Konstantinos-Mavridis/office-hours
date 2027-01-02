'use strict';

// The public page, and what both sides of the site share. The owner's private desk is in
// desk.js, which the server gives to the owner alone.

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WORDS = { free: 'Available', focus: 'Focusing', busy: 'Busy', away: 'Away' };   // the data calls it free
const BLOCKS = { free: 'Available', focus: 'Focus', busy: 'Busy', away: 'Away' };
const LUNCH = 'Lunch break';
const PLACES = { office: 'Office', home: 'Home' };
const OLD = 14;   // days until a work item that nobody touched folds away

// The page exactly as a colleague gets it, for the owner to check.
const guest = location.search === '?as=guest';
// For the owner alone: nothing but the days that are over, to correct them (see makePast in desk.js).
const fixing = location.search === '?correct';

let saved = null;     // the server's last answer
let state = null;     // the same, with the owner's changes that are still being saved
let heard = 0;        // when that answer came
let sends = 0;        // goes up around every save, so an answer from before it is ignored
const jobs = [];      // changes that are still being saved, oldest first
let desk = null;      // the owner's side, once desk.js is here

// ---------- helpers ----------

// Builds an element. Text always goes in as text, never as HTML. key names a control, so
// that keyboard focus finds it again after its part of the page is redrawn.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name === 'key') node.dataset.key = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.flat(2).filter(c => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}
const button = (text, onclick, props = {}) => el('button', { type: 'button', onclick, ...props }, text);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const capital = text => text[0].toUpperCase() + text.slice(1);

// A row of choices joined into one control. They are real radio buttons, so the arrow
// keys work. The current choice is node.value.
function choice(label, name, options, value, onchange) {
  const node = el('fieldset', { class: 'choice' }, el('legend', { class: 'sr' }, label), Object.entries(options).map(([v, text]) =>
    el('label', {}, el('input', { type: 'radio', name, value: v, checked: v === value, defaultChecked: v === value, onchange }), el('span', {}, text))));
  Object.defineProperty(node, 'value', {
    get: () => node.querySelector('input:checked').value,
    set: v => { node.querySelector(`input[value="${v}"]`).checked = true; }
  });
  return node;
}

// The notice at the bottom right of the window. actions are [text, function] pairs, such as Undo.
let noticeTimer;
function tell(text, actions = [], bad = false) {
  const box = document.getElementById('notice');
  const close = () => { box.hidden = true; box.replaceChildren(); };
  const all = bad ? [...actions, ['Close', () => {}]] : actions;
  // The cross puts it away without undoing anything, if it lies on what is needed next.
  box.replaceChildren(el('span', {}, text), ...all.map(([label, run]) => button(label, () => { close(); run(); })), ...(bad ? [] : [button('', close, { class: 'shut', 'aria-label': 'Close', title: 'Close' })]));
  box.className = '';
  box.hidden = false;
  void box.offsetWidth;   // so that the bar begins anew if a notice was still there
  box.className = bad ? 'bad' : actions.length ? 'timed' : '';
  clearTimeout(noticeTimer);
  if (!bad) noticeTimer = setTimeout(close, 8000);
}

async function call(method, path, body, headers = {}) {
  let response;
  try {
    response = await fetch(path, {
      method, signal: AbortSignal.timeout(10000),
      headers: method === 'GET' ? headers : { 'Content-Type': 'application/json', 'X-Status-Site': '1', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    // Without an answer in time, nobody can say whether it was saved.
    if (error.name === 'TimeoutError') throw Object.assign(new Error('No answer in 10 seconds. It may have been saved: look before you try again.'), { unsure: true });
    throw new Error('The site is not answering. The computer it runs on may be off or asleep.');
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(answer.error || `The server answered ${response.status}.`), { status: response.status });
  return answer;
}

// The reason a change did not work, for the line that tells about it.
const because = (what, error) => error.unsure ? error.message : `${what} ${error.message}`;

// ---------- what this browser remembers: a name, the theme, the questions sent from here, and which lists are open ----------

const memory = (() => {
  const empty = { name: '', asks: [], theme: 'auto', look: '', open: [], group: '', shut: [] };
  try { return { ...empty, ...JSON.parse(localStorage.getItem('status-site')) }; } catch { return empty; }
})();
function remember() {
  try { localStorage.setItem('status-site', JSON.stringify(memory)); } catch { /* private window: it lasts until the tab closes */ }
}
// What another tab writes is taken over at once, so two tabs never erase each other's questions.
window.addEventListener('storage', event => { if (event.key === 'status-site' && event.newValue) { Object.assign(memory, JSON.parse(event.newValue)); paintTheme(); render(); } });

// The theme, and light or dark, for whoever looks at the page: nobody else sees a difference.
// Auto follows the computer. style.css has the values of each theme. index.html holds back the
// first paint until this has run, so a page chosen dark does not flash white (older Firefox
// and Safari ignore that).
// The first is what everyone sees who has chosen none, or one that is no longer there.
const LOOKS = { soft: 'Soft', graphite: 'Graphite', paper: 'Paper', clay: 'Clay', aegean: 'Aegean', dusk: 'Dusk', blueprint: 'Blueprint', console: 'Console', poster: 'Poster', clear: 'Clear' };
const LOOK_TIPS = { soft: 'round corners, light lines', graphite: 'quiet greys, compact', paper: 'like a printed page', clay: 'warm earth, round corners', aegean: 'white walls, blue sea', dusk: 'an evening sky in violet', blueprint: 'like a technical drawing', console: 'like a terminal', poster: 'bold, with hard shadows', clear: 'the strongest contrast' };
function paintTheme() {
  if (!Object.hasOwn(LOOKS, memory.look)) memory.look = Object.keys(LOOKS)[0];
  Object.assign(document.documentElement.dataset, { theme: memory.theme, look: memory.look });
  for (const radio of document.querySelectorAll('.foot input')) radio.checked = radio.value === memory[radio.name];
  levelText();
  showLook();
}
// Fonts leave more room above their letters than below, or the other way round, so text in a field
// stands too low or too high. This finds out how much, in em, for the fonts that are really in use;
// style.css evens it out. What counts are the capitals and figures.
const pen = document.createElement('canvas').getContext('2d');
function levelText() {
  const root = document.documentElement, style = getComputedStyle(root);
  for (const font of ['text', 'site']) {
    pen.font = `100px ${style.getPropertyValue(`--${font}`)}`;
    const of = pen.measureText('H');
    root.style.setProperty(`--low-${font}`, ((of.fontBoundingBoxAscent - of.fontBoundingBoxDescent - of.actualBoundingBoxAscent) / 200).toFixed(3));
  }
}
// In a narrow window the themes are a row that is pushed sideways. The chosen one is always whole
// in it, with the one beside it, so that a mouse can go on from there.
function showLook() {
  const row = document.querySelector('.foot .looks'), label = row?.querySelector(':checked')?.parentElement;
  if (!label || row.scrollWidth <= row.clientWidth) return;
  const more = label.offsetWidth + 12, from = label.offsetLeft - more, to = label.offsetLeft + label.offsetWidth + more;
  if (from < row.scrollLeft) row.scrollLeft = from; else if (to > row.scrollLeft + row.clientWidth) row.scrollLeft = to - row.clientWidth;
}
window.addEventListener('resize', showLook);
paintTheme();
// A small drawing in the colour of the text beside it. It says nothing to a screen reader, so
// what carries it needs a name. Each part is a tag and its values.
function drawing(...parts) {
  const draw_ = (tag, values, ...inside) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [name, value] of Object.entries(values)) node.setAttribute(name, value); node.append(...inside); return node; };
  return draw_('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, ...parts.map(([tag, values]) => draw_(tag, values)));
}
const THEMES = {
  auto: ['Auto: follows your computer', ['circle', { cx: 12, cy: 12, r: 8.5 }], ['path', { d: 'M12 3.5a8.5 8.5 0 0 1 0 17z', fill: 'currentColor' }]],
  light: ['Light', ['circle', { cx: 12, cy: 12, r: 4.25 }], ['path', { d: 'M12 1.75v3M12 19.25v3M1.75 12h3M19.25 12h3M4.75 4.75l2.1 2.1M17.15 17.15l2.1 2.1M4.75 19.25l2.1-2.1M17.15 6.85l2.1-2.1' }]],
  dark: ['Dark', ['path', { d: 'M20.25 14.25A8.75 8.75 0 1 1 9.75 3.75a7 7 0 0 0 10.5 10.5z' }]]
};
function makeFoot() {
  const pick = event => { memory[event.target.name] = event.target.value; remember(); paintTheme(); };
  const look = choice('Theme', 'look', LOOKS, memory.look, pick), theme = choice('Light or dark', 'theme', Object.fromEntries(Object.keys(THEMES).map(name => [name, ''])), memory.theme, pick);
  look.classList.add('looks'); theme.classList.add('scheme');
  for (const input of look.querySelectorAll('input')) { input.nextElementSibling.dataset.look = input.value; input.parentElement.title = `${LOOKS[input.value]}: ${LOOK_TIPS[input.value]}. Counts for this browser only.`; }
  for (const input of theme.querySelectorAll('input')) { const [name, ...parts] = THEMES[input.value]; input.setAttribute('aria-label', name); input.parentElement.title = `${name}. Counts for this browser only.`; input.nextElementSibling.append(drawing(...parts)); }
  requestAnimationFrame(showLook);

  return el('footer', { class: 'foot' }, look, theme);
}

// ---------- time, always on the owner's clock ----------

// A moment (milliseconds since 1970) as the date and time on the owner's clock.
const clocks = {};
// Until the owner's desk was opened once the page does not know it, see keepDays, and goes by this computer.
const isZone = name => { try { return !!new Intl.DateTimeFormat('en', { timeZone: name }); } catch { return false; } };
const zoneHere = () => { const name = Intl.DateTimeFormat().resolvedOptions().timeZone; return name && isZone(name) ? name : 'UTC'; }, ownZone = () => state.profile.me.timezone || zoneHere();
// Browsers have different names for the same zone, such as Asia/Calcutta and Asia/Kolkata: what counts is the clock, now and in half a year.
const otherClock = zone => [0, 183].some(days => { const [a, b] = [zone, zoneHere()].map(z => zoned(Date.now() + days * 864e5, z)); return a.date !== b.date || a.time !== b.time; });
function zoned(ms, zone = ownZone()) {
  clocks[zone] = clocks[zone] || new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  const parts = Object.fromEntries(clocks[zone].formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
function ownerNow() { return zoned(Date.now()); }
const utc = date => new Date(`${date}T00:00:00Z`);
const addDays = (date, n) => new Date(utc(date).getTime() + n * 864e5).toISOString().slice(0, 10);
const weekday = date => utc(date).getUTCDay();
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 864e5);
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clockTime = mins => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const tipTime = time => time.replace(/^0(?=\d:)/, '');   // in tooltips: 8:43, and not 08:43
// Whether the month stands before the day, as in "Sep 23", goes by whoever looks: for the owner it is the
// format that Windows has under Region (see server.ps1), for everybody else, and where the year comes first
// there, that of the browser. The names stay English, like the rest of the page.
const browserOrder = (() => { const parts = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric' }).formatToParts(0).map(p => p.type); return parts.indexOf('month') < parts.indexOf('day') ? 'md' : 'dm'; })();
const monthFirst = () => (/^[dm]/.test(state?.dateOrder) ? state.dateOrder : browserOrder)[0] === 'm';
const showDate = date => { const day = utc(date).getUTCDate(), month = words => utc(date).toLocaleString(words, { timeZone: 'UTC', month: 'short' }); return monthFirst() ? `${month('en-US')} ${day}` : `${day} ${month('en-GB')}`; };
const shortDay = date => `${DAYS[weekday(date)].slice(0, 3)}${monthFirst() ? ',' : ''} ${showDate(date)}`;
const withYear = (text, year) => `${text}${monthFirst() ? ',' : ''} ${year}`;   // "23 Sept 2026", "Sep 23, 2026"
const fullDate = date => withYear(showDate(date), date.slice(0, 4));
const long = mins => mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${String(mins % 60).padStart(2, '0')}` : ''}`;

// The owner's clock a number of minutes from now, which can be past midnight.
function later(now, mins) {
  const total = minutes(now.time) + mins;
  return { date: addDays(now.date, Math.floor(total / 1440)), time: clockTime(total % 1440) };
}
// The other way round: a date and time on the owner's clock as a moment. The second pass
// settles times next to a clock change.
function instant(date, time, zone) {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  let ms = wanted;
  for (let i = 0; i < 2; i++) { const z = zoned(ms, zone); ms += wanted - Date.parse(`${z.date}T${z.time}:00Z`); }
  return ms;
}

const dayName = (date, today) => { const gap = daysBetween(today, date); return gap === 0 ? 'today' : gap === 1 ? 'tomorrow' : gap > 1 && gap < 7 ? DAYS[weekday(date)] : gap > 183 ? withYear(shortDay(date), date.slice(0, 4)) : shortDay(date); };
const dayTime = (m, now) => m.date === now.date ? m.time : `${m.date === addDays(now.date, 1) ? 'tomorrow' : shortDay(m.date)}, ${m.time}`;
const atTime = (m, now) => m.date === now.date ? `at ${m.time}` : dayTime(m, now);
const onDay = (date, today) => { const name = dayName(date, today); return /^to/.test(name) ? name : `on ${name}`; };

// ---------- availability ----------

// A stretch between two moments, cut at midnight: { date, from, to } on the owner's clock.
function byDay(from, to) {
  const out = [], end = zoned(to);
  let at = zoned(from);
  for (let n = 0; at.date < end.date && n < 400; n++, at = { date: addDays(at.date, 1), time: '00:00' }) out.push({ date: at.date, from: at.time, to: '24:00' });
  if (at.time < end.time) out.push({ date: at.date, from: at.time, to: end.time });
  return out;
}

// What the Outlook link read, sorted by day on the owner's clock: busy stretches, and
// whole days that are off, busy or spent working elsewhere. A reading older than 18
// hours is not used: the plain schedule is better than an old calendar.
// Calendars the owner imported are private. What colleagues may have of them, times and days
// off, was put into profile.imported by the owner's own page.
function readCalendar() {
  const c = state.calendar, own = state.profile.imported || {};
  const cal = { on: c !== undefined, read: c ? c.read : 0, fresh: false, busy: {}, days: { off: { ...own.off }, busy: {}, home: Object.fromEntries((own.home || []).map(d => [d, true])) } };
  for (const [date, list] of Object.entries(own.busy || {})) cal.busy[date] = [...list];
  if (!c || !(Date.now() - c.read <= 18 * 36e5)) return cal;
  cal.fresh = true;
  for (const d of c.days || []) if (cal.days[d.kind]) cal.days[d.kind][d.day] = true;
  for (const b of c.busy || []) if (b.to > b.from) for (const { date, from, to } of byDay(b.from, b.to)) (cal.busy[date] = cal.busy[date] || []).push([from, to]);
  return cal;
}

// Leave and other days the owner entered, then what a calendar says, such as the one with the
// public holidays.
// What the owner corrected afterwards goes before what a calendar says. Only a day on which they did
// not work is still the holiday that the calendar knows by name.
const calendarOff = date => { const was = wasOn(date), off = was?.corrected ? was.off || (!was.slots.some(s => s.kind === 'free') && desk?.calendarsSay(date).off) : (was ? stillOff(was.off) : state.cal.days.off[date]) || (date < ownerNow().date && desk?.calendarsSay(date).off); return off ? { label: typeof off === 'string' ? off : 'Out of office' } : undefined; };
const ownOff = date => state.profile.daysOff.find(d => d.from && d.from <= date && date <= (d.to || d.from));
// How a day was that is over: the owner's desk noted it while it lasted (see keepDays). Its plan
// is deleted from the public file, calendars forget it, and the usual week may have changed since.
const wasOn = date => { const was = state.private?.was?.[date]; return was && date < ownerNow().date ? was : undefined; };
// The last day that the page noted by itself. One that the owner added later says nothing about the days before it.
const lastNoted = (was = {}, before = '9999') => Object.keys(was).filter(day => day < before && !was[day].added).sort().at(-1);
// A holiday whose tick the owner takes away later on was a working day after all.
const stillOff = names => (names || '').split(', ').filter(name => !(state.private.calendars || []).some(c => c.use === 'off' && (c.skip || []).includes(name))).join(', ');
const dayOff = date => ownOff(date) || calendarOff(date);

// What the owner chose for one very day: { hours: [{ from, to }], place, desk }. What is not
// there follows the usual week. A day off is stronger than any of it, so a desk that was
// booked before a holiday sends nobody there.
const planOn = date => state.profile.days[date] || {};
const isSlot = s => s.from && s.to && s.from < s.to;
const ownHours = date => dayOff(date) ? [] : [planOn(date).hours || []].flat().filter(s => s && isSlot(s));
const weekOn = date => state.profile.week.filter(s => Number(s.day) === weekday(date) && isSlot(s));
// The parts of some slots that lie inside others.
const within = (slots, hours) => slots.flatMap(x => hours.map(h => ({ ...x, from: x.from > h.from ? x.from : h.from, to: x.to < h.to ? x.to : h.to }))).filter(isSlot);

// The slots of a day, plus busy times from the calendar and from agreed talks. Those count
// only inside the day's own hours, so an evening appointment does not put Busy on the sign.
// Hours for that very day replace the usual ones; the week's lunch break and busy times stay,
// as far as they lie inside them. A break has work before and after it: on a day that begins or
// ends with lunch there is none, or the owner would be at lunch and gone for the day at once.
const hoursOn = date => dayOff(date) ? [] : wasOn(date) ? wasOn(date).slots.map(s => ({ label: '', ...s })) : plannedHours(date, planOn(date));
function plannedHours(date, plan) {
  const own = [plan.hours || []].flat().filter(s => s && isSlot(s)).map(({ from, to }) => ({ from, to, kind: 'free', label: '' })), week = weekOn(date);
  // A lunch break that was moved on that day takes the place of the usual one, for as long as there is one and it fits the hours.
  const work = own.length ? own : week.filter(s => s.kind === 'free'), moved = !week.some(s => s.kind === 'lunch') ? [] : [plan.lunch || []].flat().filter(s => s && isSlot(s) && lunchFits(s, work)).map(({ from, to, label }) => ({ from, to, kind: 'lunch', label: label || '' }));
  const usual = moved.length ? [...week.filter(s => s.kind !== 'lunch'), ...moved] : week;
  const all = own.length ? [...own, ...within(usual.filter(s => s.kind !== 'free'), own)] : usual;
  return all.some(s => s.kind === 'free') ? all.filter(s => s.kind !== 'lunch' || isBreak(s, all)) : [];   // a busy time alone makes no working day
}
const lunchFits = (lunch, hours) => hours.some(h => h.from <= lunch.from && lunch.to <= h.to) && isBreak(lunch, hours);
const isBreak = (lunch, slots) => slots.some(s => s.kind === 'free' && s.from < lunch.from) && slots.some(s => s.kind === 'free' && s.to > lunch.to);
// shared: with what the imported calendars show colleagues. The owner's own plan leaves that out
// and asks each calendar itself. In the list it comes first, see readCalendar.
function slotsOn(date, shared = true) {
  const base = hoursOn(date);
  if (!base.length) return [];
  const all = state.cal.busy[date] || [], busy = state.cal.days.busy[date] ? [['00:00', '24:00']] : shared ? [...all] : all.slice((state.profile.imported?.busy?.[date] || []).length);
  for (const t of state.taken) if (t.agreed && t.slot.slice(0, 10) === date) busy.push([t.slot.slice(11), clockTime(Math.min(1440, minutes(t.slot.slice(11)) + t.mins)), true]);
  return [...base, ...within(busy.map(([from, to, talk]) => ({ from, to, kind: 'busy', label: '', talk })), base)];
}

// The status set by hand, as it falls on one day. With an end time it lasts until then.
// Without one it lasts for the rest of its day, so a forgotten "Busy" cannot stay up for weeks.
function byHand(date) {
  const o = state.profile.override;
  if (!o || !o.kind) return null;
  const start = o.set ? zoned(o.set) : { date: o.day || (o.until || '').slice(0, 10), time: '00:00' };
  const end = o.until ? { date: o.until.slice(0, 10), time: o.until.slice(11, 16) } : { date: o.day, time: '24:00' };
  if (date < start.date || date > end.date) return null;
  const from = date === start.date ? start.time : '00:00', to = date === end.date ? end.time : '24:00';
  return from < to ? { from, to, kind: o.kind, label: '' } : null;
}

// A day as stretches that follow each other, each of one kind. What is set by hand wins,
// then busy, then lunch, then the hours; only an agreed talk is stronger than "available" set by
// hand. A gap between stretches means away. The sign, the drawing of the day and the available
// times all come from here, so they cannot disagree.
function stretches(date, shared = true) {
  const key = shared ? date : `${date} own`;
  if (state.days.has(key)) return state.days.get(key);
  const slots = slotsOn(date, shared), hand = byHand(date);
  const all = hand ? [...slots, hand] : slots;
  const edges = [...new Set(all.flatMap(s => [s.from, s.to]))].sort();
  const out = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const covers = s => s.from <= edges[i] && edges[i] < s.to;
    const top = hand && covers(hand) && !(hand.kind === 'free' && slots.some(s => s.talk && covers(s))) ? hand : ['busy', 'lunch', 'free'].map(kind => slots.find(s => s.kind === kind && covers(s))).find(Boolean);
    if (!top) continue;
    // At lunch the owner is away like after work, and it says why.
    const lunch = top.kind === 'lunch', kind = lunch ? 'away' : top.kind, last = out[out.length - 1], label = top.label || (lunch ? LUNCH : '');
    if (last && last.to === edges[i] && last.kind === kind && last.label === label) last.to = edges[i + 1];
    else out.push({ from: edges[i], to: edges[i + 1], kind, label, ...(lunch && { lunch }) });
  }
  state.days.set(key, out);
  return out;
}
const kindAt = (date, time) => (stretches(date).find(s => s.from <= time && time < s.to) || { kind: 'away' }).kind;

// First moment after now at which the kind passes the test, up to 60 days ahead.
function nextMoment(now, test) {
  for (let i = 0; i < 60; i++) {
    const date = addDays(now.date, i);
    // The end of a day is looked at as the start of the next one.
    for (const time of [...new Set(['00:00', ...stretches(date).flatMap(s => [s.from, s.to])])].sort()) {
      if (time !== '24:00' && (i > 0 || time > now.time) && test(kindAt(date, time))) return { date, time };
    }
  }
  return null;
}

// When the owner next looks at questions: 'now', a moment, or null if no available time is listed.
function pickup() {
  const now = ownerNow();
  return kindAt(now.date, now.time) === 'free' ? 'now' : nextMoment(now, kind => kind === 'free');
}

// Where the owner works on a day: the choice made for that very day, else a "working
// elsewhere" day in the calendar, else the weekday's usual place. A day off has none, and nor
// has a weekday without hours.
const usualPlace = date => dayOff(date) ? '' : state.cal.days.home[date] ? 'home' : weekOn(date).some(s => s.kind === 'free') && (state.profile.where || {})[weekday(date)] || '';
const placeOn = date => dayOff(date) ? '' : wasOn(date) ? wasOn(date).place : planOn(date).place || usualPlace(date);
const deskOn = date => placeOn(date) === 'office' ? (wasOn(date) || planOn(date)).desk || '' : '';
// The same in words, for whoever wants to find the owner.
function placeLine(date) {
  const place = placeOn(date), desk_ = deskOn(date), day = onDay(date, ownerNow().date);
  return place === 'office' ? `In the office ${day}${desk_ ? `, desk ${desk_}` : ''}` : place === 'home' ? `Working from home ${day}` : '';
}

// Everything the sign says. note is what the owner wrote, source is where it comes from.
function availability() {
  const now = ownerNow();
  const kind = kindAt(now.date, now.time);
  const hand = byHand(now.date), o = hand && hand.kind === kind && hand.from <= now.time && now.time < hand.to ? state.profile.override : null;
  const next = nextMoment(now, k => k !== kind), read = pickup();
  const time = o && !o.until ? 'for today' : !next ? '' : kind === 'away' ? `back ${atTime(next, now)}` : `until ${dayTime(next, now)}`;
  const off = dayOff(now.date), pause = stretches(now.date).find(s => s.lunch && s.from <= now.time && now.time < s.to);
  // The plain schedule cannot know about a meeting, so then the sign promises less.
  const sure = o || state.cal.fresh, plan = ownHours(now.date).length ? 'my hours for today' : 'my usual hours';
  const say = kind === 'free' ? (sure ? 'Good time to call or message.' : `Available by ${plan}. Call or message.`)
    : pause && !o ? `${pause.label}.` : kind === 'away' && !o ? (off ? `${off.label || 'Day off'}.` : 'Outside working hours.')
    : read ? `Questions are read ${atTime(read, now)}.` : '';
  return {
    kind, time, say, note: o ? o.note || '' : '',
    source: o && o.set ? `Set at ${zoned(o.set).time}` : `From ${plan}${state.cal.fresh ? ` and my calendar, read at ${zoned(state.cal.read).time}` : state.profile.imported ? ' and my calendar' : ''}`
  };
}

// True if a talk of that length fits: the owner is available for all of it, inside the usual
// hours, beside every meeting and lunch, even if "available" was set by hand. It is at least lead
// minutes from now, and nobody has asked for the time. A time that was asked for is gone
// for everybody until the owner turns it down.
function fits(date, time, mins, lead = 30) {
  const from = minutes(time), to = from + mins, soon = later(ownerNow(), lead), plan = slotsOn(date);
  const holds = s => s.kind === 'free' && minutes(s.from) <= from && to <= minutes(s.to);
  if (date < soon.date || (date === soon.date && time < soon.time)) return false;
  if (!plan.some(holds) || plan.some(s => ['busy', 'lunch'].includes(s.kind) && minutes(s.from) < to && from < minutes(s.to))) return false;
  return stretches(date).some(holds) &&
    !state.taken.some(t => t.slot.slice(0, 10) === date && minutes(t.slot.slice(11)) < to && from < minutes(t.slot.slice(11)) + t.mins);
}

// The next available times for a talk, on the half hour, spread over each day.
function openings(mins, days, perDay) {
  const found = [], today = ownerNow().date;
  for (let i = 0; i < 21 && found.length < days; i++) {
    const date = addDays(today, i);
    const times = Array.from({ length: 48 }, (_, n) => clockTime(n * 30)).filter(time => fits(date, time, mins));
    const step = Math.max(1, times.length / perDay);
    if (times.length) found.push({ date, times: Array.from({ length: Math.min(perDay, times.length) }, (_, n) => times[Math.floor(n * step)]) });
  }
  return found;
}

// The sign in one line, for the tab, the strip and the previews.
const signText = a => [WORDS[a.kind] + (a.kind === 'away' && a.time ? ',' : ''), a.time].filter(Boolean).join(' ');

// ---------- drawing a day ----------

// The hours every day is drawn in: from the earliest start to the latest end of the week,
// and of the days ahead that have hours of their own.
function frame() {
  const today = ownerNow().date, end = addDays(today, 14);
  const own = Object.keys(state.profile.days).filter(d => d >= today && d <= end).flatMap(ownHours);
  const all = [...state.profile.week.filter(isSlot), ...own];
  if (!all.length) return [540, 1020];
  return [Math.floor(Math.min(...all.map(s => minutes(s.from))) / 60) * 60, Math.ceil(Math.max(...all.map(s => minutes(s.to))) / 60) * 60];
}

function track(date) {
  const now = ownerNow(), today = date === now.date, [start, end] = frame();
  const place = (node, from, to) => {
    node.style.left = `${(from - start) / (end - start) * 100}%`;
    if (to !== undefined) node.style.width = `${(to - from) / (end - start) * 100}%`;
    return node;
  };
  const node = el('div', { class: 'track' });
  const off = dayOff(date), list = stretches(date).filter(s => minutes(s.to) > start && minutes(s.from) < end);
  if (off && !list.length) node.append(el('span', { class: 'off' }, off.label || 'Day off'));
  for (const s of list) {
    const text = s.kind === 'free' ? [BLOCKS.free, el('i', {}, ` ${s.from} to ${s.to}`)] : s.lunch && s.label === LUNCH ? 'Lunch' : s.label || BLOCKS[s.kind];
    node.append(place(el('div', { class: `block ${s.kind}${today && s.to <= now.time ? ' past' : ''}`, title: `${s.label || BLOCKS[s.kind]}, ${tipTime(s.from)} to ${tipTime(s.to)}${s.kind === 'free' ? `, ${long(minutes(s.to) - minutes(s.from))}` : ''}` }, el('span', {}, text)),
      Math.max(start, minutes(s.from)), Math.min(end, minutes(s.to))));
  }
  const m = minutes(now.time);
  if (today && m >= start && m <= end) node.append(place(el('div', { class: 'now', title: `Now, ${tipTime(now.time)}` }), m));
  return node;
}

function hours() {
  const [start, end] = frame(), node = el('div', { class: 'hours', 'aria-hidden': 'true' });
  for (let m = start; m < end; m += 120) {
    const mark = el('span', {}, clockTime(m).slice(0, 2));
    mark.style.left = `${(m - start) / (end - start) * 100}%`;
    node.append(mark);
  }
  return node;
}

// The day worth showing: today while there is anything left of it, else the next one with hours.
function dayToShow() {
  const now = ownerNow(), [start, end] = frame();
  const drawn_ = date => stretches(date).filter(s => minutes(s.to) > start && minutes(s.from) < end);
  if (drawn_(now.date).some(s => s.kind !== 'away' && s.to > now.time)) return now.date;
  for (let i = 1; i < 60; i++) if (drawn_(addDays(now.date, i)).length) return addDays(now.date, i);
  return now.date;
}

function renderDay() {

  const now = ownerNow(), date = dayToShow(), name = dayName(date, now.date), place = placeOn(date);
  const zone = ownZone(), elsewhere = otherClock(zone);
  // On the desk the owner chooses the place of today right here, so it need not be said twice.
  const where = face === 'desk' && date === now.date && desk.where();
  return el('section', { class: 'day', 'aria-label': 'The day' },
    el('div', { class: 'dayhead' }, el('strong', {}, capital(name)),
      el('span', {}, [name !== shortDay(date) && shortDay(date), where ? '' : place === 'home' ? 'working from home' : place === 'office' ? `in the office${deskOn(date) ? `, desk ${deskOn(date)}` : ''}` : '', elsewhere && `times in ${zone.replaceAll('_', ' ')}`].filter(Boolean).join(', ')),
      where),
    track(date), hours(), face === 'desk' && desk.coming(date));
}

// ---------- the sign ----------

const mark = kind => el('span', { class: `mark ${kind}`, 'aria-hidden': 'true' });
const stale = () => heard > 0 && Math.abs(Date.now() - heard) > 130000;

function renderStatus() {
  const { me } = state.profile, a = availability(), old = stale(), place = placeLine(dayToShow());
  return el('div', { class: 'status' },
    el('p', { class: 'who' }, el('strong', {}, me.name), ' ', me.role, desk && desk.editButton('me')),
    el('h1', {}, el('span', { class: 'word' }, WORDS[a.kind], mark(a.kind)), ' ', el('span', { class: 'until' }, a.time)),
    a.note && el('p', { class: 'say' }, a.note),
    el('p', { class: 'say' }, a.say),
    place && el('p', { class: 'say place' }, place),
    me.contact && el('p', { class: 'say' }, me.contact),
    el('p', { class: 'source' }, old ? `Not up to date: last heard at ${zoned(heard).time}. This follows the usual hours.` : a.source));
}

// The tab's icon has the colour and the mark of the sign, so a pinned tab answers "may I
// interrupt" by itself. A red dot is a new answer, or for the owner a blocking question.
const MARKS = {
  free: ['#6fcfb0', '<circle cx="16" cy="16" r="9"/>'],
  focus: ['#f4b02a', '<path d="M16 5 27 16 16 27 5 16z"/>'],
  busy: ['#7a1733', '<path d="M7 7h18v7H7zM7 18h18v7H7z" fill="#fff"/>'],
  away: ['#e3e8e6', '<path d="M6 13h20v6H6z"/>']
};
let icon = '', spoken = '';
function paintTab() {
  const a = availability(), words = signText(a);
  const fresh = memory.asks.filter(m => m.news).length;
  const alarm = desk ? desk.alarm() : { text: fresh ? `(${fresh}) ` : '', dot: fresh > 0 };
  document.title = desk && fixing ? 'Correcting past days' : `${alarm.text}${words}${desk ? '' : ` - ${state.profile.me.name}`}`;
  const [colour, shape] = MARKS[a.kind];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="3" fill="${colour}"/>${shape}${alarm.dot ? '<circle cx="25" cy="7" r="7" fill="#fff"/><circle cx="25" cy="7" r="5" fill="#d3122e"/>' : ''}</svg>`;
  if (svg !== icon) document.querySelector('link[rel=icon]').href = `data:image/svg+xml,${encodeURIComponent(icon = svg)}`;
  for (const field of document.querySelectorAll('.field')) field.dataset.kind = a.kind;
  document.body.classList.toggle('stale', stale());
  // Screen readers hear a change of the sign once, not every minute.
  if (spoken && spoken !== a.kind) document.getElementById('live').textContent = words;
  spoken = a.kind;
}

// ---------- asking ----------

const COMMON = new Set(['about', 'and', 'any', 'are', 'can', 'could', 'did', 'does', 'for', 'from', 'get', 'has', 'have', 'how', 'its', 'need', 'not', 'our', 'should', 'that', 'the', 'there', 'they', 'this', 'use', 'was', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your']);
// The words of a text without accents or capitals, so that Greek with and without tonos matches.
const wordsOf = text => text.normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || [];

// Questions that share the telling words of what is being typed, best match first. Words
// match from their start: "topic" finds "topics", and "api" does not find "capital".
function similar(text) {
  const telling = [...new Set(wordsOf(text).filter(w => w.length > 2 || (w.length === 2 && w === w.toUpperCase())).map(w => w.toLowerCase().replace(/(?<=\w{3})s$/, '')))].filter(w => !COMMON.has(w));
  if (!telling.length) return [];
  return state.asks.filter(a => a.status !== 'no' && !a.slot).map(ask => {
    const words = wordsOf(`${ask.text} ${ask.reply || ''}`).map(w => w.toLowerCase());
    return { ask, hits: telling.filter(t => words.some(w => w.startsWith(t))).length };
  }).filter(x => x.hits >= Math.min(2, telling.length)).sort((a, b) => b.hits - a.hits || b.ask.created - a.ask.created).slice(0, 3).map(x => x.ask);
}

const when = ms => { const z = zoned(ms), gap = daysBetween(z.date, ownerNow().date); return gap === 0 ? `today at ${z.time}` : gap === 1 ? 'yesterday' : showDate(z.date); };
const planned = ask => ask.due && ask.due >= ownerNow().date ? `Answer planned for ${dayName(ask.due, ownerNow().date)}.` : '';

// What became of a request for a talk, in one line.
const talkLine = ask => `${count(ask.mins, 'minute')} ${atTime({ date: ask.slot.slice(0, 10), time: ask.slot.slice(11) }, ownerNow())}: ${ask.status === 'done' ? 'agreed.' : ask.status === 'open' ? 'not confirmed yet.' : 'does not work.'}`;

// A question with its answer, folded. Everyone's list and the matches use the same drawing.
const answer = (ask, extra) => el('details', { class: 'answer', key: `a${ask.id}` }, el('summary', { key: `sum${ask.id}` }, el('span', {}, ask.text)),
  ask.slot && el('p', { class: 'reply' }, talkLine(ask)), (ask.reply || !ask.slot) && el('p', { class: 'reply' }, ask.reply || planned(ask) || 'Not answered yet.'),
  el('p', { class: 'meta' }, `Asked ${when(ask.created)}`), extra);

// The form stays in place for as long as the page is open, so nothing typed is ever lost
// to a refresh. update() brings the lines around the fields up to date.
let asking = null;   // { date, time } while the form asks for a talk instead of a question
let form = null;
function makeAsk() {
  const title = el('h2');
  const text = el('textarea', { required: true, maxLength: 1000, rows: 2, 'aria-label': 'Your question', oninput: update, onfocus: () => node.classList.add('open') });
  const found = el('div', { class: 'found', 'aria-live': 'polite' });
  const length = choice('How long', 'mins', { 15: '15 minutes', 30: '30 minutes' }, '15', update);
  const urgency = choice('How soon do you need it', 'urgency', { week: 'This week', today: 'Today', now: 'It blocks me' }, 'week', update);
  const expect = el('p', { class: 'meta' });
  const only = el('input', { type: 'checkbox', onchange: update });
  const onlyText = el('span');
  const onlyRow = el('label', { class: 'tick' }, only, onlyText);
  const name = el('input', { required: true, maxLength: 80, autocomplete: 'name', placeholder: 'Your name', 'aria-label': 'Your name', defaultValue: memory.name });
  const send = el('button', { class: 'solid' });
  const back = button('Ask a question instead', () => { asking = null; update(); text.focus(); }, { class: 'text' });
  const problem = el('p', { class: 'late', role: 'alert' });
  let matches = '', sending = false;

  function update() {
    const me = state.profile.me.name || 'me', now = ownerNow(), read = pickup();
    title.textContent = asking ? `Talk ${atTime(asking, now)}` : `Ask ${me}`;
    text.placeholder = asking ? 'What is it about?' : 'Your question. Earlier answers appear as you type.';
    for (const [part, shown] of [[length, asking], [back, asking], [urgency, !asking], [onlyRow, !asking]]) part.hidden = !shown;
    const half = length.querySelector('input[value="30"]'), lost = !!asking && !fits(asking.date, asking.time, 15, 0);
    half.disabled = !!asking && !fits(asking.date, asking.time, 30, 0);
    if (half.disabled) length.value = '15';
    send.disabled = sending || lost;
    send.textContent = asking ? 'Ask for it' : 'Send';
    onlyText.textContent = only.checked ? `Only ${me} and this browser get it. It is not encrypted: no secrets, no client data.` : `Only ${me} should read it`;
    const readers = only.checked ? '' : ' Others can read it, without your name.';
    expect.textContent = lost ? 'That time is gone. Pick another one.' : asking ? `Only ${me} sees who asks and why. The time counts once it is confirmed here.`
      : urgency.value === 'now' ? `Goes to the top and raises an alert if my desk is open.${readers} To be sure, reach me directly.`
      : `${read === 'now' ? 'I am available now and should see it soon.' : read ? `Questions are read ${atTime(read, now)}.` : 'No available time is listed, so an answer may take a while.'}${readers}`;
    // The matches are only drawn again when they change, so an opened answer stays open.
    const hits = asking ? [] : similar(text.value), key = JSON.stringify(hits);
    if (key !== matches) found.replaceChildren(...(hits.length ? [el('h3', {}, 'Asked before'), ...hits.map(a => answer(a))] : []));
    matches = key;
  }

  const node = el('form', { class: 'ask', onsubmit: async event => {
    event.preventDefault();
    if (send.disabled) return;   // Ctrl+Enter pressed twice
    const talk = asking && { slot: `${asking.date}T${asking.time}`, mins: Number(length.value) };
    problem.textContent = '';
    sending = send.disabled = true;
    try {
      const sent = await call('POST', '/api/asks', { from: name.value, text: text.value, urgency: urgency.value, seen: only.checked ? 'me' : 'all', ...talk });
      memory.name = name.defaultValue = name.value.trim();
      if (sent.key) memory.asks.push({ id: sent.id, key: sent.key });
      remember();
      asking = null;
      text.value = '';
      only.checked = false;
      urgency.value = 'week';
      tell('Sent. The answer appears here, in this browser.');
      await load().catch(() => { /* the next refresh shows it */ });
      document.querySelector('.mine')?.focus();
    } catch (error) {
      problem.textContent = `${because('Not sent.', error)} Your text is still here.`;
    } finally {
      sending = false;
      update();
      if (problem.textContent) problem.scrollIntoView({ block: 'nearest' });   // on a phone it would be behind the foot
    }
  }, onkeydown: event => { if (event.key === 'Enter' && event.ctrlKey) { event.preventDefault(); node.requestSubmit(); } } },
    title, text, found, el('div', { class: 'more' }, length, urgency, el('div', { class: 'send' }, name, send), expect, onlyRow, back, problem));

  form = {
    node, update,
    // Opens the form with a text begun, or for a talk at an available time.
    begin(start, talk = null) {
      asking = talk;
      node.classList.add('open');
      if (start) { text.value = text.value.trim() ? `${text.value.trimEnd()}\n${start}` : start; only.checked = true; }
      update();
      text.focus();
      text.setSelectionRange(text.value.length, text.value.length);
      node.scrollIntoView({ block: 'nearest' });
    }
  };
  update();
  node.update = update;
  return node;
}

// What became of the questions sent from this browser: answered ones first, then the newest.
const mineRows = () => memory.asks.map(m => ({ m, ask: state.asks.find(a => a.id === m.id) })).filter(x => x.ask).reverse()
  .sort((a, b) => (a.ask.status === 'open') - (b.ask.status === 'open'));
function renderMine() {
  const now = ownerNow(), read = pickup(), rows = mineRows();
  if (!rows.length) return null;
  const drop = m => { memory.asks = memory.asks.filter(x => x.id !== m.id); remember(); render('mine'); };
  const row = ({ m, ask }) => {
    const slot = ask.slot, open = ask.status === 'open';
    const line = slot ? talkLine(ask) : !open ? '' : planned(ask) || `Not answered yet. ${read === 'now' ? 'I am available now.' : read ? `Questions are read ${atTime(read, now)}.` : ''}`;
    return el('li', { class: open ? '' : 'answered' }, el('p', { class: 'item' }, ask.text), line && el('p', { class: 'meta' }, line), ask.reply && el('p', { class: 'reply' }, ask.reply),
      el('div', { class: 'actions' },
        slot && ask.status === 'done' && button('Calendar file', () => calendarFile(ask), { class: 'small' }),
        open ? button('Take it back', async () => { try { await call('DELETE', `/api/asks/${ask.id}`, undefined, { 'X-Status-Keys': m.key }); drop(m); load(); } catch (error) { tell(error.message, [], true); } }, { class: 'small', key: `back${ask.id}` })
          : button('Got it', () => drop(m), { class: 'small', key: `got${ask.id}` })));
  };
  return el('section', { class: 'mine', tabIndex: -1 }, el('h2', {}, rows.length === 1 ? 'Your question' : 'Your questions'), el('ul', {}, rows.slice(0, 3).map(row)),
    rows.length > 3 && el('p', { class: 'meta' }, `${rows.length - 3} more, shown as these are closed.`));
}

// Marks answers as news until this browser has shown them for a few seconds.
function noteAnswers() {
  const rows = mineRows();
  for (const { m, ask } of rows) {
    const told = ask.status !== 'open' ? `${ask.status}${ask.reply || ''}` : '';
    if (told && told !== m.told) { m.told = told; m.news = true; }
  }
  const seen = rows.slice(0, 3).filter(x => x.m.news).map(x => x.m.id);
  if (seen.length && document.visibilityState === 'visible') setTimeout(() => { for (const m of memory.asks) if (seen.includes(m.id)) delete m.news; remember(); paintTab(); }, 4000);
}

// A talk as a file that Outlook and other calendars open. Nothing is sent anywhere.
function calendarFile(ask) {
  const stamp = ms => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');
  const clean = text => text.replace(/([\\;,])/g, '\\$1').replace(/\r\n?|\n/g, '\\n');
  const from = instant(ask.slot.slice(0, 10), ask.slot.slice(11));
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//status-site//EN', 'BEGIN:VEVENT', `UID:${ask.id}@status-site`, `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(from)}`, `DTEND:${stamp(from + ask.mins * 60000)}`, `SUMMARY:${clean(`${ask.from} and ${state.profile.me.name}`)}`, `DESCRIPTION:${clean(ask.text)}`, 'END:VEVENT', 'END:VCALENDAR'];
  const link = el('a', { href: URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' })), download: 'talk.ics' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

let moreTimes = false;
function renderTalk() {

  const now = ownerNow(), link = state.profile.me.bookingUrl || '';
  if (/^(https?:|mailto:)/i.test(link)) return el('p', { class: 'talk' }, el('strong', {}, 'Need to talk?'), el('a', { class: 'button', href: link, rel: 'noreferrer' }, 'Book a time'));
  if (!state.profile.me.timezone && !desk) return null;   // the owner was never here, so nobody knows on whose clock these times would be
  const days = openings(15, moreTimes ? 5 : 3, moreTimes ? 6 : 2);
  if (!days.length) return null;
  const at = (date, time, text) => button(text, () => form.begin('', { date, time }), { key: `t${date}${time}` });
  if (!moreTimes) {
    return el('p', { class: 'talk' }, el('strong', {}, 'Need 15 minutes?'),
      days.flatMap(d => d.times.map(time => [d.date, time])).slice(0, 3).map(([date, time]) => at(date, time, `${capital(dayName(date, now.date))} ${time}`)),
      button('More times', () => { moreTimes = true; render(); }, { class: 'text', key: 'times' }));
  }
  return el('div', { class: 'talk all' }, days.map(d => el('p', {}, el('strong', {}, shortDay(d.date)), d.times.map(time => at(d.date, time, time)))),
    el('p', {}, button('Fewer times', () => { moreTimes = false; render(); }, { class: 'text', key: 'times' })));
}

// ---------- the lists ----------

// The two forms of the page "Plan": the days themselves, and the usual week they follow,
// which is opened from inside the first.
const PLANNING = ['days', 'hours'];

// A section with its heading, and for the owner a button that edits it in place. One with
// nothing in it is not shown to colleagues at all; the owner sees that it is empty.
function section(key, title, content, text) {
  if (desk && desk.editing === key) return desk.editor(key);
  if (!content && !desk) return null;
  return el('section', {}, el('h2', {}, title, desk && desk.editButton(key, text)), content || el('p', { class: 'meta' }, 'Empty, so colleagues do not see this section.'));
}

function renderWork() {
  const today = ownerNow().date, order = { now: 0, blocked: 1, next: 2 };
  const age = w => w.updated ? daysBetween(w.updated, today) : 0;
  const item = w => el('li', {}, el('p', { class: 'item' }, w.title), w.detail && el('p', {}, w.detail),
    w.column === 'next' ? el('p', { class: 'meta' }, 'Next') : w.column === 'blocked' ? el('p', { class: 'meta' }, el('span', { class: 'late' }, 'Blocked'), ' ', button('I can help', () => form.begin(`I can help with "${w.title}": `), { class: 'small', key: `help${w.id}` }))
      : age(w) > 7 && el('p', { class: 'meta' }, `Updated ${age(w)} days ago`));
  const all = [...state.profile.work].sort((a, b) => order[a.column] - order[b.column]);
  const old = all.filter(w => age(w) > OLD);
  return section('work', 'Working on', all.length > 0 && [el('ul', {}, all.filter(w => age(w) <= OLD).map(item)),
    old.length > 0 && el('details', {}, el('summary', {}, `${old.length} older`), el('ul', {}, old.map(item)))]);
}

function renderOwe() {
  const today = ownerNow().date;
  const rows = state.profile.waiting.filter(w => w.side === 'theirs').sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  return section('waiting', 'Waiting on me', rows.length > 0 && el('ul', {}, rows.map(w => el('li', {}, el('p', {}, el('strong', {}, w.who), ' ', w.what),
    w.due ? el('p', { class: w.due < today ? 'meta late' : 'meta' }, `Promised for ${w.due < today ? showDate(w.due) + ', late' : dayName(w.due, today)}`) : w.since && el('p', { class: 'meta' }, `Since ${showDate(w.since)}`)))));
}

// What others owe the owner is never marked late in public: that would only point a finger.
function renderNeed() {
  if (desk && desk.editing === 'waiting') return null;   // one form edits both lists
  const today = ownerNow().date, rows = state.profile.waiting.filter(w => w.side === 'mine');
  return section('waiting', 'I am waiting on', rows.length > 0 && el('ul', {}, rows.map(w => el('li', {}, el('p', {}, el('strong', {}, w.who), ' ', w.what),
    el('p', { class: 'meta' }, w.due ? `Expected ${w.due < today ? showDate(w.due) : dayName(w.due, today)}` : w.since ? `Since ${showDate(w.since)}` : '')))));
}

function renderWeek() {
  // Five days, or more if later ones of the next two weeks are planned already: a desk that
  // was booked is there to be found.
  const first = dayToShow(), rows = [], planned = Object.keys(state.profile.days).filter(d => d <= addDays(first, 14)).sort().at(-1) || '';
  for (let i = 1; i < 15; i++) {
    const date = addDays(first, i);
    if (rows.length >= 5 && date > planned) break;
    if (stretches(date).length || (dayOff(date) && weekday(date) % 6)) rows.push(date);
  }
  // Days off after the last row: the leave that is planned, and the next holidays on working days.
  // Working days with the same name are one stretch, also over a weekend. The first four of
  // several days or entered by hand are shown, and the next two single days of a calendar.
  const last = rows[rows.length - 1] || first, off = [];
  let run = null;
  for (let i = 0; i < 400; i++) {
    const date = addDays(last, i), day = weekOn(date).length ? dayOff(date) : null;
    if (!weekOn(date).length) continue;
    if (day && run && run.label === day.label) run.to = date;
    else if (day) off.push(run = { label: day.label, from: date, to: date, own: !!day.from }); else run = null;
  }
  const ahead_ = off.filter(d => d.to > last), big = ahead_.filter(d => d.own || d.to !== d.from).slice(0, 4), small = ahead_.filter(d => !d.own && d.to === d.from).slice(0, 2);
  const ahead = ahead_.filter(d => big.includes(d) || small.includes(d)).map(d => d.from === last ? { ...d, from: '' } : d);
  return section('days', 'Next days', [el('div', { class: 'week' }, rows.flatMap(date => [el('span', { class: 'name' }, shortDay(date)), track(date), el('span', { class: 'meta' }, PLACES[placeOn(date)] || '', deskOn(date) && [el('br'), `desk ${deskOn(date)}`])]), rows.length > 0 && [el('span'), hours(), el('span')]),
    ahead.length > 0 && el('p', { class: 'meta' }, 'Days off ahead: ' + ahead.map(d => `${!d.from ? `until ${showDate(d.to)}` : d.to !== d.from ? `${showDate(d.from)} to ${showDate(d.to)}` : showDate(d.from)}${d.label ? ` (${d.label})` : ''}`).join(', '))],
    'Plan');
}

let allAnswers = false;
function renderAnswers() {
  const done = state.asks.filter(a => a.status === 'done' && a.reply && !a.slot && !(a.seen === 'me')).sort((a, b) => b.created - a.created);
  if (!done.length) return null;
  return el('section', {}, el('h2', {}, 'Answered'), (allAnswers ? done : done.slice(0, 5)).map(a => answer(a)),
    done.length > 5 && button(allAnswers ? 'Show fewer' : `All ${done.length} answers`, () => { allAnswers = !allAnswers; render(); }, { class: 'text', key: 'answers' }));
}

const renderTips = () => section('tips', 'How to work with me', state.profile.tips.length > 0 && el('ul', {}, state.profile.tips.map(t => el('li', {}, t.text))));

// ---------- putting it on the page ----------

const box = (id, className) => el('div', { id, class: className });
const FACE = () => [
  el('header', { class: 'field sign' }, el('div', { class: 'wrap' }, box('left'), box('plate', 'plate'))),
  el('main', { class: 'wrap' }, box('top'), box('lists', 'cols'), el('div', { class: 'pair' }, box('wide'), box('side')))];
// Part name -> the box it is in, and what draws it. Parts stand in their box in this order.
const PUBLIC = {
  status: ['left', renderStatus], mine: ['plate', renderMine], ask: ['plate', () => form ? form.node : makeAsk()],
  me: ['top', () => desk && desk.editing === 'me' ? desk.editor('me') : null], day: ['top', renderDay], talk: ['top', renderTalk],
  work: ['lists', renderWork], owe: ['lists', renderOwe], need: ['lists', renderNeed],
  week: ['wide', renderWeek], answers: ['side', renderAnswers], tips: ['side', renderTips]
};
const drawn = new Map();   // part name -> its node on the page, and the HTML that node started as
let face = '';
const HASHES = { public: '#page', schedule: '#schedule', plan: '#plan' };   // the pages of the owner beside the desk

// True while this part of the page holds typed text that is not saved, an open list or an
// open form. A cursor in an empty box does not count: the box is redrawn and gets the
// cursor back. A form that follows is redrawn for as long as nobody has begun to use it.
// Only an open list or calendar holds up a redraw. A browser that cannot tell is asked to be
// careful. A date that is typed in part has no value yet, but is input all the same. A field
// marked data-kept keeps its text by itself, so it does not hold anything up.
const listOpen = active => active.matches('select, input[type=date]') && (!CSS.supports('selector(:open)') || active.matches(':open'));
function typingIn(node) {
  if (node.nodeType !== 1) return false;
  const active = document.activeElement;
  // A form about days (day) is drawn anew on the next morning, also with the cursor in it.
  if (node.matches('.editor')) return !node.follows || node.unsaved() || (node.contains(active) && active.matches('input, select') && (!node.day || node.day === ownerNow().date));
  return (node.contains(active) && listOpen(active)) ||
    [...node.querySelectorAll('input:not([type=checkbox], [type=radio], [data-kept]), textarea')].some(i => i.value !== i.defaultValue || i.validity.badInput);
}

// While a mouse button is down nothing is redrawn, or the button under it would be gone
// before the click arrives.
let held = false;
window.addEventListener('pointerdown', () => { held = true; }, true);
const letGo = () => setTimeout(() => { held = false; render(); });
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, letGo, true);
window.addEventListener('blur', letGo);   // the window only: with capture, every field that loses the cursor would count

// Puts one part of the page in place. It is left alone if it would look the same, or if
// someone is typing in it, unless forced. Open folds and keyboard focus survive a redraw:
// focus goes to the control with the same key, or to the one that took its place.
function draw(name, host, fresh, force) {
  const old = drawn.get(name);
  // The two forms people type in are the same node for as long as the page is open.
  if (fresh && fresh.update) {
    if (fresh.parentNode !== host) host.append(fresh);
    return fresh.update();
  }
  // The day is part of the comparison, so after midnight every button is made anew.
  const node = fresh || document.createComment(name), html = fresh ? ownerNow().date + fresh.outerHTML : '';
  if (!old) host.append(node);
  else {
    if (!force && (held || old.html === html || typingIn(old.node))) return;

    const active = old.node.nodeType === 1 && old.node.contains(document.activeElement) ? document.activeElement : null;
    const reach = part => [...part.querySelectorAll('[data-key]')].filter(k => !k.closest('details:not([open]) > :not(summary)'));   // nothing in a closed fold can take the cursor
    const keys = active ? reach(old.node) : [], at = keys.indexOf(active), { selectionStart: from = null, selectionEnd: to, value: typed } = active || {};
    if (fresh && old.node.nodeType === 1) {
      const open = [...old.node.querySelectorAll('details[open]')].map(d => d.dataset.key || d.querySelector('summary').textContent.replace(/\d+/g, ''));
      for (const d of fresh.querySelectorAll('details')) if (open.includes(d.dataset.key || d.querySelector('summary').textContent.replace(/\d+/g, ''))) d.open = true;
    }
    // A form that is open in a list moves over as it is, with its cursor and a date that is typed
    // by half. For a moment both are on the page: only then can the browser move it unharmed.
    // A table that is wider than a narrow window stays where it was moved to, as long as it is about the same month.
    const aside = new Map(old.node.nodeType === 1 ? [...old.node.querySelectorAll('.weeks')].map(box => [box.dataset.of, box.scrollLeft]) : []);
    old.node.before(node);
    if (fresh) for (const box of fresh.querySelectorAll('.weeks')) if (aside.get(box.dataset.of)) box.scrollLeft = aside.get(box.dataset.of);
    if (fresh && old.node.nodeType === 1) for (const form of old.node.querySelectorAll('[data-form]')) {
      const to = node.querySelector(`[data-form="${form.dataset.form}"]`);
      if (!to) continue;
      if (to.parentNode.moveBefore) to.parentNode.moveBefore(form, to); else to.before(form);
      to.remove();
      form.refresh();
    }
    old.node.remove();
    if (at >= 0 && fresh && !fresh.contains(document.activeElement)) {
      const now = reach(fresh), role = active.dataset.key.split(':')[1], same = now.filter(k => role && k.dataset.key.split(':')[1] === role);
      const place = keys.filter(k => role && k.dataset.key.split(':')[1] === role).indexOf(active);
      // The cursor never goes on in the line of something else by itself: what is typed next would land there.
      const next = now.find(k => k.dataset.key === active.dataset.key) || (active.matches('[data-kept]') ? null : same[Math.min(place, same.length - 1)] || now[Math.min(at, now.length - 1)]);
      next?.focus({ preventScroll: true });
      // In a field the cursor stays where it was, also if the field marks its text when entered.
      if (next?.dataset.key === active.dataset.key && from !== null && next.selectionStart !== null && next.value === typed) next.setSelectionRange(from, to);
    }
  }
  drawn.set(name, { node, html });
}

// Draws the page from state. force names the parts to redraw even if someone is typing in them.
function render(...force) {
  if (!state) return;
  state.days = new Map();
  let next = desk ? desk.face() : 'public';
  if (face && next !== face && desk && desk.unsaved()) {   // an open form with changes keeps its side of the page
    history.replaceState(null, '', HASHES[face] || '#');
    next = face;
  }
  if (next !== face) {
    if (desk) desk.turned(next, face);
    face = next;
    drawn.clear();
    document.body.className = face === 'public' ? 'public-face' : 'desk-face';
    document.getElementById('page').replaceChildren(...(desk ? desk.frame(face) : [guest && location.hostname === 'localhost' && el('p', { class: 'guestbar' }, 'This is exactly what colleagues get. ', el('a', { href: '/' }, 'Back to my desk')), ...FACE()].filter(Boolean)), makeFoot());
    window.scrollTo(0, 0);
  }
  for (const [name, [host, make]] of Object.entries(desk ? desk.parts(face) : PUBLIC)) draw(name, document.getElementById(host), make(), force.includes(name));
  paintTab();
}

// ---------- start ----------

// Fills in what older files do not have, so the rest of the code can rely on it. Items
// without an id get one from their place in the list, which is saved with the next change.
function tidy(next) {
  // A damaged data file, or some other page answering in the site's place, is not our JSON.
  if (!next.profile) throw new Error('The site sent an answer this page cannot read. Its owner should check the files in the data folder.');
  const p = next.profile;
  for (const key of ['week', 'daysOff', 'work', 'waiting', 'tips']) p[key] = p[key] || [];
  p.me = p.me || {};
  for (const [day, place] of Object.entries(p.where || {})) if (place === 'ice') p.where[day] = 'office';   // for a few hours a version cut it short
  p.week = p.week.filter(s => s.kind !== 'focus');   // focus times of the usual week were given up for the lunch break
  // Older files know the place of one day only. Days that are over are dropped when the page
  // is next saved: where someone sat last month is nobody's business.
  p.days = p.days || {};
  if (p.placeToday) p.days[p.placeToday.day] = { place: p.placeToday.place, ...p.days[p.placeToday.day] };
  delete p.placeToday;
  const past = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10), old = p.imported;
  if (old) for (const list of [old.busy = old.busy || {}, old.off = old.off || {}]) for (const day of Object.keys(list)) if (day < past) delete list[day];
  const gone = {};   // the owner's desk still wants to know how long those days were
  // On the owner's desk a plan stays until the day was noted (see keepDays), so that it is never
  // only in the memory of one tab.
  const noted = desk && (lastNoted(next.private?.was) || next.private?.opened), waits = day => noted && day >= noted && day >= addDays(past, -60);
  for (const day of Object.keys(p.days)) if (!/^\d{4}-\d\d-\d\d$/.test(day) || (day < past && !waits(day))) { gone[day] = p.days[day]; delete p.days[day]; }
  // An old server would store a question meant for the owner alone as one for everybody.
  if (!next.taken) throw new Error(OLD_SERVER);
  numbered(p.work, 'w');
  numbered(p.waiting, 'p');
  numbered(p.daysOff, 'd');
  numbered(p.tips, 't');
  if (desk) desk.tidy(next, gone);
  return next;
}
function numbered(list, letter) {
  const used = new Set(list.map(x => x.id));
  list.forEach((x, i) => { if (!x.id) { let id = letter + i; while (used.has(id)) id += 'x'; used.add(x.id = id); } });
}

function show(...force) {
  state = { ...saved, days: new Map() };
  state.cal = readCalendar();   // before the changes: one to a day looks at the calendar
  for (const job of jobs) for (const file of Object.keys(job.parts)) job.parts[file](state[file] = structuredClone(state[file]));
  render(...force);
}

const fetchState = () => call('GET', `/api/state${guest ? '?as=guest' : ''}`, undefined, memory.asks.length ? { 'X-Status-Keys': memory.asks.slice(-40).map(m => m.key).join(',') } : {});

async function load() {
  const round = sends, next = await fetchState();
  if (next.owner && !desk) await loadDesk(next);
  else if (desk && next.calendars && typeof renderSchedule !== 'function') await script('/calendars.js');   // the server was restarted meanwhile
  if (round !== sends) return;   // something was saved while this answer was on its way
  saved = tidy(next);
  heard = Date.now();
  show();
  noteAnswers();
  paintTab();
  if (desk) desk.announce();
  // The desk opens with the cursor in its box, ready for the first thing on the owner's mind.
  if (!opened && face === 'desk' && document.activeElement === document.body) document.getElementById('command').focus();
  opened = true;
}
let opened = false;

const OLD_SERVER = 'The page was updated, but its server is still the old one. Close the server window and double-click start.bat again.';
let deskComing = null;   // two answers can arrive before the script does; it is loaded once
const script = src => new Promise((resolve, reject) => document.head.append(el('script', { src, onload: resolve, onerror: () => reject(new Error('The desk could not be loaded. Load the page again.')) })));
function loadDesk(next) {
  if (!next.rev) throw new Error(OLD_SERVER);
  // An older server does not know the calendars yet. The desk then works without them.
  return deskComing = deskComing || Promise.all([script('/desk.js'), next.calendars ? script('/calendars.js') : null]).then(() => { desk = makeDesk(); }, error => { deskComing = null; throw error; });
}

// If the server cannot be reached, the schedule we already have still tells the time, so
// the page goes on from that, and the sign says that it is not up to date.
let trouble = '', asked = 0;
async function refresh() {
  asked = Date.now();
  try {
    await load();
    if (trouble && document.getElementById('notice').firstChild?.textContent === trouble) document.getElementById('notice').hidden = true;
    trouble = '';
  } catch (error) {
    if (trouble !== error.message) tell(trouble = error.message, [], true);
    if (state) render();
  }
}
// The desk asks every 20 seconds, so a blocking question arrives soon. Others ask every
// minute, and at once when they come back to the tab.
setInterval(() => { if (Math.abs(Date.now() - asked) >= (desk ? 19000 : 59000)) refresh(); else render(); }, 20000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
// Opening or closing a list leaves the page where it is, and the line that was clicked under the
// pointer. By itself the browser would sometimes keep what is below the list in place and scroll
// the page instead, and if the page gets too short for where it stands it would slide down. So it
// keeps its length until that is no longer needed.
let still;
function holdStill() {
  const root = document.documentElement;
  root.style.overflowAnchor = 'none';
  root.style.minHeight = `${scrollY + innerHeight}px`;
  clearTimeout(still);
  still = setTimeout(() => { root.style.overflowAnchor = ''; fitPage(); }, 300);
}
function fitPage() {
  const root = document.documentElement, end = scrollY + innerHeight;
  if (root.style.minHeight) root.style.minHeight = end > document.body.offsetHeight ? `${end}px` : '';
}
document.addEventListener('click', event => { if (event.target.closest?.('summary')) holdStill(); }, true);
window.addEventListener('scroll', fitPage, { passive: true });
window.addEventListener('resize', fitPage);
window.addEventListener('focus', () => { if (Math.abs(Date.now() - asked) > 5000) refresh(); });
window.addEventListener('hashchange', () => render());
refresh();
