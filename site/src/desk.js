'use strict';

// The owner's private side. server.ps1 gives this file, and the data it shows, only to a
// browser on the owner's own computer that opened http://localhost.

// ---------- saving ----------

// A change is a set of functions, one per file, that alter the data they are given. It
// shows at once and is saved behind that, one change after another. If the file was
// changed somewhere else in the meantime, the change is made again on the new data. If it
// cannot be saved, it is taken back and the page says why. Resolves to true if it worked.
let turn = Promise.resolve(), undoLast = null;
function edit(parts, say, touched, ...force) {
  const job = { parts: { ...parts } }, back = touched ? backwards(touched) : null;
  jobs.push(job);
  // A silent change, such as saving a line, leaves an Undo that is still on offer alone.
  if (say) undoLast = back && { job, run: () => edit(back, 'Undone.', null, ...force), until: Date.now() + 8000 };
  if (say) tell(say, back ? [['Undo', undoLast.run]] : []);
  // A change that cannot even be shown must not stay in the queue and block the ones after it.
  try { show(...force); } catch (error) { jobs.splice(jobs.indexOf(job), 1); throw error; }
  if (back) { for (const file of Object.keys(back)) back.record(file, back.start[file], state[file]); job.back = back; }
  // The note of today goes with the change, because the page may be closed the next moment.
  const notes = notesDue(), own = job.parts.private;
  if (notes) job.parts.private = d => { if (own) own(d); addNotes(d, notes); };
  const calendarsToo = !!parts.private && withCalendars();
  const done = turn.then(() => send(job));
  // What colleagues get of the calendars follows every change to them, also one by Undo.
  turn = calendarsToo ? done.then(ok => { if (ok) queueMicrotask(() => shareCalendars(true)); return ok; }) : done;
  return turn;
}

async function send(job) {
  try {
    // The private side goes first. If the second save fails, nothing has become public.
    for (const file of ['private', 'profile']) if (job.parts[file]) await put(job, file, true);
    return true;
  } catch (error) {
    if (undoLast?.job === job) undoLast = null;
    // If Undo was pressed already, there is nothing to take back from a file that was not saved.
    if (!error.unsure) for (const file of Object.keys(job.parts)) job.back?.record(file, saved[file], saved[file]);
    // This notice takes the place of the one that offers to undo a later change.
    tell(because('Not saved.', error), undoLast && Date.now() < undoLast.until ? [['Undo the change after it', undoLast.run]] : [], true);
    return false;
  } finally {
    jobs.splice(jobs.indexOf(job), 1);
    show();
  }
}

async function put(job, file, again) {
  const next = structuredClone(saved[file]);
  job.parts[file](next);
  job.back?.record(file, saved[file], next);   // on newer data the change may do something else to a log
  sends++;
  try {
    const answer = await call('PUT', `/api/${file}`, next, { 'X-Status-Rev': saved.rev[file] });
    saved = { ...saved, [file]: next, rev: { ...saved.rev, [file]: answer.rev } };
    delete job.parts[file];
  } catch (error) {
    if (error.status !== 409 || !again) throw error;
    saved = tidy(await fetchState());
    await put(job, file, false);
  } finally {
    sends++;
  }
}

// Remembers how things are before a change and returns the change that takes it back: this one, and
// nothing else. What another window has changed since stays, also in the same day, task or list.
// touched lists [file, field] for a whole field, [file, field, id] for one item in it, or
// [file, field, id, part] for one part of an item.
function backwards(touched) {
  const parts = {}, start = { private: state.private, profile: state.profile };
  // The same thing twice, or a part of something that is listed as well, is taken back only once.
  const all = touched.filter((p, i) => !touched.some((q, n) => n !== i && q.every((step, k) => step === p[k]) && (q.length < p.length || n < i))).map(([file, key, id, part]) => {
    // A task comes back with its category as it was written, also if that was dropped meanwhile.
    const list = id && !part && Array.isArray(start[file][key]), cat = file === 'private' && list && start.private[key].find(x => x.id === id)?.cat;
    return { file, id, name: part || key, cat, look: cat && structuredClone(start.private.cats?.[cat]), ...spotOf(key, id, part) };
  }).sort((a, b) => (a.name === 'cats') - (b.name === 'cats'));   // the categories last, when it is known who still has one
  let ended = 0;   // the focus time that this change only altered, if another window has ended it since: its sign stays down too
  for (const file of ['private', 'profile']) if (all.some(x => x.file === file)) parts[file] = data => {
    // Another window may have begun a focus time since, and written down the minutes of the one before.
    const r = file === 'private' && all.find(x => x.file === file && x.name === 'running'), on = r && r.get(data), begun = !!on && !same(r.was, r.now) && ![r.was?.set, r.now?.set].includes(on.set);
    if (r) ended = !on && r.now && r.was?.set === r.now.set ? r.now.set : 0;
    // Planned work that was answered: its figures go together with those of the others for the same work on that
    // day. If another window has changed, moved, taken out or answered one of them since, they do not fit any more.
    // What counts already for a "No" can change with its neighbours. If it was an open question before, that is no other answer.
    const ours = file === 'private' ? all.filter(x => x.file === file && x.name === 'blocks') : [], one = (list, id) => list?.find(y => y.id === id);
    const look = (x, list) => { const y = one(list, x.id); return y && [y.date, y.from, y.to, y.mins, y.no && one(x.was, x.id)?.mins === undefined ? '' : y.had, y.in, y.no].join(); };
    const counted = ours.some(x => [x.was, x.now].some(list => one(list, x.id)?.mins !== undefined) && look(x, x.was) !== look(x, x.now));
    const with_ = y => ours.some(x => [x.was, x.now].some(list => { const z = one(list, x.id); return z?.date === y.date && (sameWork(z, y) || (!!loadOf(z) && loadOf(z) === loadOf(y))); }));
    const lost = counted && (ours.some(x => look(x, x.get(data)) !== look(x, x.now)) || data.blocks.some(y => y.mins !== undefined && !ours.some(x => x.id === y.id) && one(ours[0].now, y.id)?.mins === undefined && with_(y)));
    if (lost) queueMicrotask(() => tell(CHANGED, [], true));
    for (const x of all) if (x.file === file && !(lost && ['blocks', 'log', 'elsewhere'].includes(x.name)) && !(ended && x.name === 'override' && x.was?.set === ended)) takeBack(x, data, begun);
  };
  // Not a part of the data: how things were before and after the change. It is noted when the change is
  // shown, and again when it is saved, because then the data may be newer.
  Object.defineProperty(parts, 'record', { value: (file, before, after) => { for (const x of all) if (x.file === file) Object.assign(x, { was: structuredClone(x.get(before)), now: structuredClone(x.left ? x.left(before, after) : x.get(after)), seen: x.cat && structuredClone(after.cats?.[x.cat]) }); } });
  Object.defineProperty(parts, 'start', { value: start });
  return parts;
}
function takeBack(x, data, begun) {
  if (x.look) { const look = data.cats?.[x.cat]; data.cats = { ...data.cats, [x.cat]: structuredClone(look && x.seen ? undone(x.look, x.seen, look) : x.look) }; }
  const here = x.get(data);
  if (same(here, x.now) && !begun) return x.set(data, structuredClone(x.was));
  const usual = x.usual?.(data), next = undone(...[x.was, x.now, here].map(value => value === undefined ? usual : value), x.name, begun);
  x.set(data, structuredClone(usual && same(next, usual) ? undefined : x.fit ? x.fit(next, x.was, here) : next));
}
// What something is without one change: was and now are how it was before and after that, here is how
// it is by now. If the very same thing was changed again since, it becomes what it was before. begun:
// another focus time runs by now, so the minutes that were written down before it stay.
const isMap = x => !!x && typeof x === 'object' && !Array.isArray(x), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function undone(was, now, here, name, begun) {
  if (same(was, now) || same(here, was) || (begun && ['log', 'elsewhere', 'ran', 'ahead'].includes(name))) return here;
  // A status and a focus time are one thing each, known by when they were set. One that another window
  // has set since goes on, and one that was only altered here and ended there stays ended.
  if (['override', 'running'].includes(name)) {
    const altered = !!was && was.set === now?.set;
    if (here ? ![was?.set, now?.set].includes(here.set) : altered) return here;
    if (!altered) return was;
  }
  if ((same(here, now) && !(begun && here && typeof here === 'object')) || name === 'need') return was;   // what a task still needs is said for one moment
  if (was === undefined && Array.isArray(now) && Array.isArray(here)) { const out = undone([], now, here, name, begun); return out.length ? out : undefined; }
  const three = [was, now, here], lists = three.every(Array.isArray), each = lists && three.flat();
  // Of a log of minutes only what the change added is taken off again.
  if (['log', 'elsewhere'].includes(name) && !three.some(Array.isArray)) return added(here, Object.fromEntries([...new Set([was, now].flatMap(log => Object.keys(log || {})))].map(day => [day, (was?.[day] || 0) - (now?.[day] || 0)]).filter(([, mins]) => mins)));
  if (three.every(isMap)) {
    const out = { ...here };
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) { const value = undone(was[key], now[key], here[key], key, begun); if (value === undefined) delete out[key]; else out[key] = value; }
    // The first and the last day of a leave belong together, and so do day, begin and end of planned work.
    const when = x => [x.date, x.from, x.to];
    if ('from' in was && 'to' in was && !same(when(was), when(now))) Object.assign(out, { from: was.from, to: was.to, ...('date' in was && { date: was.date }) });
    return out;
  }
  if (lists && each.every(x => typeof x === 'string')) return [...here.filter(x => was.includes(x) || !now.includes(x)), ...was.filter(x => !now.includes(x) && !here.includes(x))];
  if (lists && each.every(x => x?.id)) {
    const find = (list, id) => list.find(x => x.id === id), out = here.filter(x => find(was, x.id) || !find(now, x.id)).map(x => find(was, x.id) && find(now, x.id) ? undone(find(was, x.id), find(now, x.id), x, '', begun) : x);
    // What the change took out goes back behind the one it stood behind.
    was.forEach((x, i) => { if (!find(now, x.id) && !find(out, x.id)) out.splice(1 + out.findIndex(y => y.id === was.slice(0, i).reverse().find(z => find(out, z.id))?.id), 0, x); });
    return out;
  }
  return was;
}
// Where something that can be taken back stands in the data. usual is what it is while the data says
// nothing about it, fit makes a day right again that was put together, and left is what the change
// alone left behind, of a list of which it touched one item.
function spotOf(key, id, part) {
  const put = (at, name, value) => { if (value === undefined) delete at[name]; else at[name] = value; };
  if (!id) return { get: d => d[key], set: (d, value) => put(d, key, value) };
  if (part) { const item = d => d[key].find(x => x.id === id); return { get: d => item(d)?.[part], set: (d, value) => { if (item(d)) put(item(d), part, value); } }; }
  // One day of the usual week: its hours, its breaks and its busy times, each for themselves. A break
  // that does not fit the hours any more would be refused by the form.
  if (key === 'week') { const mine = s => Number(s.day) === Number(id), kinds = ['free', 'lunch', 'busy']; return { fit(day, was) {
    const fits = list => list.filter(s => lunchFits(s, day.free)), lunch = fits(day.lunch);
    return day.free.length ? { ...day, lunch: lunch.length || !day.lunch.length ? lunch : fits(was.lunch) } : { free: [], lunch: [], busy: [] };
  }, get: d => Object.fromEntries(kinds.map(kind => [kind, d.week.filter(s => mine(s) && s.kind === kind)])), set: (d, value) => { d.week = [...d.week.filter(s => !mine(s)), ...kinds.flatMap(kind => value[kind])]; } }; }
  // The commute of one day, that of a weekday, or an address and the way of travelling.
  if (key === 'commute') {
    const day = /^\d{4}-/.test(id), weekly = /^\d$/.test(id), at = d => day ? d.commute.days : weekly ? d.commute.week : d.commute;
    return { get: d => at(d)[id], set: (d, value) => put(at(d), id, value), usual: d => day ? d.commute.week[weekday(id)] || USUAL_WAYS : weekly ? USUAL_WAYS : undefined };
  }
  if (key === 'days') return { get: d => d.days[id], set: (d, value) => put(d.days, id, value), usual: () => ({}), fit: day => lean(day, id) ?? undefined };
  // What is planned for a week begins as nothing, so that Undo leaves what another window planned for it.
  if (key === 'plans') return { get: d => d.plans[id], set: (d, value) => put(d.plans, id, value), usual: () => ({}) };
  const list = d => Array.isArray(d[key]), used = d => key === 'cats' && [...d.assignments, ...d.tasks].some(t => t.cat === id);
  return { get: d => list(d) ? d[key] : d[key]?.[id], set: (d, value) => { if (list(d)) d[key] = value; else if (value !== undefined || !used(d)) put(d[key] ??= {}, id, value); },
    // The note of a past day that another window has corrected since is still a corrected one.
    ...(key === 'was' && { fit: (note, was, here) => note && { ...note, desk: note.place === 'office' ? note.desk || '' : '', ...(here?.corrected && { corrected: true }) } }),
    left(before, after) {
      if (!list(before)) return after[key]?.[id];
      const at = before[key].findIndex(x => x.id === id), item = after[key].find(x => x.id === id), out = before[key].filter(x => x.id !== id);
      if (item) out.splice(at < 0 ? after[key].indexOf(item) : at, 0, item);
      return out;
    } };
}

// ---------- the command box ----------

// Everything the owner can type besides a plain task. The first word decides. What is not
// understood becomes a task, which is private, so a slip never publishes anything.
const VERBS = {
  focus: ['focus 50 on event contract', 'f'],
  busy: ['busy until 15:00 steering group'],
  away: ['away 45', 'lunch', 'break'],
  free: ['available until 16:00', 'available'],
  back: ['back', 'clear'],
  office: ['office'],
  home: ['home tomorrow', 'wfh'],
  desk: ['desk 4.127 tomorrow'],
  hours: ['hours from 10 friday'],
  leave: ['leave 3 aug to 14 aug'],
  owe: ['owe Nikos review of the design friday'],
  chase: ['chase Maria sign-off tomorrow'],
  weekly: ['weekly 3 Kafka course goal 60'],
  daily: ['daily: Greek lesson'],
  workdays: ['workdays: read one paper'],
  did: ['did 3h packaging yesterday'],
  allocate: ['allocate 30h packaging'],
  todo: ['write the report ~6h by 15 jan', 'task']
};
const PLANS = ['office', 'home', 'desk', 'hours'];   // these are about one day, today if none is named
const LEAVE = 'On leave';
// An example with its dates in the order of whoever looks: "by 15 jan", "by jan 15".
const example_ = text => monthFirst() ? text.replace(/\b(\d{1,2}) (jan|aug)\b/g, '$2 $1') : text, exampleOf = verb => example_(VERBS[verb][0]);
const VERB_OF = Object.fromEntries(Object.entries(VERBS).flatMap(([verb, [, ...also]]) => [verb, ...also].map(word => [word, verb])));
// The same keys on the Greek layout, for a first word typed with the wrong one on.
const GREEK = 'ςερτυθιοπασδφγηξκλζχψωβνμ', LATIN = 'wertyuiopasdfghjklzxcvbnm';
const toLatin = word => word.normalize('NFD').replace(/\p{M}/gu, '').replace(/./g, c => GREEK.includes(c) ? LATIN[GREEK.indexOf(c)] : c);

const WHEN = { today: 'Today', tomorrow: 'Tomorrow', week: 'This week', next: 'Next week', someday: 'No date' };
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// Weeks run from Monday to Sunday.
const weekStart = date => addDays(date, -((weekday(date) + 6) % 7));
const weekEnd = date => addDays(weekStart(date), 6);
// The day a task lands on for each choice. "This week" means Friday, or Sunday once Friday has come.
function dueFor(choice, today) {
  const friday = addDays(weekStart(today), 4);
  return { today, tomorrow: addDays(today, 1), week: friday > today ? friday : weekEnd(today), next: addDays(weekStart(today), 7), someday: '' }[choice];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Whole month names or their usual short forms, so that "3 decisions" is no date. A dotted
// one counts only after by, on, for or due: "Upgrade Kafka to 3.9" is a version. So does "jan 15" for
// those who write "15 jan": "Budget jan 27" is rather a year. All that the page writes itself is
// understood as well: "Fri, Jan 15", "15 Jan 2027".
const MONTH_WORD = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_WORD = '(?:mon|tue(?:s)?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?', NTH = '(?:st|nd|rd|th)', AFTER = '(?<=(?:^|\\s)(?:by|on|for|due) )';
const atEnd = (...forms) => new RegExp(`(?:^|\\s)(?:(by|on|for|due) )?(${forms.join('|')})$`, 'i');
const WITH_YEAR = atEnd(`(?:${DAY_WORD},? )?(?:\\d{1,2}${NTH}? ${MONTH_WORD}|${MONTH_WORD} \\d{1,2}${NTH}?),? \\d{4}`, `${AFTER}\\d{1,2} ${MONTH_WORD} \\d\\d`, '\\d{1,2}/\\d{1,2}/\\d{4}');
const [DAY_FIRST, MONTH_FIRST] = [AFTER, ''].map(after => atEnd('today|tomorrow|this week|next week|someday', DAY_WORD, '\\d{4}-\\d\\d-\\d\\d', '\\d{1,2}/\\d{1,2}', `${AFTER}\\d{1,2}\\.\\d{1,2}`,
  `(?:${DAY_WORD},? )?\\d{1,2}${NTH}? ${MONTH_WORD}`, `${DAY_WORD},? ${MONTH_WORD} \\d{1,2}${NTH}?`, `${MONTH_WORD} \\d{1,2}${NTH}`, `${after}${MONTH_WORD} \\d{1,2}`));
const NAMED = new RegExp(`^${DAY_WORD},? (?=.*\\d)`);   // the weekday before a date, which says nothing new

// A day in words as a date, '' for someday, or null if it is not a day. A weekday is the
// next one to come; a day and month without a year is the next time that date comes. Two figures
// are a year only if it is this one or one of the next ten.
function readDay(word, today) {
  const w = word.toLowerCase();
  const known = { today: 'today', tomorrow: 'tomorrow', 'this week': 'week', 'next week': 'next', someday: 'someday' }[w];
  if (known) return dueFor(known, today);
  const real = date => { const d = utc(date); return !isNaN(d) && d.toISOString().slice(0, 10) === date ? date : null; };
  if (/^\d{4}-/.test(w)) return real(w);
  // "1/4" is read in the order in which the page writes dates.
  const [, one, mark, two, given] = w.replace(NAMED, '').match(/^(\d{1,2}|[a-z]{3})[a-z]*([/. ])(\d{1,2}|[a-z]{3})[a-z]*(?:[/, ]+(\d{4}|\d\d))?$/) || [], turned = mark === '/' ? monthFirst() : MONTHS.includes(one), [day, month] = turned ? [two, one] : [one, two];
  if (one) {
    const tail = `-${String(MONTHS.indexOf(month) + 1 || Number(month)).padStart(2, '0')}-${day.padStart(2, '0')}`, year = Number(today.slice(0, 4));
    if (given) { const y = given.length === 2 ? 2000 + Number(given) : Number(given); return given.length === 2 && (y < year || y > year + 10) ? null : real(y + tail); }
    return [year, year + 1].map(y => real(y + tail)).find(d => d && d >= today) || null;
  }
  return addDays(today, (DAYS.findIndex(d => d.toLowerCase().startsWith(w.slice(0, 3))) - weekday(today) + 7) % 7 || 7);
}
// Splits "review the design by friday" into the text and the day. by is true if the words
// make it the last day, and not the day itself.
function splitDay(text, today) {
  for (const form of [WITH_YEAR, monthFirst() ? MONTH_FIRST : DAY_FIRST]) {
    const hit = text.match(form), day = hit ? readDay(hit[2], today) : null;
    if (day !== null) return { text: text.slice(0, hit.index).trim(), day, by: /^(?:by|due)$/i.test(hit[1] || '') };
  }
  return { text: text.trim(), day: undefined };
}

// How much work something is, in minutes: "6h", "1.5 h", "1h30", "90 min", or "2 days" of the
// usual length. A number alone means hours. 0 if it is none of these.
function readEffort(text) {
  const [, amount, part, unit] = text.trim().match(/^(\d{1,4})(?:[.,](\d{1,2}))? ?(minutes?|mins?|min|m|days?|d)$/i) || [];
  if (!unit) return readLength(text, 60000);
  const number = Number(`${amount}.${part || 0}`), week = [1, 2, 3, 4, 5, 6, 0].map(d => lengthOf(inOrder(state.profile.week.filter(s => Number(s.day) === d && s.kind === 'free' && isSlot(s))))).filter(Boolean);
  return Math.min(60000, Math.round(/^m/i.test(unit) ? number : number * (week.length ? week.reduce((a, b) => a + b, 0) / week.length : 480)));
}
// An effort stands at the end of a line. After a word like "to" or "in" it belongs to the
// sentence and stays there: "set the timeout to ~5 min", "answer Nikos in ~2 days".
const EFFORT = /(?:^|\s)~ ?(\d{1,3} ?h ?\d{1,2}|\d{1,4}(?:[.,:]\d{1,2})? ?(?:minutes?|mins?|min|days?|d|hours?|hrs?|h)|\d{2,3}m)$/i;
const IN_SENTENCE = /(?:^|\s)(?:to|in|of|from|for|than|within|every|after|at|by|under|over|until|till|per|about|around|between|and|or|is|was|are|be|takes?|took|lasts?|with|on|the|a|σε|στο|στον|στη|στην|στα|στις|στους|για|από|με|ως|και|ή|του|της|των)$/i;

function effortAt(text) {
  const hit = text.match(EFFORT), before = hit ? text.slice(0, hit.index).trim() : '', effort = hit && !IN_SENTENCE.test(before) ? readEffort(hit[1]) : 0;
  return effort ? { text: before, effort } : null;
}

// A category stands at the end as well, as in "#drafting". After a word like "in" it belongs
// to the sentence and stays there: "announce it in #general".
const HASH = '#(\\p{L}[\\p{L}\\d_&+/-]*)';
const CATEGORY = new RegExp(`(?:^|\\s)${HASH}$`, 'u'), CATEGORY_FIRST = new RegExp(`^${HASH}\\s+(?=\\S)`, 'u');
function categoryAt(text) {
  const hit = text.match(CATEGORY), before = hit ? text.slice(0, hit.index).trim() : '';
  return hit && catKey(hit[1]) && !IN_SENTENCE.test(before) ? { text: before, cat: cleanCat(hit[1]) } : null;
}
// "Drafting: Back page" begins with a category, if there is one of that name.
function prefixOf(text) {
  const [, name, rest] = text.match(/^(\p{L}[\p{L}\d &+/_-]{0,29}):\s+(\S.*)$/u) || [];
  return name ? { key: catKey(name), rest } : null;
}

// "write the report monday ~6h by 15 jan #reports": the text, the day to do it, the effort, the
// deadline and the category, each at most once and in any order at the end.
// inside means that the line is typed for an assignment: then a task without a day waits, and
// "Audit: ..." is only text, while a #word still names another category.
function readTask(rest, today, inside) {
  let text = rest.replace(/\s+/g, ' ').trim(), effort = 0, deadline = '', day, words = '', cat = '';
  const front = text.match(CATEGORY_FIRST);
  if (front) { cat = cleanCat(front[1]); text = text.slice(front[0].length); }
  for (;;) {
    const hit = !effort && effortAt(text), tag = !cat && categoryAt(text);
    if (hit) { ({ effort, text } = hit); continue; }
    if (tag) { ({ cat, text } = tag); continue; }
    const cut = splitDay(text, today), last = cut.by && cut.day;
    if (cut.day === undefined || (last ? deadline : day !== undefined)) break;
    // A day after the deadline is no start but part of the text: "slides by friday for monday".
    if (last) {
      deadline = /next week$/i.test(text) ? addDays(cut.day, 4) : cut.day;   // its Friday
      if (day > deadline) { day = undefined; cut.text = `${cut.text} ${words}`; }
    } else {
      if (deadline && cut.day > deadline) break;
      day = cut.day;
      // "~6h from monday by 15 jan": the word before the start goes with it, if an effort or a
      // deadline shows that the text is over. In "mail from monday" it stays.
      // "project start" is an ordinary phrase, so "start" needs one of the two right before it.
      const bare = cut.text.replace(/ (?:from|starting|start)$/i, ''), over = splitDay(bare, today).by || effortAt(bare);
      if (over || ((deadline || effort) && !/ start$/i.test(cut.text))) cut.text = bare;
      words = text.slice(cut.text.length).trim();
    }
    text = cut.text;
  }
  if (deadline && deadline < today) return { verb: 'todo', bad: 'That day has passed.' };
  if (deadline > addDays(today, 3660)) return { verb: 'todo', bad: 'That deadline is more than ten years away. Check the year.' };
  const prefix = !cat && !inside && prefixOf(text), known = prefix && usedCats().find(c => c.key === prefix.key);
  if (known) { cat = known.name; text = prefix.rest; }
  return text ? { verb: 'todo', text, day: day || '', ...(deadline && { deadline }), ...(effort && { effort }), ...(cat && { cat }) } : { verb: 'todo', bad: 'Say what the task is.' };
}

// Reads how long: "50", "90 min", "1h", "1h30", "until 15:00", "until 3pm". Returns the
// minutes from now and what is left of the text. bad says what is wrong with the time.
function splitTime(text, now) {
  let hit = text.match(/^(?:until|till|til) (\d{1,2})(?:[:.](\d\d))? ?(am|pm)?(?=\s|$)/i);
  if (hit) {
    const hour = hit[3] ? Number(hit[1]) % 12 + (/pm/i.test(hit[3]) ? 12 : 0) : Number(hit[1]), mins = Number(hit[2] || 0);
    if (hour > 23 || mins > 59) return { bad: 'That is not a time.' };
    const gap = hour * 60 + mins - minutes(now.time);
    return gap > 0 ? { mins: gap, rest: text.slice(hit[0].length).trim() } : { bad: 'That time has passed today.' };
  }
  if (/^(?:until|till|til)\b/i.test(text) || /^(?:for )?\d{1,3} ?(?:days?|weeks?|to \d|- ?\d)/i.test(text)) return { bad: 'Write it like 90 min, 2h or until 15:00.' };
  hit = text.match(/^(?:for )?(\d{1,2}) ?h(?:(?:ou)?rs?)? ?(\d{1,2})?(?: ?m(?:in(?:s|utes)?)?)?(?=\s|$)/i) || text.match(/^(?:for )?()(\d{1,3})(?: ?m(?:in(?:s|utes)?)?)?(?=\s|$)/i);
  if (!hit) return { mins: 0, rest: text.trim() };
  const mins = Number(hit[1] || 0) * 60 + Number(hit[2] || 0);
  return mins > 0 && mins <= 720 ? { mins, rest: text.slice(hit[0].length).trim() } : { bad: 'Pick between 1 minute and 12 hours.' };
}

// A time as HH:MM, or '' if it is not one: "9", "9.30", "4 pm", "24:00".
function readClock(text) {
  const [, h, m = 0, half] = text.trim().match(/^(\d{1,2})(?:[:.](\d\d))? ?(am|pm)?$/i) || [];
  const total = h === undefined ? -1 : (half ? Number(h) % 12 + (/pm/i.test(half) ? 12 : 0) : Number(h)) * 60 + Number(m);
  return total < 0 || total > 1440 || m > 59 ? '' : clockTime(total);
}
const inOrder = hours => hours.map(({ from, to }) => ({ from, to })).sort((a, b) => a.from.localeCompare(b.from));
// The same with hours that overlap as one.
const joined = hours => inOrder(hours).reduce((out, { from, to }) => { const z = out.at(-1); if (z && from <= z.to) z.to = to > z.to ? to : z.to; else out.push({ from, to }); return out; }, []);
const usualHours = date => inOrder(weekOn(date).filter(s => s.kind === 'free'));
const hoursText = hours => hours.map(s => `${s.from} to ${s.to}`).join(' and ');

// How long someone works: "7.5", "7,5 h", "7:30" or "7h30" as minutes, 0 if it is none of
// these. A gap between two stretches is a break and does not count.
function readLength(text, most = 1440) {
  const [, h, part, m = 0] = text.trim().match(/^(\d{1,3})(?:[.,](\d{1,2})|(?::| ?h ?)(\d{1,2})(?: ?m(?:in)?)?)?(?: ?h(?:ours?|rs?)?)?$/i) || [];
  const total = h === undefined || m > 59 ? 0 : Number(h) * 60 + (part ? Math.round(Number(`0.${part}`) * 60) : Number(m));
  return total <= most ? total : 0;
}
const lengthText = mins => `${mins % 3 ? `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}` : mins / 60} h`;
// A field for a duration, with two arrows in it: to the next full step or back to the last one, by
// a click, by holding it, or with the arrow keys. What is typed there stays as free as before, and
// what is no duration is left alone. { step, read: minutes or -1, write, none: the text for no time
// at all or null if there must be some, most: () => minutes, empty: () => where an empty field begins }
const readSpan = text => !text.trim() || /^0+(?:[.,:]0+)?(?: ?[a-z]+)?$/i.test(text.trim()) ? 0 : readEffort(text) || -1;
function stepped(input, { step = 15, read = readSpan, write = long, none = '', most = () => 59940, empty = () => step } = {}) {
  const go = way => {
    const now = read(input.value), top = most(), next = way > 0 ? (input.value.trim() ? (Math.floor(now / step) + 1) * step : Math.min(empty(), top)) : Math.min(Math.ceil(now / step) - 1, Math.floor(top / step)) * step;
    if (input.disabled || now < 0 || next < 0 || next > top || (!next && none === null)) return;
    input.value = next ? write(next) : none;
    for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
  };
  let timer = 0, ran = false;
  const stop = () => clearTimeout(timer);
  const arrow = way => {
    const on = () => { if (!held || !input.isConnected) return; ran = true; go(way); timer = setTimeout(on, 90); };
    return el('span', { class: way > 0 ? 'up' : 'down', title: `${step} minutes ${way > 0 ? 'more' : 'less'}`,
      onpointerdown: event => {
        if (event.button) return;
        // The cursor goes into the field, so that the arrow keys go on from there. With a finger it
        // does not, or the keyboard of the phone would come up; another field is finished first.
        if (event.pointerType === 'touch') { if (document.activeElement !== input) document.activeElement?.blur(); } else input.focus({ preventScroll: true });
        stop(); ran = false; timer = setTimeout(on, 450);
      }, onpointerup: stop, onpointerleave: stop, onpointercancel: stop, onmousedown: event => event.preventDefault(), oncontextmenu: event => event.preventDefault(),
      onclick: event => { event.preventDefault(); stop(); if (!ran) go(way); ran = false; } }, drawing(['path', { d: way > 0 ? 'M5 16l7-8 7 8' : 'M5 8l7 8 7-8' }]));
  };
  input.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault(); go(event.key === 'ArrowUp' ? 1 : -1);
  });
  input.setAttribute('aria-description', `The up and down arrow keys change it by ${step} minutes.`);
  return el('div', { class: 'stepped' }, input, el('span', { class: 'arrows', 'aria-hidden': 'true' }, arrow(1), arrow(-1)));
}
function lengthOf(slots) {
  let end = '00:00', sum = 0;
  for (const s of slots) if (s.to > end) { sum += minutes(s.to) - minutes(s.from > end ? s.from : end); end = s.to; }
  return sum;
}
// The same stretches made to last that long: breaks stay where they are and the finish
// moves. null if it would move past midnight.
function lasting(slots, mins) {
  const out = [];
  let left = mins;
  slots.forEach((s, i) => {
    const take = i === slots.length - 1 ? left : Math.min(left, minutes(s.to) - minutes(s.from));
    if (take > 0) out.push({ ...s, to: clockTime(minutes(s.from) + take) });
    left -= take;
  });
  return out.length && out.at(-1).to <= '24:00' ? out : null;
}
// The same hours begun at another time: they last as long as before.
function begunAt(slots, time) {
  const rest = slots.filter(s => s.to > time);
  return rest.length ? [{ ...rest[0], from: time }, ...rest.slice(1)] : [{ ...slots[0], from: time, to: time }];
}
function startingAt(slots, time, mins = lengthOf(slots)) { return lasting(begunAt(slots, time), mins); }

// Hours for one day: "10-18", "9-13 and 14-17", "from 10", "until 16:00", or "usual", which is
// an empty list. null means that the text is something else.
function readHours(text, day) {
  const example = 'Write it like hours 10-18, hours from 10, hours until 16:00 or hours usual.';
  if (!text || /^\d{1,2}(?:[:.]\d\d)?$/.test(text)) return { bad: example };
  if (/^(?:the )?(?:usual|normal|default)$/i.test(text)) return { hours: [] };
  const [, side, at] = text.match(/^(until|till|til|from) (.+)$/i) || [], time = side ? readClock(at) : '';
  if (time) {
    const own = inOrder(ownHours(day)), usual = usualHours(day), all = own.length ? own : usual;
    if (!all.length) return { bad: 'That day has no usual hours. Write both ends, like hours 10-14.' };
    if (/^from$/i.test(side)) {
      // Whoever starts later finishes later: the day is as long as usual. Only one that was
      // made shorter or longer before keeps the finish it was given.
      const rest = own.length && lengthOf(own) !== lengthOf(usual) ? own.filter(s => s.to > time) : [];
      if (rest.length) { rest[0].from = time; return { hours: rest }; }
      const hours = startingAt(usual.length ? usual : own, time);
      return hours ? { hours } : { bad: 'The usual duration would then end after midnight. Write both ends, like hours 18-23.' };
    }
    const hours = all.filter(s => s.from < time);
    if (!hours.length) return { bad: `Nothing would be left of that day: it is ${hoursText(all)}.` };
    hours.at(-1).to = time;
    return { hours };
  }
  const pairs = text.replace(/^from /i, '').split(/\s*[,;]\s*| and /i).map(piece => piece.split(/\s*(?:[-\u2013]|\bto\b)\s*/i).map(readClock));
  if (!pairs.every(p => p.length === 2 && p[0] && p[1])) return null;
  const wrong = pairs.find(([from, to]) => from >= to);
  return wrong ? { bad: `${wrong[0]} to ${wrong[1]} ends before it starts. ${example}` } : { hours: inOrder(pairs.map(([from, to]) => ({ from, to }))) };
}

// The number alone, however it was written: "desk 4.127", "#12", "no. 12".
const cleanDesk = text => text.trim().replace(/\s+/g, ' ').replace(/^(?:desk\b(?!-)|#)\s*/i, '').replace(/^(?:no|nr|number)\b(?!-)\.?\s*(?=\S*\d)/i, '').slice(0, 30);

// True while colleagues still see today, and not the next working day already.
const todayCounts = () => { const now = ownerNow(); return !dayOff(now.date) && stretches(now.date).some(s => s.kind !== 'away' && s.to > now.time); };

// A line about one day: where the owner is, at which desk, or from when to when. null means
// that it only starts like one. A desk has to be one short word with a number in it, also
// after a colon, so "desk: order a lamp" and "hours of drafting" stay private tasks.
function readPlan(verb, rest, today) {
  // "desk 12/3" is a number, not the 12th of March.
  const { text, day = today } = verb === 'desk' && /^\d+\/\d+$/.test(rest) ? { text: rest } : splitDay(rest, today);
  let plan = { verb, day };
  if (verb === 'desk') {
    plan.text = cleanDesk(text);
    if (text && !/^(?=\S*\d)\S{1,12}$/.test(plan.text)) return null;
    if (!plan.text) return { verb, bad: `Say which desk: ${VERBS.desk[0]}` };
  } else if (verb === 'hours') {
    const hours = readHours(text, day);
    if (!hours || hours.bad) return hours && { verb, ...hours };
    plan = { ...plan, ...hours };
  } else if (text) return null;
  if (/(?:this week|next week|someday)$/i.test(rest)) return { verb, bad: 'Name one day, such as friday. For several days, use Plan.' };
  if (day < today) return { verb, bad: 'That day has passed.' };
  const off = dayOff(day);
  if (off) return { verb, bad: `${capital(dayName(day, today))} is a day off${off.label ? ` (${off.label})` : ''}, and that goes first. ${off.from ? 'Take it off the list under Plan.' : 'It comes from a calendar. If you work then, untick it under Plan.'}` };
  if (verb !== 'hours' && !stretches(day).length) return { verb, bad: `You have no hours ${onDay(day, today)}. Add them first, like hours 10-14.` };
  if (verb !== 'hours' && day === today && !todayCounts()) return { verb, bad: 'Today is over, and colleagues see the next day already. Name it, like tomorrow.' };
  return plan;
}

// Working days between two dates, both included: what a leave costs.
function workDays(from, to, free = calendarOff) {
  let sum = 0;
  for (let date = from, n = 0; date <= to && n < 400; date = addDays(date, 1), n++) if (weekOn(date).length && !free(date)) sum++;
  return sum;
}
// The year is said when it could be another one than somebody expects.
const spanText = (from, to) => from === to ? (from === addDays(ownerNow().date, -1) ? 'yesterday' : onDay(from, ownerNow().date)) : `from ${shortDay(from)} to ${daysBetween(ownerNow().date, to) > 183 ? withYear(shortDay(to), to.slice(0, 4)) : shortDay(to)}`;

// "leave friday", "leave 3 aug to 14 aug", "leave 3-14 aug" or "leave next week". null means
// that it is about something else, such as "leave the keys at reception".
function readLeave(rest, today) {
  if (!rest) return { verb: 'leave', bad: `Say when: ${exampleOf('leave')}` };
  // With the month first it is turned round: "aug 3 to aug 14", "aug 3 to 14" and "aug 3-14" are "3 aug to 14 aug".
  rest = rest.replace(new RegExp(`\\b(\\d{1,2})${NTH}\\b`, 'gi'), '$1');
  const [, month_] = rest.match(new RegExp(`^(?:from )?(${MONTH_WORD}) \\d`, 'i')) || [];
  if (month_) rest = rest.replace(/(\d) ?[-\u2013] ?(?=[\da-z])/i, '$1 to ').replace(new RegExp(`\\b(${MONTH_WORD}) (\\d{1,2})\\b`, 'gi'), '$2 $1').replace(/ (to|until|till) (\d{1,2})((?:,? \d{4})?)$/i, ` $1 $2 ${month_}$3`);
  // A day that was off is worth entering afterwards: its hours are then nobody's work.
  if (/^yesterday$/i.test(rest)) { const day = addDays(today, -1); return dayOff(day) || !workDays(day, day) ? { verb: 'leave', bad: 'Yesterday was no working day.' } : { verb: 'leave', from: day, to: day, days: 1 }; }
  const next = /^next week$/i.test(rest), week = next || /^this week$/i.test(rest);
  const [first, last, more] = rest.replace(/^from /i, '').replace(/^(\d{1,2}) ?[-\u2013] ?(?=\d{1,2} [a-z])/i, '$1 to ').split(/ (?:to|until|till|-|\u2013) /i);
  const dayIn = (words, after) => { const { text, day } = splitDay(words, after); return !text && day ? day : null; };
  // "3 to 14 aug" names the month only once.
  let from = next ? dueFor('next', today) : week ? today : dayIn(/^\d{1,2}$/.test(first) && last ? `${first} ${last.split(' ')[1]}` : first, today);
  let to = week ? addDays(weekStart(from), 4) : from && last ? dayIn(last, from) : from;
  if (!from || !to || more) return null;
  // "3 aug to 14 aug" on 5 August means the leave that has begun, not the one of next year.
  if (last && from > today && /^\d{1,2}(?:\D|$)/.test(first)) {
    const begun = `${Number(from.slice(0, 4)) - 1}${from.slice(4)}`, end = isNaN(utc(begun)) ? null : dayIn(last, begun);
    if (end && begun < today && end >= today && daysBetween(begun, end) <= 183) { from = begun; to = end; }
  }
  if (to < from) return { verb: 'leave', bad: 'That ends before it starts.' };
  if (to < today) return { verb: 'leave', bad: 'Those days have passed.' };
  if (daysBetween(from, to) > 183) return { verb: 'leave', bad: `That would be ${spanText(from, to)}. For more than half a year, use Plan.` };
  const days = workDays(from, to, dayOff);
  if (!days && workDays(from, to)) return { verb: 'leave', bad: 'Those days are off already.' };
  return days ? { verb: 'leave', from, to, days } : { verb: 'leave', bad: `There is no working day ${from === to ? '' : 'in that time, '}${spanText(from, to)}.` };
}

// "did 3h packaging yesterday" is time worked without Start, on an assignment or a task, today
// or on a day before. "allocate 30h packaging from february" is the hours of an assignment. If
// it does not begin with a time, it is a task that happens to start with that word.
const TIME_FIRST = /^~? ?(\d{1,3} ?h ?\d{1,2}|\d{1,4}(?:[.,:]\d{1,2})? ?(?:minutes?|mins?|min|days?|d|hours?|hrs?|h)|\d{2,3}m) (?:(?:on|for|of|to) )?(.+)$/i;
function readTime(verb, rest, today) {
  const [, amount, text] = rest.match(TIME_FIRST) || [], mins = amount ? readEffort(amount) : 0;
  if (!mins) return null;
  if (verb === 'allocate') {
    const [, name, word] = text.match(/^(.+?)(?: (?:from|in|for|since) ([a-z]{3,9}))?$/i), at = word ? MONTHS.indexOf(word.toLowerCase().slice(0, 3)) : -1;
    if (word && (at < 0 || !'january february march april may june july august september october november december'.split(' ')[at].startsWith(word.toLowerCase()))) return { verb, bad: `"${word}" is not a month.` };
    let month = word ? monthOf(today) : isClosed(shownMonth()) ? monthNow() : shownMonth();
    while (word && Number(month.slice(5)) !== at + 1) month = monthAfter(month);
    return catKey(name) && cleanCat(name) ? { verb, mins, month, name: cleanCat(name) } : { verb, bad: `Say what: ${VERBS.allocate[0]}` };
  }
  const [, what, word] = text.match(/^(.+?)(?: (?:on )?(yesterday|today|(?:mon|tue(?:s)?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?))?$/i), w = (word || 'today').toLowerCase();
  const day = w === 'today' ? today : w === 'yesterday' ? addDays(today, -1) : addDays(today, -((weekday(today) - DAYS.findIndex(d => d.toLowerCase().startsWith(w.slice(0, 3))) + 7) % 7));
  const rest_ = /^(?:something|everything|anything) else$/i.test(what), item = rest_ ? { kind: 'rest', id: '', text: 'Everything else' } : findItem(what, ['assignment']) || findItem(what, ['task']);
  if (isEarly(day)) return { verb, bad: `Your first day of work was ${sinceText()}.` };
  return item && (!rest_ || state.private.assignments.length) ? { verb, mins, day, item } : { verb, bad: `No assignment or task is called "${what}".` };
}
// Adds the hours of an assignment, or changes them from a month on. A later month that has hours
// of its own keeps them, and that is said.
function allocateText({ name, month, mins }) {
  const old = state.private.assignments.find(a => a.cat === catKey(name)), next = Object.keys(old?.hours || {}).filter(m => m > month).sort()[0];
  return `${old ? catOf(old).name : capital(name)}, ${hrs(mins)} h a month from ${monthName(month, true)} ${next ? `until ${monthName(next)}, which keeps ${hrs(old.hours[next])} h` : 'on'}.`;
}
function allocate(plan) {
  const { name, month, mins } = plan, key = catKey(name), old = state.private.assignments.find(a => a.cat === key), id = old?.id || newId();
  return edit({ private: d => {
    const a = d.assignments.find(x => x.id === id) || d.assignments.find(x => x.cat === key);
    if (a) a.hours = { ...a.hours, [month]: mins }; else d.assignments.push({ id, cat: keepCat(d, name), note: '', hours: { [month]: mins }, log: {} });
  } }, allocateText(plan), [['private', 'assignments', id], ['private', 'cats', key]]);
}
function addWork({ item, mins, day }) {
  const { kind, id, text } = item, say = `${long(mins)} added to ${kind === 'task' ? `"${text}"` : text}, ${workDay(day)}.`;
  if (kind === 'task') return addTime(id, mins, say, day);
  const add = log => ({ ...log, [day]: ((log || {})[day] || 0) + mins });
  return edit({ private: d => { const a = d.assignments.find(x => x.id === id); if (a) a.log = add(a.log); else if (!id) d.elsewhere = add(d.elsewhere); } }, say, [id ? ['private', 'assignments', id, 'log'] : ['private', 'elsewhere']]);
}
const workDay = day => { const gap = daysBetween(day, ownerNow().date); return gap === 0 ? 'today' : gap === 1 ? 'yesterday' : `on ${shortDay(day)}`; };

// Turns a typed line into a plain object that says what to do; nothing happens yet. bad
// holds the reason if it cannot be done as typed.
function understand(typed, now) {
  const text = typed.trim().replace(/\s+/g, ' ');
  if (!text) return null;
  const [head, ...tail] = text.split(' '), first = head.toLowerCase().replace(/:$/, ''), word = Object.hasOwn(VERB_OF, first) ? first : toLatin(first);
  let verb = Object.hasOwn(VERB_OF, word) ? VERB_OF[word] : 'todo', rest = verb === 'todo' && word !== 'todo' && word !== 'task' ? text : tail.join(' ');
  const time = ['focus', 'busy', 'free', 'away'].includes(verb) ? splitTime(rest, now) : null;
  const plan = PLANS.includes(verb) ? readPlan(verb, rest, now.date) : verb === 'leave' ? readLeave(rest, now.date) : null;
  if (plan) return plan;
  if (verb === 'did' || verb === 'allocate') { const work = readTime(verb, rest, now.date); if (work) return work; verb = 'todo'; rest = text; }
  // "free up some space", "home insurance", "break 3 stories out" and "weekly report" are
  // tasks that happen to start with a command word. After a status word a colon says that it
  // is meant as one; "back" is a command only when it stands alone.
  const loose = rest && (['back', 'leave', ...PLANS].includes(verb) || (!head.endsWith(':') && (
    (time && !time.mins && !time.bad && !(verb === 'focus' && /^on\b/i.test(rest))) || (['free', 'available', 'lunch', 'break'].includes(word) && /^\d+ (?!m(in|$)|h)/i.test(rest)) ||
    (verb === 'weekly' && !/^[1-5]x? /.test(rest)) || verb === 'daily' || verb === 'workdays')));
  if (loose) { verb = 'todo'; rest = text; }

  if (verb === 'todo') return readTask(rest, now.date);
  if (time) return time.bad ? { verb, bad: time.bad } : { verb, mins: time.mins || { focus: 50, lunch: lengthOf(inOrder(hoursOn(now.date).filter(s => s.kind === 'lunch'))) || 60, break: 15 }[verb === 'focus' ? verb : word] || 0, text: verb === 'focus' ? time.rest.replace(/^on(?: |$)/i, '') : time.rest };
  if (verb === 'owe' || verb === 'chase') {
    const { text: what, day } = splitDay(rest, now.date), [who, ...words] = what.split(' ');
    return words.length ? { verb, who, text: words.join(' '), day } : { verb, bad: `Say who, then what: ${VERBS[verb][0]}` };
  }
  if (['weekly', 'daily', 'workdays'].includes(verb)) {
    const [, times, what, goal] = rest.match(/^(?:([1-5])x? )?(.+?)(?: goal (\d{1,4}))?$/i) || [];
    return what ? { verb, rhythm: { daily: 'd', workdays: 'wd' }[verb] || `w${times || 1}`, text: what, goal: Number(goal || 0) } : { verb, bad: `Say what: ${VERBS[verb][0]}` };
  }
  return { verb };
}

// What a line will do, in words, and who gets to see it: 'open' for colleagues, 'mine' for nobody.
function explain(plan, keep) {
  if (plan.bad) return ['bad', plan.bad];
  const now = ownerNow(), { verb, text } = plan, day = d => d ? `for ${dayName(d, now.date)}` : 'without a date';
  if (verb === 'focus') {
    const known = findItem(text);
    return ['open', `${signWith(asOverride('focus', cutAtBusy(later(now, plan.mins)), '', Date.now()))}${known && known.kind === 'work' ? `, ${known.text}.` : !text ? '.' : known ? `. Only you: it starts "${known.text}".` : `. Only you: it adds the task "${text}".`}`];
  }
  if (['busy', 'free', 'away'].includes(verb)) return ['open', `${signWith(asOverride(verb, plan.mins && later(now, plan.mins), '', Date.now()))}${text ? `, ${text}` : ''}.`];
  if (verb === 'back') return ['open', `${signWith(null)}, by your usual schedule.`];
  if (PLANS.includes(verb)) return ['open', `${dayChange(plan.day, planOf(plan)).say}.`];
  if (verb === 'leave') return ['open', `On leave ${spanText(plan.from, plan.to)}: ${count(plan.days, 'working day')}.`];
  if (verb === 'owe' && !keep) return ['open', `Waiting on you: ${plan.who}, ${text}, ${plan.day ? `promised ${day(plan.day)}` : 'no day promised'}. Ctrl+Enter keeps it to yourself.`];
  if (verb === 'did') return ['mine', `${long(plan.mins)} of work on ${plan.item.kind === 'task' ? `"${plan.item.text}"` : plan.item.text}, ${workDay(plan.day)}.`];
  if (verb === 'allocate') return ['mine', `${state.private.assignments.some(a => a.cat === catKey(plan.name)) ? '' : 'A new assignment: '}${allocateText(plan)}`];
  if (plan.rhythm) return ['mine', `Long game, ${RHYTHMS[plan.rhythm].toLowerCase()}: ${text}${plan.goal ? `, ${plan.goal} sessions as the goal` : ''}.`];
  const known = plan.cat && usedCats().find(c => c.key === catKey(plan.cat));
  const much = `${plan.effort ? `, planned effort ${long(plan.effort)}` : ''}${plan.cat ? (known ? `, in ${known.name}` : `, in the new category ${capital(plan.cat)}`) : ''}`;
  const lack = plan.deadline ? lackOf({ id: 'new', due: plan.day, deadline: plan.deadline, effort: plan.effort }) : '';
  if (plan.deadline) return ['mine', `A task with the deadline ${dayName(plan.deadline, now.date)}${much}: ${text}. It ${plan.day ? 'starts' : 'comes up'} ${onDay(dayOf({ due: plan.day, deadline: plan.deadline, effort: plan.effort }), now.date)}.${lack && ` ${lack}`}`];
  return ['mine', `A task ${day(plan.day)}${much}: ${asTask(plan)}.`];
}
const asTask = plan => plan.verb === 'chase' ? `Chase ${plan.who}: ${plan.text}` : plan.verb === 'owe' ? `For ${plan.who}: ${plan.text}` : plan.text;

function act(plan, keep) {
  const now = ownerNow(), { verb, text } = plan;
  if (verb === 'focus') return start(findItem(text) || (text ? { kind: 'new', id: newId(), text } : null), plan.mins);
  if (['busy', 'free', 'away'].includes(verb)) return setStatus(verb, plan.mins && later(now, plan.mins), text);
  if (verb === 'back') return endStatus();
  if (verb === 'did') return addWork(plan);
  if (verb === 'allocate') return allocate(plan);
  if (PLANS.includes(verb)) return setDay(plan.day, planOf(plan));
  if (verb === 'leave') {
    const item = { id: newId(), from: plan.from, to: plan.to, label: LEAVE };
    return edit({ profile: d => { d.daysOff.push(item); } }, `Colleagues see: ${LEAVE} ${spanText(plan.from, plan.to)}.`, [['profile', 'daysOff', item.id]]);
  }
  if (plan.rhythm) {
    const item = { id: newId(), text, rhythm: plan.rhythm, goal: plan.goal, log: [], since: now.date };
    return edit({ private: d => { d.long.push(item); } }, 'Added to the long game.', [['private', 'long', item.id]]);
  }
  if (verb === 'owe' && !keep) {
    const item = { id: newId(), side: 'theirs', who: plan.who, what: text, since: now.date, due: plan.day || '' };
    return edit({ profile: d => { d.waiting.push(item); } }, `${plan.who} sees that on your page.`, [['profile', 'waiting', item.id]]);
  }
  const { task, put } = newTask(plan);
  const saving = edit({ private: put }, `Added ${task.deadline ? `with the deadline ${dayName(task.deadline, now.date)}` : task.due ? `for ${dayName(task.due, now.date)}` : 'without a date'}.`, [['private', 'tasks', task.id]]);
  if (plan.cat) offerAlike(plan.cat, saving);
  return saving;
}
// A new task from what was typed, and what puts it on the list.
function newTask(plan) {
  const task = { id: newId(), text: asTask(plan), due: plan.day || '', done: '', ...(plan.deadline && { deadline: plan.deadline }), ...(plan.effort && { effort: plan.effort }) };
  return { task, put: d => { d.tasks.push(plan.cat ? { ...task, cat: keepCat(d, plan.cat) } : task); } };
}

let command = null;
function makeCommand() {
  const input = el('input', { id: 'command', type: 'text', maxLength: 300, autocomplete: 'off', spellcheck: false, 'aria-label': 'Add a task or give a command', placeholder: 'Add a task, or type: focus 50, busy until 15:00, owe Nikos review friday', oninput: update });
  // A press on the line below the box must not take the cursor out of the box.
  const preview = el('p', { class: 'preview', 'aria-live': 'polite', onmousedown: event => event.preventDefault() });
  // At rest it is one line of the header. In use it unfolds over the page: when it is clicked
  // or typed in, not just because the cursor stands in it when the page is opened.
  const unfold = yes => command.classList.toggle('unfolded', yes);
  // After # it offers the categories that fit, so that none is written in two ways. Tab takes
  // the first one.
  const TYPED = /(?:^|\s)#([\p{L}\d_&+/-]*)$/u, written = c => `#${c.name.replace(/ /g, '_')}`;
  // Only those that would count: "sign up for #drafting" is a sentence, and a line for
  // colleagues has no category. One that is written out in full comes first, so Tab keeps it.
  const counts = c => { const before = input.value.replace(/#[^\s#]*$/, ''); return !before.trim() || catKey(understand(before + written(c), ownerNow())?.cat || '') === c.key; };
  const fitting = () => {
    const hit = input.value.match(TYPED), key = hit && catKey(hit[1]);
    return hit ? usedCats().filter(c => c.key.startsWith(key) && /^#\p{L}/u.test(written(c)) && TYPED.test(written(c)) && counts(c)).sort((a, b) => (b.key === key) - (a.key === key)).slice(0, 6) : [];
  };
  const complete = c => { input.value = `${input.value.replace(/#[^\s#]*$/, '')}${written(c)} `; update(); };
  const run = async keep => {
    const line = input.value, plan = understand(line, ownerNow());
    if (!plan || plan.bad) return;
    input.value = '';
    update();
    unfold(false);   // what was added shows right below
    // If it could not be saved, the line comes back to be tried again.
    if (!await act(plan, keep) && !input.value) { input.value = line; update(); }
  };
  function update() {
    const plan = understand(input.value, ownerNow()), [who, text] = plan ? explain(plan, false) : ['', ''], fit = fitting().filter((c, i, list) => list.length > 1 || !input.value.endsWith(written(c)) && catKey(input.value.match(TYPED)[1]) !== c.key), all = `${who}${text}${fit.map(c => c.name)}`;
    preview.className = `preview ${who}`;
    if (preview.dataset.text === all) return;
    preview.dataset.text = all;
    preview.replaceChildren(...fit.map(c => button(c.name, () => complete(c), { class: `pill hue-${c.hue}`, title: 'Puts it in this category' })),
      ...(plan ? [who !== 'bad' && el('span', { class: 'tag' }, who === 'open' ? 'Colleagues see' : 'Only you'), el('span', {}, text)].filter(Boolean) : [el('span', { class: 'meta' }, 'Enter adds it. The line here says first who will see it. A word like #drafting is its category. Press ? for all commands and keys.')]));
  }
  command = el('form', { class: 'command', onsubmit: event => { event.preventDefault(); run(false); }, onkeydown: event => {
    if (event.key === 'Enter' && event.ctrlKey) { event.preventDefault(); run(true); }
    // Right after a # word Tab finishes that word. It does not leave the box: the next stop is
    // a button, and the Enter that is meant to add the task would press it.
    if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && TYPED.test(input.value)) {
      event.preventDefault();
      const [first] = fitting();
      if (first) complete(first); else { input.value += ' '; update(); }
    }
    if (event.key === 'Escape') { input.value = ''; update(); input.blur(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); const seen = where => [...document.querySelectorAll(`${where} .row [data-key$=":tick"]`)].find(t => t.checkVisibility()); (seen('.today') || document.querySelector('.today summary') || seen('main'))?.focus(); }
    if (event.key === '?' && !input.value) { event.preventDefault(); document.getElementById('help').togglePopover(); }
  } }, input, preview);
  input.addEventListener('click', () => unfold(true));
  input.addEventListener('input', () => unfold(true));
  input.addEventListener('blur', () => unfold(false));   // what was typed stays in the line
  command.update = update;
  command.begin = (text, from, to) => { input.focus(); unfold(true); input.value = text; input.setSelectionRange(from ?? text.length, to ?? text.length); update(); };
  return command;
}

// ---------- status ----------

const handNow = () => { const now = ownerNow(), hand = byHand(now.date); return hand && hand.from <= now.time && now.time < hand.to ? state.profile.override : null; };
// A focus time ends when the next busy time in the schedule or the calendar begins.
function cutAtBusy(until) {
  const now = ownerNow(), next = slotsOn(now.date).filter(s => s.kind === 'busy' && s.from > now.time).map(s => s.from).sort()[0];
  return next && (until.date > now.date || next < until.time) ? { date: now.date, time: next } : until;
}
const asOverride = (kind, until, note, set) => ({ kind, until: until ? `${until.date}T${until.time}` : '', day: ownerNow().date, note, set });
// What the page would say after a change, so that nothing here can promise something else
// than what colleagues then see.
function ifSo(change, read) {
  const before = state;
  state = { ...state, days: new Map(), profile: structuredClone(state.profile) };
  try { change(state.profile); return read(); } finally { state = before; }
}
const signWith = override => ifSo(p => { p.override = override; }, () => signText(availability()));

// Another status, or none, ends the focus time of what is being worked on. When it ended is
// kept, so that its minutes count for the task.
function changeStatus(to) {
  const r = state.private.running, at = Date.now(), parts = { profile: d => { d.override = to; } }, touched = [['profile', 'override']];
  if (r && r.until > at) { parts.private = d => { if (d.running && d.running.set === r.set) d.running.until = at; }; touched.push(['private', 'running']); }
  return edit(parts, `Colleagues see: ${signWith(to)}.`, touched);
}
function setStatus(kind, until, note = '') {
  wanted = '';   // the questions may step back now
  return changeStatus(asOverride(kind, until, note, Date.now()));
}
const endStatus = () => changeStatus(null);

// ---------- one day that differs from the usual week ----------

// What was chosen for a day stays, also if it is the usual at the moment: the usual week can
// change later. Only an empty choice means the usual. A desk is part of the office, so a day
// spent elsewhere has none.
function lean(plan, day) {
  const out = {};
  if (plan.hours?.length) out.hours = plan.hours;
  if (plan.lunch?.length) out.lunch = plan.lunch;
  if (plan.desk && (plan.place || usualPlace(day)) === 'office') { out.place = 'office'; out.desk = plan.desk; } else if (plan.place) out.place = plan.place;
  return Object.keys(out).length ? out : null;
}
// Changes some of { hours, place, desk } of a day, and leaves the others as they then are.
const dayEdit = (day, to) => p => { const next = lean({ ...p.days[day], ...to }, day); if (next) p.days[day] = next; else delete p.days[day]; };
// Such a change, and what colleagues then read about that day.
function dayChange(day, to) {
  const change = dayEdit(day, to), when = onDay(day, ownerNow().date), hours = to.hours && (to.hours.length ? to.hours : usualHours(day));
  const say = ifSo(change, () => !hours ? placeLine(day) : hours.length ? `At work ${when} from ${hoursText(hours)}` : `Not at work ${when}`);
  return { change, say: `${say}${shownFrom(day)}` };
}
// Next days shows two weeks.
const shownFrom = day => day > addDays(dayToShow(), 14) ? `, shown from ${shortDay(addDays(day, -14))} on` : '';
const planOf = plan => plan.verb === 'hours' ? { hours: plan.hours } : plan.verb === 'desk' ? { place: 'office', desk: plan.text } : { place: plan.verb };
function setDay(day, to) {
  const { change, say } = dayChange(day, to);
  return edit({ profile: change }, `Colleagues see: ${say}.`, [['profile', 'days', day]]);
}
// ---------- moving what stands in the schedule ----------

// The lunch break of a single day. It can begin at every quarter of an hour, and at its usual
// time, if it then lies in the working hours, with work before and after it. Of several breaks
// none passes another.
const breaksIn = slots => slots.filter(s => s.kind === 'lunch').map(({ from, to, label }) => ({ from, to, ...(label && { label }) })).sort((a, b) => a.from.localeCompare(b.from));
const lunchOf = date => breaksIn(hoursOn(date)), usualLunch = date => breaksIn(plannedHours(date, { ...planOn(date), lunch: [] }));
function lunchStarts(date, lunch, every = 15) {
  const long = minutes(lunch.to) - minutes(lunch.from), work = hoursOn(date).filter(s => s.kind === 'free'), others = lunchOf(date).filter(s => s.from !== lunch.from), usual = usualLunch(date), out = [];
  for (let from = 0; from + long < 1440; from++) {
    const s = { from: clockTime(from), to: clockTime(from + long) };
    if ((from % every === 0 || s.from === lunch.from || usual.some(u => u.from === s.from)) && lunchFits(s, work) && others.every(o => o.from < lunch.from ? o.to <= s.from : s.to <= o.from)) out.push(s.from);
  }
  return out;
}

// Back at its usual time it follows the usual week again.
function moveLunch(date, lunch, from) {
  const to = lunchMove(date, lunch, from);
  return to ? edit({ profile: to.change }, to.say, [['profile', 'days', date]]) : tell('That day was changed meanwhile. The lunch break was not moved.', [], true);
}
// What such a move changes, and what it then says, or null if it is not possible.
function lunchMove(date, lunch, from) {
  const now = lunchOf(date).find(s => s.from === lunch.from);
  if (!now || !lunchStarts(date, lunch, 1).includes(from)) return null;
  const to = clockTime(minutes(from) + minutes(lunch.to) - minutes(lunch.from)), next = lunchOf(date).map(s => s.from === lunch.from ? { ...now, from, to } : s);
  const change = dayEdit(date, { lunch: JSON.stringify(next) === JSON.stringify(usualLunch(date)) ? [] : next }), text = `${now.label || LUNCH} ${onDay(date, ownerNow().date)} from ${from} to ${to}`;
  // A talk, a shared appointment or a status set by hand is stronger for colleagues.
  const other = ifSo(change, () => stretches(date).find(s => !s.lunch && s.from < to && from < s.to));
  return { change, say: other ? `${text}. For some of that time colleagues see ${WORDS[other.kind]}.` : `Colleagues see: ${text}${shownFrom(date)}.` };
}
// The minutes of a commute on one day: ways holds the one that was changed (to or back).
function putWays(d, date, ways) {
  const usual = d.commute.week[weekday(date)] || USUAL_WAYS, next = { ...(d.commute.days[date] || usual), ...ways };
  if (next.to === usual.to && next.back === usual.back) delete d.commute.days[date]; else d.commute.days[date] = next;
}
const waysPaths = date => [['private', 'commute', date], ['private', 'was', date]];
// Comments on the entries of the schedule. They are private, and each belongs to one entry by its
// key. That of a talk is the private note of its question, which the desk shows as well.
const remarkOf = key => key.startsWith('ask|') ? state.private.notes[key.slice(4)] || '' : state.private.remarks[key]?.text || '';
const remarkPath = key => key.startsWith('ask|') ? ['private', 'notes', key.slice(4)] : ['private', 'remarks', key];
// from: when a lunch break usually begins, so that its comment is not taken for that of another one.
function putRemark(d, key, text, day, from) {
  const talk = key.startsWith('ask|'), all = talk ? d.notes : d.remarks, at = talk ? key.slice(4) : key;
  if (text) all[at] = talk ? text : { text, day, ...(from && { from }) }; else delete all[at];
}
// The first day a deadline can be moved to: today, or the day on which the task starts.
const firstDeadline = t => { const today = ownerNow().date; return t.due > today ? t.due : today; };
function moveDeadline(id, day) {
  const t = openTasks().find(x => x.id === id), today = ownerNow().date;
  if (!t) return;
  if (day < firstDeadline(t)) return tell(day < today ? 'That day is over.' : `The task starts ${onDay(t.due, today)}, so its deadline cannot be earlier.`, [], true);
  const lack = lackOf({ ...t, deadline: day });
  return changeTask(id, { deadline: day }, `The deadline is ${dayName(day, today)} now.${lack && ` ${lack}`}`);
}

function extend() {
  const o = state.profile.override, end = later({ date: o.until.slice(0, 10), time: o.until.slice(11, 16) }, 15), until = o.kind === 'focus' ? cutAtBusy(end) : end, text = `${until.date}T${until.time}`;
  const r = state.private.running, parts = { profile: d => { if (d.override) d.override.until = text; } }, touched = [['profile', 'override']];
  if (r && r.set === o.set) { parts.private = d => { if (d.running && d.running.set === r.set) d.running.until = instant(until.date, until.time); }; touched.push(['private', 'running']); }
  return edit(parts, `Colleagues see: ${signWith({ ...o, until: text })}.`, touched);
}

// ---------- the things that can be worked on ----------

// Tasks are private. Promises and work items are lines of the public page. Each is known
// by its kind and id, so what a button does always starts from the newest data.
const taskItem = t => ({ kind: 'task', id: t.id, text: t.text, due: t.due, day: dayOf(t), task: t });
const promiseItem = w => ({ kind: 'promise', id: w.id, who: w.who, text: w.what, due: w.due || '', day: w.due || '' });
const workItem = w => ({ kind: 'work', id: w.id, text: w.title });
const openTasks = () => state.private.tasks.filter(t => !t.done);
const promises = () => state.profile.waiting.filter(w => w.side === 'theirs');

// The item a typed topic means: the one with that text, else the only one that begins with
// it, else the only one that contains it. If several fit, none is taken.
function findItem(topic, kinds) {
  const bare = text => wordsOf(text).join(' ').toLowerCase(), t = bare(topic || '');
  if (t.length < 3) return null;
  const all = [...state.private.assignments.map(assignItem), ...state.profile.work.map(workItem), ...promises().map(promiseItem), ...openTasks().map(taskItem)].filter(i => !kinds || kinds.includes(i.kind));
  const same = all.filter(i => bare(i.text) === t), begins = all.filter(i => bare(i.text).startsWith(t)), like = all.filter(i => bare(`${i.who || ''} ${i.text} ${i.note || ''}`).includes(t));
  return same[0] || (begins.length === 1 ? begins[0] : like.length === 1 ? like[0] : null);
}

// Starting something is the status update: the sign says Focusing, and the desk remembers
// what for. Only the title of an item that is on the public page right now is ever shown
// to colleagues.
function start(item, mins) {
  wanted = '';   // the questions may step back now
  const shown = item && item.kind === 'work' && state.profile.work.find(w => w.id === item.id);
  const today = ownerNow().date, set = Date.now(), to = asOverride('focus', cutAtBusy(later(ownerNow(), mins)), shown ? shown.title : '', set);
  const parts = { profile: d => {
    d.override = to;
    const w = item && item.kind === 'work' && d.work.find(x => x.id === item.id);
    if (w) { w.updated = today; if (w.column === 'next') w.column = 'now'; }
  } };
  const touched = [['profile', 'override']], last = worked(), r = state.private.running;
  // Focus without a topic ends what was being worked on, like any other status.
  if (!item && r && r.until > set) { parts.private = d => { if (d.running && d.running.set === r.set) d.running.until = set; }; touched.push(['private', 'running']); }
  if (item) {
    touched.push(...last.touched);
    if (item.kind === 'work') touched.push(['profile', 'work', item.id]);
    if (item.kind === 'new') touched.push(['private', 'tasks', item.id]);
    if (item.kind === 'long') touched.push(['private', 'long', item.id]);
    touched.push(['private', 'running']);
    const running = { kind: item.kind === 'new' ? 'task' : item.kind, id: item.id, text: item.who ? `${item.who}: ${item.text}` : item.text, set, until: instant(to.until.slice(0, 10), to.until.slice(11, 16)) };
    parts.private = d => {
      last.put(d);
      if (item.kind === 'new') d.tasks.push({ id: item.id, text: item.text, due: '', done: '' });
      const l = item.kind === 'long' && d.long.find(x => x.id === item.id);
      if (l && !l.log.includes(today)) l.log.push(today);
      d.running = running;
    };
  }
  return edit(parts, `Colleagues see: ${signWith(to)}.`, touched, 'now', 'today');
}

// Ticks something off, wherever it lives. The status goes back only if this started it.
function finish(item, say = 'Done.') {
  const today = ownerNow().date, r = state.private.running, mine = r && r.kind === item.kind && r.id === item.id;
  const parts = {}, touched = [];
  const add = (file, change) => { const before = parts[file]; parts[file] = d => { if (before) before(d); change(d); }; };
  if (item.kind === 'task') {
    touched.push(['private', 'tasks', item.id]); add('private', d => { const t = d.tasks.find(x => x.id === item.id); if (t) t.done = today; });
    // Work that was planned for it later on is not needed any more.
    const now = ownerNow(), rest = blocks().filter(b => b.kind === 'task' && b.item === item.id && b.mins === undefined && `${b.date} ${b.from}` > `${now.date} ${now.time}`).map(b => b.id);
    touched.push(...rest.map(id => ['private', 'blocks', id])); add('private', d => { d.blocks = d.blocks.filter(b => !rest.includes(b.id)); });
  }
  if (item.kind === 'promise' || item.kind === 'chase') { touched.push(['profile', 'waiting', item.id]); add('profile', d => { d.waiting = d.waiting.filter(x => x.id !== item.id); }); }
  if (item.kind === 'work') { touched.push(['profile', 'work', item.id]); add('profile', d => { d.work = d.work.filter(x => x.id !== item.id); }); }
  if (mine) {
    const last = worked();
    touched.push(...last.touched.filter(x => x[2] !== item.id), ['private', 'running']);
    add('private', d => { last.put(d); d.running = null; });
    if (handNow()?.set === r.set) { touched.push(['profile', 'override']); add('profile', d => { d.override = null; }); }
  }
  if (state.private.lines[item.id]) { touched.push(['private', 'lines', item.id]); add('private', d => { delete d.lines[item.id]; }); }
  // How good the plan was is most useful to know at the moment a task is done.
  const task = item.kind === 'task' && state.private.tasks.find(t => t.id === item.id), sums = task ? figures(task) : '';
  return edit(parts, item.kind === 'promise' || item.kind === 'work' ? 'Done, and off your public page.' : sums ? `Done: ${sums}.` : say, touched, 'now');
}

const changeTask = (id, to, say) => edit({ private: d => { const t = d.tasks.find(x => x.id === id); if (t) Object.assign(t, to, to.cat && { cat: keepCat(d, to.cat, t.cat) }); } }, say, [['private', 'tasks', id]], 'today');
// What was measured on a task of an assignment was still used up when the task is gone.
function handOver(d, t) {
  const a = t.cat && d.assignments.find(x => x.cat === t.cat);
  if (a) a.log = added(a.log, t.log || {}); else if (d.assignments.length) d.elsewhere = added(d.elsewhere, dated(t.log));
  // Planned work for the assignment still has to know what those minutes were for.
  if (a) for (const x of [...d.ran, ...d.blocks]) if (x.kind === 'task' && x.item === t.id) x.load = a.id;
}
function removeTask(id) {
  const t = state.private.tasks.find(x => x.id === id), a = ownerOf(t), kept = a && sumOf(dated(t.log)), planned = blocks().filter(b => b.kind === 'task' && b.item === id && b.mins === undefined).map(b => b.id);
  return edit({ private: d => { const gone = d.tasks.find(x => x.id === id); if (gone) handOver(d, gone); d.tasks = d.tasks.filter(x => x.id !== id); d.blocks = d.blocks.filter(b => !planned.includes(b.id)); } },
    `Task removed.${kept ? ` The ${long(kept)} measured on it stay with ${catOf(a).name}.` : ''}`, [['private', 'tasks', id], a ? ['private', 'assignments', a.id, 'log'] : ['private', 'elsewhere'], ...planned.map(x => ['private', 'blocks', x])], 'today');
}
// Sets the start of a task. It cannot be put off beyond its deadline, unless that has passed.
function moveTask(t, due) {
  const today = ownerNow().date, to = t.deadline >= today && due > t.deadline ? t.deadline : due, lack = t.deadline ? lackOf({ ...t, due: to }) : '';
  const say = to !== due ? `Moved to ${dayName(to, today)}, the day of its deadline.` : due || !t.deadline ? (due ? `Moved to ${dayName(due, today)}.` : 'It has no date any more.')
    : t.deadline < today ? `Under Today: its deadline was ${shortDay(t.deadline)}.` : `It comes up ${onDay(dayOf({ ...t, due }), today)}, in time for its deadline.`;
  return changeTask(t.id, { due: to }, `${say}${lack && ` ${lack}`}`);
}
const moveItem = (item, due) => item.kind === 'task' ? moveTask(item.task, due)
  : edit({ profile: d => { Object.assign(d.waiting.find(w => w.id === item.id) || {}, { due }); } }, `${item.who} sees ${due ? 'the new day' : 'no day any more'}.`, [['profile', 'waiting', item.id]], 'today');

// ---------- categories of tasks ----------

// A task can have one category (cat), private like the task. One exists for as long as a task
// or an assignment has it. private.cats holds how it is written and its colour, by a key that is the same for
// "Drafting", "drafting" and "DRAFTING", and in Greek with or without accents.
const catKey = name => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/[\s_-]+/g, ' ').trim();
const cleanCat = name => name.replace(/^#/, '').replace(/[\s_]+/g, ' ').trim().slice(0, 30).trim();
const catOf = t => t.cat ? { key: t.cat, hue: 0, ...(state.private.cats || {})[t.cat], name: (state.private.cats || {})[t.cat]?.name || capital(t.cat) } : null;
const usedCats = () => [...new Set([...state.private.assignments, ...state.private.tasks].map(t => t.cat).filter(Boolean))].map(cat => catOf({ cat })).sort((a, b) => a.name.localeCompare(b.name));
const pill = c => c && el('span', { class: `pill hue-${c.hue}` }, c.name);
// Finds a category in the data by its name, or makes it, with the colour that is used least.
// had is the category the task has now: if it is the same one, written differently, that is a
// correction of how it is written, and counts for all its tasks.
function keepCat(d, name, had) {
  const key = catKey(name), all = d.cats = d.cats || {}, live = Object.keys(all).filter(k => [...d.assignments, ...d.tasks].some(t => t.cat === k));
  if (!live.includes(key)) {
    const times = hue => live.filter(k => all[k].hue === hue).length, hues = [0, 1, 2, 3, 4, 5];
    all[key] = { name: capital(cleanCat(name)), hue: hues.reduce((best, hue) => times(hue) < times(best) ? hue : best) };
  } else if (had === key) all[key].name = cleanCat(name);
  return key;
}
// Once a category is there, other tasks may begin with its name and a colon, written so before
// there were categories. They are not changed without asking.
async function offerAlike(name, saving) {
  const key = catKey(name), alike = () => openTasks().filter(t => !t.cat && prefixOf(t.text)?.key === key);
  if (!await saving || !alike().length) return;
  const n = alike().length, { name: shown } = catOf({ cat: key }), undo = undoLast;
  tell(`${n === 1 ? 'Another task begins' : `${n} other tasks begin`} with "${shown}:".`, [[`Put ${n === 1 ? 'it' : 'them'} in ${shown}`, () => {
    const ids = alike().map(t => t.id);
    edit({ private: d => { for (const t of d.tasks) if (ids.includes(t.id) && !t.cat) Object.assign(t, { cat: keepCat(d, shown), text: prefixOf(t.text)?.rest || t.text }); } },
      `${count(ids.length, 'task')} moved to ${shown}. The pill replaces "${shown}:" in the title.`, ids.map(id => ['private', 'tasks', id]), 'today');
  }], ...(undo ? [['Undo', undo.run]] : [])]);
}

// ---------- deadlines, planned and measured effort of tasks ----------

// A task can have a deadline, an effort in minutes, and a log: the minutes worked on it, by
// day. Focus time counts by itself. All of it is private, like the task.
const sumOf = log => Object.values(log || {}).reduce((all, mins) => all + mins, 0);
// Minutes of the focus time that is running or just over, as far as it went.
const ranFor = r => r && r.until ? Math.max(0, Math.round((Math.min(Date.now(), r.until) - r.set) / 60000)) : 0;
// Those of a task or an assignment that are not in its log yet.
const liveOn = id => { const r = state.private.running; return r && ['task', 'assignment'].includes(r.kind) && r.id === id ? ranFor(r) : 0; };
// Minutes worked on a task from a day on that are in no log of its own, because they are in the hours that
// were entered in By week for that week, see askedFor.
const inTyped = (id, from = '', d = state.private) => total([...d.blocks, ...d.ran].filter(x => x.in && x.kind === 'task' && x.item === id && (x.date || zoned(x.set).date) >= from).map(x => x.in));
const spentOn = t => sumOf(t.log) + liveOn(t.id) + inTyped(t.id);
// effort is the plan. It stays as the owner set it, so that it can be compared with what was
// measured. need is what the owner said later: so many minutes (mins) still needed, when so
// many (at) were measured. From then on that counts for the days ahead, and not the plan.
const sized = t => !!(t.effort || t.need);
const openOf = t => (t.need ? t.need.mins + t.need.at : t.effort || 0) - spentOn(t);   // below 0 if it took longer
const leftOf = t => Math.max(0, openOf(t));
// Both figures in words, for a task that is done. Nothing if there is neither.
const figures = t => t.effort || spentOn(t) ? `${t.effort ? `planned ${long(t.effort)}` : 'no planned effort'}, measured ${long(spentOn(t))}` : '';
// Puts the minutes of the last focus time into the log, before something else takes its place.
// They belong to the day it began. If another window has done it already, the focus time is no
// longer the one in the data, and nothing is added a second time.
function worked() {
  const r = state.private.running, mins = ranFor(r), day = r && r.set ? zoned(r.set).date : '', list = r?.kind === 'assignment' ? 'assignments' : 'tasks';
  // With assignments every minute counts for something: this may be for none of them, or for one
  // that has been removed meanwhile.
  const own = mins && ['task', 'assignment'].includes(r.kind) && state.private[list].some(t => t.id === r.id);
  if (!own && !(mins && (state.private.assignments.length || r.kind === 'assignment'))) return { put() {}, touched: [] };
  // What is in the hours that were entered for that week already is not added to them.
  const in_ = aheadOf(partOf(day)).taken;
  return { touched: [!own ? ['private', 'elsewhere'] : list === 'tasks' ? ['private', list, r.id] : ['private', list, r.id, 'log'], ['private', 'ran', String(r.set)]], put(d) {
    const t = own && d[list].find(x => x.id === r.id);
    if (d.running?.set !== r.set || (own && !t)) return;
    if (t) t.log = added(t.log || {}, { [day]: mins - in_ }); else d.elsewhere = added(d.elsewhere, { [day]: mins - in_ });
    // When it was is kept for a month: planned work must not count the same time again.
    d.ran = [...d.ran.filter(x => x.id !== String(r.set)), { id: String(r.set), kind: r.kind, item: r.id, set: r.set, until: r.set + mins * 60000, zone: ownZone(), ...(in_ && { in: in_ }) }];
  } };
}
// What was done of a task today, by the log and by a focus time that began today.
function didToday(t) {
  const today = ownerNow().date, r = state.private.running, live = liveOn(t.id);
  return ((t.log || {})[today] || 0) + inTyped(t.id, today) + (live && zoned(r.set).date === today ? live : 0);
}
// The log with another sum. What is added counts for the given day; without one it was done at
// some time before, which is all that "Done so far" in the form says. What is taken off comes
// from there first, then from the latest days.
function logOf(log, sum, day = 'before') {
  const out = { ...log };
  let less = sumOf(out) - sum;
  if (less < 0) out[day] = (out[day] || 0) - less;
  for (const key of Object.keys(out).sort().reverse()) { const off = Math.max(0, Math.min(out[key], less)); out[key] -= off; less -= off; if (!out[key]) delete out[key]; }
  return out;
}
const addTime = (id, mins, say, day = ownerNow().date) => edit({ private: d => { const t = d.tasks.find(x => x.id === id); if (t) t.log = logOf(t.log, sumOf(t.log) + mins, day); } }, say, [['private', 'tasks', id]], 'today');

// Working minutes of a day that nothing else takes: from now on if it is today, without busy
// times, agreed talks and the entries of the owner's own calendars.
const rooms = new WeakMap();   // worked out once for each drawing of the page
function roomOn(date) {
  if (!rooms.has(state.days)) rooms.set(state.days, new Map());
  const known = rooms.get(state.days);
  if (!known.has(date)) {
    const now = ownerNow(), begin = date === now.date ? now.time : '00:00', own = withCalendars() ? agenda(date) : { whole: [], timed: [] };
    // The lunch break belongs to the hours, also if the owner went away a little earlier. An
    // absence that lasts longer than the break is no lunch: what is left then is what comes after it.
    const all = stretches(date, false), hours = hoursOn(date), gone = all.filter(s => s.kind === 'away');
    const lunch = hours.filter(s => s.kind === 'lunch' && !gone.some(g => !g.lunch && g.from < s.to && g.to > s.to));
    const work = inOrder(within([...all.filter(s => s.kind === 'free' || s.kind === 'focus'), ...within(lunch, gone)], hours)).map(s => ({ from: s.from > begin ? s.from : begin, to: s.to })).filter(isSlot);
    const taken = own.whole.some(e => (e.kind === 'off' || e.kind === 'busy') && !e.working && !e.apart) ? work : inOrder(within(own.timed.filter(e => e.hue !== 'own' && !e.apart && (e.kind === 'busy' || e.kind === 'off')), work));
    known.set(date, lengthOf(work) - lengthOf(taken));
  }
  return known.get(date);
}
const FAR = 400;   // days: what is due later than this is not worked out day by day
// The days up to a deadline on which there is time to work.
function daysTo(deadline, from = ownerNow().date) {
  const out = [];
  // The count is a guard: the day after 9999-12-31 is no longer greater than it, as text.
  for (let date = from, n = 0; date <= deadline && n <= FAR; date = addDays(date, 1), n++) if (roomOn(date) >= 15) out.push(date);
  return out;
}
const isFar = deadline => daysBetween(ownerNow().date, deadline) > FAR;
// The start the owner chose, or nothing. A start after a deadline that is still ahead cannot
// be meant (older data has such pairs), and would hide the task until it is too late.
const startOf = t => t.deadline >= ownerNow().date && t.due > t.deadline ? '' : t.due;
// The day on which a task comes up. If the owner chose its start (due), that day and no other:
// if it leaves too little time, the page says so. Without one the deadline decides, with two
// hours a day for the work and one day in hand. That goes by what was left this morning, so
// that the work of today does not move it away from today.
function dayOf(t) {
  if (!t.deadline || startOf(t)) return t.due;
  const today = ownerNow().date;
  let start = t.deadline, days = 1 + Math.max(1, Math.ceil((openOf(t) + didToday(t)) / 120));
  for (let n = 0; start > today && n < FAR; start = addDays(start, -1), n++) if (roomOn(start) >= 15 && !--days) break;
  return start;
}
// What a task asks for: a share of today, by how much time today has of all until the
// deadline, and the average of a day. One that comes up later is spread from that day on.
const roundUp = mins => Math.ceil(mins / 5) * 5;
function paceOf(t) {
  const today = ownerNow().date, start = dayOf(t), left = leftOf(t), did = didToday(t), from = start > today ? start : today;
  if (daysBetween(from, t.deadline) > FAR) return { left, start, share: 0, did, enough: false, average: 0 };
  const days = daysTo(t.deadline, from);
  const room = days.includes(today) ? roomOn(today) : 0, all = days.reduce((sum, d) => sum + roomOn(d), 0);
  const share = start <= today && room + did ? Math.min(left + did, roundUp((left + did) * (room + did) / (all + did))) : 0;
  return { left, start, share, did, enough: left > 0 && did > 0 && did >= share, average: days.length ? Math.min(left, roundUp(left / days.length)) : left };
}
// Tasks for which the time does not reach: the work of all that are due until then, against
// the working time until then. Work that starts later can only be done from its start on,
// so this is asked for the time from today and from each later start. All tasks with the same
// deadline have the same answer: the worst period they are in, and by how much it is overbooked.
// changed is a task as it would be, to ask before it is saved.
function shortOfTime(changed) {
  const out = new Map(), today = ownerNow().date, begins = t => startOf(t) > today ? t.due : today;
  const tasks = [...openTasks().filter(x => x.id !== changed?.id), ...(changed ? [changed] : [])].filter(x => x.deadline && leftOf(x) && !isFar(x.deadline)).sort((a, b) => a.deadline.localeCompare(b.deadline));
  for (const from of [...new Set([today, ...tasks.map(begins)])].sort()) {
    const inside = tasks.filter(t => begins(t) >= from);
    let need = 0, room = 0, date = from, many = 0, days = 0;
    for (const by of new Set(inside.map(t => t.deadline))) {
      const due = inside.filter(t => t.deadline === by);
      need += due.reduce((sum, t) => sum + leftOf(t), 0); many += due.length;
      for (; date <= by; date = addDays(date, 1)) { const free = roomOn(date); room += free; if (free) days++; }
      const booked = { need, room, days, over: need - room, many, by, from: from > today ? from : '', name: due[0].text };
      if (need > room) for (const t of due) if (!(out.get(t.id)?.over >= booked.over)) out.set(t.id, booked);
    }
  }
  return out;
}

// Why, in a sentence: which tasks, what they need, and the time there is for them. With named
// it can stand by itself, above the list.
function bookedText({ need, room, days, over, many, by, from, name }, named = false) {
  // Only what is so: a calendar can be told to take no time from tasks.
  const entries = state.cal.fresh || calendars().some(c => c.use !== 'off' && !c.apart);
  const who = many > 1 ? `${many} tasks due by ${shortDay(by)} need ${long(need)}` : `${named ? `"${name}"` : 'it'} needs ${long(need)} by ${shortDay(by)}`;
  return `Overbooked by ${long(over)}: ${who}, and ${from ? `from ${shortDay(from)} ` : ''}until then you have ${room ? `${long(room)} of working time on ${count(days, 'day')}` : 'no working time'}. ${entries ? 'Holidays, leave and your calendar entries' : 'Holidays and leave'} are already taken off.`;
}
// For a task as it would be: said at the moment it is chosen, because a task that starts later
// is out of sight.
function lackOf(t) {
  const booked = t.deadline < ownerNow().date ? null : shortOfTime(t).get(t.id);
  return booked ? bookedText(booked) : '';
}

// How a task stands, in one line under it: always with both figures, the planned effort and
// the measured one. A task that has neither, nor a deadline, needs no line in the list.
function planLine(t, short = shortOfTime(), always = false) {
  const today = ownerNow().date, spent = spentOn(t), left = leftOf(t), parts = [], late = t.deadline && t.deadline < today, lack = short.get(t.id), over = spent + left - (t.effort || 0);
  if (!always && !sized(t) && !t.deadline && !spent) return null;
  if (sized(t)) parts.push(el('progress', { max: spent + left, value: spent, 'aria-label': `Progress of ${t.text}` }));
  parts.push(el('span', {}, t.effort ? `planned ${long(t.effort)}` : 'no planned effort'), el('span', {}, `measured ${long(spent)}`));
  if (t.need && left) parts.push(el('span', {}, `${long(left)} still needed${t.effort && over ? `, ${long(Math.abs(over))} ${over > 0 ? 'more' : 'less'} than planned` : ''}`));
  const start = startOf(t);
  if (start > today && t.deadline) parts.push(el('span', {}, `starts ${dayName(start, today)}`));
  if (t.deadline) parts.push(el('span', { class: late || t.deadline === today ? 'late' : '' }, late ? `deadline was ${shortDay(t.deadline)}` : `deadline ${dayName(t.deadline, today)}`));
  if (sized(t) && !left) parts.push(el('span', {}, t.effort && over > 0 ? `${long(over)} more than planned` : t.need ? 'the time still needed is used up' : 'the planned effort is used up'));
  else if (sized(t) && t.deadline > today) {
    const pace = paceOf(t), togo = pace.share - pace.did;
    if (pace.average) parts.push(el('span', {}, pace.start > today ? `${long(pace.average)} a day${start ? '' : ` from ${dayName(pace.start, today)}`}` : pace.enough ? 'enough for today' : pace.share ? `${long(togo)}${pace.did ? ' more' : ''} to do today` : `${long(pace.average)} a day`));
  }
  else if (sized(t) && !t.need) parts.push(el('span', {}, `${long(left)} left`));
  else if (!sized(t) && t.deadline > today && !isFar(t.deadline)) parts.push(el('span', {}, `${count(daysTo(t.deadline, start > today ? start : today).length, 'working day')}${start > today ? '' : ' until then'}`));
  if (lack && !late) parts.push(el('span', { class: 'late', title: bookedText(lack) }, `overbooked by ${long(lack.over)}`));
  return el('p', { class: 'meta planline' }, parts);
}

// ---------- assignments: hours for each month ----------

// An assignment has hours for a month that are to be used up by its end: what is left then is
// gone. It has no deadline and is never done. private.assignments lists them: { id, cat, note,
// hours, log }. cat is a category, so a task of that category is work on it and brings its
// time along. hours are minutes by month, and count from that month on until the next entry. log
// holds minutes by day that belong to no task. private.elsewhere is such a log for everything
// that is no assignment. private.spans keeps how long the days were that are over, and
// private.norms how long the usual week had them.
const assignItem = a => ({ kind: 'assignment', id: a.id, text: catOf(a).name, note: a.note });
const ownerOf = task => task?.cat && state.private.assignments.find(a => a.cat === task.cat);
const monthOf = date => date.slice(0, 7);
const monthAfter = (month, n = 1) => { const d = utc(`${month}-01`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const daysOf = month => { const out = []; for (let d = `${month}-01`; monthOf(d) === month; d = addDays(d, 1)) out.push(d); return out; };
const monthName = (month, year = false) => `${utc(`${month}-01`).toLocaleString('en-GB', { timeZone: 'UTC', month: 'long' })}${year && month.slice(0, 4) !== ownerNow().date.slice(0, 4) ? ` ${month.slice(0, 4)}` : ''}`;
const hoursIn = (a, month) => a.hours[Object.keys(a.hours).filter(m => m <= month).sort().at(-1)] || 0;
const hrs = mins => String(Math.round(mins / 6) / 10);
const total = list => list.reduce((all, x) => all + x, 0);
const dated = log => Object.fromEntries(Object.entries(log || {}).filter(([day]) => day !== 'before'));   // time without a day belongs to no month

// The owner's first day of work, or '' if it was never said. The plan, the overtime and the
// corrections begin with it: a day before it has no hours, and nothing is noted for it.
const isEarly = date => date < state.private.since;
const sinceText = () => fullDate(state.private.since);
const sinceHint = () => `Your first day of work was ${sinceText()}. It is set under Usual week.`;

// Working minutes of a whole day. A meeting is work, so entries in calendars take nothing off,
// except days off and whole days away. A day that is over stays as long as it was, whatever
// changes later. The calendars are asked first: they still know what the page has forgotten.
let dropped = {};   // plans of days that are over, which the public page forgets after two days
const spanned = new WeakMap();   // worked out once for each drawing of the page
function spanOf(date) {
  if (!spanned.has(state.days)) spanned.set(state.days, new Map());
  const known = spanned.get(state.days);
  if (!known.has(date)) known.set(date, findSpan(date));
  return known.get(date);
}
function findSpan(date) {
  if (isEarly(date) || dayOff(date)) return 0;
  if (wasOn(date)?.corrected) return lengthOf(inOrder(hoursOn(date)));
  const past = date < ownerNow().date, kept = past ? state.private.spans[date] : undefined, whole = withCalendars() ? agenda(date).whole : [];
  if (whole.some(e => !e.working && (e.free || (e.kind === 'off' && !e.apart)))) return 0;
  if (kept !== undefined && (kept || !whole.some(e => e.working))) return kept;
  const own = past && dropped[date]?.hours;
  return lengthOf(inOrder(own?.length ? own.filter(isSlot) : hoursOn(date)));
}
// Minutes that the usual week has for a day. The plan goes by them, whatever hours that day gets:
// what was worked beyond them is overtime, and no plan counts on it. Leave, holidays and days
// without work have none, also a holiday on which the owner did work.
const normed = new WeakMap();
function normOf(date) {
  if (!normed.has(state.days)) normed.set(state.days, new Map());
  const known = normed.get(state.days);
  if (!known.has(date)) known.set(date, findNorm(date));
  return known.get(date);
}
function findNorm(date) {
  const past = date < ownerNow().date, kept = past ? state.private.norms[date] : undefined;
  if (!spanOf(date) || (past && calendarsSay(date).off)) return 0;
  // A holiday that is unticked later on was a working day after all.
  if (kept !== undefined && (kept || !(withCalendars() && agenda(date).whole.some(e => e.working)))) return kept;
  return lengthOf(inOrder(plannedHours(date, {})));
}
// Writes down how long the days were that are over, once for each, while it is still known. A
// day off that a calendar names is written down before: such a day may be gone from the calendar
// when the page is next opened. Leave entered by the owner stays in the data anyway.
// Whether the calendars themselves say that a day is off or at home, also those that colleagues
// see nothing of. What is shared with colleagues begins with today.
function calendarsSay(date) {
  const says = { off: '', home: false };
  if (withCalendars()) for (const c of calendars()) for (const e of loaded.get(c.file)?.get?.(date)?.whole || []) {
    if (c.use === 'off' ? !(c.skip || []).includes(e.title) : e.kind === 'off' && (c.use === 'busy' || !c.apart)) says.off = says.off || (c.use === 'off' ? e.title : 'Out of office');
    if (c.use === 'busy' && e.kind === 'home') says.home = true;
  }
  return says;
}
// Notes how a day is while it lasts: its hours, place, desk and commute, or that it is a day off.
// Once it is over the note stays as it is, for two months, and the Schedule shows it. A day on
// which the desk was not open is noted the next time, from its plan and the calendars.
function noteOf(date) {
  const plan = state.profile.days[date] || dropped[date] || {}, own = calendarsSay(date), says = { off: calendarOff(date)?.label || own.off, home: !!state.cal.days.home[date] || own.home };
  const slots = ownOff(date) ? [] : plannedHours(date, plan), usual = weekOn(date).some(s => s.kind === 'free') && (state.profile.where || {})[weekday(date)] || '', place = plan.place || (says.home ? 'home' : usual);
  if (!says.off && !slots.some(s => s.kind === 'free')) return null;
  return { ...(says.off && { off: says.off }), place, desk: place === 'office' ? plan.desk || '' : '', slots: slots.map(bare), ways: state.private.commute.days[date] || usualWays(weekday(date)) };
}
const bare = ({ from, to, kind, label }) => ({ from, to, kind, ...(label && { label }) });
function keepDays() {
  const notes = notesDue(), first = !fixing && !state.private.opened && !lastNoted(state.private.was), own = notes ? d => addNotes(d, notes) : first && begins;
  // The very first start: the time zone is that of the computer. From then on it is the owner's, wherever the desk is opened.
  // It is saved together with the note, because another window may begin at the same moment.
  const zone = !fixing && !state.profile.me.timezone && (d => { d.me.timezone = d.me.timezone || zoneHere(); });
  if (own || zone) edit({ ...(own && { private: own }), ...(zone && { profile: zone }) });
}
// With the very first note, or without one on a day that has none, the day of the first start is kept.
const begins = d => { if (!d.opened && !lastNoted(d.was)) d.opened = ownerNow().date; };
// What the owner corrected stays, also if another window did it a moment ago.
const addNotes = (d, notes) => { begins(d); d.was = Object.fromEntries(Object.entries({ ...d.was, ...notes }).map(([day, note]) => [day, d.was?.[day]?.corrected ? d.was[day] : note]).filter(([, note]) => note)); };
// The notes that are missing or no longer right, or null.
function notesDue() {
  if (fixing || !withCalendars() || calendars().some(c => !(loaded.get(c.file) instanceof Map) && loaded.get(c.file) !== 'gone')) return null;   // a holiday in one of them would look like a working day
  const today = ownerNow().date, { was } = state.private, last = lastNoted(was, today), to = {};
  const key = n => n ? JSON.stringify([n.off || '', n.place || '', n.desk || '', (n.slots || []).map(s => [s.from, s.to, s.kind, s.label || '']), n.ways?.to, n.ways?.back]) : '';
  // Nothing is made up about days before the very first start. Since then every day is noted, also if that one was a
  // Saturday or the first day of a leave, which have no note.
  let date = last ? addDays(last, 1) : state.private.opened || today;
  if (date < addDays(today, -60)) date = addDays(today, -60);
  // The link to Outlook tells nothing about days that are over, so without a note nobody knows.
  for (; date < today && !state.cal.on; date = addDays(date, 1)) if (!was[date] && !isEarly(date)) { const note = noteOf(date); if (note) to[date] = note; }
  // What was entered in the last moments of a day may have missed its note. Its plan still knows,
  // but not better than the owner, who corrected the note.
  for (const day of Object.keys(was)) {
    const plan = day < today && (state.profile.days[day] || dropped[day]), note = was[day];
    if (!plan || note.corrected) continue;
    // What the plan does not say comes from the note, and never from the usual week of today.
    const place = plan.place || note.place, own = plannedHours(day, { ...plan, hours: plan.hours?.length ? plan.hours : (note.slots || []).filter(s => s.kind === 'free') }), told = (plan.lunch || []).some(l => own.some(s => s.kind === 'lunch' && s.from === l.from));
    const free = list => JSON.stringify(list.filter(s => s.kind === 'free' || (told && s.kind === 'lunch')).map(s => [s.from, s.to]));
    const next = { ...note, place, desk: place === 'office' ? plan.desk || '' : '', slots: (plan.hours?.length || told) && free(own) !== free(note.slots) ? own.map(bare) : note.slots, ways: state.private.commute.days[day] || note.ways };
    if (key(next) !== key(note)) to[day] = next;
  }
  const now = noteOf(today);
  if (!was[today]?.corrected && key(now) !== key(was[today])) to[today] = now;   // corrected: the time zone was set back over midnight
  return Object.keys(to).length ? to : null;
}
function keepSpans() {
  const { assignments, spans, norms } = state.private, today = ownerNow().date, usual = state.profile.week.some(s => s.kind === 'free' && isSlot(s));
  if (fixing || !assignments.length || (withCalendars() && calendars().some(c => !(loaded.get(c.file) instanceof Map) && loaded.get(c.file) !== 'gone'))) return;

  const to = {}, by = {}, last = daysOf(monthAfter(monthOf(today))).at(-1);
  // Once for each day as well, wherever the real length is known, however long ago. A holiday that
  // was worked has 0, until the owner unticks it.
  const keepNorm = date => { if (usual && date < today && !norms[date] && spanOf(date) && (norms[date] === undefined || normOf(date))) by[date] = normOf(date); };
  for (const date of Object.keys({ ...state.private.was, ...spans })) keepNorm(date);
  for (let date = `${monthAfter(monthOf(today), -1)}-01`; date <= last; date = addDays(date, 1)) {
    // A 0 that is written down would stay, also if the first day of work is set to an earlier one later on.
    if (isEarly(date) || ownOff(date) || !(wasOn(date) || assignments.some(a => hoursIn(a, monthOf(date))))) continue;   // a noted day also in a month without hours: its overtime is wanted for longer than the note is there
    keepNorm(date);
    if (wasOn(date)?.corrected) continue;   // the note of a corrected day says how long it was, for as long as it is there
    // Without a usual week nobody knows whether a day that is over had no hours: that is not written down.
    const want = date < today ? spans[date] ?? (usual || spanOf(date) ? spanOf(date) : undefined) : calendarOff(date) ? 0 : undefined;
    if (want !== spans[date]) to[date] = want;
  }
  const ahead = Object.entries(state.private.ahead ? {} : firstNotes());
  // Notes from before they said whether the week was full.
  for (const [day, note] of Object.entries(state.private.ahead || {})) if (note.full === undefined) ahead.push([day, { ...note, full: beyond(partOf(day), zoned(note.at)).full }]);
  if (ahead.length || Object.keys(to).length || Object.keys(by).length) edit({ private: d => { for (const [day, note] of ahead) if (d.ahead?.[day]?.full === undefined) d.ahead = { ...d.ahead, [day]: note }; d.spans = Object.fromEntries(Object.entries({ ...d.spans, ...to }).filter(([, mins]) => mins !== undefined)); for (const [day, mins] of Object.entries(by)) d.norms[day] = d.norms[day] || mins; } });
}

// What was measured, by assignment and day: the id of the assignment, or '' for all the rest.
// live adds the focus time that is running or was not put aside yet, as far as it is not in the hours that
// were entered for that week, or 'all' of it.
function measured(data = state.private, live = true) {
  const by = new Map([['', {}], ...data.assignments.map(a => [a.id, {}])]), owner = t => data.assignments.find(a => t?.cat && a.cat === t.cat)?.id || '';
  const add = (id, log) => { const to = by.get(id); for (const [day, mins] of Object.entries(dated(log))) to[day] = (to[day] || 0) + mins; };
  add('', data.elsewhere);
  for (const a of data.assignments) add(a.id, a.log);
  for (const t of data.tasks) add(owner(t), t.log);
  const r = data.running, ran = live ? ranFor(r) : 0, mins = ran && live !== 'all' ? ran - aheadOf(partOf(zoned(r.set).date)).taken : ran;
  if (mins) add(by.has(r.id) ? r.id : r.kind === 'task' ? owner(data.tasks.find(t => t.id === r.id)) : '', { [zoned(r.set).date]: mins });
  return by;
}
// Puts minutes on days: where there is working time without an entry, the first day first, and
// what has no room there on the last working day. usedOn says what a day has already.
function placed(days, mins, usedOn) {
  const out = {}, last = days.filter(spanOf).at(-1) || days.at(-1);
  for (const d of days) { const put = Math.max(0, Math.min(mins, spanOf(d) - usedOn(d))); if (put) { out[d] = put; mins -= put; } }
  if (mins > 0) out[last] = (out[last] || 0) + mins;
  return out;
}
const added = (log, more) => { const out = { ...log }; for (const [day, mins] of Object.entries(more)) { out[day] = Math.max(0, (out[day] || 0) + mins); if (!out[day]) delete out[day]; } return out; };

// Shares out the working time of some weeks (rooms) among assignments that have used something
// already. All of them get to the same share of their hours, so one that fell behind gets more
// in the weeks that are left. In half hours, week by week, so that no week gets more than it has.
function spread(rows, rooms) {
  const room = total(rooms), most = rows.map(r => Math.max(0, r.hours - r.used)), ids = rows.map((_, i) => i);
  const upTo = share => rows.map(r => Math.max(0, share * r.hours - r.used));
  let low = 0, high = 1;
  if (total(upTo(1)) <= room) low = 1; else for (let n = 0; n < 50; n++) { const mid = (low + high) / 2; if (total(upTo(mid)) > room) high = mid; else low = mid; }
  const need = upTo(low);
  // Half hours that add up to so many: rounded down, and those that lost the most get one more,
  // but none more than it may have.
  const halves = (want, sum, top, least = want.map(() => 0)) => {
    const out = want.map((w, i) => Math.max(least[i], Math.floor(w / 30 + 1e-6)));
    let more = Math.floor(sum / 30 + 1e-6) - total(out);
    for (const [, i] of want.map((w, i) => [out[i] - w / 30, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) if (more > 0 && out[i] * 30 < want[i] - .01 && out[i] * 30 + 30 <= top[i] + .01) { out[i]++; more--; }
    return out;
  };
  // First what each gets in all, in half hours. The minutes that are left over go where they are
  // missing.
  const end = halves(need, total(need), most).map(n => n * 30);
  let rest = total(need) - total(end);
  for (const top of [need, most]) for (const i of [...ids].sort((a, b) => (top[b] - end[b]) - (top[a] - end[a]) || a - b)) { const put = Math.max(0, Math.min(rest, top[i] - end[i])); end[i] += put; rest -= put; }
  // Then week by week, as far as the time of all weeks up to there goes.
  let run = 0, given = rows.map(() => 0);
  return rooms.map(mins => {
    run += mins;
    const now = run > room - .01 ? end : halves(end.map(n => room ? n * run / room : 0), room ? total(end) * run / room : 0, end, given.map(n => n / 30)).map(n => n * 30);
    const out = now.map((n, i) => n - given[i]);
    given = now;
    return out;
  });
}

// What the owner has scheduled goes before what the page has spread: a week gets at least that much of
// an assignment. plan and placed are minutes by row and week, rooms what each week has for all of them,
// most what each row still has in all. In steps of half an hour: the other weeks of that assignment
// give back what this one got, the other assignments make room where a week is too full and move to
// the weeks that have room by now. Nobody gives anything that is scheduled.
function settle(plan, placed, rooms, most) {
  const out = plan.map(row => [...row]), ids = plan.map((_, i) => i), weeks = rooms.map((_, w) => w), owed = ids.map(() => 0);
  const slack = (i, w) => out[i][w] - placed[i][w], open = w => rooms[w] - total(out.map(row => row[w])), top = (list, of) => list.reduce((best, x) => of(x) > .01 && (best === undefined || of(x) > of(best) + .01) ? x : best, undefined);
  for (const i of ids) {
    let extra = 0;
    for (const w of weeks) if (slack(i, w) < 0) { extra -= slack(i, w); out[i][w] = placed[i][w]; }
    for (let w; extra > .01 && (w = top(weeks, x => slack(i, x))) !== undefined;) { const put = Math.min(30, extra, slack(i, w)); out[i][w] -= put; extra -= put; }
  }
  for (const w of weeks) for (let i; open(w) < -.01 && (i = top(ids, x => slack(x, w))) !== undefined;) { const put = Math.min(30, -open(w), slack(i, w)); out[i][w] -= put; owed[i] += put; }
  const fill = who => { for (let w, i; (w = top(weeks, open)) !== undefined && (i = who()) !== undefined;) { const put = Math.min(30, open(w), owed[i] > .01 ? owed[i] : most[i] - total(out[i])); out[i][w] += put; owed[i] = Math.max(0, owed[i] - put); } };
  fill(() => top(ids, i => owed[i]));
  fill(() => top(ids, i => most[i] - total(out[i])));
  return out;
}

// Gives a row up to so many minutes more, in a week with room or, where the owner has planned the weeks that
// have some, along the shortest chain: another one moves over there and leaves its time in a week to it.
// Nobody gives what is firm, and held says which weeks of a row are the owner's. Returns what was given.
function giver(out, rooms, firm, held) {
  const ids = out.map((_, i) => i), weeks = rooms.map((_, w) => w), open = w => rooms[w] - total(out.map(row => row[w])), slack = (i, w) => held(i, w) ? 0 : out[i][w] - firm[i][w];
  return (start, most) => {
    const came = new Map([[start, null]]), seen = new Set(), queue = [start];
    for (let i; (i = queue.shift()) !== undefined;) for (const w of [...weeks].sort((a, b) => out[i][a] - out[i][b])) {
      if (seen.has(w) || held(i, w)) continue;
      seen.add(w);
      if (open(w) > .01) {
        const steps = [];
        for (let who = i, to = w; who !== undefined;) { const from = came.get(who); steps.push([who, to, from?.w]); to = from?.w; who = from?.by; }
        const mins = Math.min(most, open(w), ...steps.filter(([, , from]) => from !== undefined).map(([who, , from]) => slack(who, from)));
        for (const [who, to, from] of steps) { out[who][to] += mins; if (from !== undefined) out[who][from] -= mins; }
        return mins;
      }
      for (const x of [...ids].sort((a, b) => slack(b, w) - slack(a, w))) if (!came.has(x) && slack(x, w) > .01) { came.set(x, { by: i, w }); queue.push(x); }
    }
    return 0;
  };
}
// Half an hour at a time to the one that is furthest behind its share of hours and can still get some.
function catchUp(rows, out, give) {
  const lacks = i => rows[i].hours - rows[i].used - total(out[i]), share = i => (rows[i].used + total(out[i])) / rows[i].hours, can = new Set(rows.map((_, i) => i).filter(i => lacks(i) > .01));
  while (can.size) { const i = [...can].reduce((a, b) => share(b) < share(a) - 1e-9 ? b : a); if (lacks(i) <= .01 || !give(i, Math.min(30, lacks(i)))) can.delete(i); }
}
// The plan around what the owner has planned. rows are { hours, used }, rooms the minutes of each week, least
// what is scheduled by row and week, and own the owner's figures or undefined: such a week gets exactly so
// much, or what is scheduled if that is more. First how much each gets in all, so that nothing lapses that has
// room. Then where: as evenly over the time of the weeks as the owner's figures allow. There is one such plan,
// so it is the same on Sunday and on Monday, and when a week of it has passed as planned.
function around(rows, rooms, least, own) {
  const ids = rows.map((_, i) => i), weeks = rooms.map((_, w) => w), held = (i, w) => own[i][w] !== undefined, firm = ids.map(i => weeks.map(w => Math.max(own[i][w] ?? 0, least[i][w]))), first = firm.map(row => [...row]);
  catchUp(rows, first, giver(first, rooms, firm, held));
  const all = first.map(total), fixed = w => total(ids.filter(i => held(i, w)).map(i => firm[i][w])), time = weeks.map(w => Math.max(0, rooms[w] - fixed(w))), top = weeks.map(w => Math.max(time[w], total(ids.filter(i => !held(i, w)).map(i => firm[i][w])))), mine = ids.map(i => all[i] - total(weeks.filter(w => held(i, w)).map(w => firm[i][w])));
  // How many times each weight k makes that sum in all, if none may fall below its least.
  const fit = (cells, sum) => { let free = cells.filter(c => c.k > 0), rest = sum - total(cells.filter(c => c.k <= 0).map(c => c.least)); for (;;) {
    const by = free.length ? Math.max(0, rest / total(free.map(c => c.k))) : 0, low = free.filter(c => by * c.k < c.least - 1e-9);
    if (!low.length) return by;
    free = free.filter(c => !low.includes(c)); rest -= total(low.map(c => c.least));
  } };
  const rowBy = ids.map(() => 1), weekBy = weeks.map(() => 1);
  const fitRows = () => { for (const i of ids) rowBy[i] = fit(weeks.filter(w => !held(i, w)).map(w => ({ k: weekBy[w] * time[w], least: firm[i][w] })), mine[i]); };
  for (let n = 0, moved = 1; n < 400 && moved > 1e-4; n++) {
    moved = 0; fitRows();
    for (const w of weeks) {
      const cells = ids.filter(i => !held(i, w)).map(i => ({ k: rowBy[i] * time[w], least: firm[i][w] })), by = total(cells.map(c => Math.max(c.k, c.least))) <= top[w] ? 1 : Math.min(1, fit(cells, top[w]));   // a week that is not full holds nobody back
      moved = Math.max(moved, Math.abs(by - weekBy[w])); weekBy[w] = by;
    }
  }
  fitRows();
  // In half hours: rounded down, and what that leaves over goes where most of it is missing.
  const even = ids.map(i => weeks.map(w => held(i, w) ? firm[i][w] : Math.max(firm[i][w], rowBy[i] * weekBy[w] * time[w]))), out = even.map((row, i) => row.map((mins, w) => held(i, w) ? mins : Math.max(firm[i][w], Math.floor(mins / 30 + 1e-3) * 30)));
  const over = i => all[i] - total(out[i]), open = w => rooms[w] - total(out.map(row => row[w])), give = giver(out, rooms, firm, held), most = (list, of) => list.reduce((a, b) => of(b) > of(a) ? b : a);
  for (const w of weeks) for (let i; open(w) < -.01 && (i = most(ids, x => held(x, w) ? 0 : out[x][w] - firm[x][w]), !held(i, w) && out[i][w] - firm[i][w] > .01);) out[i][w] -= Math.min(30, -open(w), out[i][w] - firm[i][w]);
  for (;;) {
    let best = null;
    for (const i of ids) if (over(i) > .01) for (const w of weeks) if (!held(i, w) && open(w) > .01 && (!best || even[i][w] - out[i][w] > best.by + .01)) best = { i, w, by: even[i][w] - out[i][w] };
    if (!best) break;
    out[best.i][best.w] += Math.min(30, over(best.i), open(best.w));
  }
  for (const i of ids) while (over(i) > .01 && give(i, Math.min(30, over(i))));
  return out;
}
// The first day of a task with a deadline that needs so many minutes, as the list has it: the
// start the owner chose, or early enough for two hours a day with one day in hand.
function firstDay(t, mins, from) {
  if (startOf(t)) return startOf(t) > from ? startOf(t) : from;
  let day = t.deadline, days = 1 + Math.max(1, Math.ceil(mins / 120));
  for (let n = 0; day > from && n < FAR; day = addDays(day, -1), n++) if (normOf(day) >= 15 && !--days) break;
  return day > from ? day : from;
}

// Everything about the assignments of a month. Two views of the time: goal is what this week
// should hold as of its Monday, so it does not move away while one works on it. All the rest is
// as things stand now. Always: used + planned + lapse = hours.
function monthPlan(month) {
  const now = ownerNow(), today = now.date, done = measured(), sum = (id, days) => total(days.map(d => done.get(id)[d] || 0));
  const isOver = date => date < today || (date === today && !hoursOn(date).some(s => s.to > now.time));
  const all_weeks = [];
  for (const date of daysOf(month)) { const key = weekStart(date); if (all_weeks.at(-1)?.key !== key) all_weeks.push({ key, days: [] }); all_weeks.at(-1).days.push(date); }
  // Weeks before the first day of work are no part of it, unless something was entered for them.
  const begun_ = all_weeks.filter(w => w.days.some(d => !isEarly(d) || [...done.values()].some(log => log[d]))), weeks = begun_.length ? begun_ : all_weeks;
  // Work that is scheduled for a time to come: minutes by assignment and week.
  const coming = blocks().filter(b => b.mins === undefined && !isPast(b) && itemOf(b) && monthOf(b.date) === month), offers = offersOf(coming), placed = id => weeks.map(w => total(coming.map((b, k) => loadOf(b) === id && w.days.includes(b.date) ? offers[k] : 0)));
  const rows = state.private.assignments.map(a => ({ a, id: a.id, name: catOf(a).name, hours: hoursIn(a, month), by: weeks.map(w => sum(a.id, w.days)), placed: placed(a.id) }))
    .filter(r => r.hours || total(r.by) || total(r.placed)).map(r => ({ ...r, used: total(r.by), soon: 0 }));
  // What the owner has planned for a week that is not over, or undefined if that is left to the page.
  const mine_ = (id, w) => w.past || !w.span ? undefined : state.private.plans?.[w.days[0]]?.[id || 'rest'], known = new Set(state.private.assignments.map(a => a.id));
  for (const [k, w] of weeks.entries()) {
    const over = w.days.filter(isOver), all = days => sum('', days) + total(rows.map(r => sum(r.id, days)));
    // span is what the usual week has, spent what was really worked on the days that are over, and
    // due what the usual week had for those. extra is overtime: a shorter day of the week makes up
    // for a longer one.
    Object.assign(w, { at: k, span: total(w.days.map(normOf)), other: sum('', w.days), spent: total(over.map(spanOf)), due: total(over.map(normOf)), now: w.days.includes(today), past: w.days.at(-1) < today, kept: 0, was: 0 });
    // It is only said, and no other figure knows of it.
    w.extra = w.spent - w.due < 3 ? 0 : w.spent - w.due;
    // The days of which it is known how long they really were. The others count as usual.
    w.known = over.filter(d => d === today || wasOn(d) || state.private.spans[d] !== undefined);
    const live = w.now && !isOver(today), worked = Math.min(w.spent, w.due);
    // A week holds its usual hours and no more: over is what was entered beyond them. One that was
    // filled in ahead lacks nothing and has nothing left. Hours that were not worked lack nothing either.
    w.total = all(w.days);
    w.over = w.total - w.span < 3 ? 0 : w.total - w.span;
    const open = Math.min(Math.max(0, w.span - w.due + worked - w.total), worked - all(over));
    w.open = open < 30 ? 0 : open;   // a few minutes between two things are nobody's work
    // Today counts as a whole until it is over, less what was done of it.
    w.left = Math.max(0, Math.min(w.span - w.total - w.open, w.span - w.due - (live ? Math.min(normOf(today), all([today])) : 0)));
    // What the days to come really have, also after long days, or on a Saturday: such a week is shown as well.
    const real = total(w.days.map(spanOf));
    w.real = Math.max(0, Math.min(real - w.total - w.open, real - w.spent - (live ? Math.min(spanOf(today), all([today])) : 0)));
  }
  // Other tasks with a deadline take their time first: kept is what they still need from today
  // on, was what they needed on Monday. One that is late takes it this week.
  const monday = weeks.find(w => w.now)?.days[0] || today, r_ = state.private.running;
  const thisWeek = weeks.findIndex(w => w.now), covers = new Map(rows.map(r => [r.id, Math.max(0, r.hours - r.used)])), covered = new Map(rows.map(r => [r.id, Math.max(0, r.hours - r.used + (r.by[thisWeek] || 0))]));
  for (const t of [...state.private.tasks].sort((a, b) => (a.deadline || '').localeCompare(b.deadline || ''))) {
    if (!t.deadline || isFar(t.deadline) || (t.done && t.done < monday)) continue;
    // A task of an assignment is work within its hours. Only what it needs beyond them is extra;
    // one that is due in a later month can use the hours of that month as well.
    const mine = ownerOf(t);
    if (mine && monthOf(t.deadline) !== month && !(t.deadline < today && month === monthOf(today))) continue;
    const all_ = t.done ? 0 : leftOf(t), did = total(Object.entries(dated(t.log)).filter(([d]) => d >= monday).map(([, m]) => m)) + inTyped(t.id, monday) + (r_ && zoned(r_.set).date >= monday ? liveOn(t.id) : 0);
    const keep = (key, mins, from) => {
      const days = [], last = t.deadline < from ? weekEnd(from) : t.deadline;
      if (mins) for (let d = t.deadline < from ? from : firstDay(t, mins, from); d <= last; d = addDays(d, 1)) if ((key === 'was' || !isOver(d)) && normOf(d)) days.push(d);
      const all = total(days.map(normOf));
      if (all) for (const w of weeks) w[key] += mins * total(w.days.filter(d => days.includes(d)).map(normOf)) / all;
    };
    const within = (cover, mins) => { const from = cover.get(mine.id) ?? 0, part = Math.min(from, mins); cover.set(mine.id, from - part); return mins - part; };
    // What is scheduled for the task is in the row of its assignment already.
    const sure = total(coming.map((b, k) => b.kind === 'task' && b.item === t.id ? offers[k] : 0)), rest = mins => sure ? Math.min(mins, Math.max(0, all_ - sure)) : mins;
    keep('kept', mine ? rest(within(covers, all_)) : all_, today); keep('was', mine ? rest(within(covered, all_ + did)) : all_ + did, monday);
  }
  for (const w of weeks) {
    // Everything else: at least what is scheduled for it, as in every other line.
    const own = mine_('', w), sure = w.sure = total(coming.map((b, k) => !known.has(loadOf(b)) && w.days.includes(b.date) ? offers[k] : 0));
    w.own = own;
    if (own === undefined) { w.kept = Math.min(w.kept, w.left); w.was = Math.min(w.was, w.span); continue; }
    w.was = Math.max(own, sure && (w.now ? w.other : 0) + sure);
    w.kept = w.now ? Math.min(Math.max(0, w.was - w.other), w.left) : w.was;
  }
  for (const r of rows) r.own = weeks.map(w => mine_(r.id, w));
  // A month in which the owner has planned anything is planned that way until its end, also once those weeks are
  // over: otherwise the figures of the page would shift a little overnight.
  const plansIn = id => weeks.some(w => state.private.plans?.[w.days[0]]?.[id] !== undefined), byOwner = rows.some(r => plansIn(r.id));
  // Weeks without working time and without work, such as the weekend a month begins with.
  const full = weeks.filter(w => w.span || w.extra || w.real || w.other || rows.some(r => r.by[w.at] || r.placed[w.at])), shown = full.some(w => w.span) ? full : weeks;
  const ahead = shown.filter(w => !w.past), week = ahead.find(w => w.now), later = ahead.filter(w => w !== week), rooms = later.map(w => Math.max(0, w.span - w.kept));
  const all_ = week ? [week, ...later] : later, space = week ? [Math.max(0, week.left - week.kept), ...rooms] : rooms, fixed = rows.map(r => all_.map(w => r.placed[w.at]));
  let shares;
  if (byOwner) {
    const own = rows.map(r => all_.map(w => r.own[w.at])), now = rows.map(r => week ? r.placed[week.at] : 0), held = i => own[i][0] !== undefined, behind = list => list.map(row => week ? row.slice(1) : row);
    for (const [i, r] of rows.entries()) r.soon = now[i];
    let room = Math.max(0, (week ? space[0] : 0) - total(now));
    if (week?.span) {
      // The goals are the plan as of Monday. What is left of them is planned for this week: what is scheduled
      // has its time first, then what the owner has planned, and the others share the rest.
      const whole = [Math.max(0, week.span - week.was), ...later.map(w => Math.max(0, w.span - w.was))], monday_ = around(rows.map(r => ({ hours: r.hours, used: r.used - r.by[week.at] })), whole, rows.map((r, i) => [now[i] && r.by[week.at] + now[i], ...fixed[i].slice(1)]), own);
      const more = rows.map((r, i) => { r.goal = monday_[i][0]; const left = Math.max(0, r.goal - r.by[week.at]); return Math.max(0, (held(i) ? left : Math.min(left, Math.max(0, r.hours - r.used))) - now[i]); });
      for (const first of [true, false]) { const of = rows.map((_, i) => i).filter(i => held(i) === first), sum = total(of.map(i => more[i])), part = sum > room ? room / sum : 1; for (const i of of) rows[i].soon += more[i] * part; room = Math.max(0, room - sum * part); }
    }
    const rest = around(rows.map(r => ({ hours: r.hours, used: r.used + r.soon })), rooms, behind(fixed), behind(own));
    shares = rest.map((row, i) => week ? [rows[i].soon, ...row] : row);
    // Time that is left this week, such as after overtime, takes what the later weeks have no room for. And who
    // can only be worked on this week goes before those that have room later.
    if (week?.span) catchUp(rows, shares, giver(shares, space, rows.map((r, i) => [held(i) ? r.soon : now[i], ...behind(fixed)[i]]), (i, k) => own[i][k] !== undefined));
  } else {
    if (week?.span) {
      const whole = [Math.max(0, week.span - week.was), ...later.map(w => Math.max(0, w.span - w.was))], first = spread(rows.map(r => ({ ...r, used: r.used - r.by[week.at] })), whole), goal = [...first[0]];
      // The goals follow what is scheduled in the same way, and what is still planned for this week follows the
      // goals. What was done of such an assignment stays.
      const own = rows.map((_, i) => first.map(w => w[i])), sure = rows.map(r => [r.placed[week.at] && r.by[week.at] + r.placed[week.at], ...later.map(w => r.placed[w.at])]);
      if (sure.some((row, i) => row.some((mins, k) => mins > own[i][k] + .01))) settle(own, sure.map((row, i) => total(row) ? [rows[i].by[week.at] + rows[i].placed[week.at], ...row.slice(1)] : row), whole, rows.map(r => Math.max(0, r.hours - r.used + r.by[week.at]))).forEach((row, i) => { goal[i] = row[0]; });
      const open = rows.map((r, i) => Math.max(r.placed[week.at], Math.min(goal[i] - r.by[week.at], r.hours - r.used))), all = total(open), fits = Math.max(0, week.left - week.kept);
      // If the time left this week is short, all get less of it. If there is more, such as after
      // overtime, it takes what the later weeks have no room for.
      const after = all < fits ? spread(rows.map((r, i) => ({ ...r, used: r.used + open[i] })), rooms) : null;
      const more = after && spread(rows.map((r, i) => ({ ...r, used: r.used + open[i] + total(after.map(w => w[i])) })), [fits - all])[0];
      rows.forEach((r, i) => { r.goal = goal[i]; r.soon = more ? open[i] + more[i] : all ? open[i] * fits / all : 0; });
    }
    const plan = spread(rows.map(r => ({ ...r, used: r.used + r.soon })), rooms);
    shares = rows.map((r, i) => [...(week ? [r.soon] : []), ...plan.map(p => p[i])]);
    if (fixed.some((row, i) => row.some((mins, k) => mins > shares[i][k] + .01))) {
      const most = rows.map(r => Math.max(0, r.hours - r.used)), lapse = list => total(list.map((row, i) => Math.max(0, most[i] - total(row)))), any = settle(shares, fixed, space, most);
      // This week keeps what its goals say, and the later ones make room, unless hours would find no place that way.
      const stays = week && rows.every((r, i) => r.soon > fixed[i][0] - .01) && settle(shares, fixed.map(([, ...row], i) => [Math.max(fixed[i][0], Math.min(rows[i].soon, most[i] - total(row))), ...row]), [total(rows.map(r => r.soon)), ...rooms], most);
      shares = stays && lapse(stays) < lapse(any) + 1 ? stays : any;
    }
  }
  // What is firm in a week: the owner's figures and what is scheduled. All above that is the page's.
  const least = k => total(rows.map((r, i) => r.own[all_[k].at] === undefined ? fixed[i][k] : shares[i][k]));
  rows.forEach((r, i) => {
    if (week) r.soon = shares[i][0];
    r.plan = Object.fromEntries(later.map((w, k) => [w.at, shares[i][k + (week ? 1 : 0)]]));
    r.planned = total(shares[i]);
    r.lapse = Math.max(0, r.hours - r.used - r.planned);
  });
  // What went beyond the hours of one assignment does not use up another one.
  const hours = total(rows.map(r => r.hours));
  // In a month without hours there is nothing to fill in. An assignment without any has nothing
  // that could lapse, and nothing to go beyond.
  if (!hours) for (const w of shown) w.open = 0;
  const used = total(rows.map(r => Math.min(r.used, r.hours))), kept = total(ahead.map(w => w.own === undefined ? w.kept : Math.min(w.kept, w.left))), left = total(ahead.map(w => w.left)), planned = total(rows.map(r => r.planned));
  const free = Math.max(0, total(space.map((room, k) => Math.max(room, least(k)))) - planned);   // a week can be planned or scheduled fuller than it is
  // What a week to come holds in all, and how much of it is more than the week has. The page plans in half
  // hours, so a few minutes too much that are its own are only rounding, and nobody's fault.
  for (const w of later) { w.plan = w.kept + total(rows.map(r => r.plan[w.at])); w.beyond = w.kept + least(all_.indexOf(w)) - w.span < 3 ? 0 : w.plan - w.span; }
  // For the table: a week of leave is there with 0 h, so that none seems to be missing. So is the current
  // one always.
  const leave = w => w.days.some(d => !isEarly(d) && usualHours(d).length && (ownOff(d) || calendarOff(d)?.label === 'Out of office'));
  return { month, rows, weeks: weeks.filter(w => shown.includes(w) || w.now || leave(w)), week, hours, used, extra: total(rows.filter(r => r.hours).map(r => r.used)) - used, open: total(shown.map(w => w.open)), kept, left, span: total(shown.map(w => w.span)), lapse: total(rows.map(r => r.lapse)),
    free, beyond: byOwner || plansIn('rest') ? total(later.map(w => w.beyond)) : 0, begun: rows.some(r => r.used) || shown.some(w => w.spent || w.other), over: weeks.at(-1).days.at(-1) < today, even: hours ? used / hours : 0 };
}

// The month in one sentence, and the assignment that is far below the even share.
const leastOf = p => Math.max(0, p.lapse - p.open);
const beyondText = p => `${hrs(p.beyond)} h more are planned than the weeks have`;
function monthText(p) {
  const name = monthName(p.month), extra = p.extra >= 30 ? ` ${hrs(p.extra)} h went beyond the hours of an assignment.` : '', worked_ = total(p.rows.map(r => r.used));
  if (!p.hours) return `No assignment has hours in ${name}.${worked_ >= 3 ? ` ${hrs(worked_)} h were worked on assignments.` : ''}`;
  // What is not assigned comes last, right before the button that leads there.
  const open = p.open ? ` ${hrs(p.open)} h of work are not assigned yet${p.lapse >= 3 && !p.over ? `; if all of it was for assignments, ${leastOf(p) >= 3 ? `${hrs(leastOf(p))} h` : 'nothing'} will lapse` : ''}.` : '';
  if (p.over) return `${hrs(p.used)} of ${hrs(p.hours)} h were used in ${name}${p.lapse >= 3 ? `, ${hrs(p.lapse)} h lapsed` : ''}.${extra}${open}`;
  if (!p.span) return `${hrs(p.hours)} h allocated, but there is no working time in ${name}. Your hours are under Usual week in Plan.`;
  if (p.hours - p.used < 3) return `All ${hrs(p.hours)} h are used${p.free >= 30 ? `, and ${hrs(p.free)} h of usual working time are left` : ''}.${extra}${open}`;
  const kept = p.kept >= 30 ? `, ${hrs(p.kept)} h of it for ${p.weeks.some(w => w.own !== undefined) ? 'everything else' : 'tasks with a deadline'}` : '';
  const end = p.beyond ? `${p.lapse >= 3 ? `${p.begun ? '' : 'at least '}${hrs(p.lapse)} h will lapse, and ` : ''}${beyondText(p)}.` : p.lapse < 3 ? `it all fits${p.free >= 30 ? `, with ${hrs(p.free)} h to spare` : ''}.` : `${p.begun ? '' : 'at least '}${hrs(p.lapse)} h will lapse.`;
  // The one whose bar ends furthest from the even share, if that is more than five hours.
  const behind = p.week && p.rows.filter(r => p.even * r.hours - r.used > 300).sort((a, b) => a.used / a.hours - b.used / b.hours)[0];
  return (p.begun ? `${hrs(p.used)} of ${hrs(p.hours)} h used, ${p.left >= 3 ? `${hrs(p.left)} h of usual working time left${kept}` : `no usual working time left in ${name}`}: ${end}` : `${hrs(p.hours)} h allocated, ${hrs(p.span)} h of usual working time in ${name}${kept}: ${end}`)
    + extra + (behind ? ` ${behind.name} is furthest behind.` : '') + open;
}

// ---------- planned work ----------

// Work that was planned for a time of a day, with a click into the Schedule. private.blocks holds
// { id, date, from, to, kind, item, text }: kind and item say which task or assignment it is for, and
// text is its name, for when that is gone. A plan is no proof: once the time is over, the page asks
// whether it was worked on, and only the answer counts. mins is then what was added for it, 0 for
// nothing, had what was counted for that time already, told when it was answered, and no that the
// answer was "No". Until then plan has the minutes that are allotted to it, if they are not its
// duration. in is the part of had that was in the hours entered for that week, see aheadOf; a focus time can have it as well. private.ran are the focus times of the last
// month, { id, kind, item, set, until, zone }. In both, load is the assignment of a task that is gone.
// Until its day is over all of it can be changed, also the answer. Colleagues see nothing of any of it.
const blocks = () => state.private.blocks;
const minsOf = b => minutes(b.to) - minutes(b.from);
const itemOf = b => state.private[b.kind === 'task' ? 'tasks' : 'assignments'].find(x => x.id === b.item);
const nameOf = b => { const x = itemOf(b); return !x ? b.text : b.kind === 'task' ? x.text : catOf(x).name; };
const isPast = b => { const now = ownerNow(); return `${b.date} ${b.to}` <= `${now.date} ${now.time}`; };
const asksFor = b => b.mins === undefined && isPast(b) && !!itemOf(b);
// What is planned for something that is not there any more is not shown, unless it was answered.
const blocksOn = date => blocks().filter(b => b.date === date && (b.mins !== undefined || itemOf(b))).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
// Whether two of them, planned or measured, are the same work: a task of an assignment is work on the
// assignment as well.
const loadOf = x => { const t = x.kind === 'task' && state.private.tasks.find(y => y.id === x.item); return x.kind === 'assignment' ? x.item : t ? ownerOf(t)?.id : x.load; };
const sameWork = (a, b) => a.kind === b.kind ? a.item === b.item : !!loadOf(a) && loadOf(a) === loadOf(b);
// What was measured in the time of planned work: focus times that lie within it, and other planned
// work at the same time that was answered, as far as no focus time covers that. Every minute of the day
// counts once: a focus time has its minutes, and then each entry, in the order of the answers, has as many
// as were counted for it of those that are still free in its time. If that is not all of them, it has first
// those that the next ones count as well. So what an entry has does not change with a later answer.
// pieces: what is left of its time instead, piece by piece, and how much of each (free).
function measuredIn(b, pieces) {
  const r = state.private.running, whole_ = minsOf(b), live = ranFor(r) && ['task', 'assignment'].includes(r.kind) ? [{ kind: r.kind, item: r.id, set: r.set, until: Math.min(Date.now(), r.until) }] : [];
  // Everything as minutes from its beginning. A focus time was measured on the clock of its day, also
  // if the owner has another time zone by now.
  const begins = {}, begin = (zone = ownZone()) => begins[zone] ??= instant(b.date, b.from, zone);
  const focus = [...state.private.ran.filter(x => x.id !== String(r?.set)), ...live].map(x => [x, (x.set - begin(x.zone)) / 60000, (x.until - begin(x.zone)) / 60000]).filter(([x, from, to]) => to > Math.max(from, -1440) && from < 1440 && sameWork(b, x)).map(([, from, to]) => [from, to]);
  const told = blocks().filter(x => x.id !== b.id && x.date === b.date && x.mins !== undefined && !notWorked(x) && sameWork(b, x) && (b.told === undefined || before(x, b))).sort((x, y) => before(x, y) ? -1 : 1);
  const spans = [...told.map(x => [minutes(x.from) - minutes(b.from), minutes(x.to) - minutes(b.from)]), [0, whole_]], cuts = [...new Set([...spans, ...focus].flat())].sort((a, z) => a - z);
  const parts = cuts.slice(1).map((to, i) => { const from = cuts[i], lies = ([a, z]) => a <= from && to <= z; return { from, to, free: focus.some(lies) ? 0 : to - from, of: spans.map(lies) }; });
  told.forEach((x, k) => {
    let mins = x.mins + (x.in || 0);
    for (const p of parts.filter(p => p.of[k] && p.free).sort((p, q) => { const next = p.of.findIndex((is, i) => i > k && is !== q.of[i] && (!told[i] || sameWork(x, told[i]))); return next < 0 ? p.from - q.from : p.of[next] ? -1 : 1; })) { const n = Math.min(mins, p.free); p.free -= n; mins -= n; }
  });
  const own = parts.filter(p => p.of.at(-1)), clock = m => clockTime(Math.round(minutes(b.from) + m));
  if (pieces) return own.filter(p => p.free > 0).map(p => ({ date: b.date, from: clock(p.from), to: clock(p.to), free: p.free })).filter(p => p.from < p.to);
  return Math.min(whole_, Math.round(total(own.map(p => p.to - p.from - p.free))));
}
// Of two that were answered, the one that was answered first (told) has the time they share.
const before = (x, b) => ((x.told || 0) - (b.told || 0) || blocks().findIndex(y => y.id === x.id) - blocks().findIndex(y => y.id === b.id)) < 0;
// What is planned for it: as long as it is in the Schedule, or the time that the owner allotted (plan).
const wantOf = b => b.plan ?? minsOf(b);
// Hours that were entered in By week before the week was over: more hours than have passed can only be for
// the time to come, and so for what is scheduled or measured then. How many they are can only be told when
// they are entered. So private.ahead notes it for each part of a week that lies in one month, by its first
// day: mins is how much more was entered than had passed (0 if it was less), and at is when that was. A week
// without a note has nothing for the time to come, whatever was added to it in another way. full: they are
// the hours of the whole week. Then all that is scheduled within the working hours of these days is in them,
// also if more is planned for it than it lasts, and mins is only needed for work outside of the hours.
const partOf = date => daysOf(monthOf(date)).filter(d => weekStart(d) === weekStart(date));
const inData = (d, run) => { const kept = state; try { state = { ...kept, private: d }; return run(); } finally { state = kept; } };
// The working time of a day that had passed at a moment, and how many minutes of something lie in it.
// at.passed has it as it was then, if that was noted: the hours of a day can be changed afterwards.
const passedOn = (date, at) => at.passed ? at.passed[date] || [] : date > at.date || !spanOf(date) ? [] : inOrder(within(hoursOn(date), [{ from: '00:00', to: date === at.date ? at.time : '24:00' }]));
const passedBy = (days, at) => Object.fromEntries(days.map(d => [d, passedOn(d, at)]).filter(([, list]) => list.length));
const insideOf = (x, at) => lengthOf(inOrder(within([x], passedOn(x.date, at))));
const ranAt = x => { const a = zoned(x.set), z = zoned(x.until); return { date: a.date, from: a.time, to: z.date > a.date ? '24:00' : z.time, in: x.in || 0 }; };
// How much more is entered for these days than has passed of them by now. Work outside the hours, in the
// evening or on a day off, was done besides them. If the hours fill all of these days (filled), what was in them
// before still is. If not, a few minutes more than have passed say nothing. They are never more than the
// working time that is still to come and what is scheduled outside of it (extra). Below 0: less was entered.
// The week is full as well with the hours of the usual week, if days were longer than usual: they have to
// be more than have passed by at least half of the time to come.
function beyond(days, now = ownerNow()) {
  const p = state.private, r = p.running, live = ranFor(r) && days.includes(zoned(r.set).date) ? ranFor(r) : 0, sum = list => total(list.filter(x => days.includes(x.date)).map(x => Math.max(0, minsOf(x) - insideOf(x, now) - (filled ? x.in : 0))));
  const logs = total([...measured(p, false).values()].map(log => total(days.map(d => log[d] || 0)))), passed = total(days.map(d => d < now.date ? spanOf(d) : lengthOf(passedOn(d, now)))), whole = total(days.map(spanOf)), entered = logs + (live && live - (r.in || 0)), filled = passed < whole && entered > whole - 3;
  const answered = blocks().filter(b => (b.mins || b.in) && days.includes(b.date)).map(b => Math.min(b.mins + (filled ? 0 : b.in || 0), minsOf(b) - insideOf(b, now)));
  const extra = total(blocks().filter(b => b.mins === undefined && !isPast(b) && days.includes(b.date)).map(b => minsOf(b) - insideOf(b, { date: b.date, time: '24:00' })));
  const more = Math.min(whole && whole + extra, entered - total(answered) - sum([...p.ran.filter(x => x.id !== String(r?.set)), ...(live ? [{ ...r, until: r.set + live * 60000 }] : [])].map(ranAt))) - passed;
  const usual = total(days.map(d => Math.min(spanOf(d), normOf(d))));
  return { mins: !filled && more > 0 && more < 30 ? 0 : more, full: filled || (passed < whole && entered > usual - 3 && more >= Math.max(30, (whole - passed) / 2)) };
}
// Weeks for which hours were entered before private.ahead was noted get their note once, by the clock, see
// keepSpans. Work without an answer that is over by then is in them, also as far as it was outside the hours.
// If a focus time is running, it is by the clock of its beginning, so that all of it can be in them.
function firstNotes() {
  const at = focusing() ? state.private.running.set : Date.now(), now = zoned(at), asks = blocks().filter(asksFor), outside = b => insideOf(b, now) && minsOf(b) - insideOf(b, now);
  return inData({ ...state.private, running: focusing() ? null : state.private.running }, () => Object.fromEntries([now, ...asks].map(x => partOf(x.date)).map(days => { const { mins, full } = beyond(days, now); return [days[0], { at, mins: mins + total(asks.filter(b => days.includes(b.date)).map(outside)), full, passed: passedBy(days, now) }]; })));
}
// What is left of them for work without an answer: left; typed, what was entered for each assignment and
// for everything else (''), without the minutes that came from planned work or from a focus time; taken,
// what the focus time that is running has of them; part, how many of its minutes had passed already when
// they were entered: that is in them as well; share, how many are in them in any case;
// used, how much of left something has that was answered; and lack, below 0 if fewer were entered than had
// passed: so much of what had passed is still to be added, for all but some that are asked for.
function aheadOf(days) {
  const p = state.private, note = p.ahead?.[days[0]] || { at: 0, mins: 0 }, at = { ...zoned(note.at), passed: note.passed }, r = p.running, live = ranFor(r) && days.includes(zoned(r.set).date) ? ranFor(r) : 0;
  const typed = new Map([...measured(p, false)].map(([id, log]) => [id, total(days.map(d => log[d] || 0))])), less = (x, mins) => { const id = loadOf(x) ?? ''; typed.set(id, (typed.get(id) || 0) - mins); return id; };
  // First by the minutes that nothing else has. What is planned for it beyond them goes by all of its time.
  const ofRest = (x, mins, until) => { const list = measuredIn(x, true), all = total(list.map(p => p.free)), there = Math.min(mins, all); return (all && there * total(list.map(p => p.free * insideOf(p, until) / minsOf(p))) / all) + ((mins - there) * insideOf(x, until) / minsOf(x) || 0); };
  // The working time of the whole week: as it is now, and what had passed as it was then.
  const last = { date: days.at(-1), time: '24:00' }, ends = { ...last, passed: Object.fromEntries(days.map(d => [d, joined([...passedOn(d, last), ...(note.passed?.[d] || [])])])) }, part = (x, mins) => ofRest(x, mins, at), inHours = x => insideOf(x, ends), share = (x, mins) => note.full ? ofRest(x, mins, ends) : part(x, mins);
  // What had passed of what an answered entry has. If all of its time counts at others by now, also of that.
  const past = x => Math.round(part(x, x.mins + (x.in || 0) + (measuredIn(x, true).length ? 0 : (x.side?.gave || 0) - Math.min(0, x.side?.got || 0)))), used = x => x.in && x.told > note.at ? Math.max(0, x.in - past(x)) : 0;
  const lack = but => note.mins >= 0 ? 0 : Math.min(0, note.mins + total(blocks().filter(x => x.mins !== undefined && !x.no && days.includes(x.date) && x.told > note.at && !but.includes(x)).map(x => Math.max(0, past(x) - (x.in || 0)))));
  let left = note.mins, taken = 0;
  for (const x of blocks()) if (x.mins !== undefined && days.includes(x.date)) { less(x, x.mins + (x.in || 0)); left -= used(x); }
  for (const x of p.ran) if (x.id !== String(r?.set) && days.includes(zoned(x.set).date)) { less(x, Math.round((x.until - x.set) / 60000)); if (x.in && (x.until > note.at || x.id === note.ran)) left -= x.in; }   // ran: the one that had not been put aside when they were entered
  if (live) {
    const x = { kind: r.kind, item: r.id }, had = r.in || 0, more = Math.min(live, Math.round((r.set + live * 60000 - note.at) / 60000));
    left -= had;
    taken = had + Math.max(0, Math.floor(Math.min(more, note.full ? Math.max(left, inHours(ranAt({ ...r, until: r.set + live * 60000 })) - had) : left, (typed.get(loadOf(x) ?? '') || 0) - had)));
    left -= taken - had; less(x, taken);
  }
  return { left, typed, taken, part, share, used, lack, full: !!note.full, at: note.at };
}
// What some planned work without an answer still adds, for each of it: { counted, cover, offer }.
// counted was measured in its time; an hour that was planned twice for the same work is to be worked
// once. cover is in the hours that were entered for its week, see aheadOf, as far as its assignment, or
// everything else, has hours entered there: what was scheduled first has them first. The rest is offer.
// Work that was answered can be asked for anew, without its mins: it keeps what it had of them, and what
// was added for it stays added. grow: its time or its figure is being changed, so as long as nothing was
// added for it, it can have as much of them as if it had not been answered yet, in its own place in that
// order. That way a figure that is changed and changed back leaves By week as it was. most: { in, at },
// for one that is changed: so much of it was in the hours that were entered before at. keeps: so much of
// that it has in any case. all: it can have no more than in, the rest is added. skip is planned work that
// does not count, because it is about to change.
function askedFor(list, skip, grow) {
  const kept = state, today = ownerNow().date, all = list.map((b, i) => b.id ? b : { ...b, id: `new${i}` }), asked = new Map(all.map(b => [b.id, b])), old = new Map(kept.private.blocks.filter(x => asked.has(x.id)).map(x => [x.id, x])), again = b => old.get(b.id)?.mins !== undefined && old.get(b.id);
  const base = { ...kept, private: { ...kept.private, blocks: [...kept.private.blocks.filter(x => x.id !== skip || asked.has(x.id)).map(x => asked.get(x.id) || x), ...all.filter(b => !old.has(b.id))] } };
  const walk = order => { const on = new Set(order.map(b => b.date)); state = { ...base, private: { ...base.private, blocks: base.private.blocks.filter(x => on.has(x.date)) } }; const out = order.map((b, i) => { const counted = measuredIn(b), mins = Math.max(0, wantOf(b) - counted); state = { ...state, private: { ...state.private, blocks: blocks().map(x => x.id === b.id ? { ...x, mins, had: counted, no: undefined, told: x.told ?? 1e15 + i } : x) } }; return { counted, mins }; }); state = base; return out; };   // as they will be when they are answered: last, in this order
  const cover = new Map();
  try {
    const out = walk(all);
    for (const day of new Set(all.map(b => partOf(b.date)[0]))) {
      if (day > today) continue;   // nothing can be entered for a week to come
      const days = partOf(day);
      state = kept;
      const { left: left_, typed, part, share, used, lack, full, at } = aheadOf(days);
      state = base;
      const limited = b => grow && again(b) && b.most?.at > at, extra = x => x?.mins || x?.side?.took, grows = b => grow && again(b) && (!extra(again(b)) || limited(b)), keeps = b => again(b) && !grows(b);
      const waits = blocks().filter(b => b.mins === undefined && itemOf(b) && days.includes(b.date)).sort((a, b) => !keeps(a) - !keeps(b)), first = [...waits].sort((a, b) => asked.has(b.id) - asked.has(a.id)), walked = walk(first), asks = waits.map(b => walked[first.indexOf(b)].mins);
      const lack_ = inData(kept.private, () => lack(waits.map(again)));
      const without = list => left_ + total(list.map(b => used(again(b)))), left = without(waits.filter(grows)), top = (b, n) => limited(b) && (b.most.all || b.most.keeps === undefined) ? Math.min(n, b.most.in) : n;   // one from before the update has no keeps
      // What it had of them before its figure was lowered it gets back, less what others have taken of them since.
      const back = (b, i) => { const x = again(b), { keeps = 0, was } = b.most; return Math.max(0, Math.min(asks[i], was ? Math.max(...was.map(([had, left]) => had - Math.max(0, left - left_ - used(x)))) : full || !(x.told > at) ? keeps : Math.min(keeps, (x.in || 0) + Math.max(0, left_)))); };
      const own = waits.map((b, i) => { const x = again(b), any = Math.round(share(b, asks[i])); return !x ? any : limited(b) ? top(b, Math.max(x.in || 0, any, back(b, i))) : Math.max(x.in || 0, grows(b) ? any : 0); });
      // First each keeps what it had already, or gets it back: that is not cut by the others. Then each has
      // what is in them in any case, and that is for no other. Then what is left of them for the time to come.
      waits.forEach((b, i) => {
        const x = again(b); if (!x) return;
        // What it has it keeps, also if fewer hours were typed after its answer: what was typed stands, and nothing is added.
        // The same if it had less for a while (short: so much was missing then), because it was shorter or shared its time.
        const id = loadOf(b) ?? '', has = (typed.get(id) || 0) + (x.in || 0), put = Math.max(0, Math.floor(Math.min(own[i], asks[i], Math.max(x.in || 0, limited(b) ? back(b, i) : 0), Math.max(x.in || 0, has + (limited(b) && b.most.short || 0)))));
        cover.set(b.id, put); typed.set(id, has - put);
      });
      for (const passed of [true, false]) {
        let rest = passed ? total(own) + (full ? 0 : lack_) : Math.max(0, left - total(waits.map((b, i) => again(b) && !grows(b) ? 0 : Math.max(0, cover.get(b.id) - Math.round(part(b, asks[i]))))));
        waits.forEach((b, i) => {
          const id = loadOf(b) ?? '', x = again(b), got = cover.get(b.id) || 0, has = typed.get(id) || 0, more = limited(b) ? top(b, asks[i]) - got : grow && extra(x) ? 0 : asks[i] - (x?.mins || 0) - got, put = Math.max(0, Math.floor(Math.min(passed ? Math.min(own[i], rest) - got : Math.min(more, rest), asks[i] - got, has)));
          cover.set(b.id, got + put); rest -= passed ? own[i] : put; typed.set(id, has - put);
        });
      }
    }
    return out.map((x, i) => { const put = Math.min(x.mins, cover.get(all[i].id) || 0); return { counted: x.counted, cover: put, offer: x.mins - put }; });
  } finally { state = kept; }
}
const offersOf = (list, skip) => askedFor(list, skip).map(x => x.offer);
const askFor = b => askedFor([b])[0];
const offerOf = b => askFor(b).offer;
// The figure of an entry, which the page calls planned: all that was counted for it once it is answered,
// and before that what the answer "Yes" stands for. If more was measured than is planned, it is that.
const figureOf = b => { if (b.mins !== undefined) return b.mins + (b.had || 0); const { counted, cover, offer } = askFor(b); return counted + cover + offer; };
// What counts for planned work already, and is not added with its answer.
const countedIn = b => { if (b.mins !== undefined) return b.had || 0; const { counted, cover } = askFor(b); return counted + cover; };

// What an assignment still has for the month of a day, however By week has spread it over the weeks:
// its hours, less what is used and what is scheduled already. The plan of By week follows what is
// scheduled, see settle. Work of a week for which hours were entered ahead can be scheduled within
// those. null: it has no hours, so there is no limit. but is planned work that does not count, and at the
// time that is asked for: what had passed of it when they were entered is in them as well.
const waitsFor = (a, month, but) => blocks().filter(b => b.id !== but && b.mins === undefined && itemOf(b) && monthOf(b.date) === month && loadOf(b) === a.id);
const freeHours = (a, month) => hoursIn(a, month) - total(Object.entries(measured().get(a.id) || {}).filter(([day]) => monthOf(day) === month).map(([, mins]) => mins));
function hoursLeft(a, date, but, at) {
  const month = monthOf(date);
  if (!hoursIn(a, month)) return hasEnded(a, month) ? 0 : null;
  const waits = waitsFor(a, month, but), new_ = { date, from: '00:00', to: '00:00', kind: 'assignment', item: a.id }, asks = askedFor([...waits, ...(at ? [{ ...new_, from: at.from, to: at.to }] : []), { ...new_, plan: 6000 }], but), room = total(asks.splice(waits.length).map(x => x.cover));
  return Math.max(0, freeHours(a, month) - total(asks.map(x => x.offer))) + room;
}
// Whether planned work has room in the hours of its assignment, beside all that is scheduled for it. What
// adds nothing always has, also if the others are too much already.
function fitsIn(a, b) {
  const month = monthOf(b.date), others = waitsFor(a, month, b.id), sum = list => total(offersOf(list, b.id));
  if (!hoursIn(a, month)) return !hasEnded(a, month);
  const rest = sum(others);
  return sum([...others, b]) - rest <= Math.max(0, freeHours(a, month) - rest);
}
// One that has ended has no hours either, but it had some before. It is not offered.
const hasEnded = (a, month) => !hoursIn(a, month) && Object.values(a.hours).some(Boolean);
// Why planned work cannot be that long, or in that month. It can always be moved within its month, unless
// it leaves hours behind that were entered for its week.
function tooMuch(b, next) {
  const a = b.kind === 'assignment' && itemOf(b), added_ = x => wantOf(x) - askFor(x).cover;
  if (!a || (monthOf(b.date) === monthOf(next.date) && added_(next) <= added_(b))) return '';
  if (fitsIn(a, next)) return '';
  const left = hoursLeft(a, next.date, b.id, next);
  return `${catOf(a).name} has ${left >= 5 ? `only ${long(Math.round(left))}` : 'nothing'} left in ${monthName(monthOf(next.date))}.`;
}

// How long planned work is: "1 h 30", "1.5" or "45 min", and a number that can be no hours, such as
// 45 or 90, is minutes.
const readWork = text => /^\d{2,3}$/.test(text.trim()) && Number(text) > 12 ? Number(text) : readSpan(text);
const blockSays = b => `${capital(dayName(b.date, ownerNow().date))}, ${b.from} to ${b.to}: ${nameOf(b)}`;
const DAY_OVER = 'That day is over now, so its work stays as it is.', CHANGED = 'This was changed in another window meanwhile.';
// Whether an entry is still as it was when a change to it began. If not, that is said instead.
const asItWas = (x, b) => !!x && ['date', 'from', 'to', 'mins', 'plan', 'had', 'in', 'no'].every(key => x[key] === b[key]) || (queueMicrotask(() => tell(CHANGED, [], true)), false);
// The minutes that are allotted to an entry are kept only if they are not its duration: then they follow it.
const withPlan = (b, plan) => { const { plan: _, ...rest } = b; return plan === undefined || plan === null || plan === minsOf(b) ? rest : { ...rest, plan }; };
// Another time for planned work without an answer, or another plan, as a change that is not saved yet.
// plan: minutes, null for as long as it is, undefined for what it was. An assignment has only so much
// left for a month, but what is over was worked as it was.
function blockMove(id, to, plan) {
  const b = blocks().find(x => x.id === id);
  if (!b || b.mins !== undefined) throw new Error(CHANGED);
  const next = withPlan({ ...b, ...to }, plan === undefined ? b.plan : plan), wrong = [b, next].some(x => x.date < ownerNow().date) ? DAY_OVER : isPast(next) ? '' : tooMuch(b, next);
  if (wrong) throw new Error(wrong);
  return { private: d => { const i = d.blocks.findIndex(y => y.id === id); if (asItWas(d.blocks[i], b)) d.blocks[i] = withPlan({ ...d.blocks[i], ...to }, next.plan); }, touched: [['private', 'blocks', id]],
    say: `${blockSays(next)}.${wantOf(next) !== wantOf(b) && (next.plan ?? b.plan) !== undefined ? ` Planned is ${long(wantOf(next))} now, instead of ${long(wantOf(b))}.` : next.plan !== undefined && plan === undefined ? ` Planned stays ${long(next.plan)}.` : ''}` };
}
// Where the minutes of planned work are: at its task or assignment, or where handOver put them if the task is gone.
const blockList = b => b.kind === 'task' ? 'tasks' : 'assignments';
const bookOf = (b, d = state.private) => d[blockList(b)].find(x => x.id === b.item) || (b.kind === 'task' && d.assignments.find(a => a.id === b.load)) || null;
const workedPath = b => { const x = bookOf(b); return !x ? ['private', 'elsewhere'] : ['private', state.private.tasks.includes(x) ? 'tasks' : 'assignments', x.id, 'log']; };
// How much of the log (x) of a day can be taken back for an entry: of another day not what other entries have added there.
const thereFor = (d, b, x, day) => Math.max(0, (x.log?.[day] || 0) - (day === b.date ? 0 : total(d.blocks.filter(y => y.id !== b.id && y.date === day && y.mins && bookOf(y, d) === x).map(y => y.mins))));
// Adds minutes to what was worked for it, or takes them back.
function putWorked(d, b, mins) {
  const x = bookOf(b, d), rest = !x && b.kind === 'task' && !b.load && d.assignments.length;
  // What is taken back and not there on that day any more, because By week was corrected, comes from the
  // latest other days of that week.
  if (mins < 0 && x) { let less = -mins; for (const day of [b.date, ...partOf(b.date).reverse()]) { const n = Math.min(less, thereFor(d, b, x, day)); if (n) { x.log = added(x.log, { [day]: -n }); less -= n; } } }
  else if (mins && x) x.log = added(x.log || {}, { [b.date]: mins }); else if (mins && rest) d.elsewhere = added(d.elsewhere, { [b.date]: mins });
}
// Whether all of its time was counted: then what counts follows when that time is changed. no: the answer was "No".
const allOf = b => !b.no && b.mins === minsOf(b) - (b.had || 0);
// Whether the answer was "No", or a figure of nothing.
const notWorked = b => b.mins !== undefined && !!(b.no || !(b.mins + (b.had || 0)));
// The others that were answered for the same work on that day. Those that shared time with b are
// worked out anew after a change to it: an hour counts once, for as long as one of them has it. What one
// of them takes over stays what it was: added, or in the hours that were entered for that week. When they
// part again each has what it had before: side is what one of them remembers of the others until hours are
// entered anew. gave: so much that was added for it counts at another one. of: so much that was added for it
// is from another one, by its id, and goes back there first. got: so much more of its time is
// in the entered hours than before, or less if it is below 0. took: so much of it is in them only because
// another one did not need them any more.
// Two tasks of an assignment are not the same work, but each can share time with work on the assignment.
const besides = b => blocks().filter(x => x.id !== b.id && x.date === b.date && x.mins !== undefined && (sameWork(b, x) || (!!loadOf(b) && loadOf(b) === loadOf(x))));
// Those of a list that share time with one of these, or with one that does.
const tiedTo = (these, list) => {
  const out = [], meets = (a, b) => a.date === b.date && a.from < b.to && b.from < a.to && sameWork(a, b);
  for (let n = -1; n !== out.length;) { n = out.length; for (const x of list) if (!out.includes(x) && [...these, ...out.filter(y => !notWorked(y))].some(y => meets(x, y))) out.push(x); }
  return out;
};
const besidePaths = b => besides(b).flatMap(x => [['private', 'blocks', x.id], workedPath(x)]);
function recount(d, b, now = b) {
  const kept = state, gone = now === b, own = { mins: gone ? 0 : now.mins, in: gone ? 0 : now.in || 0 };
  try {
    state = { ...kept, private: d };
    // Also those that share time only with another one that does: what that one has there can change with it.
    const days = partOf(b.date), { at, full, used, typed, left: before_ } = aheadOf(days), sideOf = x => x.side?.at > at ? x.side : {}, with_ = tiedTo([b, now], besides(b)).filter(x => (x.told || 0) >= (b.told || 0)).sort((x, y) => before(x, y) ? -1 : 1);
    const list = with_.filter(x => !x.no).map(x => ({ x, want: allOf(x) ? minsOf(x) : x.mins + (x.had || 0), mins: x.mins, in: x.in || 0 }));
    // What each of them has to have besides what the others have in its time: that goes by their sums.
    for (const e of list) { e.rest = Math.max(0, e.want - measuredIn({ ...e.x, told: e.x.told || 0 })); e.had = e.x.had; Object.assign(e.x, { mins: e.rest, in: 0, had: e.want - e.rest }); }
    for (const x of with_) if (x.no) x.had = measuredIn({ ...x, told: x.told || 0 });
    for (const e of list) { e.x.mins = e.mins; if (e.had === undefined) delete e.x.had; else e.x.had = e.had; if (e.in) e.x.in = e.in; else delete e.x.in; }
    // The minutes that go from one to another stay what they were: added, or in the entered hours (in).
    const free = { mins: Math.max(0, (b.mins || 0) - own.mins), in: Math.max(0, (b.in || 0) - own.in) }, over = { mins: 0, in: 0 };
    let took = gone ? 0 : Math.min(own.in, sideOf(b).took || 0), back = 0, left = 0;
    for (const e of list) {
      let by = e.rest - e.mins - e.in; e.gave = sideOf(e.x).gave || 0; e.of = { ...sideOf(e.x).of };
      if (by < 0) {
        // Those that were left before are left again, if now does not need them.
        const n = Math.min(-by, e.in, Math.max(0, sideOf(e.x).got || 0)); e.in -= n; over.in += n; left += n; by += n;
        const mins = Math.min(-by, e.mins), in_ = -by - mins; e.in -= in_; e.mins -= mins; over.in += in_; over.mins += mins;
        const due = Math.min(mins, e.of[b.id] || 0); e.of[b.id] = (e.of[b.id] || 0) - due; e.gave += mins - due; }   // now has them: first those that were added
      else {
        const own_ = Math.min(by, e.gave), n = Math.min(Math.max(0, by - own_ - free.in), took); e.mins += own_; e.gave -= own_; e.in += n; took -= n; back += n; by -= own_ + n;
        // One from before the hours were entered gets back what it gave up of them, if it is still there.
        const id = loadOf(e.x) ?? '', again = e.x.told > at ? 0 : Math.max(0, Math.min(by, -(sideOf(e.x).got || 0) - n, typed.get(id) || 0)); e.in += again; by -= again; typed.set(id, (typed.get(id) || 0) - again);
        // What it had of the entered hours before it can ask for again, so that is not added.
        const owed = () => Math.max(0, -(sideOf(e.x).got || 0) - e.in + (e.x.in || 0));
        // More than that it gets only as far as some of them are left: what is free of b now is in typed as well.
        for (const kind of !e.in && e.mins ? ['mins', 'in'] : ['in', 'mins']) { const n = Math.max(0, Math.min(kind === 'in' ? Math.min(by, Math.max(owed(), typed.get(id) || 0)) : by - owed(), free[kind])); e[kind] += n; free[kind] -= n; by -= n; if (kind === 'mins') e.of[b.id] = (e.of[b.id] || 0) + n; else typed.set(id, (typed.get(id) || 0) - n); }
      }
      e.more = Math.max(0, by);   // it needs more than b gives back: that is in the entered hours as well, if some are left
    }
    // Hours that were entered for the time to come and are free now take the place of what was added for the
    // others since, for the minutes that they share with b. What had passed of b by then was only for b.
    let open_ = full ? free.in : Math.min(free.in, used(b));
    for (const e of list) if (e.x.told > at) { const n = Math.min(e.mins, open_, Math.max(0, Math.min(minutes(e.x.to), minutes(b.to)) - Math.max(minutes(e.x.from), minutes(b.from)))); e.mins -= n; e.in += n; open_ -= n; }
    // What now has got besides is in the entered hours as far as it was found to be.
    const got = own.mins + own.in - (b.mins || 0) - (b.in || 0), goes = Math.min(got, over.mins + over.in);
    // For one from before the hours were entered it is first what was added for the others.
    if (goes > 0) { const sum = own.mins + own.in, in_ = (b.told || 0) > at ? Math.min(over.in, goes) : Math.max(0, goes - over.mins); took += in_; own.in = (b.in || 0) + in_ + Math.min(got - goes, Math.max(0, own.in - (b.in || 0))); if (b.most?.at > at && (b.most.all || b.most.keeps === undefined)) own.in = Math.min(own.in, Math.max(b.in || 0, b.most.in)); own.mins = sum - own.in; }
    // Entered hours that the others do not need any more take the place of what was added for now, and go
    // back when they need them again.
    own.in -= back; own.mins += back;
    const spare = gone ? 0 : Math.min(own.mins, Math.max(0, over.in - Math.max(0, goes) - left));
    own.in += spare; own.mins -= spare; took += spare;
    if (!gone && own.mins !== now.mins) { putWorked(d, now, own.mins - now.mins); Object.assign(now, { had: now.had + now.mins - own.mins, ...own }); if (!now.in) delete now.in; now.side = { ...now.side, at: Date.now() }; }
    if (!gone && took) now.side = { ...now.side, at: Date.now(), took };
    // First each has what is sure, and then those that need more can ask for it.
    const had_ = new Map(list.map(({ x }) => [x, { mins: x.mins, in: x.in || 0 }])), put = (x, mins, in_) => { putWorked(d, x, mins - x.mins); x.mins = mins; if (in_) x.in = in_; else delete x.in; };
    for (const { x, ...e } of list) put(x, e.mins + e.more, e.in);
    // What had passed of b by then is not there for the time to come: so much they have to ask for as well.
    let over_ = full ? 0 : Math.min(0, before_) - aheadOf(days).left;
    for (const e of [...list].reverse()) if (over_ > 0) { const n = Math.min(over_, Math.max(0, e.in - had_.get(e.x).in)); e.in -= n; e.more += n; over_ -= n; put(e.x, e.mins + e.more, e.in); }
    for (const { x, want, ...e } of list) {
      const was = had_.get(x);
      if (e.mins === was.mins && e.in === was.in && !e.more) continue;
      x.side = { ...sideOf(x), at: Date.now(), gave: e.gave, of: Object.fromEntries(Object.entries(e.of).filter(([, n]) => n)) }; delete x.side.off; if (!Object.keys(x.side.of).length) delete x.side.of;
      const { counted, cover: put_ } = askedFor([withPlan({ ...x, mins: undefined, told: x.told || 0, most: { in: e.in + e.more, at: Infinity, all: true, keeps: e.in } }, want)], undefined, true)[0], cover = Math.max(put_, Math.min(e.in, want - counted)), had = Math.min(want, counted + cover), mins = want - had;
      put(x, mins, cover); x.had = had; markMost(x, was);
      x.side.got = (x.side.got || 0) + cover - was.in; for (const key of ['gave', 'got']) if (!x.side[key]) delete x.side[key];
    }
  } finally { state = kept; }
}
// By week may have been corrected since an answer: only what its week still has of that work can be taken back.
const stillOf = (d, b, mins) => { const x = bookOf(b, d); return x ? Math.min(mins, total(partOf(b.date).map(day => thereFor(d, b, x, day)))) : mins; };
// Whether something was answered since hours were entered for its week.
const isSince = b => (b.told || 0) > (state.private.ahead?.[partOf(b.date)[0]]?.at || 0);
// Takes an entry out, with what was added for it, and says where it was.
function takeOut(d, b) {
  const i = d.blocks.findIndex(x => x.id === b.id);
  if (b.mins !== undefined && itemOf(b) && isSince(b)) { replay(d, b); return i; }
  putWorked(d, b, -stillOf(d, b, b.mins || 0));
  d.blocks.splice(i, 1);
  if (b.mins !== undefined) recount(d, b);
  return i;
}
// Another time or figure for an entry that was answered since hours were entered, or none if it is taken out:
// all answers from then on that share time with it are given again in their order, as if it had been like
// that from the beginning. off: something has more of the entered hours than that would give it, or less,
// because of what happened in between. That difference stays, and it is kept (side) as long as it does not fit.
function replay(d, b, next) {
  const at = d.ahead?.[partOf(b.date)[0]]?.at || 0, place = (d, id) => d.blocks.findIndex(x => x.id === id);
  const open = ({ mins, had = 0, in: _, no, most, side, ...x }) => no ? x : withPlan(x, mins + had);
  const all = inData(d, () => [b, ...tiedTo(next ? [b, next] : [b], besides(b)).filter(x => !before(x, b)).sort((x, y) => before(x, y) ? -1 : 1)]).map(x => ({ id: x.id, no: !!x.no, next: open(x), x }));
  // before: only what each would have, while those before it have what they really had.
  const play = (d, all, before) => {
    for (const { id } of all) { const x = d.blocks[place(d, id)]; putWorked(d, x, -stillOf(d, x, x.mins)); }
    for (const { id, next } of all) d.blocks.splice(place(d, id), 1, ...(next ? [next] : []));
    return all.map(({ id, no, next, off = 0 }, i) => {
      if (!next) return {};
      const { counted: there, cover, offer } = no ? { counted: inData(d, () => measuredIn(next)), cover: 0, offer: 0 } : inData(d, () => askedFor([next])[0]), rest = cover + offer, { plan, ...x } = next, counted = i && !no ? Math.min(there, wantOf(next)) : there;   // the others keep their figure, also if more is measured in their time now
      if (before) { d.blocks[place(d, id)] = all[i].x; putWorked(d, all[i].x, all[i].x.mins); return { cover }; }
      // More than that only as far as there are any left.
      const room = () => { d.blocks[place(d, id)] = { ...x, mins: offer, had: counted + cover, in: cover }; putWorked(d, x, offer); const { left, typed, full, part } = inData(d, () => aheadOf(partOf(x.date))), more = inData(d, () => Math.round(part(x, rest))) - cover; putWorked(d, x, -offer); return Math.max(0, Math.min(typed.get(inData(d, () => loadOf(x)) ?? '') || 0, full ? Infinity : Math.max(0, more) + Math.max(0, left))); };
      const in_ = Math.max(0, Math.min(rest, cover + (off > 0 ? Math.min(off, room()) : off)));
      Object.assign(x, { mins: rest - in_, had: counted + in_, ...(in_ && { in: in_ }), ...(no && { no }), ...(no && plan !== undefined && { plan }), ...(in_ !== cover + off && { side: { at: Date.now(), off } }) });
      d.blocks[place(d, id)] = x; putWorked(d, x, x.mins);
      return { x };
    });
  };
  // A focus time that is running keeps what it has of the entered hours by now, and takes no more in between.
  const calm = () => { const c = structuredClone(d); inData(d, worked).put(c); if (ranFor(c.running)) c.running = null; return c; };
  play(calm(), all, true).forEach(({ cover }, i) => { const { in: in_ = 0, side } = all[i].x; const by = in_ - cover, kept = side?.at > at && side.off || by; all[i].off = kept > 0 ? Math.max(kept, by) : Math.min(kept, by); });   // others may have taken some since it was kept
  // By week changes only where the minutes that were added for one of them do: first those that have less now.
  const now = play(calm(), [{ ...all[0], no: !!next?.no, next: next && open(next) }, ...all.slice(1)]).map(({ x }, i) => ({ was: all[i].x, x, mins: x?.mins || 0 }));
  for (const { was, mins } of now.toSorted((a, b) => (a.mins - a.was.mins) - (b.mins - b.was.mins))) if (mins !== was.mins) putWorked(d, was, mins - stillOf(d, was, was.mins));
  for (const { was, x } of now) d.blocks.splice(place(d, was.id), 1, ...(x ? [x] : []));
}
// When nothing is left of what was added for an entry, or less of it is in the hours that were entered for
// its week, it remembers how much of it was in them by then. If its figure is raised again it has as much
// of them as before, and if something was added, the rest is added again. That ends when hours are entered
// anew. was: what it had before the change, which is made already.
// left: what the others had left of them for the time to come. If that is less later on, they have taken
// some. So most.was is a list of both, [in, left], with every figure that can still say something.
function markMost(x, was, left, missing = 0) {
  const old = x.most?.at > (state.private.ahead?.[partOf(x.date)[0]]?.at || 0) ? x.most : undefined, all = left === undefined ? [] : [...(old?.was || []), [was.in || 0, left]];
  const more = all.length && { was: all.filter(([a, l], i) => !all.some(([b, m], k) => k !== i && b >= a && b - m >= a - l && (b > a || m < l || k > i))) };
  if (x.mins || ((x.in || 0) > (was.in || 0) && !(old && (x.in || 0) < old.in))) delete x.most;   // put back in steps, it remembers until it has all of it again
  else if (was.mins) x.most = { in: was.in || 0, at: Date.now(), keeps: was.in || 0, all: true, ...more };
  else if ((x.in || 0) < (was.in || 0)) { const most = Math.max(was.in, old?.in || 0); x.most = { ...(old?.all && { all: true }), in: most, at: Date.now(), keeps: most, ...more }; }
  const short = Math.max(missing, old?.short || 0);
  if (x.most && short) x.most.short = short;
}
// How much more By week has in all with one state of the data than with another, in whole minutes.
const weekChange = (p, before) => { const sum = q => inData(q, () => total([...measured(q).values()].map(log => total(Object.values(log))))); return Math.round(sum(p) - sum(before)); };
const weekSays = by => Math.abs(by) < 3 ? '' : ` By week has ${long(Math.abs(by))} ${by > 0 ? 'more' : 'less'} now.`;   // less is not seen in its table
// The figure that the owner has given an entry, if there is one: before the answer its plan, and after
// it what was counted, if that is not all of its time. "No" leaves the plan as it was.
const ownPlan = b => b.mins === undefined || b.no || allOf(b) || !(b.mins + (b.had || 0)) ? b.plan : b.mins + (b.had || 0);
// Another time, or another figure (want), for work that was answered. The figure is all that is planned for
// it, also what counts already; 0 is the same as the answer "No". If its time is not over any more it is
// a plan again: nothing counts, and it asks once more.
function blockChange(id, to = {}, want) {
  const b = blocks().find(x => x.id === id), today = ownerNow().date;
  if (!b || b.mins === undefined) throw new Error(CHANGED);
  if (b.date < today || (to.date || today) < today) throw new Error(DAY_OVER);
  // What was planned for it stays planned, if that was not its duration.
  const { mins: old, had: had_ = 0, told = 0, no, in: in_ = 0, most, side, ...plan } = b, next = { ...plan, ...to }, item = itemOf(b), again = withPlan(next, want ?? ownPlan(b));
  if (!isPast(next)) {
    if (!item) throw new Error(`${b.text} is not there any more, so nothing more can be scheduled for it.`);
    // What is left for the month, once its own minutes are taken back.
    const kept = state, back = structuredClone(kept.private); let wrong;
    back.blocks.splice(takeOut(back, b), 0, again);
    try { state = { ...kept, private: back }; wrong = tooMuch(withPlan(plan, ownPlan(b)), again); } finally { state = kept; }
    if (wrong) throw new Error(wrong);
    // Another entry can take over the time that they shared, and By week can have fewer hours than were added for it.
    const by = weekChange(back, state.private);
    return { private: d => { const i = d.blocks.findIndex(x => x.id === id); if (asItWas(d.blocks[i], b)) d.blocks.splice(takeOut(d, d.blocks[i]), 0, again); },
      touched: [['private', 'blocks', id], ...(old ? [workedPath(b)] : []), ...besidePaths(b)], say: `${blockSays(next)}.${Math.abs(by + old) >= 3 ? ` It asks again when that time is over.${weekSays(by) || (by ? '' : ' By week stays as it is.')}` : old ? ` Its ${long(old)} do not count any more: it asks again when that time is over${had_ ? `. The ${long(had_)} that counted besides stay` : ''}.` : ''}` };
  }
  // Its figure stays, if it has one of its own, and else follows the time. Less is added if more of it counts already.
  // One that was not worked on has only what was measured in its new time.
  const still = ['date', 'from', 'to'].every(key => next[key] === b[key]), was = old + had_, same = !item || (still && (want === undefined || want === was)), anew = { ...again, mins: undefined, told, most }, since = !same && isSince(b), none = want === 0 || (notWorked(b) && want === undefined);
  // The entry as it will be answered, for replay: its figure, or "No".
  const as = { ...(none ? { ...plan, ...to, no: true } : again), told, mins: none ? 0 : wantOf(again) };
  const then = structuredClone(state.private), replayed = d => { replay(d, d.blocks.find(x => x.id === id), as); const x = d.blocks.find(x => x.id === id); return { counted: x.had - (x.in || 0), cover: x.in || 0, offer: x.mins }; };
  // If its task is gone, what it has can only count at another one.
  const rest_ = Math.max(0, was - measuredIn(anew)), alone = !item && !still && { counted: was - rest_, cover: Math.min(in_, rest_), offer: rest_ - Math.min(in_, rest_) };
  const ask = since ? replayed(then) : alone ? alone : same ? { counted: had_ - in_, cover: in_, offer: old } : notWorked(b) && want === undefined ? { counted: measuredIn(anew), cover: 0, offer: 0 } : askedFor([anew], undefined, true)[0], had = ask.counted + ask.cover, now = ask.offer;
  // What is said is what the entry says: with the time that counted already.
  const { left: left_, used, typed } = aheadOf(partOf(b.date)), missing = Math.max(0, -(typed.get(loadOf(b) ?? '') || 0)), sum = now + had, put = d => {
    const x = d.blocks.find(y => y.id === id);
    if (!asItWas(x, b)) return;
    if (since) { replayed(d); return; }
    Object.assign(x, to, { mins: now, had, in: ask.cover });
    if (!ask.cover) delete x.in;
    if (!same || alone) { markMost(x, { mins: old, in: in_ }, left_ + used(b), missing); x.side = { at: Date.now() }; }   // recount still knows b.side
    if (now || want) { delete x.no; delete x.plan; } else if (want === 0) x.no = true;
    // If fewer hours were typed since, less of what was added for it is there. Only what it has more than before is added.
    // But if nothing of it is there any more, a figure that is entered now counts as it is said.
    if (now !== old) { const still = stillOf(d, b, old); putWorked(d, b, want !== undefined && !still ? now : now > old ? now - old : -Math.max(0, still - now)); }
    recount(d, b, x);
  };
  if (!since) put(then);
  const inAll = p => inData(p, () => [...measured(p)].map(([id, log]) => `${id} ${Math.round(total(Object.values(log)))}`).sort().join()), stays = inAll(then) === inAll(state.private);   // as the page shows it: with what others take over, also a focus time that is running
  // By week does not always follow the figure: time that it shared with another one counted once.
  const by = weekChange(then, state.private), other = Math.abs(by - (sum - was)) >= 3;
  return { private: put, after: then, by, other, touched: [['private', 'blocks', id], ...(now !== old || besides(b).length ? [workedPath(b)] : []), ...besidePaths(b)], say: `${blockSays(next)}.${sum !== was ? ` Planned is ${sum ? long(sum) : 'nothing'} now, instead of ${was ? long(was) : 'nothing'}.${stays ? ' By week stays as it is.' : ''}` : ''}${other ? weekSays(by) : ''}` };
}
// The same for one that is moved with the mouse or the keys.
function moveBlock(id, to) {
  try { const { private: put, say, touched } = (blocks().find(x => x.id === id)?.mins === undefined ? blockMove : blockChange)(id, to); return edit({ private: put }, say, touched); } catch (error) { tell(error.message, [], true); render('schedule'); }
}
// Takes it out, and with it the minutes that were added for it.
function dropBlock(id) {
  const b = blocks().find(x => x.id === id);
  if (!b) return;
  if (b.date < ownerNow().date && b.mins !== undefined) return tell(DAY_OVER, [], true);
  const out = d => { const x = d.blocks.find(y => y.id === id); if (x) takeOut(d, x); };
  if (b.mins === undefined) return edit({ private: out }, `No longer scheduled: ${nameOf(b)}.`, [['private', 'blocks', id]]);
  const then = structuredClone(state.private); out(then);
  const goes = besides(b).some(x => then.blocks.find(y => y.id === x.id).mins !== x.mins), by = weekChange(then, state.private);   // what they shared counts at the other one now
  return edit({ private: out }, `Removed: ${nameOf(b)}.${goes ? ' The time it shared with another entry counts there now.' : b.mins && Math.abs(by + b.mins) >= 3 ? ` It does not count any more.${weekSays(by)}` : b.mins ? ` Its ${long(b.mins)} do not count any more${b.had ? `; the ${long(b.had)} that counted besides stay` : ''}.` : b.in ? ' The hours that you entered for that week stay.' : ''}`, [['private', 'blocks', id], ...(b.mins ? [workedPath(b)] : []), ...besidePaths(b)]);
}
// The answer: so many minutes (want) are planned for it, with those that count already. The others are
// added to the task or the assignment on that day, and so to By week. to: its time, if that was changed.
function blockDone(id, want, to = {}, no = want === 0) {
  const was = { ...blocks().find(x => x.id === id) }, b = { ...was, ...to }, list = blockList(b);
  if (!b.id) throw new Error('This was removed in another window.');
  if (b.mins !== undefined) throw new Error('This was answered in another window already.');
  if (to.from && b.date < ownerNow().date) throw new Error('That day is over now, so its time stays as it is. Open it again to answer.');
  const { counted, cover: in_, offer } = askFor(no || want === undefined ? b : withPlan(b, want)), cover = no ? 0 : in_, mins = no ? 0 : offer, had = counted + cover;
  return { private: d => {
    const x = d.blocks.find(y => y.id === id), item = d[list].find(y => y.id === b.item);
    if (!asItWas(x, was)) return;
    Object.assign(x, to, { mins: item ? mins : 0, had, told: Date.now(), ...(cover && { in: cover }), ...(no && { no }) });
    if (!no) { delete x.plan; delete x.no; }   // the answer says it from now on
    if (item) putWorked(d, b, mins);
  }, touched: [['private', 'blocks', id], ...(mins ? [workedPath(b)] : [])], say: mins ? `${long(mins)} added to ${b.kind === 'task' ? `"${nameOf(b)}"` : nameOf(b)}, ${workDay(b.date)}.${had ? ` The other ${long(had)} counted already.` : ''}` : cover && !counted ? `Nothing added: ${nameOf(b)} is in the hours that you entered for that week.` : had ? `Nothing added: ${long(had)} of ${nameOf(b)} count already.` : `Not worked on: ${nameOf(b)}.` };
}
function answerBlock(id, want, to, no) {
  try { const { private: put, say, touched } = blockDone(id, want, to, no); return edit({ private: put }, say, touched); } catch (error) { tell(error.message, [], true); }
}
const hadText = (b, end = true) => { const { counted, cover, offer } = askFor(b), are = n => n === 1 ? 'is' : 'are'; return `${counted ? ` ${long(counted)} of it ${counted === 1 ? 'counts' : 'count'} already.` : ''}${cover ? ` ${counted || offer ? `${long(cover)} of it ${are(cover)}` : 'It is'} in the hours that you entered for that week.` : ''}${end && (counted || cover) ? offer ? ' Only the rest is added.' : ' Nothing more is added.' : ''}`; };
// How long a focus time from here lasts: to the end of the planned work while that runs.
const focusFor = b => { const now = ownerNow(), rest = minutes(b.to) - minutes(now.time); return b.date === now.date && b.from <= now.time && rest >= 5 ? rest : 50; };
const startBlock = b => !b || !itemOf(b) ? tell('This was changed in another window meanwhile.', [], true) : start(b.kind === 'task' ? taskItem(itemOf(b)) : assignItem(itemOf(b)), focusFor(b));

// On the desk: what is planned for today, and what still waits for an answer.
function renderPlanned() {
  if (!withCalendars()) return null;
  const today = ownerNow().date, since = addDays(today, -14), asks = blocks().filter(b => asksFor(b) && b.date >= since).sort((a, b) => `${a.date} ${a.from}`.localeCompare(`${b.date} ${b.from}`)), ahead = blocksOn(today).filter(b => b.mins === undefined && !isPast(b));
  if (!asks.length && !ahead.length) return null;
  const name = b => { const x = itemOf(b); return el('p', {}, nameOf(b), b.kind === 'task' && pill(catOf(x))); }, time = b => el('span', { class: 'meta btime' }, b.date !== today && `${shortDay(b.date)}, `, `${b.from}-${b.to}`);
  return el('section', { class: 'planned' }, el('h2', {}, 'Scheduled work', ' ', el('span', { class: 'tag' }, 'Only you')), el('ul', {},
    asks.slice(0, 6).map(b => { const want = figureOf(b); return el('li', { class: 'row asks' }, time(b), el('div', { class: 'grow' }, name(b), el('p', { class: 'meta' }, `Worked on it?${hadText(b)}`)),
      el('span', { class: 'tools' }, button(`Yes, ${long(want)}`, () => answerBlock(b.id, want), { class: 'solid', key: `${b.id}:yes`, 'aria-label': `Yes, ${long(want)} for ${nameOf(b)}` }), button('Other', event => openCard(event.currentTarget, jobCard(b.id)), { key: `${b.id}:other`, 'aria-label': `Other time worked on ${nameOf(b)}`, title: 'Another time, or a comment' }), button('No', () => answerBlock(b.id, 0, {}, true), { key: `${b.id}:no`, 'aria-label': `Not worked on ${nameOf(b)}` }))); }),
    ahead.map(b => el('li', { class: 'row' }, time(b), el('div', { class: 'grow' }, name(b), b.plan !== undefined && el('p', { class: 'meta' }, `${long(b.plan)} planned`)), el('span', { class: 'tools' }, !(liveOn(b.item) && focusing()) && button('Start', () => startBlock(b), { key: `${b.id}:begin`, 'aria-label': `Start: ${nameOf(b)}`, title: `Focus on this for ${focusFor(b)} minutes` }))))),
    asks.length > 6 && el('p', { class: 'meta' }, `${asks.length - 6} more ${asks.length === 7 ? 'waits' : 'wait'} for an answer in the Schedule.`));
}

// ---------- the strip on top ----------

// False if the server was not restarted since the page learned about calendars.
const withCalendars = () => typeof renderSchedule === 'function' && !!state.calendars;

// An eye, for the page that others see.
const eye = () => drawing(['path', { d: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]);

function renderStrip() {
  const nav = el('nav', {}, el('a', { href: '#', 'aria-current': face === 'desk' ? 'page' : null, key: 'desk' }, 'Desk'),
    el('a', { href: '#plan', 'aria-current': face === 'plan' ? 'page' : null, key: 'plan', onclick: event => { if (!event.ctrlKey && !event.shiftKey) { event.preventDefault(); openEditor('days'); } } }, 'Plan'),
    withCalendars() && el('a', { href: '#schedule', 'aria-current': face === 'schedule' ? 'page' : null, key: 'schedule' }, 'Schedule'));
  // It stands beside what it is about: the sign, as colleagues see it.
  const page = el('a', { class: 'eye', href: '#page', 'aria-current': face === 'public' ? 'page' : null, key: 'page', 'aria-label': 'Public page', title: 'Public page: what colleagues see' }, eye());
  if (face === 'public') return el('div', { class: 'stripin' }, page, el('p', { class: 'grow' }, 'What colleagues see. The Edit buttons are only for you. ', el('a', { href: '/?as=guest', target: '_blank' }, 'See it exactly as a colleague')), nav);
  const a = availability(), o = handNow(), left = o && o.until ? Math.ceil((instant(o.until.slice(0, 10), o.until.slice(11, 16)) - Date.now()) / 60000) : 0;
  return el('div', { class: 'stripin' },
    el('h1', {}, mark(a.kind), el('strong', {}, WORDS[a.kind]), ' ', el('span', {}, a.time)), page,
    // What is left is said only if the sign changes then, and not if lunch or the evening follows.
    stale() ? el('p', { class: 'left' }, `Not up to date since ${zoned(heard).time}`) : left > 0 && kindAt(o.until.slice(0, 10), o.until.slice(11, 16)) !== o.kind && el('p', { class: 'left' }, `${long(left)} left`),
    o && el('div', { class: 'joined' }, left > 0 && button('+15', extend, { key: 'more', title: '15 minutes more' }), button(o.kind === 'focus' ? 'End' : [el('span', { class: 'roomy' }, 'Back to schedule'), el('span', { class: 'brief' }, 'Back')], endStatus, { key: 'end', title: o.kind === 'focus' ? null : 'Back to schedule', 'aria-label': o.kind === 'focus' ? null : 'Back to schedule' })),
    queue().active.some(q => q.urgency === 'now') && button([el('span', { class: 'inwide' }, 'Someone is blocked'), el('span', { class: 'innarrow' }, 'Blocked')], () => { if (face !== 'desk') { location.hash = '#'; render(); } skipped.length = 0; wanted = ''; render('question'); document.querySelector('.question textarea')?.focus(); }, { class: 'solid', key: 'blocked', 'aria-label': 'Someone is blocked' }),
    el('span', { class: 'grow' }), nav,
    button('?', undefined, { popovertarget: 'help', key: 'help', class: 'square', title: 'Commands and keys' }));   // so that a second click closes it
}

// Where the owner works today, for the line above the day: the place, and in the office the
// desk. Nothing once today is over, on a day off, or on a day without hours.
function makeWhere() {
  if (!todayCounts()) return null;
  const today = ownerNow().date, here = placeOn(today);
  const place = p => button(PLACES[p], () => setDay(today, { place: p }), { class: 'small', 'aria-pressed': String(here === p), key: p });
  const keys = event => { const input = event.target; if (event.key === 'Escape') input.value = input.defaultValue; if (['Escape', 'Enter'].includes(event.key)) input.blur(); };
  // When the owner really began. The finish follows, as with "hours from 9:15" in the box; an
  // empty field means the usual hours. "915" is a time as well.
  const work = inOrder(hoursOn(today).filter(s => s.kind === 'free')), began = work[0]?.from || '', until = work.map(s => s.to).sort().at(-1);
  const start_ = el('input', { type: 'text', maxLength: 12, autocomplete: 'off', spellcheck: false, defaultValue: began, key: 'startat', onkeydown: keys, onchange: () => {
    const text = start_.value.trim().replace(/^(\d{1,2})(\d\d)$/, '$1:$2'), time = readClock(text), plan = !text ? { hours: [] } : time ? readHours(`from ${time}`, today) : { bad: `"${text}" is not a time. Write it like 9:15.` };
    if (time && plan.bad) plan.bad = `From ${time} the usual duration would end after midnight. Type both ends into the box above, like hours 18-23.`;
    start_.value = start_.defaultValue = plan.bad ? began : plan.hours[0]?.from || usualHours(today)[0]?.from || began;
    if (plan.bad) tell(plan.bad); else if (start_.value !== began || !text) setTimeout(() => setDay(today, { hours: plan.hours }));
  } });
  const number = el('input', { type: 'text', maxLength: 30, autocomplete: 'off', spellcheck: false, defaultValue: deskOn(today), key: 'deskno', onkeydown: keys,
    // Saved once the cursor has moved on: a redraw in the middle of that would lose it. The
    // field then shows what colleagues see, so if it could not be saved, the old number.
    onchange: () => { const text = number.value = number.defaultValue = cleanDesk(number.value); setTimeout(() => setDay(today, { desk: text })); } });
  return el('div', { class: 'where' },
    work.length > 0 && el('span', { class: 'began' }, el('label', { title: 'When you really began today. The finish follows from the usual duration of the day, and colleagues see both. Empty: the usual hours.' }, 'Start', start_), el('span', { class: 'meta' }, `until ${until}`)),
    el('div', { class: 'joined', role: 'group', 'aria-label': 'Where you work today' }, place('office'), place('home')),
    here === 'office' && el('label', { title: 'Where you sit today. Colleagues see it on your sign.' }, 'Desk no.', number));
}

// Things that need one decision from the owner, each on one line, at most two at a time.
function renderHints() {
  const cal = state.cal, today = ownerNow().date, p = state.profile, example = text => /^Example(:| colleague$)/.test(text || '');
  const isExample = x => example(x.title) || example(x.who) || example(x.text), old = p.work.find(w => w.column === 'now' && w.updated && daysBetween(w.updated, today) > OLD);
  const lists = ['work', 'waiting', 'tips'];
  const month = monthTasks(), name_ = month.length && monthName(monthOf(month[0].due)), until_ = month.length && utc(month[0].deadline).getUTCDate(), span = monthFirst() ? `${name_} 1 to ${until_}` : `1 to ${until_} ${name_}`;
  const hints = [
    month.length > 0 && [`${month.length === 1 ? `"${month[0].text}" runs` : `${month.length} tasks run`} from ${span}, ${hrs(total(month.map(t => t.effort)))} h together. Are these hours for the month, and not deadlines?`,
      button('Make them assignments', () => toAssignments(month), { key: 'asmonth' }), button('Keep them as tasks', () => edit({ private: d => { d.tasksStay = true; } }, 'They stay tasks.', [['private', 'tasksStay']]), { key: 'astasks' })],
    !withCalendars() && [OLD_SERVER.replace('The page was updated', 'The schedule is new')],
    lists.some(k => p[k].some(isExample)) && ['Your public page still shows the example entries.', button('Remove them', () => edit({ profile: d => { for (const k of lists) d[k] = d[k].filter(x => !isExample(x)); } }, 'Examples removed.', lists.map(k => ['profile', k])), { key: 'examples' })],
    ...(state.private.calendars || []).filter(c => c.news).map(c => [c.news, button('OK', () => edit({ private: d => { const x = d.calendars.find(y => y.id === c.id); if (x) delete x.news; } }), { key: `${c.id}:news` })]),
    old && [`Still working on "${old.title}"? Colleagues see it folded away.`, button('Yes', () => edit({ profile: d => { const w = d.work.find(x => x.id === old.id); if (w) w.updated = today; } }, 'It is back on your page.', [['profile', 'work', old.id]]), { key: 'still' }), button('No, done', () => finish(workItem(old)), { key: 'over' })],
    cal.on && !cal.fresh && [`${cal.read ? 'The last reading of your calendar is too old to use.' : 'The calendar link is on, but nothing has been read yet.'} It is read while classic Outlook is open.`]
  ].filter(Boolean).slice(0, 2);
  return hints.length ? el('ul', { class: 'hints' }, hints.map(h => el('li', {}, h))) : null;
}

// ---------- now and today ----------

function setLine(id, text) {
  if ((state.private.lines[id] || '') !== text) keepTyped('.running input', text, edit({ private: d => { if (text) d.lines[id] = text; else delete d.lines[id]; } }));
}
// If a box that saves by itself could not be saved, its text goes back into it.
async function keepTyped(where, text, saving) {
  if (await saving) return;
  const input = document.querySelector(where);
  if (input && input.value === input.defaultValue) input.value = text;
}

const focusing = () => !!state.private.running && handNow()?.set === state.private.running.set;
// What the focus time is for. An assignment may have been renamed since it was started.
const nameNow = r => { const a = r.kind === 'assignment' && state.private.assignments.find(x => x.id === r.id); return a ? catOf(a).name : r.text; };
let said = {};   // what was typed into the panel of the focus time that began at said.set, until it is saved
// What is being worked on, with one line that says where it stands. The line can be filled
// at any time, because an interruption does not wait for a form. When it is stopped, or its
// time is over, the page asks whether it is completed or needs more work.
function renderNow() {
  const r = state.private.running;
  if (!r) return null;
  const here = r.kind === 'assignment' && state.private.assignments.find(a => a.id === r.id), topic = nameNow(r);
  const on = focusing(), item = { kind: r.kind, id: r.id, text: topic };
  const task = r.kind === 'task' && state.private.tasks.find(t => t.id === r.id), mins = ranFor(r), spent = task ? spentOn(task) : 0;
  // The month and the week in which it began: the page may be opened again days later.
  const begun = r.set ? zoned(r.set).date : ownerNow().date, month = r.kind === 'assignment' && monthPlan(monthOf(begun)), load = month && month.rows.find(x => x.id === r.id), when_ = begun === ownerNow().date ? '' : ` for ${shortDay(begun)}`;
  const problem = el('p', { class: 'late', role: 'alert' });
  if (said.set !== r.set) said = { set: r.set };
  const still = el('input', { type: 'text', maxLength: 30, defaultValue: task && leftOf(task) ? long(leftOf(task)) : '', key: 'still', placeholder: '2 h, if known', oninput: () => { said.still = still.value; } });
  if (said.still !== undefined) still.value = said.still;
  // It stays on the list, with the time measured. What is still needed does not change the plan.
  const more = async () => {
    const text = still.value.trim(), need = text ? readEffort(text) : 0, last = worked(), changed = task && need && still.value !== still.defaultValue, where = line.value.trim(), { set } = state.private.running || r;
    if (text && !need) { problem.textContent = `"${text}" is not a time. Write it like 2 h, 45 min or 1 day.`; return still.focus(); }
    said.line = where;   // if it cannot be saved, both are still there
    const okay = await edit({ private: d => { last.put(d); const t = changed && d.tasks.find(x => x.id === r.id); if (t) t.need = { mins: need, at: sumOf(t.log) + inTyped(t.id, '', d) }; if (where) d.lines[r.id] = where; else delete d.lines[r.id]; if (d.running?.set === set) d.running = null; } },
      task ? (changed ? `It stays on your list, ${long(need)} to go.` : 'It stays on your list.') : r.kind === 'assignment' ? `${long(ranFor(r))} counted for ${here ? topic : 'everything else'}${when_ && `, ${shortDay(begun)}`}.` : 'Put aside.', [...last.touched, ...(task ? [['private', 'tasks', r.id]] : []), ['private', 'lines', r.id], ['private', 'running']], 'now', 'today');
    if (okay) said = {};
  };
  const line = el('input', { type: 'text', maxLength: 200, defaultValue: state.private.lines[r.id] || '', key: 'line', 'aria-label': 'Where you are with it',
    placeholder: on ? 'Where I am: one line, so it is easy to pick up again' : 'Where did you leave off?',
    onkeydown: event => { if (event.key === 'Enter') { event.preventDefault(); line.form.requestSubmit(); } }, onchange: () => { line.defaultValue = line.value; delete said.line; setLine(r.id, line.value.trim()); } });
  if (said.line !== undefined) line.value = said.line;
  // The row of buttons stands at the same height in both states, and "Completed" at the same
  // place: the time can run out while the pointer is on its way.
  return el('section', { class: `running ${on ? 'on' : 'over'}` },
    el('h2', {}, on ? 'Now' : 'Stopped', ' ', mins > 0 && el('span', { class: 'meta' }, on ? `for ${long(mins)}` : `after ${long(mins)}`), !on && button('Go on 50', () => start(item, 50), { class: 'small', key: 'goon', title: 'Focus on it for another 50 minutes' })),
    el('p', { class: 'topic' }, topic, task && pill(catOf(task))), task && planLine(task, undefined, true),
    load?.hours > 0 && el('p', { class: 'meta planline' }, el('span', {}, `${hrs(load.used)} of ${hrs(load.hours)} h used in ${monthName(month.month)}`), month.week?.span > 0 && !when_ && el('span', {}, `this week ${hrs(load.by[month.week.at])}${load.goal > 0 ? ` of ${hrs(load.goal)}` : ''} h`)),
    el('form', { onsubmit: event => { event.preventDefault(); if (on) { setLine(r.id, line.value.trim()); line.defaultValue = line.value; line.blur(); } else more(); } }, line,
      el('div', { class: 'verdict' }, on ? el('span', {}, button('Stop', async () => { await endStatus(); document.querySelector('.running [data-key=line]')?.focus(); }, { key: 'stop', title: r.kind === 'assignment' ? 'Ends the focus time. Its minutes count for this assignment.' : 'Ends the focus time. Then say whether it is completed.' })) : r.kind === 'assignment' ? el('strong', {}, `${long(mins)} counted${when_}`) : el('strong', {}, 'Is it completed?'),
        // An assignment is never done: its time counts, and that is all.
        r.kind === 'assignment' ? !on && el('button', { class: 'solid', key: 'more' }, 'Put aside') : [button('Completed', () => finish(item), { class: on ? '' : 'solid', key: 'done' }),
        !on && [el('button', { key: 'more' }, 'More work needed'), task && el('label', {}, 'still needed', stepped(still, { none: null }))]]), problem));
}

// While the cursor is in a date field, its calendar offers nothing before the day that first
// gives. Not longer than that: what is saved is checked in words, and an old date in one field
// must not stop a change in another.
function offerFrom(node, fields, first) {
  const limit = event => {
    // A browser empties a date that is typed by half as soon as min changes. Then nothing would
    // stop the form from being saved without it.
    if (!event.target.matches(fields) || event.target.validity.badInput) return;
    if (event.type === 'focusin') event.target.min = first(event.target);
    else if (event.type === 'focusout' || event.key === 'Enter') event.target.removeAttribute('min');
  };
  for (const type of ['focusin', 'focusout', 'keydown']) node.addEventListener(type, limit);
  return node;
}
// What is wrong with the start and the deadline in the form, if one of them was changed.
function wrongDates({ begin, deadline, was }) {
  const today = ownerNow().date, last = addDays(today, 3660), changed = begin !== was.begin || deadline !== was.deadline;
  if (deadline !== was.deadline && deadline && deadline < today) return 'That deadline has passed. Check the year.';
  if (deadline > last) return 'That deadline is more than ten years away. Check the year.';
  if (changed && begin && deadline && begin > deadline) return 'It would start after its deadline.';
  return begin && (begin > last || begin < addDays(today, -3660)) ? 'That start is more than ten years away. Check the year.' : '';
}

let renaming = null, allToday = false;   // renaming holds the task being edited, and what its fields say so far
// Forms whose task left the page, or that could not be saved, wait here until it is edited again.
const waiting_ = new Map(), FIELDS = ['text', 'cat', 'begin', 'deadline', 'effort', 'spent', 'rest'];
const halfTyped = () => [...document.querySelectorAll('.taskform input')].some(i => i.validity.badInput);
// Takes over the dates as they stand in the form. While one is emptied part by part the browser
// tells only about the first part, so the fields are asked when they are left and before saving.
function takeDates(now) {
  for (const name of ['begin', 'deadline']) { const field = document.querySelector(`.taskform [data-key="${now.id}:${name}"]`); if (field && !field.validity.badInput) now[name] = field.value; }
}
// The task and what is known about it. The line below says what that means, while typing.
function taskForm(id) {
  const was_ = state.private.tasks.find(t => t.id === id), now = renaming, means = el('p', { class: 'meta', 'aria-live': 'polite' });
  const say = () => {
    const old = state.private.tasks.find(t => t.id === id) || was_, t = { ...old, ...typed(old, now) }, today = ownerNow().date, start = startOf(t), pace = sized(t) && t.deadline > today ? paceOf(t) : null;
    // What is left, what that means for the days, and what is in the way of it.
    const then = !pace || !pace.left ? (start > today ? `It starts ${onDay(start, today)}.` : !t.due && !t.deadline ? 'Without a start and a deadline it has no date and does not come up by itself.' : '')
      : pace.start > today ? `It ${start ? 'starts' : 'comes up'} ${onDay(pace.start, today)}${pace.average ? `, and then takes about ${long(pace.average)} a day` : ''}.`
      : pace.enough ? 'That is enough for today.' : pace.share ? `That makes ${long(pace.share - pace.did)} to do today.` : pace.average ? `That is about ${long(pace.average)} a day.` : '';
    const wrong = now.problem || (/^0/.test(now.begin) || /^0/.test(now.deadline) ? '' : wrongDates(now));   // a year that is still being typed begins with 0
    means.className = wrong ? 'late' : 'meta';
    means.replaceChildren(wrong || [sized(t) ? (leftOf(t) ? `${long(leftOf(t))} left.` : 'Nothing left of it.') : '', then, sized(t) ? (t.deadline ? lackOf(t) : '') : 'Start, deadline and planned effort can stay empty. Focus time on this task is measured by itself.'].filter(Boolean).join(' '));
  };
  // A date typed by half is no date yet, and not none either: until it is whole the one before counts.
  const part = (name, label, props, steps) => { const input = el('input', { type: 'text', maxLength: 30, defaultValue: now[name], key: `${id}:${name}`, ...props, oninput: () => { if (!input.validity.badInput) now[name] = input.value; now.problem = ''; say(); } }); return el('label', { class: name === 'text' ? 'wide' : '' }, label, steps ? stepped(input, steps) : input); };
  // Picking the category that the title begins with, as in "Drafting: Back page", takes it off the title.
  const kinds = part('cat', 'Category', { placeholder: 'like Drafting', onchange: event => {
    const prefix = prefixOf(now.text), title = event.target.form.querySelector('[data-key$=":text"]');
    if (prefix && prefix.key === catKey(now.cat)) { now.text = title.value = prefix.rest; say(); }
  } });
  kinds.querySelector('input').setAttribute('list', 'cats');
  say();
  return Object.assign(el('li', { class: 'row', 'data-form': now.token, onfocusout: event => { if (event.target.type === 'date') { takeDates(now); say(); } } }, offerFrom(el('form', { class: 'taskform', onsubmit: event => { event.preventDefault(); stopRename(true); }, onkeydown: event => {
    // Escape closes the form only if that loses nothing. Cancel is there for the rest.
    if (event.key !== 'Escape') return;
    takeDates(now);
    if (FIELDS.some(name => now[name].trim() !== now.was[name].trim()) || [...event.currentTarget.querySelectorAll('input')].some(i => i.validity.badInput)) tell('Save or cancel the open form first.'); else stopRename(false);
  } },
    part('text', 'Task', { maxLength: 300 }), kinds, el('datalist', { id: 'cats' }, usedCats().map(c => el('option', { value: c.name }))), part('begin', 'Start', { type: 'date' }), part('deadline', 'Deadline', { type: 'date' }), part('effort', 'Planned effort', { placeholder: '6 h, 90 min, 2 days' }, {}), part('spent', 'Measured effort', { placeholder: '0 min' }, {}), was_.need && part('rest', 'Still needed', { placeholder: 'as planned' }, { none: '0 min' }),
    means, el('div', { class: 'actions' }, el('button', { class: 'solid' }, 'Save'), button('Cancel', () => stopRename(false)), el('span', { class: 'grow' }), button('Remove this task', () => { renaming = null; removeTask(id); }, { class: 'text', key: `${id}:remove` }))),
    '[data-key$=":deadline"]', () => now.begin > ownerNow().date ? now.begin : ownerNow().date)), { refresh: say });
}
function itemRow(item, short, plain) {   // plain: without the pill, because the list has it already
  const today = ownerNow().date, { kind, id, who, text, due, task } = item, late = due && due < today, line = state.private.lines[id], stands = task && planLine(task, short);
  if (renaming && renaming.id === id) return taskForm(id);
  const choiceOf = Object.keys(WHEN).find(w => dueFor(w, today) === due);
  // The arrow keys open the list. Only what is then chosen counts, not every step on the way.
  const when = el('select', { 'aria-label': `When: ${text}`, key: `${id}:when`, onkeydown: event => { if (event.key.startsWith('Arrow') && when.showPicker) { event.preventDefault(); when.showPicker(); } }, onchange: () => { if (when.value) moveItem(item, dueFor(when.value, today)); } },
    !choiceOf && el('option', { value: '' }, showDate(due)), Object.entries(WHEN).map(([value, label]) => el('option', { value, defaultSelected: value === choiceOf }, value === 'someday' && task?.deadline ? 'By its deadline' : label)));
  return el('li', { class: `row ${kind}`, ondblclick: event => { if (kind === 'task' && event.target.matches('p')) rename(id); } },
    el('label', { class: 'box' }, el('input', { type: 'checkbox', key: `${id}:tick`, 'aria-label': `Done: ${who || ''} ${text}`, onchange: () => finish(item) })),
    el('div', { class: 'grow' }, el('p', {}, who && [el('strong', {}, who), ' '], text, !plain && task && pill(catOf(task))), stands, line && el('p', { class: 'meta' }, `Left off: ${line}`)),
    due && due !== today && !task?.deadline && el('span', { class: late && kind === 'promise' ? 'meta late' : 'meta' }, kind === 'promise' && late ? `promised for ${showDate(due)}` : late ? `from ${daysBetween(due, today) === 1 ? 'yesterday' : showDate(due)}` : dayName(due, today)),
    kind === 'promise' && el('span', { class: 'tag' }, 'Public'),
    // Start is on every row, always at the edge. What appears beside it when the pointer comes
    // (.extra) lies over the end of the text, so nothing moves. Removing is in the form.
    el('span', { class: 'tools' }, el('span', { class: 'extra' }, when,
      stands && button('+30 min', () => addTime(id, 30, `30 minutes added to "${text}".`), { key: `${id}:more`, 'aria-label': `Add 30 minutes to the measured effort: ${text}`, title: 'Adds to the measured effort: time you worked on it without pressing Start' }),
      kind === 'task' && button('Edit', () => rename(id), { key: `${id}:edit`, 'aria-label': `Edit: ${text}`, title: 'Text, start, deadline, planned and measured effort' })), button('Start', () => start(item, 50), { key: `${id}:start`, 'aria-label': `Start: ${text}`, title: 'Focus on this for 50 minutes' })));
}
function rename(id) {
  // A form that is not on the page, because its task was started meanwhile, cannot ask anything.
  const form = renaming && document.querySelector('.taskform');
  // One that is not on the page is neither saved unseen nor thrown away: it waits.
  if (renaming && !form) keepForm(renaming);
  else if (renaming && !stopRename(true)) {
    // The form with the mistake may be in a fold that was closed meanwhile.
    for (let fold = form?.closest('details'); fold; fold = fold.parentNode.closest('details')) { fold.open = true; if (/^tasks:/.test(fold.dataset.key) && !memory.open.includes(fold.dataset.key)) { memory.open = [...memory.open, fold.dataset.key]; remember(); } }
    form.scrollIntoView({ block: 'center' });
    return (form.querySelector('input:invalid') || form.querySelector('input')).focus({ preventScroll: true });
  }
  const t = state.private.tasks.find(x => x.id === id), spent = spentOn(t);
  renaming = { id, text: t.text, cat: catOf(t)?.name || '', begin: t.due || '', deadline: t.deadline || '', effort: t.effort ? long(t.effort) : '', spent: spent ? long(spent) : '', rest: t.need ? long(leftOf(t)) : '', problem: '', token: newId() };
  renaming.was = { ...renaming };
  // What was typed before and not saved is there again, and time that was measured since is added.
  const typed_ = waiting_.get(id);
  waiting_.delete(id);
  if (typed_) for (const name of FIELDS) if (typed_[name] !== typed_.was[name]) renaming[name] = typed_[name];
  const since = typed_ ? spent - (typed_.was.spent ? readEffort(typed_.was.spent) : 0) : 0;
  if (since && typed_.spent !== typed_.was.spent && readEffort(typed_.spent)) renaming.spent = long(Math.max(0, readEffort(typed_.spent) + since));
  render('today');
  const input = document.querySelector(`[data-key="${id}:text"]`);
  if (!input) return;
  for (let fold = input.closest('details:not([open])'); fold; fold = input.closest('details:not([open])')) fold.open = true;
  input.focus(); input.select();
}
function keepForm(form) { if (FIELDS.some(name => form[name].trim() !== form.was[name].trim())) waiting_.set(form.id, form); }
// What the fields of the form change in the task. What was said to be still needed is a
// statement of its own and stays, whatever happens to the plan. Measured effort that is added
// here was done before that; if it is taken back, what was measured last goes first.
function typed(task, now) {
  const to = {}, changed = name => (now[name] || '').trim() !== (now.was[name] || '').trim();
  if (changed('cat')) to.cat = catKey(now.cat) ? cleanCat(now.cat) : '';
  const mins = name => now[name].trim() ? readEffort(now[name]) : 0;
  if (changed('text') && now.text.trim()) to.text = now.text.trim();
  if (changed('begin')) to.due = now.begin;
  if (changed('deadline')) to.deadline = now.deadline;
  if (changed('effort')) to.effort = mins('effort');
  // Time that was measured since the form was opened is added to what was typed.
  const sum = changed('spent') ? Math.max(0, mins('spent') + spentOn(task) - (now.was.spent ? readEffort(now.was.spent) : 0)) : spentOn(task);
  if (changed('spent')) {
    // For an assignment every hour needs a day, or it could not count for a month.
    to.log = logOf(task.log, Math.max(0, sum - liveOn(task.id) - inTyped(task.id)), ownerOf({ cat: to.cat === undefined ? task.cat : catKey(to.cat) }) ? ownerNow().date : 'before');
    const more = sum - spentOn(task);
    if (task.need) to.need = { ...task.need, at: more > 0 ? task.need.at + more : Math.min(task.need.at, sum) };
  }
  if (changed('rest')) to.need = now.rest.trim() ? { mins: mins('rest'), at: sum } : null;
  return to;
}
// Closes the form. Only fields that were changed are saved. False if one makes no sense: then
// it stays open and says why.
function stopRename(keep) {
  if (!renaming) return true;
  if (keep) takeDates(renaming);
  const now = renaming, { id, was } = now, task = state.private.tasks.find(t => t.id === id), today = ownerNow().date, changed = name => now[name].trim() !== was[name].trim();
  if (keep && task) {
    now.problem = halfTyped() ? 'The start or the deadline is typed by half. Complete the date, or empty it.' : '';
    if (!now.problem) for (const [name, label] of [['effort', 'the planned effort'], ['spent', 'the measured effort'], ['rest', 'what is still needed']]) if (changed(name) && now[name].trim() && !(readEffort(now[name]) || (name !== 'effort' && /^0+(?: ?[a-z]*)?$/i.test(now[name].trim())))) now.problem = `"${now[name].trim()}" is not a time for ${label}. Write it like 6 h, 90 min or 2 days.`;
    now.problem = now.problem || wrongDates(now);
    if (now.problem) { render('today'); return false; }
  }
  const to = keep && task ? typed(task, now) : {};
  renaming = null;
  // If it could not be saved, the form comes back with everything that was typed.
  if (Object.keys(to).length) {
    const saving = changeTask(id, to, to.cat && catKey(to.cat) === task.cat && Object.keys(to).length === 1 ? `The category is now written "${to.cat}".` : 'Task changed.');
    saving.then(okay => {
      if (okay) return;
      if (!renaming) { renaming = now; return render('today'); }
      keepForm(now);   // another form is open by now
      tell(`"${was.text}" was not saved. What you typed is still there when you edit it again.`, [['Edit it', () => rename(id)]], true);
    });
    if (to.cat) offerAlike(to.cat, saving);
  } else render('today');
  const tick = document.querySelector(`[data-key="${id}:tick"]`);
  // It may have gone into a folded group, or to another month of its assignment.
  (tick?.closest('details:not([open])')?.querySelector('summary') || tick || document.querySelector(`[data-key="sumtasks:${ownerOf(state.private.tasks.find(t => t.id === id))?.id}"]`))?.focus();
  return true;
}

// Draws the list anew with the button that was pressed staying where it is.
function inPlace(change) { holdStill(); change(); }
// Whether a click on a summary, or a key that acts like one, is about to fold what it heads. The
// choice is stored then, and not when it is folded: by that time the list is drawn anew.
const folds = event => event.currentTarget.parentNode.open;
// A deadline of today or tomorrow goes before everything else that is not promised. Of what
// comes up on the same day, the nearest deadline is first.
function byUrgency(today) {
  const near = addDays(today, 1), rank = i => i.task?.deadline && i.task.deadline <= near ? `0${i.task.deadline}` : `${i.day || '9'} ${i.task?.deadline || '9'}`;
  return (a, b) => rank(a).localeCompare(rank(b));
}
function renderToday() {
  const today = ownerNow().date, end = weekEnd(today), r = state.private.running;
  const byDay = byUrgency(today), rest = i => !(r && r.kind === i.kind && r.id === i.id);
  // Promises that are due come first. Everything moves up by itself: a task for Thursday
  // waits under "This week" and then stays under "Today" until it is ticked or moved. What has
  // no day is the least urgent and never moves up: it has a list of its own at the end, which is
  // open, so that a new task stays in sight, with the newest first.
  const owed = promises().map(promiseItem).filter(rest).sort(byDay), tasks = openTasks().map(taskItem).filter(rest).sort(byDay);
  const paces = new Map(tasks.filter(i => i.task.deadline && leftOf(i.task)).map(i => [i.id, paceOf(i.task)])), short = shortOfTime();
  const pick = test => [...owed.filter(i => test(i.day)), ...tasks.filter(i => test(i.day))];
  const list = pick(d => d && d <= today), week = pick(d => d > today && d <= end), later_ = pick(d => d > end), newest = items => items.filter(i => !i.day).reverse(), undated = [...newest(owed), ...newest(tasks)], done = state.private.tasks.filter(t => t.done === today);
  const left = roomOn(today), planned = list.reduce((sum, i) => { const p = paces.get(i.id); return sum + (p ? Math.max(0, Math.min(p.left, p.share - p.did)) : 0); }, 0);
  // A task that waits in a closed list must not wait there with a problem that nobody sees.
  const lacks = items => Math.max(0, ...items.filter(i => short.has(i.id) && i.task.deadline >= today).map(i => short.get(i.id).over));
  // Each overbooked period once, with the reason, the worst first.
  const booked = [...new Set([...short].filter(([id]) => state.private.tasks.find(t => t.id === id).deadline >= today).map(([, b]) => b))].sort((a, b) => b.over - a.over).slice(0, 2);
  const fold = (name, items) => items.length > 0 && el('details', { key: name }, el('summary', { key: `sum${name}` }, `${name} (${items.length})`, lacks(items) > 0 && el('span', { class: 'late' }, ` overbooked by ${long(lacks(items))}`)), el('ul', {}, items.map(i => itemRow(i, short))));
  const nodate = undated.length > 0 && el('details', { key: 'nodate', open: !memory.shut.includes(':nodate') }, el('summary', { key: 'sumnodate', onclick: event => {
    memory.shut = [...memory.shut.filter(k => k !== ':nodate'), ...(folds(event) ? [':nodate'] : [])]; remember();
  } }, `No date (${undated.length})`), el('ul', {}, undated.map(i => itemRow(i, short))));
  // The other view: all open tasks by category. The category with the most urgent task is first.
  const sorted = tasks.some(i => i.task.cat) || (r?.kind === 'task' && openTasks().some(t => t.cat)), grouped = sorted && memory.group === 'cat';
  const order = sorted && el('span', { class: 'joined', role: 'group', 'aria-label': 'Order of the list' }, [['', 'By urgency'], ['cat', 'By category']].map(([value, text]) =>
    button(text, () => { memory.group = value; remember(); inPlace(() => render('today')); }, { class: 'small', 'aria-pressed': String(grouped === (value === 'cat')), key: `order${value}` })));
  const group = (key, head, items, all) => {
    const plan = all.reduce((sum, t) => sum + (t.effort || 0), 0), spent = all.reduce((sum, t) => sum + spentOn(t), 0);
    return items.length > 0 && el('details', { class: 'group', key: `cat${key}`, open: !memory.shut.includes(key) }, el('summary', { key: `sumcat${key}`, onclick: event => {
      memory.shut = [...memory.shut.filter(k => k !== key), ...(folds(event) ? [key] : [])]; remember();
    } }, head, el('span', { class: 'meta' }, ` ${count(all.length || items.length, key === ':promised' ? 'thing' : 'task')}${all.length > items.length ? ', one of them running' : ''}${plan || spent ? `, planned ${long(plan)}, measured ${long(spent)}` : ''}`),
      lacks(items) > 0 && el('span', { class: 'late' }, ` overbooked by ${long(lacks(items))}`)), el('ul', {}, items.map(i => itemRow(i, short, true))));
  };
  // In each of them what has no date stands at the end, as in the other view.
  const inOrder_ = items => [...items.filter(i => i.day), ...newest(items)];
  const byCategory = () => [group(':promised', el('strong', {}, 'Promised to colleagues'), inOrder_(owed), []),
    ...[...new Set(tasks.map(i => i.task.cat || ''))].sort((a, b) => !a - !b).map(cat => group(cat, pill(catOf({ cat })) || el('strong', {}, 'No category'), inOrder_(tasks.filter(i => (i.task.cat || '') === cat)), openTasks().filter(t => (t.cat || '') === cat)))];
  return el('section', { class: 'today' }, el('h2', {}, el('span', { class: 'title' }, grouped ? 'Tasks' : 'Today'), order, ' ', el('span', { class: 'meta' }, [grouped ? `${count(owed.length + tasks.length, 'thing')}, ${list.length} for today` : list.length ? count(list.length, 'thing') : '', planned ? `${long(planned)} needed for deadlines` : '', left ? `${long(left)} of working time left` : ''].filter(Boolean).join(', '))),
    booked.map(b => el('p', { class: 'booked' }, bookedText(b, true))),
    grouped ? byCategory() : [list.length ? el('ul', {}, (allToday ? list : list.slice(0, 8)).map(i => itemRow(i, short))) : el('p', { class: 'meta' }, r ? 'Nothing else for today.' : undated.length ? 'Nothing is set for today. Pick something from below.' : 'Nothing for today. Type the first thing you want done.'),
    list.length > 8 && button(allToday ? 'Show fewer' : `${list.length - 8} more`, () => { allToday = !allToday; inPlace(() => render('today')); }, { class: 'text', key: 'all' }),
    fold('This week', week), fold('Later', later_), nodate],
    done.length > 0 && el('details', { key: 'done' }, el('summary', { key: 'sumdone' }, `Done today (${done.length})`), el('ul', {}, done.map(t => el('li', { class: 'row done' }, el('label', { class: 'box' },
      el('input', { type: 'checkbox', checked: true, defaultChecked: true, key: `${t.id}:tick`, 'aria-label': `Done: ${t.text}`, onchange: () => changeTask(t.id, { done: '' }, 'Back on the list.') })), el('p', { class: 'grow' }, t.text, pill(catOf(t))), figures(t) && el('span', { class: 'meta' }, figures(t)))))));
}

function renderWorking() {
  if (focusing()) return null;   // the desk is quiet while something is being worked on
  const today = ownerNow().date, r = state.private.running, items = state.profile.work.filter(w => w.column === 'now' && !(r && r.kind === 'work' && r.id === w.id)).slice(0, 4);
  return items.length ? el('section', {}, el('h2', {}, 'Working on', ' ', el('span', { class: 'tag' }, 'Public')), el('ul', {}, items.map(w => el('li', { class: 'row' },
    el('div', { class: 'grow' }, el('p', {}, w.title), state.private.lines[w.id] && el('p', { class: 'meta' }, `Left off: ${state.private.lines[w.id]}`)),
    w.updated && daysBetween(w.updated, today) > 7 && el('span', { class: 'meta' }, `${daysBetween(w.updated, today)} days ago`),
    el('span', { class: 'tools' }, el('span', { class: 'extra' }, button('Done', () => finish(workItem(w)), { key: `${w.id}:done`, 'aria-label': `Done: ${w.title}`, title: 'Takes it off your public page' })), button('Start', () => start(workItem(w), 50), { key: `${w.id}:start`, 'aria-label': `Start: ${w.title}`, title: 'Focus on this for 50 minutes. Colleagues see the title.' })))))) : null;
}

// ---------- assignments on the desk and in Plan ----------

// Sets what was done in a week, for an assignment or for everything else (id ''). It is the
// whole week: how much that adds is worked out on the data it is saved to, so that another
// window cannot make it count twice. What was measured on tasks is changed there. Returns what
// is wrong, or nothing.
function setWeek(id, days, mins, name) {
  if (days.length && isClosed(monthOf(days[0]))) return closedText(monthOf(days[0]));   // typed before midnight, saved after it
  const today = ownerNow().date, list = days.filter(d => d <= today), week = (by, of = id) => total(list.map(d => by.get(of)?.[d] || 0));
  const ownIn = d => (id ? d.assignments.find(a => a.id === id)?.log : d.elsewhere) || {}, own = total(list.map(d => ownIn(state.private)[d] || 0));
  const all = week(measured()), logged = week(measured(state.private, false)), live = week(measured(state.private, 'all')) - logged, tasks = logged - own;
  // The page shows tenths of an hour: 0.8 stands for 50 minutes, if that is what there is.
  if (hrs(mins) === hrs(all)) return '';
  if (hrs(mins) === hrs(tasks + live)) mins = tasks + live;
  const at = Date.now();
  if (mins < tasks + live) return live && mins >= tasks ? `${hrs(live)} h of it are from the focus time that ${focusing() ? 'is running' : 'has just ended'}. Put it aside first, then change the figure.` : `${hrs(tasks)} h of it were measured on tasks${id ? ` of ${name}` : ''}. Change that on the task.`;
  const put = d => {
    if (id && !d.assignments.some(a => a.id === id)) return;
    const taken = inData(d, () => aheadOf(days).taken), by = measured(d, false), more = mins - inData(d, () => week(measured(d))), log = ownIn(d);
    let next = log;
    if (more > 0) next = added(log, placed(list, more, day => total([...by.values()].map(x => x[day] || 0))));
    else { let less = -more; const off = {}; for (const day of [...list].reverse()) { const n = Math.min(less, log[day] || 0); if (n) { off[day] = -n; less -= n; } } next = added(log, off); }
    if (id) d.assignments.find(a => a.id === id).log = next; else d.elsewhere = next;
    // A focus time that is running keeps what it had of the hours entered before.
    if (taken) d.running = { ...d.running, in: taken };
    const { mins: more_, full } = inData(d, () => beyond(days));
    d.ahead = { ...d.ahead, [days[0]]: { at, mins: Math.max(0, more_) + taken, full, passed: passedBy(days, ownerNow()), ...(taken && { ran: String(d.running.set) }) } };
  }, then = structuredClone(state.private);
  put(then);
  const rest = then.ahead?.[days[0]]?.mins || 0;
  edit({ private: put }, `${name}: ${hrs(mins)} h in the week of ${shortDay(days.find(d => spanOf(d)) || days[0])}.${rest > 0 ? ` ${long(rest)} more than have passed count for the rest of that week.` : ''}`, [id ? ['private', 'assignments', id, 'log'] : ['private', 'elsewhere'], ['private', 'ahead', days[0]], ...(state.private.running ? [['private', 'running']] : [])]);
  return '';
}

// Sets how much of an assignment, or of everything else (id ''), the owner plans for a week that has not
// begun. undefined leaves it to the page again. Returns what is wrong, or nothing.
function setPlan(id, w, mins, name) {
  const key = w.days[0], row = id || 'rest', had = state.private.plans[key]?.[row];
  if (key <= ownerNow().date) return 'That week has begun, so its fields hold what was done.';   // typed before midnight, saved after it
  if (mins === had || (mins !== undefined && had !== undefined && hrs(mins) === hrs(had))) return '';
  // What is scheduled there by now: a table that looks the same is not drawn anew.
  const p = monthPlan(monthOf(key)), week = p.weeks.find(x => x.days[0] === key), sure = week && (id ? p.rows.find(r => r.id === id)?.placed[week.at] : week.sure) || 0;
  edit({ private: d => { const all = { ...d.plans[key] }; if (mins === undefined) delete all[row]; else all[row] = mins; if (Object.keys(all).length) d.plans[key] = all; else delete d.plans[key]; } },
    mins === undefined ? `${name}: the page plans ${rangeOf(w)} again.` : `${name}: ${hrs(mins)} h planned for ${rangeOf(w)}.${sure >= mins + 3 ? ` But ${hrs(sure)} h are scheduled, and count at least.` : ''}`, [['private', 'plans', key]]);
  return '';
}

// The section Assignments in Plan: monthShown is the month chosen with its arrows, or ''
// for the one that counts now, and monthTab which of its tabs is open: 'weeks', 'tasks' or 'names'.
let monthShown = '', monthTab = 'weeks';
// None before the month of the first day of work: there the arrow back ends.
const firstMonth = () => monthOf(state.private.since);
const shownMonth = () => { const month = monthShown || monthNow(); return month < firstMonth() ? firstMonth() : month; };
// The hours of a month are closed once it is over, in By week and under Names and hours.
const isClosed = month => month < monthOf(ownerNow().date), closedText = month => `${monthName(month)} is over, so its hours are closed.`;
// What the month before still lacks on its last working days, as long as the box takes time for
// them: "did 3h packaging friday" goes back six days.
function lacking() {
  const today = ownerNow().date, month = monthAfter(monthOf(today), -1), days = daysOf(month).filter(d => d >= addDays(today, -6) && normOf(d));
  const p = days.length ? monthPlan(month) : null, mins = p?.hours ? Math.min(total(days.map(normOf)), total(p.weeks.filter(w => w.days.some(d => days.includes(d))).map(w => w.open))) : 0;
  return mins >= 60 ? { month, mins, text: `${monthName(month)} still has ${hrs(mins)} h`, like: `did 2h ${p.rows[0].name} ${DAYS[weekday(days.at(-1))].toLowerCase()}` } : null;
}
// This month, or the next one that has hours if this one has none.
function monthNow() {
  const month = monthOf(ownerNow().date), all = state.private.assignments;
  return all.some(a => hoursIn(a, month)) ? month : all.flatMap(a => Object.keys(a.hours).filter(m => m > month && a.hours[m])).sort()[0] || month;
}
const range = days => { const number = date => utc(date).getUTCDate(); return days.length < 2 ? showDate(days[0]) : monthFirst() ? `${showDate(days[0])} to ${number(days.at(-1))}` : `${number(days[0])} to ${showDate(days.at(-1))}`; };
// The first week begins with the first day of work.
const rangeOf = w => { const days = w.days.filter(d => !isEarly(d)); return range(days.length ? days : w.days); };
// Opens the plan by week in Plan, with the cursor in the first week that lacks hours.
function openWeeks(month) {
  if (desk.unsaved(face === 'plan' ? document.getElementById('wide') : document)) return;
  if (face !== 'plan') { location.hash = HASHES.plan; render(); }   // leaving a page forgets the month, so first go there
  monthShown = month === monthNow() ? '' : month; monthTab = 'weeks';
  render('months', 'today');
  document.querySelector('.months')?.scrollIntoView();
  const open = document.querySelector('.byweek .open');
  if (open) open.closest('tbody').rows[0].cells[open.cellIndex].querySelector('input')?.focus();
}
function openMonth(month, tab) {
  if (desk.unsaved(document.getElementById('wide'))) return;
  const at = document.activeElement?.dataset.key;
  monthShown = month === monthNow() ? '' : month; monthTab = tab;
  inPlace(() => render('months', 'today'));   // the tasks are a list of tasks like Today, and drawn anew whenever that is
  // The cursor stays on the tab, and goes to the other arrow if this one ends here.
  const there = at && document.querySelector(`#wide [data-key="${at}"]`), ends = there && there.disabled;
  if (there && (ends || document.activeElement === document.body)) (ends ? document.querySelector('#wide [data-key=monthon]') : there).focus({ preventScroll: true });
}
const closeNames = () => { monthTab = 'weeks'; render('months'); document.querySelector('[data-key=tabnames]')?.focus({ preventScroll: true }); };
const monthTitle = () => el('h2', {}, 'Assignments');
// What both tabs have on top: the tabs themselves, and the month they show. The title and, in
// the form, Save and Cancel stand above the line.
const monthHead = month => el('div', { class: 'monthline' },
  el('div', { class: 'joined', role: 'group', 'aria-label': 'What to see of the assignments' }, [['weeks', 'By week'], ['tasks', 'Tasks'], ['names', 'Names and hours']].map(([tab, text]) => button(text, () => { if (tab !== monthTab) openMonth(month, tab); }, { 'aria-pressed': String(tab === monthTab), key: `tab${tab}` }))),
  el('div', { class: 'joined', role: 'group', 'aria-label': 'Month' }, button('‹', () => openMonth(monthAfter(month, -1), monthTab), { key: 'monthback', 'aria-label': 'The month before', disabled: month <= firstMonth(), title: month <= firstMonth() && sinceHint() }), button('›', () => openMonth(monthAfter(month, 1), monthTab), { key: 'monthon', 'aria-label': 'The next month' })), el('h3', { class: 'month' }, monthName(month, true)));

// On the desk: how each assignment stands, what this week should hold, and Start.
function renderAssign() {
  const p = monthPlan(monthNow()), { rows, week } = p, shut = memory.shut.includes(':assign'), goals = !!week?.span;
  const folding = event => { if (event.target.closest('button')) return; memory.shut = [...memory.shut.filter(k => k !== ':assign'), ...(folds(event) ? [':assign'] : [])]; remember(); setTimeout(() => render()); };
  const today = ownerNow().date, owed = lacking();
  if (!p.hours && !owed) return null;   // no hours in this month or a later one
  // The desk is about now. Until their month begins there is nothing to do on assignments, so
  // one line says what is coming. Planning ahead is in Plan.
  if (p.month > monthOf(today)) return el('section', { class: 'assign' }, el('h2', {}, el('span', { class: 'title' }, 'Assignments'),
    el('span', { class: 'meta' }, `${monthName(p.month, true)}: ${hrs(p.hours)} h allocated, ${p.beyond ? beyondText(p) : p.lapse >= 3 ? `at least ${hrs(p.lapse)} h will lapse` : 'it all fits'}${owed ? `. ${owed.text} not assigned` : ''}`),
    button('Plan by week', () => openWeeks(owed ? owed.month : p.month), { class: 'small', key: 'byweek', title: 'Hours and the plan by week, in Plan' })));
  const until = showDate(daysOf(p.month).at(-1)), said = text => el('span', { class: 'sr' }, text);
  const bar = r => {
    const whole = Math.max(r.hours, r.used) || 1, piece = (cls, mins, what) => mins >= 3 && el('b', { class: cls, title: `${hrs(mins)} h ${what}`, style: `flex-grow: ${mins / whole * 100}` });
    return el('span', { class: 'bar', role: 'img', 'aria-label': `${hrs(r.used)} h used, ${hrs(r.planned)} h planned until ${until}, ${hrs(r.lapse)} h will lapse` }, piece('used', r.used, 'used'), piece('plan', r.planned, `planned until ${until}`), piece('lapse', r.lapse, 'will lapse'),
      p.used > 0 && r.hours > 0 && el('i', { style: `left: ${Math.min(1, p.even) * 100}%`, title: 'The even share so far' }));
  };
  const state_ = r => goals && r.goal > 0 ? `${hrs(r.by[week.at])} of ${hrs(r.goal)} h` : week && (goals || r.by[week.at]) ? `${hrs(r.by[week.at])} h` : '';
  const line = r => el('li', { class: 'load' }, el('span', { class: 'name', title: r.a.note && r.a.note !== r.name ? `${r.name}: ${r.a.note}` : r.name }, r.name), bar(r),
    el('span', { class: 'num', title: !r.hours || r.used < r.hours - 2 ? 'Used so far' : r.used > r.hours + 2 ? `${hrs(r.used - r.hours)} h more than it has` : 'Used up' }, said('used '), r.hours ? `${hrs(r.used)} of ${hrs(r.hours)} h` : `${hrs(r.used)} h`),
    el('span', { class: 'num goal', title: goals ? 'Done this week, and what this week should hold' : '' }, state_(r) && said('this week '), state_(r)),
    button('Start', () => start(assignItem(r.a), 50), { class: 'small', key: `${r.id}:start`, 'aria-label': `Start: ${r.name}`, title: 'Focus on this for 50 minutes. The time counts by itself.' }));
  const short = [p.beyond ? beyondText(p) : '', p.lapse >= 30 ? `${p.open ? `${hrs(leastOf(p))} to ` : ''}${hrs(p.lapse)} h will lapse` : '', p.open ? `${hrs(p.open)} h not assigned yet` : '', owed ? `${owed.text} not assigned` : ''].filter(Boolean).join(', ');
  return el('section', { class: 'assign' }, el('details', { key: 'assign', open: !shut }, el('summary', { key: 'sumassign', onclick: folding },
    el('h2', {}, el('span', { class: 'title' }, 'Assignments'), el('span', { class: 'meta' }, `${monthName(p.month, true)}${shut && short ? `: ${short}` : ''}`), button('Plan by week', () => openWeeks(p.month), { class: 'small', key: 'byweek', title: 'Hours, the plan by week, and time without an entry' }))),
    el('p', { class: 'say' }, monthText(p), p.open > 0 && [' ', button('Enter them', () => openWeeks(p.month), { class: 'small', key: 'enter' })],
      owed && [` ${owed.text} that are not assigned. `, button(`Show ${monthName(owed.month)}`, () => openWeeks(owed.month), { class: 'small', key: 'owed' })]),
    rows.length > 0 && el('ul', { class: 'loads hue-0' }, el('li', { class: 'load head', 'aria-hidden': 'true' }, el('span', { class: 'keys' }, el('span', {}, el('b', { class: 'used' }), 'used'), el('span', {}, el('b', { class: 'plan' }), 'planned'), el('span', {}, el('b', { class: 'lapse' }), 'will lapse'), p.used > 0 && el('span', {}, el('i'), 'even share so far')),
      el('span', { class: 'num' }, 'Used'), el('span', { class: 'num goal' }, week ? 'This week' : '')), rows.map(line))));
}

// In Plan: the hours of a month week by week. In a week that has begun the fields hold what was done, in
// one to come what the owner plans, or faintly what the page does. Each figure is saved at once, with
// Undo. A week without usual hours and a month that is over are only shown.
function makeWeeks() {
  const month = shownMonth(), p = monthPlan(month), { rows, week } = p, today = ownerNow().date, begun = w => w.days[0] <= today, open_ = w => w.span > 0 && !isClosed(month);

  // The fields of a week are as wide as its longest figure, so that the column stays straight.
  const wide = w => Math.max(...[...rows.map(r => begun(w) ? r.by[w.at] : r.plan[w.at]), begun(w) ? w.other : w.kept].map(mins => mins >= 3 ? hrs(mins).length - (hrs(mins).includes('.') ? .5 : 0) : 1));
  // Room for what is still planned this week, if there is any.
  const planned = p.weeks.some(w => w.now && (w.kept >= 3 || rows.some(r => r.soon >= 3)));
  // Beside what was done this week stands what is still planned for it, so that every row adds up to its hours.
  const beside = (w, soon, sure) => w.now && planned && el('span', { class: 'meta', title: `still planned this week${sure >= 3 ? `, ${hrs(sure)} h of it scheduled` : ''}` }, soon >= 3 ? `+ ${hrs(soon)}` : '');
  // One field for each week. What is typed is the whole week: done in one that has begun, and planned in
  // one to come, where own is the owner's figure. Without one the field is empty and the page plans it.
  const cell = (id, name, w, mins, soon, sure = 0, own) => {
    const ahead = !begun(w), set = own !== undefined, shown = mins >= 3 || set ? hrs(mins) : '', said = sure >= 3 && mins >= sure - 3 ? `, ${hrs(sure)} h of it scheduled` : '';
    const whose = !ahead ? undefined : !set ? `Planned by the page${said}. Type a figure to plan it yourself.` : `${sure >= own + 3 ? `${hrs(sure)} h are scheduled, more than the ${hrs(own)} h you planned` : `Your plan${said}`}. Empty the field, and the page plans it again.`;
    if (!open_(w)) return el('td', { class: w.now ? 'thisweek' : '' }, el('span', {}, el('span', { class: 'sum' }, shown), beside(w, soon, sure)));
    const input = el('input', { type: 'text', maxLength: 10, autocomplete: 'off', defaultValue: ahead && !set ? '' : shown, placeholder: ahead && !set ? shown : '', 'aria-description': whose, key: `${id || 'rest'}:w${w.at}`, 'aria-label': `${name}, ${rangeOf(w)}, ${ahead ? 'planned ' : ''}hours`, onfocus: () => input.select(),
      // Enter goes down to the next line of the same week, Tab goes across.
      onkeydown: event => { if (event.key === 'Escape') input.value = input.defaultValue; if (['Escape', 'Enter'].includes(event.key)) { event.preventDefault(); const td = input.closest('td'), below = event.key === 'Enter' && td.parentNode.nextElementSibling?.cells[td.cellIndex]?.querySelector('input'); if (below) below.focus(); else input.blur(); } },
      // Saved once the cursor has moved on and no mouse button is down: a redraw in the middle of
      // that would lose the cursor, or the click that ended the typing.
      onchange: () => { const text = input.value.trim(), next = readSpan(text); input.value = input.defaultValue; setTimeout(function save() {
        if (held) return setTimeout(save, 20);
        const wrong = next < 0 ? `"${text}" is not a time. Write it like 7.5, 7:30 or 45 min.` : ahead ? setPlan(id, w, text ? next : undefined, name) : setWeek(id, w.days, next, name);
        if (wrong) tell(wrong, [], true);
      }); } });
    input.style.setProperty('--chars', wide(w));
    return el('td', { class: w.now ? 'thisweek' : '', title: whose }, el('span', {}, input, beside(w, soon, sure)));
  };
  const none = () => el('td', {});
  // The lines below the assignments: one figure for each week, right below the figures in the fields, and
  // not below what is still planned beside them. says tells more about one of them, coming what it is in a
  // week that has not begun.
  // In a month without anything on assignments only the overtime is shown, for the weeks of which something is known.
  const bare = !rows.length, weeks = bare ? p.weeks.filter(w => w.known.length) : p.weeks;
  const sums = (name, cls, of, title = '', says = () => '', coming = () => '') => el('tr', { class: 'rest', title }, el('th', { scope: 'row' }, name), !bare && none(), weeks.map(w => { const text = begun(w) ? of(w) : w.span ? coming(w) : ''; return el('td', { class: `${w.now ? 'thisweek' : ''} ${text ? cls(w) : ''}`, title: (text && says(w)) || undefined }, text && el('span', {}, el('span', { class: 'sum' }, text), w.now && planned && el('span', { class: 'meta' }))); }), !bare && none());
  const overtime = () => weeks.some(w => w.extra) && sums('Overtime', () => 'extra', w => w.extra ? hrs(w.extra) : '', 'What you worked beyond your usual week. Only for information: it changes no other figure.', w => `${hrs(total(w.known.map(spanOf)))} h worked${w.now ? ' so far' : ''}, ${hrs(total(w.known.map(normOf)))} h by your usual week`);
  const table = () => el('table', { class: bare ? 'byweek bare' : 'byweek' },
    el('thead', {}, el('tr', {}, none(), !bare && el('th', { scope: 'col' }, 'Hours'), weeks.map(w => el('th', { scope: 'col', class: w.now ? 'thisweek' : '' }, w.now ? 'This week' : rangeOf(w), el('br'), `${hrs(w.span)} h`)), !bare && el('th', { scope: 'col' }, p.over ? 'Lapsed' : 'Will lapse'))),
    el('tbody', {}, bare ? overtime() : [rows.map(r => el('tr', {}, el('th', { scope: 'row', title: r.a.note || '' }, r.name), el('td', {}, r.hours ? hrs(r.hours) : ''), p.weeks.map(w => begun(w) ? cell(r.id, r.name, w, r.by[w.at], r.soon, r.placed[w.at]) : cell(r.id, r.name, w, r.plan[w.at] || 0, 0, r.placed[w.at], r.own[w.at])), !r.hours ? el('td') : r.used + r.planned - r.hours >= 3 ? el('td', { class: 'over', title: `${hrs(r.used + r.planned)} h ${r.planned >= 3 ? 'are used or planned' : 'were used'} of ${hrs(r.hours)} h` }, `${hrs(r.used + r.planned - r.hours)} over`) : el('td', {}, hrs(r.lapse)))),
      el('tr', { class: 'rest' }, el('th', { scope: 'row' }, 'Everything else'), none(), p.weeks.map(w => begun(w) ? cell('', 'Everything else', w, w.other, w.kept) : cell('', 'Everything else', w, w.kept, 0, w.sure, w.own)), none()),
      [sums('Total', w => begun(w) ? (w.over ? 'total over' : 'total') : w.beyond ? 'total over' : 'total foreseen', w => hrs(w.total), 'What was entered for a week, and what is planned for one to come', undefined, w => hrs(w.plan || 0)),
        p.weeks.some(w => w.over || w.beyond) && sums('More than the week has', () => 'over', w => w.over ? hrs(w.over) : '', 'What was entered or is planned beyond your usual week', undefined, w => w.beyond ? hrs(w.beyond) : ''),
        p.weeks.some(begun) && sums('Not assigned yet', () => 'open', w => w.open ? hrs(w.open) : '', 'Usual working time that is over and has no entry'),
        overtime()]]));   // last, and only to know
  const some = state.private.assignments.length > 0, late = lacking();
  return el('section', { class: 'months' }, el('div', { class: 'commit' }, monthTitle()), monthHead(month),
    el('p', { class: 'say' }, some ? monthText(p) : 'An assignment has hours for each month that are to be used up by its end, such as 30 h for Packaging. It has no deadline. Tasks with a deadline can belong to it, and then count for it.'),
    (!bare || weeks.some(w => w.extra)) && el('div', { class: 'weeks', 'data-of': month }, table()),
    rows.length > 0 && p.weeks.some(w => open_(w) && begun(w)) && el('p', { class: 'meta' }, 'Start counts by itself. Type here what it did not see: the hours of the whole week, Enter goes down.'),
    rows.length > 0 && p.weeks.some(w => open_(w) && !begun(w)) && el('p', { class: 'meta' }, 'In the weeks to come the faint figures are planned by the page. Type your own, and it plans the rest around them. 0 is nothing in that week, and an empty field is planned by the page again.'),
    rows.length > 0 && isClosed(month) && el('p', { class: 'meta' }, closedText(month), late?.month === month && ` Its last days can still be filled in with the box at the top, like: ${late.like}`),
    !some && el('div', { class: 'actions' }, button('Add assignments', () => { openMonth(isClosed(month) ? monthNow() : month, 'names'); document.querySelector('.assignform input')?.focus({ preventScroll: true }); }, { key: 'addfirst' })));
}

// The month whose hours a task of an assignment uses: that of its deadline, else that of its
// start, else the month it was typed in under Tasks, and without any of them, or once that is
// over, the one that counts now. What is late is work of today.
function taskMonth(t) {
  const now = monthNow(), month = monthOf(ownerNow().date), own = t.due ? monthOf(t.due) : t.month;
  return t.deadline ? (monthOf(t.deadline) > month ? monthOf(t.deadline) : month) : own > now ? own : now;
}
// The three figures of a broken-down assignment as they are shown, in tenths of an hour. The real
// minutes decide whether something is left, and then the figures make the hours.
function shares(hours, used, need) {
  const real = hours - used - need, tasks = Math.abs(real) < 3 && hours >= used ? tenths(hours) - tenths(used) : tenths(need), rest = tenths(hours) - tenths(used) - tasks;
  return { tasks, rest: Math.abs(real) < 3 ? 0 : real > 0 ? Math.max(6, rest) : Math.min(-6, rest) };
}
// How far an assignment is broken down into tasks for a month: what was used, what its open tasks
// still need, and the rest of its hours. rest is below 0 if the tasks need more than there is.
function pieces(r, month) {
  const all = state.private.tasks.filter(t => t.cat === r.a.cat), open = all.filter(t => !t.done && taskMonth(t) === month), done = all.filter(t => t.done && monthOf(t.done) === month);
  const need = total(open.map(leftOf));
  // Completed in another month, but worked on in this one.
  const before = all.filter(t => t.done && monthOf(t.done) !== month && Object.entries(t.log || {}).some(([day, mins]) => mins && day.startsWith(month)));
  return { open, done, before, need, blank: open.filter(t => !sized(t)).length, rest: r.hours - r.used - need, elsewhere: all.filter(t => !t.done && taskMonth(t) !== month) };
}
const tenths = mins => Math.round(mins / 6) * 6;   // as it is shown, so that the last figure of a sum makes up for the rounding
function piecesText(r, b, over, old) {
  const used = r.hours ? `${hrs(r.used)} of ${hrs(r.hours)} h used` : `${hrs(r.used)} h used`, n = b.open.length;
  const s = shares(r.hours, r.used, b.need), tasks = n ? `, ${hrs(r.hours ? s.tasks : b.need)} h in ${count(n, 'open task')}${b.blank ? ` (${b.blank === n ? (n === 1 ? 'without planned effort' : 'none has a planned effort') : `${b.blank} without planned effort`})` : ''}` : over || !r.hours || b.done.length || b.before.length || b.elsewhere.length ? '' : ', no tasks yet';
  const rest = over || !r.hours || !(n || b.done.length) ? '' : s.rest > 0 ? `, ${hrs(s.rest)} h not broken down yet` : s.rest < 0 ? `, ${hrs(-s.rest)} h more than its hours` : ', all of it broken down';
  return `${used}${tasks}${rest}.${b.done.length && !old ? ` ${count(b.done.length, 'task')} done.` : ''}`;
}
// By assignment: what was typed for a new task and not added yet, and lines that could not be saved.
const adding = {}, unsaved = {}, pending = id => [adding[id], ...(unsaved[id] || [])].filter(text => text?.trim());
// The tab Tasks: each assignment opens to its tasks, which are the same as on the desk, and to a
// line that adds more of them.
function makeTasks() {
  const month = shownMonth(), p = monthPlan(month), short = shortOfTime(), some = state.private.assignments.length > 0;
  // Also those without hours in this month, if a task of theirs counts for it: it must be found somewhere.
  const rows = state.private.assignments.map(a => p.rows.find(r => r.id === a.id) || { a, id: a.id, name: catOf(a).name, hours: 0, used: 0 }).map(r => ({ ...r, b: pieces(r, month) }))
    .filter(r => r.hours || r.used >= 3 || r.b.open.length || r.b.done.length || r.b.before.length || (!p.over && pending(r.id).length));
  // Finished tasks are dropped after 31 days, so an older month cannot say how many there were.
  const old = `${month}-01` <= addDays(ownerNow().date, -31);
  const line = r => {
    const key = `add${r.id}`, says = el('p', { class: 'meta', 'aria-live': 'polite' });
    // What day it is, is asked anew each time: a line can stand there overnight. A task without a
    // date in a month to come keeps that month, or it would count for now.
    const read = () => {
      const plan = input.value.trim() ? readTask(input.value, ownerNow().date, true) : null;
      return plan && !plan.bad && !plan.day && !plan.deadline && month > monthOf(ownerNow().date) ? { ...plan, month } : plan;
    };
    const say = () => {
      const plan = read(), today = ownerNow().date, other = plan?.cat && catKey(plan.cat) !== r.a.cat;
      says.className = plan?.bad ? 'late' : 'meta';
      if (!plan || plan.bad) { says.textContent = plan?.bad || ''; return; }
      const { rest } = shares(r.hours, r.used, r.b.need + (plan.effort || 0)), counts = taskMonth({ due: plan.day, deadline: plan.deadline, month: plan.month }), here = counts === month;
      says.textContent = [plan.effort ? `planned ${long(plan.effort)}` : 'without planned effort', plan.deadline && `deadline ${dayName(plan.deadline, today)}`, plan.day ? `starts ${dayName(plan.day, today)}` : !plan.deadline && 'without a date'].filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase())
        + (other ? `. It goes to ${capital(plan.cat)}, not to ${r.name}.` : !here ? `. It counts for ${monthName(counts, true)}.` : plan.effort && r.hours ? `. Then ${rest > 0 ? `${hrs(rest)} h are not broken down yet` : rest < 0 ? `that is ${hrs(-rest)} h more than its hours` : 'all of it is broken down'}.` : '.');
    };
    const input = el('input', { type: 'text', maxLength: 300, autocomplete: 'off', spellcheck: false, key, 'data-kept': '', 'aria-label': `Add a task to ${r.name}`, placeholder: `Add a task to ${r.name}, like: ${example_('write the test plan ~4h by 20 jan')}`,
      oninput: () => { adding[r.id] = input.value; say(); }, onkeydown: event => { if (event.key === 'Escape') { input.value = ''; delete adding[r.id]; say(); } } });
    if (adding[r.id]) { input.value = adding[r.id]; say(); }
    return el('form', { class: 'addline', onsubmit: async event => {
      event.preventDefault();
      const typed_ = input.value, plan = read();
      if (!plan || plan.bad) { says.className = 'late'; says.textContent = plan?.bad || 'Say what the task is.'; return; }

      const task = { id: newId(), text: plan.text, due: plan.day, done: '', ...(plan.month && { month: plan.month }), ...(plan.deadline && { deadline: plan.deadline }), ...(plan.effort && { effort: plan.effort }) };
      input.value = ''; delete adding[r.id]; say();
      // It belongs to the assignment in whose line it was typed, whatever that is called by now.
      let gone = false;
      const saving = edit({ private: d => {
        const cat = plan.cat ? keepCat(d, plan.cat) : d.assignments.find(a => a.id === r.id)?.cat;
        gone = !cat;
        if (cat) d.tasks.push({ ...task, cat });
      } }, `Added to ${plan.cat && catKey(plan.cat) !== r.a.cat ? capital(plan.cat) : r.name}.`, [['private', 'tasks', task.id]], 'today');
      // The cursor stays in the line for the next one, also when the list has pushed it down.
      document.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: 'nearest' });
      // If it could not be saved, the line comes back to be tried again, or waits below the next one.
      if (!await saving) { if (adding[r.id]) (unsaved[r.id] = unsaved[r.id] || []).push(typed_); else adding[r.id] = typed_; render('today'); }
      else if (gone) tell(`"${task.text}" was not added: ${r.name} is no assignment any more.`, [['Add it as a task', () => edit({ private: d => { d.tasks.push(task); } }, 'Added.', [['private', 'tasks', task.id]], 'today')]]);
    } }, input, says, (unsaved[r.id] || []).map((text, i) => el('p', { class: 'late' }, `Not saved: ${text} `, button('Try again', () => {
      const now = input.value; unsaved[r.id].splice(i, 1); if (now.trim()) unsaved[r.id].push(now);
      adding[r.id] = text; render('today'); document.querySelector(`[data-key="${key}"]`)?.focus();
    }, { class: 'small', key: `again${r.id}${i}`, 'aria-label': `Put "${text}" back into the line` }))));
  };
  const bar = ({ used, hours, b }) => {
    const whole = Math.max(hours, used + b.need) || 1, piece = (cls, mins, what) => mins >= 3 && el('b', { class: cls, title: `${hrs(mins)} h ${what}`, style: `flex-grow: ${mins / whole * 100}` });
    return el('span', { class: 'bar', 'aria-hidden': 'true' }, piece('used', used, 'used'), piece('plan', b.need, 'in open tasks'), !p.over && piece('lapse', b.rest, 'not broken down yet'));
  };
  const running = state.private.running, rank = t => `${dayOf(t) || '9'} ${t.deadline || '9'}`;
  const part = r => {
    const name = `tasks:${r.id}`, { b } = r, others = [...new Set(b.elsewhere.map(taskMonth))].sort();
    return el('details', { key: name, open: memory.open.includes(name) }, el('summary', { key: `sum${name}`, onclick: event => { memory.open = [...memory.open.filter(k => k !== name), ...(folds(event) ? [] : [name])]; remember(); } },
      el('strong', { title: r.a.note || '' }, r.name), bar(r), el('span', { class: 'meta' }, piecesText(r, b, p.over, old))),
      el('ul', {}, [...b.open].sort((x, y) => rank(x).localeCompare(rank(y))).map(t => running?.kind === 'task' && running.id === t.id && !(renaming && renaming.id === t.id)
        ? el('li', { class: 'row task' }, el('div', { class: 'grow' }, el('p', {}, t.text), planLine(t, short, true)), el('span', { class: 'meta' }, focusing() ? 'in focus now' : 'stopped, on the desk'))
        : itemRow(taskItem(t), short, true)),
        // Its box has another name than those above, so that the cursor goes on to the next open task.
        [...b.done, ...b.before].map(t => el('li', { class: 'row done' }, el('label', { class: 'box' }, el('input', { type: 'checkbox', checked: true, defaultChecked: true, key: `${t.id}:undone`, 'aria-label': `Done: ${t.text}`, onchange: () => changeTask(t.id, { done: '' }, 'Back on the list.') })), el('p', { class: 'grow' }, t.text), el('span', { class: 'meta' }, [monthOf(t.done) !== month && `completed ${showDate(t.done)}`, figures(t)].filter(Boolean).join(', '))))),
      others.length > 0 && el('p', { class: 'meta' }, `${others.map(m => `${count(b.elsewhere.filter(t => taskMonth(t) === m).length, 'task')} for ${monthName(m, true)}`).join(', ')}.`),
      !p.over && (r.hours > 0 || pending(r.id).length > 0) && line(r));
  };
  // The sentence is about the hours of the month, so about the assignments that have some.
  const those = p.hours ? rows.filter(r => r.hours) : rows, need = total(those.map(r => r.b.need)), many = total(those.map(r => r.b.open.length)), over = tenths(total(those.map(r => Math.max(0, r.b.need - Math.max(0, r.hours - r.used)))));
  const others_ = total(rows.map(r => r.b.open.length)) - many;
  // Used, in tasks and not broken down make the hours, and what is beyond them is said.
  const rest_ = tenths(p.hours) - tenths(p.used) - tenths(need) + over, rest = Math.max(0, rest_), shown = p.hours ? tenths(need) + Math.min(0, rest_) : need, inTasks = `${hrs(shown)} h ${hrs(shown) === '1' ? 'is' : 'are'} in ${count(many, 'open task')}`, worked_ = total(rows.map(r => r.used));
  const beyond = `${p.extra >= 3 ? ` ${hrs(p.extra)} h were used beyond the hours of an assignment.` : ''}${over >= 3 ? ` ${hrs(over)} h in tasks go beyond the hours of an assignment.` : ''}${others_ ? ` ${others_} more open ${others_ === 1 ? 'task is' : 'tasks are'} in assignments without hours.` : ''}`;
  return el('section', { class: 'months' }, el('div', { class: 'commit' }, monthTitle()), monthHead(month),
    el('p', { class: 'say' }, !some ? 'There are no assignments yet. They are added under Names and hours.' : !p.hours ? `No assignment has hours in ${monthName(month)}.${worked_ >= 3 ? ` ${hrs(worked_)} h were worked on assignments.` : ''}${many ? ` ${inTasks}.` : ''}`
      : p.over ? `The tasks of ${monthName(month)}.${old ? ' Finished tasks are listed for 31 days; their hours stay counted.' : ''}`
      : many || beyond ? `Of ${hrs(p.hours)} h, ${hrs(p.used)} h are used, ${inTasks}, and ${hrs(rest)} h are not broken down yet.${beyond}` : 'Open an assignment and break it down into tasks. They are the same tasks as on the desk, and the time you measure on them counts for the assignment.'),
    rows.length > 0 && el('p', { class: 'keys hue-0', 'aria-hidden': 'true' }, el('span', {}, el('b', { class: 'used' }), 'used'), el('span', {}, el('b', { class: 'plan' }), 'in open tasks'), !p.over && el('span', {}, el('b', { class: 'lapse' }), 'not broken down yet')),
    el('div', { class: 'broken hue-0' }, rows.map(part)),
    // Lines that were typed for an assignment which is gone, for example removed in another window.
    [...new Set([...Object.keys(adding), ...Object.keys(unsaved)])].filter(id => pending(id).length && !state.private.assignments.some(a => a.id === id)).flatMap(id => pending(id).map(text => {
      const drop = () => { if (adding[id] === text) delete adding[id]; else unsaved[id].splice(unsaved[id].indexOf(text), 1); };
      return el('p', { class: 'orphan' }, `Typed for an assignment that is gone: ${text} `, button('Add it as a task', () => { const plan = readTask(text, ownerNow().date); if (plan.bad) return tell(plan.bad); drop(); return act(plan); }, { class: 'small' }), ' ', button('Discard', () => { drop(); render('today'); }, { class: 'small' }));
    })));
}

// The names and hours of a month, for all assignments at once. A name is that of the category
// as well. An assignment that has worked hours, or hours in an earlier month, is not deleted: it
// ends, so that what was stays as it was. A month that is over is only shown: a change there would
// change the later months as well.
function makeHoursForm() {
  const month = shownMonth(), name_ = monthName(month);
  if (isClosed(month)) {
    const { rows } = monthPlan(month);
    return el('section', { class: 'months' }, el('div', { class: 'commit' }, monthTitle()), monthHead(month),
      el('p', { class: 'meta' }, `${closedText(month)} Other names and hours can be entered from ${monthName(monthOf(ownerNow().date))} on.`),
      rows.length ? el('div', { class: 'weeks' }, el('table', { class: 'byweek names' }, el('thead', {}, el('tr', {}, el('td', {}), el('th', { scope: 'col' }, `Hours in ${name_}`), el('th', { scope: 'col' }, 'Full name or number'))),
        el('tbody', {}, rows.map(r => el('tr', {}, el('th', { scope: 'row' }, r.name), el('td', {}, r.hours ? hrs(r.hours) : ''), el('td', {}, r.a.note || '')))))) : el('p', { class: 'say' }, `No assignment has hours in ${name_}.`));
  }
  const problem = el('p', { class: 'late', role: 'alert' }), list = el('div', { class: 'rows' });
  list.style.setProperty('--columns', 4);
  const usedIn = (a, test, data) => total(Object.entries(measured(data).get(a.id) || {}).filter(([d]) => test(monthOf(d))).map(([, m]) => m));
  const all = state.private.assignments.filter(a => hoursIn(a, month) || usedIn(a, m => m === month) || !Object.keys(a.hours).length);
  const cellOf = (label, props) => { const input = el('input', { type: 'text', autocomplete: 'off', ...props }); return el('label', {}, label, input); };
  const add = (a, name = '') => {
    const row = el('div', { class: 'edit' }, cellOf('Name', { name: 'name', maxLength: 30, defaultValue: name, placeholder: 'like Packaging' }), cellOf(`Hours in ${name_}`, { name: 'hours', maxLength: 10, defaultValue: a && hoursIn(a, month) ? hrs(hoursIn(a, month)) : '', placeholder: 'like 12.5' }),
      cellOf('Full name or number', { name: 'note', maxLength: 200, defaultValue: a?.note || '' }), button('Remove', () => { const next = row.nextElementSibling || row.previousElementSibling; row.remove(); (next?.querySelector('input') || node.querySelector('[data-key=addassign]')).focus({ preventScroll: true }); }));
    row.was = a; row.id_ = a ? a.id : newId(); list.append(row); return row;
  };
  let asked = '';
  const node = el('form', { class: 'editor months assignform', onkeydown: event => { if (event.key === 'Escape' && !desk.unsaved(document.getElementById('wide'))) closeNames(); }, onsubmit: async event => {
    event.preventDefault();
    problem.textContent = isClosed(month) ? closedText(month) : '';   // opened before midnight
    if (problem.textContent) return;
    const read = [...list.children].map(row => { const field = k => row.querySelector(`[name=${k}]`), hours = field('hours').value.trim(); return { id: row.id_, was: row.was, name: cleanCat(field('name').value), hours, mins: readEffort(hours), note: field('note').value.trim(), same: field('hours').value === field('hours').defaultValue, sameName: !!row.was && field('name').value === field('name').defaultValue, sameNote: field('note').value === field('note').defaultValue }; })
      .filter(r => r.was || r.name || r.hours).map(r => ({ ...r, key: catKey(r.name) }));
    const bad = read.map(r => !r.key ? 'Every assignment needs a name.' : r.hours && !r.mins && !/^0+$/.test(r.hours) ? `"${r.hours}" is not a time for ${r.name}. Write it like 12.5.` : !r.was && !r.mins ? `How many hours does ${r.name} have in ${name_}?` : read.some(x => x !== r && x.key === r.key) ? `Two assignments have the name ${r.name}.` : '').find(Boolean);
    if (bad) { problem.textContent = bad; return; }
    // What the page knows now, not when the form was opened. One name is one assignment: one that
    // ended, begins later, was added meanwhile or was just removed here comes back with its name.
    const others = state.private.assignments.filter(a => !read.some(r => r.id === a.id));
    for (const r of read) { const old = !r.was && others.find(a => a.cat === r.key); if (old) Object.assign(r, { id: old.id, was: old, note: r.note || old.note || '' }); }
    const clash = read.find(r => !r.sameName && others.some(a => a.cat === r.key && a.id !== r.id));
    if (clash) { problem.textContent = `${clash.name} is the name of another assignment, of other months or removed here.`; return; }
    // A name that tasks have as their category: their time would count from now on.
    const old = new Set(state.private.assignments.map(a => a.cat)), joins = read.filter(r => !r.sameName && r.was?.cat !== r.key && !old.has(r.key)).map(r => ({ ...r, tasks: state.private.tasks.filter(t => t.cat === r.key) })).filter(r => r.tasks.length);
    const question = joins.map(r => `${count(r.tasks.length, 'task')} ${r.tasks.length === 1 ? 'has' : 'have'} the category ${r.name} already, with ${long(total(r.tasks.map(t => total(Object.values(dated(t.log))))))} measured. That will count for this assignment.`).join(' ');
    if (question && asked !== question) { asked = question; problem.textContent = `${question} Save again if you want that.`; return; }
    const gone = all.filter(a => !read.some(r => r.id === a.id)).map(a => a.id), ends = (a, data) => usedIn(a, () => true, data) > 0 || Object.keys(a.log || {}).length > 0 || Object.keys(a.hours).some(m => m < month && a.hours[m]);
    const rename_ = data => new Map(read.filter(r => r.was && !r.sameName).map(r => [data.assignments.find(a => a.id === r.id)?.cat, r.key]).filter(([from, key]) => from && from !== key));
    const put_ = d => {
      const renamed = rename_(d), looks = { ...d.cats }, live = new Set(d.tasks.filter(t => !renamed.has(t.cat)).map(t => t.cat));
      // One that ends keeps the hours of this month that were worked, and has none after it.
      d.assignments = d.assignments.filter(a => { if (!gone.includes(a.id)) return true; if (!ends(a, d)) return false; const used = Math.min(usedIn(a, m => m === month, d), hoursIn(a, month)); a.hours = { ...Object.fromEntries(Object.entries(a.hours).filter(([m]) => m < month)), [month]: used, ...(used && { [monthAfter(month)]: 0 }) }; return true; });
      // Another name goes for its tasks as well, and keeps the colour. All at once: two may swap.
      for (const t of d.tasks) if (renamed.has(t.cat)) t.cat = renamed.get(t.cat);
      for (const [from, key] of renamed) if (!live.has(key) || !looks[key]) d.cats[key] = { hue: 0, ...looks[from] };
      for (const r of read) {
        let a = d.assignments.find(x => x.id === r.id);
        if (!a) { if (r.was) continue; if (!d.cats[r.key]) keepCat(d, r.name); d.assignments.push(a = { id: r.id, cat: r.key, note: '', hours: {}, log: {} }); }
        // Only what was changed here: another window may have changed the rest.
        if (!r.sameName) { if (!d.cats[r.key]) keepCat(d, r.name); d.cats[r.key] = { ...d.cats[r.key], name: r.name }; a.cat = r.key; }
        if (!r.sameNote || r.note !== r.was?.note && !r.sameName) a.note = r.note;
        if (!r.same) a.hours = { ...a.hours, [month]: r.mins };
      }
      // What has ended, or has no hours any more, has no plan either: nothing old comes back with the name.
      for (const [day, plan] of Object.entries(d.plans)) for (const id of Object.keys(plan)) if (day >= `${month}-01` && id !== 'rest' && (gone.includes(id) || none_.includes(id) && !hoursIn(d.assignments.find(a => a.id === id) || { hours: {} }, monthOf(day)))) { const { [id]: _, ...rest } = d.plans[day]; if (Object.keys(rest).length) d.plans[day] = rest; else delete d.plans[day]; }
    };
    // Those that were set to nothing just now. Undo covers every week that can have a plan: another window may
    // have planned one that is not known here yet.
    const none_ = read.filter(r => !r.same && !r.mins).map(r => r.id), planned_ = new Set(Object.keys(state.private.plans).filter(day => day >= `${month}-01`));
    for (let m = month, n = 0; n < 24; n++, m = monthAfter(m)) for (const day of daysOf(m)) if (day.endsWith('-01') || weekday(day) === 1) planned_.add(day);
    const now_ = state.private, left_ = now_.assignments.filter(a => gone.includes(a.id)), renamed = rename_(now_);
    const kept = left_.filter(a => ends(a, now_)).map(a => catOf(a).name), ids = [...read.map(r => r.id), ...gone], cats = [...new Set([...read.flatMap(r => [r.key, r.was?.cat]), ...renamed.keys(), ...left_.map(a => a.cat)].filter(Boolean))];
    const say = `Saved.${kept.length ? ` ${kept.join(' and ')} ${kept.length === 1 ? 'ends' : 'end'} here. What was worked before stays counted.` : ' Only you see it.'}`;
    if (await edit({ private: put_ }, say, [...ids.map(id => ['private', 'assignments', id]), ...cats.map(c => ['private', 'cats', c]), ...[...planned_].map(day => ['private', 'plans', day]), ...state.private.tasks.filter(t => renamed.has(t.cat)).map(t => ['private', 'tasks', t.id])]) && node.isConnected) closeNames();
  } }, monthHead(month), el('p', { class: 'meta' }, `The hours count from ${name_} on, until you change them in a later month. What is not used by the end of a month is gone.`), list,
    el('div', { class: 'actions' }, button('Add an assignment', () => add().querySelector('input').focus(), { class: 'text', key: 'addassign' })), makeCommit(problem, closeNames, monthTitle()));
  for (const a of all) add(a, catOf(a).name);
  if (!all.length) add();
  const had = [...list.children];
  node.unsaved = () => changedIn(node) || list.children.length !== had.length || had.some(row => row.parentNode !== list);
  // Its arrows go by the first day of work, so the form is drawn anew once that is another one and nothing was typed.
  const since = state.private.since;
  Object.defineProperty(node, 'follows', { get: () => state.private.since !== since });
  return node;
}

// Tasks that run from the first to the last day of a month with an effort are hours for that
// month, written as tasks before there were assignments. The page asks once what they are.
function monthTasks() {
  if (state.private.tasksStay) return [];
  const like = openTasks().filter(t => !ownerOf(t) && t.effort && /-01$/.test(t.due) && t.deadline === daysOf(monthOf(t.due)).at(-1)), month = like.map(t => t.due).sort()[0];
  const out = like.filter(t => t.due === month);
  return out.length > 1 || state.private.assignments.length ? out : [];
}
// Short names for long titles: "Depot - Packaging" and "Depot - Tracking" are Packaging and
// Tracking, "Print Shop - paper, ink (REF1)" is Print Shop. The whole title is kept as a note.
function shortNames(titles) {
  const parts = titles.map(t => t.replace(/\s*\([^)]*\)\s*$/, '').split(/\s+[-\u2013\u2014]\s+/));
  return parts.map((p, i) => {
    const shared = p.length > 1 && parts.filter(q => q.length > 1 && q[0] === p[0]).length > 1;
    return capital(cleanCat(shared ? p.slice(1).join(' ') : p[0]) || cleanCat(titles[i]) || 'Assignment');
  });
}
// If an assignment has the title or the name of a task already, the task holds its hours for
// that month. The others become new ones.
function toAssignments(shown) {
  const tasks = shown.map(t => state.private.tasks.find(x => x.id === t.id) || t);   // as they are now, and not when the question was drawn
  const month = monthOf(tasks[0].due), { assignments } = state.private, today = ownerNow().date, names = shortNames([...tasks.map(t => t.text), ...assignments.map(a => a.note || catOf(a).name)]);
  const taken = new Set(assignments.map(a => a.cat)), done = measured(), more = {}, days = daysOf(month).filter(d => d <= today), sums = {};
  let undated = 0;
  const to = tasks.map((t, i) => {
    const old = assignments.find(a => a.note === t.text) || assignments.find(a => [catKey(names[i]), catKey(cleanCat(t.text))].includes(a.cat));
    let name = names[i];
    if (!old) { for (let n = 2; taken.has(catKey(name)); n++) name = `${names[i].slice(0, 27).trim()} ${n}`; taken.add(catKey(name)); }
    // Time without a day goes to the days that are over and have room, or belongs to no month.
    const { before = 0, ...log } = t.log || {}, put = before && days.length ? placed(days, before, d => total([...done.values()].map(x => x[d] || 0)) + (more[d] || 0)) : {};
    for (const [d, mins] of Object.entries(put)) more[d] = (more[d] || 0) + mins;
    if (before && !days.length) { log.before = before; undated += before; }
    const id = old ? old.id : t.id;
    sums[id] = (sums[id] || 0) + t.effort;
    return { task: t.id, id, name, note: t.text === name ? '' : t.text, log: added(log, put) };
  });
  const old_ = new Set(to.filter(x => x.id !== x.task).map(x => x.id)), merged = old_.size, fresh = to.filter(x => x.id === x.task).length;
  const say = `${[fresh && `${count(fresh, 'assignment')} with hours for ${monthName(month)}.`, merged && `${count(merged, 'assignment')} you have already got ${merged === 1 ? 'its' : 'their'} hours from ${monthName(month)} on.`].filter(Boolean).join(' ')}${undated ? ` ${long(undated)} measured before ${monthName(month)} do not count for it.` : ''}`;
  return edit({ private: d => {
    for (const x of to) {
      if (!d.tasks.some(t => t.id === x.task)) continue;
      d.tasks = d.tasks.filter(t => t.id !== x.task);
      let a = d.assignments.find(y => y.id === x.id);
      if (!a) d.assignments.push(a = { id: x.id, cat: keepCat(d, x.name), note: x.note, hours: {}, log: {} });
      a.hours = { ...a.hours, [month]: sums[x.id] };
      a.log = added(a.log, x.log);
      if (d.running?.kind === 'task' && d.running.id === x.task) Object.assign(d.running, { kind: 'assignment', id: a.id, text: x.name });
      if (a.id !== x.task && d.lines[x.task]) { d.lines[a.id] = d.lines[a.id] || d.lines[x.task]; delete d.lines[x.task]; }   // where it was left off
      for (const b of [...d.blocks, ...d.ran]) if (b.kind === 'task' && b.item === x.task) Object.assign(b, { kind: 'assignment', item: a.id });
    }
  } }, say, [...blocks().filter(b => b.kind === 'task' && to.some(x => x.task === b.item)).map(b => ['private', 'blocks', b.id]), ...state.private.ran.filter(r => r.kind === 'task' && to.some(x => x.task === r.item)).map(r => ['private', 'ran', r.id]), ...to.map(x => ['private', 'tasks', x.task]), ...[...new Set(to.map(x => x.id))].map(id => ['private', 'assignments', id]), ...to.map(x => ['private', 'cats', catKey(x.name)]), ...[...new Set(to.flatMap(x => [x.task, x.id]))].map(id => ['private', 'lines', id]), ['private', 'running']], 'today');
}

// ---------- questions, one at a time ----------

const gone = new Set();    // questions that will be deleted when the time for Undo is over
let goneTimer;
const skipped = [];        // questions put off with Later, until the page is loaded again
let wanted = '';           // the question being answered: it stays in front, whatever else arrives
const drafts = new Map();   // answers begun but not posted, so changing to another question loses nothing
let looking = '';          // the kind of status during which the owner chose to look anyway

function queue() {
  const today = ownerNow().date, rank = a => a.urgency === 'now' ? 0 : a.due || a.urgency === 'today' || a.slot ? 1 : 2;
  const open = state.asks.filter(a => a.status === 'open' && !gone.has(a.id));
  return {
    active: open.filter(a => !(a.due > today)).sort((a, b) => (b.id === wanted) - (a.id === wanted) || skipped.indexOf(a.id) - skipped.indexOf(b.id) || rank(a) - rank(b) || a.created - b.created),
    planned: open.filter(a => a.due > today).sort((a, b) => a.due.localeCompare(b.due)),
    done: state.asks.filter(a => a.status !== 'open' && !gone.has(a.id)).sort((a, b) => b.created - a.created)
  };
}

// Saves an answer, a planned day or a reopening, and offers to take it back.
// The notice must not lie on the buttons of the question that comes up next.
const seeButtons = () => (document.querySelector('.question > .plan') || document.querySelector('.question form .actions'))?.scrollIntoView({ block: 'nearest' });
async function answerAsk(ask, to, say, undo = true) {
  const body = { status: ask.status, reply: ask.reply || '', due: ask.due || '', ...to };
  sends++;
  try { await call('PUT', `/api/asks/${ask.id}`, body); } catch (error) { tell(because('Not saved.', error), [], true); return false; } finally { sends++; }
  // A question that is opened again or taken out of the planned ones comes to the front.
  wanted = body.status === 'open' && !(body.due > ownerNow().date) ? ask.id : '';
  // What was typed stays as a draft until it is posted, and comes back with Undo.
  if (body.status !== 'open') { drafts.delete(ask.id); if (ask.status === 'open' && body.reply) drafts.set(ask.id, body.reply); }
  const old = document.querySelector('.question');
  if (old) { old.querySelector('form')?.reset(); if (old.contains(document.activeElement)) document.activeElement.blur(); }
  await load().catch(() => { /* the next refresh shows it */ });
  const back = () => answerAsk({ ...ask, ...body }, { status: ask.status, reply: ask.reply || '', due: ask.due || '' }, 'Undone.', false);
  undoLast = undo ? { run: back, until: Date.now() + 8000 } : null;
  tell(say, [...(undo ? [['Undo', back]] : []), ...(ask.slot && body.status === 'done' ? [['Calendar file', () => calendarFile(ask)]] : [])]);
  // A request for a talk needs no text, so the cursor does not go there: Ctrl+Enter would agree to it unread.
  if (!queue().active[0]?.slot) document.querySelector('.question textarea')?.focus();
  seeButtons();
  return true;
}

// A question goes for good only after 8 seconds, so closing the tab before that keeps it.
// Several deleted in a row wait together, and Undo brings all of them back.
function deleteAsk(ask) {
  const back = () => { clearTimeout(goneTimer); gone.clear(); render('question'); };
  gone.add(ask.id);
  clearTimeout(goneTimer);
  goneTimer = setTimeout(async () => {
    const ids = [...gone];
    try { for (const id of ids) await call('DELETE', `/api/asks/${id}`); await load(); } catch (error) { tell(because('Not deleted.', error), [], true); }
    for (const id of ids) gone.delete(id);
    if (ids.some(id => state.private.notes[id] && !state.asks.some(a => a.id === id))) edit({ private: d => { for (const id of ids) delete d.notes[id]; } });
    render();
  }, 8000);
  undoLast = { run: back, until: Date.now() + 8000 };
  render('question');
  tell(gone.size > 1 ? `${gone.size} questions deleted.` : 'Question deleted.', [['Undo', back]]);
  seeButtons();
}

function renderQuestion() {
  const { active, planned: ahead, done } = queue(), ask = active[0], a = availability(), today = ownerNow().date;
  const noted = q => state.private.notes[q.id] && el('p', { class: 'meta' }, `Private note: ${state.private.notes[q.id]}`);
  const folds = [
    ahead.length > 0 && el('details', { key: 'ahead' }, el('summary', { key: 'sumahead' }, `Planned (${ahead.length})`), ahead.map(q => answer(q, [noted(q), el('div', { class: 'actions' }, button('Answer now', () => answerAsk(q, { due: '' }, 'It is in front now.'), { class: 'small' }))]))),
    done.length > 0 && el('details', { key: 'done' }, el('summary', { key: 'sumdone' }, `Answered (${done.length})`), done.slice(0, 50).map(q => answer(q, [noted(q), el('div', { class: 'actions' }, el('span', { class: 'meta' }, q.from || ''),
      q.slot && q.status === 'done' && button('Calendar file', () => calendarFile(q), { class: 'small' }),
      button('Open again', () => answerAsk(q, { status: 'open' }, 'The question is open again.'), { class: 'small' }), button('Delete', () => deleteAsk(q), { class: 'small' }))]))),
    typeof Notification === 'function' && Notification.permission === 'default' && button('Alert me when a question arrives', async () => { await Notification.requestPermission(); render(); }, { class: 'text', key: 'alerts' })
  ];
  if (!ask) return el('section', {}, el('h2', {}, 'Questions'), el('p', { class: 'meta' }, 'No questions are waiting.'), folds);
  // While the sign says focusing or busy, only a question that blocks someone opens by itself.
  if (['focus', 'busy'].includes(a.kind) && ask.urgency !== 'now' && looking !== a.kind && ask.id !== wanted) {
    return el('section', {}, el('h2', {}, 'Questions'), el('p', { class: 'quiet' }, `${count(active.length, 'question waits', 'questions wait')} ${a.time.startsWith('until') ? a.time : 'until you are available again'}. `, button('Look now', () => { looking = a.kind; render('question'); document.querySelector('.question textarea')?.focus(); }, { class: 'small', key: 'look' })), folds);
  }
  if (!['focus', 'busy'].includes(a.kind)) looking = '';

  const closed = ask.seen === 'me', from = ask.from || 'them', slot = ask.slot && { date: ask.slot.slice(0, 10), time: ask.slot.slice(11) };
  const reply = el('textarea', { maxLength: 2000, rows: slot ? 2 : 4, defaultValue: drafts.get(ask.id) ?? (ask.reply || ''), oninput: () => drafts.set(ask.id, reply.value), onfocus: () => { wanted = ask.id; }, key: 'reply', 'aria-label': 'Your answer', placeholder: slot ? `A line to ${from}, if you like` : closed ? `Answer. Only ${from} can see it` : 'Answer. Everyone can see it' });
  const now = ownerNow(), past = slot && `${slot.date}T${slot.time}` < `${now.date}T${now.time}`;
  const clash = slot && !stretches(slot.date).some(s => s.kind === 'free' && s.from <= slot.time && clockTime(minutes(slot.time) + ask.mins) <= s.to);
  const post = () => slot ? answerAsk(ask, { status: 'done', reply: reply.value }, 'Agreed. Colleagues see that time as busy.')
    : reply.value.trim() ? answerAsk(ask, { status: 'done', reply: reply.value, due: '' }, 'Answer posted.') : reply.focus();
  const later_ = () => { wanted = ''; skipped.push(...skipped.splice(0).filter(id => id !== ask.id), ask.id); render('question'); document.querySelector('.question textarea')?.focus(); };
  const note = el('textarea', { rows: 2, maxLength: 1000, defaultValue: state.private.notes[ask.id] || '', 'aria-label': 'Private note', placeholder: 'Only you see this', onchange: () => {
    const text = note.value.trim();
    note.defaultValue = note.value;
    keepTyped('.question details textarea', text, edit({ private: d => { if (text) d.notes[ask.id] = text; else delete d.notes[ask.id]; } }));
  } });
  const tag = ask.urgency === 'now' ? ['Blocking', 'tag hot'] : ask.due ? [`Planned for ${dayName(ask.due, today)}`, 'tag'] : ask.urgency === 'today' ? ['Today', 'tag'] : null;
  return el('section', { class: `question ${closed ? 'closed' : ''}` },
    el('h2', {}, slot ? 'Asks for a talk' : 'Question', ' ', active.length > 1 && el('span', { class: 'meta' }, `1 of ${active.length}`), el('span', { class: 'grow' }), tag && el('span', { class: tag[1] }, tag[0])),
    slot && el('p', { class: 'item' }, `${count(ask.mins, 'minute')}, ${dayTime(slot, ownerNow())}`, (past || clash) && el('span', { class: 'late' }, past ? ' That time has passed.' : ' You are not available then.')),
    el('p', { class: 'asked' }, ask.text),
    el('p', { class: 'meta' }, `${from}, ${when(ask.created)}.${closed ? ' Nobody else can read this.' : ''}`),
    el('form', { onsubmit: event => { event.preventDefault(); post(); }, onkeydown: event => { if (event.key === 'Enter' && event.ctrlKey && event.target === reply) { event.preventDefault(); if (!event.repeat) post(); } } }, reply,
      el('div', { class: 'actions' }, el('button', { class: 'solid', key: 'post', title: 'Ctrl+Enter' }, slot ? 'Agree' : 'Post answer'),
        slot && button('Does not work', () => answerAsk(ask, { status: 'no', reply: reply.value }, `${from} is told, and the time is available again.`), { key: 'refuse' }),
        active.length > 1 && button('Later', later_, { key: 'later' }), el('span', { class: 'grow' }), button('Delete', () => deleteAsk(ask), { class: 'text', key: 'delete' }))),
    !slot && el('div', { class: 'actions plan' }, el('span', { class: 'meta' }, 'Or promise an answer:'),
      [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'This week'], ['next', 'Next week']].map(([w, label]) => button(label, () => { const day = ownerNow().date; return answerAsk(ask, { due: dueFor(w, day) }, `${from} sees: answer planned for ${dayName(dueFor(w, day), day)}.`); }, { class: 'small', key: `plan${w}` }))),
    el('details', { open: !!state.private.notes[ask.id], key: 'note' }, el('summary', { key: 'sumnote' }, 'Private note'), note), folds);
}

// ---------- to chase, and the long game ----------

// Worth chasing: its day has passed, or it has no day and has taken over a week.
function renderChase() {
  const today = ownerNow().date, rows = state.profile.waiting.filter(w => w.side === 'mine' && (w.due ? w.due < today : w.since && daysBetween(w.since, today) > 7));
  return rows.length ? el('section', {}, el('h2', {}, 'To chase', ' ', el('span', { class: 'tag' }, 'Public')), el('ul', {}, rows.map(w => el('li', { class: 'row' },
    el('label', { class: 'box' }, el('input', { type: 'checkbox', key: `${w.id}:tick`, 'aria-label': `Arrived: ${w.who} ${w.what}`, onchange: () => finish({ kind: 'chase', id: w.id }, 'Good. It is off your public page.') })),
    el('p', { class: 'grow' }, el('strong', {}, w.who), ' ', w.what),
    el('span', { class: 'meta late' }, w.due ? `${count(daysBetween(w.due, today), 'day')} late` : `${daysBetween(w.since, today)} days`))))) : null;
}

const RHYTHMS = { d: 'Every day', wd: 'Every working day', w1: 'Once a week', w2: 'Twice a week', w3: '3 times a week', w4: '4 times a week', w5: '5 times a week' };

// How a long-running piece of work stands: this week or today, and the last 8 weeks or 14
// days as marks, oldest first.
function progress(item, today) {
  const log = new Set(item.log), perWeek = /^w\d$/.test(item.rhythm) ? Number(item.rhythm[1]) : 0;
  if (perWeek) {
    const sum = start => item.log.filter(d => d >= start && d <= addDays(start, 6)).length;
    return { text: `${sum(weekStart(today))} of ${perWeek} this week`, marks: Array.from({ length: 8 }, (_, i) => sum(addDays(weekStart(today), 7 * (i - 7))) >= perWeek ? 'on' : 'off') };
  }
  const needed = date => item.rhythm === 'd' || (weekday(date) >= 1 && weekday(date) <= 5);
  // Today does not break a run before it is over.
  let run = 0;
  for (let day = log.has(today) ? today : addDays(today, -1), n = 0; n < 3650; day = addDays(day, -1), n++) { if (!needed(day)) continue; if (!log.has(day)) break; run++; }
  return { text: `${count(run, 'day')} in a row`, marks: Array.from({ length: 14 }, (_, i) => { const day = addDays(today, i - 13); return log.has(day) ? 'on' : needed(day) ? 'off' : 'skip'; }) };
}

function renderLong() {
  if (focusing()) return null;
  const today = ownerNow().date, items = state.private.long;
  return items.length ? el('section', {}, el('h2', {}, 'The long game'), el('ul', {}, items.map(item => {
    const p = progress(item, today), did = item.log.includes(today), total = `${count(item.log.length, 'session')}${item.goal > 0 ? ` of ${item.goal}` : ''} since ${showDate(item.since)}`;
    return el('li', { class: 'row' }, el('div', { class: 'grow' }, el('p', {}, item.text), el('p', { class: 'meta' }, total)), el('span', { class: 'tools' }, el('span', { class: 'extra' }, button('Remove', () => edit({ private: d => { d.long = d.long.filter(x => x.id !== item.id); } }, 'Removed, with its history.', [['private', 'long', item.id]]), { key: `${item.id}:remove`, 'aria-label': `Remove: ${item.text}` })),
      button('Start', () => start({ kind: 'long', id: item.id, text: item.text }, 25), { key: `${item.id}:start`, 'aria-label': `Start: ${item.text}`, title: 'Focus on this for 25 minutes' })),
      el('span', { class: 'marks', 'aria-hidden': 'true' }, p.marks.map(m => el('span', { class: m }))), el('span', { class: 'meta' }, p.text),
      button(did ? 'Done today' : 'Did it', () => edit({ private: d => { const x = d.long.find(y => y.id === item.id); if (x) x.log = did ? x.log.filter(day => day !== today) : [...new Set([...x.log, today])]; } }, did ? 'Taken back.' : 'Counted.', [['private', 'long', item.id]]), { class: 'small', 'aria-pressed': String(did), key: `${item.id}:did` }));
  }))) : null;
}

// ---------- editing the public page, one section at a time ----------

const FORMS = {
  work: { title: 'Working on', list: 'work', required: 'title', add: 'Add an item', fields: [
    { name: 'column', label: 'State', options: { now: 'Now', next: 'Next', blocked: 'Blocked' } }, { name: 'title', label: 'Title', wide: true }, { name: 'detail', label: 'Detail', wide: true }] },
  waiting: { title: 'Who is waiting on whom', list: 'waiting', required: 'who', add: 'Add a line', fields: [
    { name: 'side', label: 'Direction', options: { theirs: 'Waiting on me', mine: 'I am waiting on' } }, { name: 'who', label: 'Who' }, { name: 'what', label: 'What', wide: true }, { name: 'due', label: 'Promised for', type: 'date' }] },
  tips: { title: 'How to work with me', list: 'tips', required: 'text', add: 'Add a line', fields: [{ name: 'text', label: 'Text', wide: true }] },
  days: { title: 'Plan', list: 'daysOff', required: 'from', add: 'Add leave', fields: [
    { name: 'from', label: 'First day', type: 'date' }, { name: 'to', label: 'Last day', type: 'date' }, { name: 'label', label: 'What colleagues see', wide: true }] },
  hours: { title: 'My usual week' },

  me: { title: 'About me', fields: [
    { name: 'name', label: 'Name' }, { name: 'role', label: 'Role' }, { name: 'contact', label: 'How to reach me when it cannot wait', wide: true },
    { name: 'bookingUrl', label: 'Booking link, if you have one (https://...)', wide: true }, { name: 'timezone', label: 'Time zone' }] }
};

function field(f, value) {
  const input = f.options ? el('select', { name: f.name }, Object.entries(f.options).map(([v, text]) => el('option', { value: v, defaultSelected: v === value }, text)))
    : el('input', { name: f.name, type: f.type || 'text', maxLength: 300, defaultValue: value ?? '', placeholder: f.hint });
  return el('label', { class: f.wide ? 'wide' : '' }, f.label, input);
}
// The fields laid over the item they came from, so what the form does not show is kept.
const readRow = row => ({ ...row.original, ...Object.fromEntries([...row.querySelectorAll('[name]')].map(i => [i.name, i.value.trim()])) });

// A weekday's times in one line of text, "09:00-11:30 Deep work, 14:00-15:00", and back.
// A comma before a number would be read back as the next time, so a label loses it.
const slotText = slots => slots.map(s => `${s.from}-${s.to}${s.label ? ` ${s.label.replace(/[,;](\s*\d)/g, '$1')}` : ''}`).join(', ');
const asText = (day, kind) => slotText(state.profile.week.filter(s => Number(s.day) === day && s.kind === kind));
function asSlots(text, day, kind, name = DAYS[day]) {
  return text.split(/[,;]\s*(?=\d)/).filter(Boolean).map(piece => {
    if (readClock(piece)) throw new Error(`${name}: no finish follows from "${piece.trim()}" alone. Write both ends, like 09:00-17:00.`);
    const m = piece.trim().match(/^(\d{1,2})(?:[:.](\d\d))?\s*(?:-|to)\s*(\d{1,2})(?:[:.](\d\d))?(?:\s+(.*))?$/i);
    const time = (h, min) => `${h.padStart(2, '0')}:${min || '00'}`, from = m && time(m[1], m[2]), to = m && time(m[3], m[4]);
    if (!m || from >= to || to > '24:00' || (m[2] || '00') > '59' || (m[4] || '00') > '59') throw new Error(`${name}: "${piece.trim()}" is not a stretch of time. Write it like 09:00-17:00.`);
    // Without a comma a later stretch would only be a text beside the first, unlike "1-1 talks".
    const next = kind !== 'busy' && (m[5] || '').match(/(?:^(?:(?:and|then|also|[/+&])\s*)*(?=\d)|(?<!\d)(?=\d{1,2}[:.]\d\d))(\d{1,2})(?:[:.](\d\d))?\s*(?:-|to)\s*(\d{1,2})(?:[:.](\d\d))?(?!\d)/i);
    if (next && time(next[1], next[2]) >= to && time(next[1], next[2]) < time(next[3], next[4])) throw new Error(`${name}: write a comma between two stretches of time, like 09:00-13:00, 13:30-17:00.`);
    return { day: String(day), from, to, kind, label: m[5] || '' };
  });
}

// True if something in a form was changed and not saved, also a date of which only a part is typed.
const changedIn = node => [...node.querySelectorAll('input')].some(i => ['checkbox', 'radio'].includes(i.type) ? i.checked !== i.defaultChecked : i.value !== i.defaultValue || i.validity.badInput) ||
  [...node.querySelectorAll('select')].some(s => s.selectedIndex !== Math.max(0, [...s.options].findIndex(o => o.defaultSelected)));
function openEditor(key) {
  if (face === 'plan' && desk.editing === key) return;   // it is open already
  const here = face === 'plan';
  if (desk.unsaved(here ? document.getElementById('top') : document)) return;   // the form it takes the place of
  if (PLANNING.includes(key)) location.hash = HASHES.plan;
  desk.editing = key;
  render(...EDITED);
  if (!here) document.querySelector('.editor input, .editor select')?.focus();   // between the two views the cursor stays on the switch
}
// The switch at the top of Plan, between its two views: the days that differ, and the week
// that all the others follow. It shows which one is open, and leads back as well.
const makeViews = now => [el('h3', { class: 'sr' }, now === 'days' ? 'Next two weeks' : 'Usual week'),
  el('div', { class: 'joined views', role: 'group', 'aria-label': 'What to plan' }, [['days', 'Next two weeks'], ['hours', 'Usual week']].map(([key, text]) => button(text, () => openEditor(key), { 'aria-pressed': String(key === now), key: `view${key}` })))];
// Save and Cancel, with what is wrong beside them. style.css shows them at the top of the form,
// above its line, and keeps them in view while the form is scrolled. Here they come last, so
// that the Tab key goes from the last field to Save. title says what they belong to, where a
// page has more than one form.
const makeCommit = (problem, close = () => closeEditor(true), title) => el('div', { class: 'commit' }, title, problem, el('button', { class: 'solid', key: 'save' }, 'Save'), button('Cancel', close, { key: 'cancel' }));
// The usual week was opened from Plan, so it goes back there. Plan goes back to the
// page the owner came from.
// If the form of the assignments below it has changes, Plan stays open.
function closeEditor(say) {
  const was = desk.editing;
  if (was === 'days' && desk.unsaved(document.getElementById('wide'), say)) return render('plan');
  desk.editing = was === 'hours' ? 'days' : '';
  if (was === 'days') { document.querySelector('.editor')?.remove(); location.hash = HASHES[desk.back] || '#'; }   // gone, so nothing in it asks to be saved
  render(...EDITED);
  if (was === 'hours') document.querySelector('.editor [data-key=viewdays]')?.focus();

  else if (was !== 'days') document.querySelector(`[data-key=edit${was}]`)?.focus();   // the button that opened the form
}

// The lines of a list in a form, which can be changed, added and removed. merge puts them into
// newer data: what was added or taken off somewhere else while the form was open stays so.
function makeRows(form_, items) {
  const make = item => {
    const row = el('div', { class: 'edit' }, form_.fields.map(f => field(f, item[f.name])));
    row.original = item;
    row.append(button('Remove', () => { row.remove(); node.dispatchEvent(new Event('change')); }));
    return row;
  };
  const node = el('div', { class: 'rows' }, items.map(make)), had = new Set(items.map(x => x.id)), rows = () => [...node.children];
  node.style.setProperty('--columns', form_.fields.length + 1);   // for style.css: every line of the list has the same columns
  return {
    node, rows, add(item = {}) { const row = make({ id: newId(), ...item }); node.append(row); row.querySelector('input').focus(); },
    read: () => rows().map(readRow).filter(item => item[form_.required]),
    changed: () => rows().filter(r => had.has(r.original.id)).length < had.size || rows().some(r => !had.has(r.original.id)),
    merge: (d, next) => [...next.filter(x => !had.has(x.id) || d[form_.list].some(y => y.id === x.id)), ...d[form_.list].filter(x => !had.has(x.id))]
  };
}

// The leave that is planned or running, how many working days it takes, and the calendars
// whose days are days off, such as the public holidays.
function makeDaysOff() {
  const today = ownerNow().date, holidays = withCalendars() ? makeHolidays() : null;
  // Days off since the month before can still be entered and corrected: they are no working time.
  const since = state.private.assignments.length ? `${monthAfter(monthOf(today), -1)}-01` : today;
  const rows = makeRows(FORMS.days, state.profile.daysOff.filter(d => (d.to || d.from) >= since).sort((a, b) => a.from.localeCompare(b.from)));
  const sums = el('p', { class: 'meta', 'aria-live': 'polite' });
  const sum = () => {
    const list = rows.read().filter(d => workDays(d.from, d.to || d.from));
    sums.textContent = list.map(d => `${showDate(d.from)}${d.to && d.to !== d.from ? ` to ${showDate(d.to)}` : ''}: ${count(workDays(d.from, d.to || d.from), 'working day')}.`).join(' ');
  };
  offerFrom(rows.node, '[name=to]', input => input.closest('.edit').querySelector('[name=from]').value);
  rows.node.addEventListener('change', sum);
  sum();
  const node = el('div', { class: 'daysoff' },
    el('div', {}, el('h3', {}, 'Leave and other days off'), rows.node, sums, button(FORMS.days.add, () => rows.add({ label: LEAVE }), { class: 'text' })), holidays && holidays.node);
  return {
    node, changed: rows.changed,
    // What to change in each file, and nothing for one that stays as it is.
    read() {
      const list = rows.read(), wrong = list.find(d => d.to && d.to < d.from), parts = {};
      if (wrong) throw new Error(`The days off from ${showDate(wrong.from)} end before they start.`);
      const open = rows.rows().map(readRow).find(d => !d.from && (d.to || d.label !== LEAVE));
      if (open) throw new Error(`Add the first day of "${open.label || LEAVE}", or remove that line.`);
      // A year with a slip in it would hide the leave, or put the owner on leave at once.
      const was = d => state.profile.daysOff.find(x => x.id === d.id) || {};
      const year = list.find(d => (was(d).from !== d.from && (d.to || d.from) < since) || ((was(d).from !== d.from || was(d).to !== d.to) && daysBetween(d.from, d.to || d.from) > 366));
      const said = date => withYear(showDate(date), Number(date.slice(0, 4)));
      if (year) throw new Error(`${said(year.from)}${year.to ? ` to ${said(year.to)}` : ''}: check the year.`);
      if (rows.changed() || changedIn(rows.node)) parts.profile = d => { d.daysOff = rows.merge(d, structuredClone(list)); };
      if (holidays) holidays.check();
      if (holidays && changedIn(holidays.node)) parts.private = holidays.put;
      return parts;
    }
  };
}

// The next two weeks, one line a day, and later days that are planned already. Only fields
// that were changed are saved, so what was set on top or in the box meanwhile stays.
// With the arrow keys the list opens, and only what is then chosen counts: a closed list would
// change with every step.
const openList = event => { if (event.key.startsWith('Arrow') && event.currentTarget.showPicker) { event.preventDefault(); event.currentTarget.showPicker(); } };
// A row of a form as one long choice, "Not working", or with all its fields.
function foldRow(where, fields, off = where.value === 'off') {
  where.classList.toggle('wholerow', off);
  for (const field of fields) field.hidden = off;
}
// Minutes for one way, as "30", "45 min" or "1 h 15". 0 is none, and -1 is something else.
function readWay(text) {
  const t = text.trim().replace(/hours?\b|hrs?\b/i, 'h').replace(/(\d ?h) and (\d)/i, '$1 $2'), mins = !t || /^(?:0 ?(?:m|mins?|minutes?|h)?|no|none|-)$/i.test(t) ? 0 : /^\d{1,3}$/.test(t) ? Number(t) : readEffort(t) || -1;
  return mins > 300 ? -1 : mins;
}
// Both ways of a day: "45" for each of them, or "45 + 30". null if it makes no sense.
function readWays(text) {
  const whole = readWay(text), parts = whole >= 0 ? [whole] : text.trim().split(/\s*[+/;]\s*/).map(readWay);
  return parts.length > 2 || parts.includes(-1) ? null : { to: parts[0], back: parts.at(-1) };
}
const waysText = ({ to, back }) => to || back ? `${to} + ${back}` : 'none';
function askWays(name, text) {
  const read = readWays(text);
  if (!read) throw new Error(`${name}: "${text}" is not a commute. Write the minutes for each way, like 45 or 45 + 30.`);
  return read;
}
// A lunch break in a field: a start alone is a break of half an hour. It needs work around it.
const lunchText = text => { const start = readClock(text); return start && start < '23:30' ? `${start}-${clockTime(minutes(start) + 30)}` : text; };
function checkLunch(name, breaks, hours) {
  const out = breaks.find(s => !lunchFits(s, hours));
  if (out) throw new Error(`${name}: the lunch break from ${out.from} to ${out.to} ${!hours.length ? 'needs hours around it' : !isBreak(out, hours) ? 'needs working time before and after it' : 'is not inside your hours. A gap in them is a break already'}.`);
}

function makePlanner() {
  const today = ownerNow().date, problem = el('p', { class: 'late', role: 'alert' });
  const dates = [...new Set([...Array.from({ length: 14 }, (_, i) => addDays(today, i)), ...Object.keys(state.profile.days).filter(d => d > today)])].sort();
  const lines = dates.map(date => {
    const off = dayOff(date), plan = planOn(date), usual = usualPlace(date), name = shortDay(date), label = what => ({ 'aria-label': `${name}, ${what}` });
    const head = el('span', { class: 'name' }, date === today ? 'Today' : name);
    if (off) return { nodes: [head, el('span', { class: 'meta dayoff' }, off.label || 'Day off')] };
    // The desk number belongs to the office: elsewhere the field is closed and empty. Going
    // back to the office brings back what stood in it.
    let kept = plan.desk || '';
    const deskToo = () => {
      const office = (where.value || usual) === 'office';
      if (!office && !number.disabled) kept = number.value;
      number.value = office ? (number.disabled ? kept : number.value) : '';
      number.placeholder = office ? 'desk no.' : '';
      if (!office && !ways.disabled) keptWays = ways.value;
      ways.value = office ? (ways.disabled ? keptWays : ways.value) : '';
      ways.placeholder = office ? waysText(usualWays(weekday(date))) : '';
      number.disabled = ways.disabled = !office;
    };
    const own = state.private.commute.days[date], ways = el('input', { type: 'text', name: `ways${date}`, maxLength: 30, disabled: true, defaultValue: own && (plan.place || usual) === 'office' ? waysText(own) : '', ...label('minutes to the office and back') });
    let keptWays = own ? waysText(own) : '';
    // A day on which the owner usually does not work, and has no hours of its own, is one line that
    // says so. Choosing a place opens its fields.
    const works = weekOn(date).some(s => s.kind === 'free'), chosen = plan.place || (works || ownHours(date).length ? '' : 'off');
    const where = el('select', { name: `place${date}`, ...label('where'), onkeydown: openList, onchange: () => {
      if (where.value === 'off') { keptHours = hours.value; hours.value = ''; } else if (keptHours !== null) { hours.value = keptHours; keptHours = null; }
      deskToo(); fold(true);
    } },
      Object.entries(works ? { '': `Usual: ${(PLACES[usual] || 'not shown').toLowerCase()}`, ...PLACES } : { off: 'Not working', ...PLACES, '': usual ? `Usual: ${PLACES[usual].toLowerCase()}` : 'Place not shown' }).map(([v, text]) => el('option', { value: v, defaultSelected: v === chosen }, text)));
    let keptHours = null;
    const fold = byHand => { foldRow(where, [hours, ways, number]); if (byHand && where.value !== 'off' && !works && !hours.value) hours.focus(); };
    const number = el('input', { type: 'text', name: `desk${date}`, maxLength: 30, defaultValue: plan.desk || '', ...label('desk number, only in the office') });
    deskToo();
    // A start alone is enough: the finish follows from the usual duration.
    const complete = () => { const start = readClock(hours.value), own = start && usualHours(date).length && startingAt(usualHours(date), start); if (own) hours.value = slotText(own); };
    const hours = el('input', { type: 'text', name: `hours${date}`, maxLength: 100, defaultValue: slotText(ownHours(date)), placeholder: slotText(usualHours(date)) || 'like 10-14', ...label('hours'), onchange: complete });
    fold();
    // The fields that were changed, or null if none was.
    return { nodes: [head, hours, where, ways, number], date, ways() {
      if (ways.disabled || ways.value.trim() === (own ? waysText(own) : '')) return undefined;
      const text = ways.value.trim();
      if (date < ownerNow().date) throw new Error(`${name} is over. Close this form and open it again.`);
      return text ? askWays(name, text) : null;
    }, read() {
      const to = {};
      complete();
      const place = where.value === 'off' ? '' : where.value;
      if (place !== (plan.place || '')) to.place = place;
      if (number.value !== number.defaultValue) to.desk = cleanDesk(number.value);
      if (hours.value !== hours.defaultValue) to.hours = inOrder(asSlots(hours.value.trim(), weekday(date), 'free', name));
      if (!Object.keys(to).length) return null;
      if (date < ownerNow().date) throw new Error(`${name} is over. Close this form and open it again.`);
      if ((place || number.value.trim()) && !hours.value.trim() && !works) throw new Error(`${name}: add the hours as well, or colleagues will not see that day.`);
      if (to.desk) to.place = 'office';
      return [date, to];
    } };
  });
  const off_ = makeDaysOff();
  const node = el('form', { class: 'editor', onkeydown: event => { if (event.key === 'Escape' && !desk.unsaved()) closeEditor(); }, onsubmit: async event => {
    event.preventDefault();
    problem.textContent = '';
    try {
      const plans = lines.map(l => l.read && l.read()).filter(Boolean), away = off_.read();
      const ways = lines.filter(l => l.ways).map(l => [l.date, l.ways()]).filter(([, to]) => to !== undefined);
      const parts = away.private || ways.length ? { private: d => { if (away.private) away.private(d); for (const [date, to] of ways) if (to) d.commute.days[date] = to; else delete d.commute.days[date]; } } : {};
      if (plans.length || away.profile) parts.profile = d => { for (const [date, to] of plans) dayEdit(date, to)(d); if (away.profile) away.profile(d); };
      if (!Object.keys(parts).length) return closeEditor();
      if (await edit(parts, parts.profile || away.private ? 'Saved. Colleagues see it now.' : 'Saved. Only you see it.', [...ways.map(([date]) => ['private', 'commute', date]), ...plans.map(([date]) => ['profile', 'days', date]), ...(away.profile ? [['profile', 'daysOff']] : []), ...(away.private ? [['private', 'calendars']] : [])])) {
        if (node.isConnected) closeEditor();
        if (withCalendars()) renewDue();   // holidays that are over, if they were just asked for
      }
    } catch (error) { problem.textContent = error.message; }
  } }, makeViews('days'), el('p', { class: 'meta' }, 'Every day follows your usual week, unless you change it here. Empty hours are the usual ones. Type only a start, and the finish follows. Colleagues see it under Next days, but not your commute: the minutes to the office and back, like 45 or 45 + 30.'),
    el('div', { class: 'planweeks' }, [lines.slice(0, 7), lines.slice(7, 14), lines.slice(14)].filter(week => week.length).map(week =>
      el('div', { class: 'planform' }, ['Day', 'Hours', 'Where', 'Commute', 'Desk no.'].map(t => el('span', { class: 'meta', 'aria-hidden': 'true' }, t)), week.map(l => l.nodes)))),
    off_.node, makeCommit(problem, undefined, el('h2', {}, 'Days')));
  // What the browser does not accept, such as half a date, can stand in a list that is folded: it opens.
  node.addEventListener('invalid', event => { const fold = event.target.closest('details'); if (fold) fold.open = true; }, true);
  node.unsaved = () => changedIn(node) || off_.changed();
  node.follows = true;   // what is changed on top, in the box or with Undo shows here as well
  return node;
}


// ---------- correcting days that are over ----------

// What the page shows at /?correct, instead of everything else: days that are over. The file
// correct-past-days.bat opens it. Nothing on it changes by itself, and only what is changed here is
// saved, in the private notes of those days. Such a note is marked: neither a plan nor a calendar
// takes its place again. One for a day that had none can be taken out again as well.
let pastBack = 0;   // how many times two weeks further back
const putPast = (d, date, to, ways) => {
  const old = d.was[date];
  if (to && stillOff(old?.off)) d.norms[date] = 0;   // later on nobody may know that it was a day off, and work on it is overtime
  if (to) d.was[date] = { ways: old?.ways || ways, ...to, corrected: true, ...((!old || old.added) && { added: true }) }; else delete d.was[date];
};
function pastLine(date) {
  const name = shortDay(date), day = weekday(date), note = state.private.was[date], leave = ownOff(date), head = el('span', { class: 'name' }, name), label = what => ({ 'aria-label': `${name}, ${what}` });
  if (leave) return { nodes: [head, el('span', { class: 'meta dayoff' }, leave.label || 'Day off')] };
  // A day without a note, or without work, begins with what the page would have noted. That stands in
  // the fields, where the owner sees it, as soon as a place is chosen.
  const of = (kind, from = start) => (from.slots || []).filter(s => s.kind === kind), start = note && of('free', note).length ? note : noteOf(date) || note || {}, holiday = calendarOff(date)?.label || calendarsSay(date).off;
  const works = weekOn(date).some(s => s.kind === 'free'), chosen = calendarOff(date) ? 'holiday' : !note ? 'none' : of('free', note).length ? note.place : 'off', folds = { none: works ? 'Nothing noted' : 'Not working', holiday, off: 'Not working' };
  const choices = { ...((chosen === 'none' || (note?.added && !holiday && works)) && { none: folds.none }), ...(holiday && { holiday }), ...PLACES, ...(chosen === '' && { '': 'Place not shown' }), ...(!holiday && (chosen !== 'none' || works) && { off: folds.off }) };   // on a holiday it would say the same
  const field = (kind, what, placeholder, onchange) => el('input', { type: 'text', name: `${kind}${date}`, key: `${date}:${kind}`, maxLength: 300, placeholder, ...label(what), onchange });
  // A start alone is enough, as in the other forms: the day lasts as long as it did, or as usual.
  const complete = () => { const time = readClock(hours.value), base = of('free').length ? of('free') : usualHours(date), own = time && base.length && startingAt(base, time); if (own) hours.value = slotText(own); };
  // A lunch break that does not fit the hours goes, and is back when it fits again.
  let aside = '';
  const fit = () => {
    const slots = (text, kind) => asSlots(text.trim(), day, kind), fits = text => { try { return slots(lunchText(text.trim()), 'lunch').every(s => lunchFits(s, slots(hours.value, 'free'))); } catch { return true; } };   // Save explains what cannot be read
    if (lunch.value.trim() && !fits(lunch.value)) { aside = lunch.value; lunch.value = ''; } else if (!lunch.value.trim() && aside && fits(aside)) { lunch.value = aside; aside = ''; }
  };
  const hours = field('hours', 'hours', 'like 09:00-17:00', () => { complete(); fit(); }), lunch = field('lunch', 'lunch break', 'lunch', () => { aside = ''; lunch.value = lunchText(lunch.value.trim()); });
  const ways = field('ways', 'minutes to the office and back', 'none'), number = field('desk', 'desk number, only in the office', 'desk no.');
  const where = el('select', { name: `place${date}`, key: `${date}:place`, ...label('where'), onkeydown: openList, onchange: () => { apply(); if (!(where.value in folds) && !hours.value) hours.focus(); } }, Object.entries(choices).map(([v, text]) => el('option', { value: v, defaultSelected: v === chosen }, text)));
  // Each field with the text it has when it applies: the commute and the desk only in the office,
  // and none of them on a day without work. What there is none of stays empty, and the field says so
  // faintly until something is typed.
  const travels = start.ways || usualWays(day);
  const parts = [[hours, slotText(of('free'))], [lunch, slotText(of('lunch'))], [ways, travels.to || travels.back ? waysText(travels) : '', 'office'], [number, start.desk || '', 'office']].map(([input, kept, only]) => ({ input, kept, only, hint: input.placeholder, on: false }));
  const apply = () => {
    for (const p of parts) {
      const on = p.only ? where.value === p.only : !(where.value in folds);
      if (p.on && !on) { p.kept = p.input.value; p.input.value = ''; } else if (!p.on && on) p.input.value = p.kept;
      p.on = on;
      p.input.disabled = !on;
      p.input.placeholder = on ? p.hint : '';
    }
    foldRow(where, parts.map(p => p.input), where.value in folds);
  };
  apply();
  for (const p of parts) p.input.defaultValue = p.input.value;
  // What to save for this day: null takes its note away, undefined means that nothing was changed.
  return { date, ways: start.ways || usualWays(day), nodes: [head, hours, where, ways, number, lunch], read() {
    const place = where.value, same = input => input.value === input.defaultValue;
    if (!this.saved && place === chosen && parts.every(p => same(p.input))) return undefined;
    if (place === 'none') return null;
    if (place in folds) return { ...(place === 'holiday' && { off: holiday }), place: '', desk: '', slots: [] };
    complete();
    if (!hours.value.trim()) throw new Error(`${name}: add the hours as well, or choose Not working.`);
    const work = note && same(hours) ? of('free') : inOrder(asSlots(hours.value.trim(), day, 'free', name)).map(s => ({ ...s, kind: 'free' })), breaks = asSlots(lunchText(lunch.value.trim()), day, 'lunch', name);
    checkLunch(name, breaks, work);
    const trip = place === 'office' && (this.saved || chosen !== place || !same(ways)) && askWays(name, ways.value.trim());
    return { place, desk: place === 'office' ? cleanDesk(number.value) : '', slots: [...work, ...breaks, ...within(of('busy', note || {}), work)].map(bare), ...(trip && { ways: trip }) };
  } };
}
function makePast() {
  const today = ownerNow().date, problem = el('p', { class: 'late', role: 'alert' }), mondayOf = back => addDays(weekStart(addDays(today, -1)), -14 * back);
  while (pastBack && isEarly(addDays(mondayOf(pastBack), 6))) pastBack--;   // the first day of work was set to a later one meanwhile
  const monday = mondayOf(pastBack), from_ = addDays(monday, -7);
  const weeks = [from_, monday].map(from => Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter(date => date < today && !isEarly(date))).filter(week => week.length), lines = weeks.map(week => week.map(pastLine));
  if (!weeks.length) return el('p', { class: 'say' }, 'Today is your first day of work, so there is nothing to correct yet.');
  const first = weeks[0][0], last = weeks.at(-1).at(-1);
  // Notes are kept for 400 days, so there is nothing to correct before that.
  const turnTo = n => {
    if (desk.unsaved()) return;
    pastBack = n;
    render('past');
    if (document.activeElement === document.body) document.querySelector(`[data-key=${n ? 'later' : 'earlier'}]`).focus();   // the last one that can be pressed is closed now
  };
  const typed = () => [...node.querySelectorAll('input, select')].map(field => field.value).join('\n');
  const node = el('form', { class: 'editor pastform', onsubmit: async event => {
    event.preventDefault();
    problem.textContent = '';
    try {
      const to = lines.flat().filter(l => l.read).map(l => [l.date, l.read(), l.ways]).filter(([, next]) => next !== undefined), before = typed();
      if (!to.length) return tell('Nothing was changed.');
      if (to.some(([date]) => isEarly(date))) throw new Error(`Your first day of work was ${sinceText()}.`);   // set in another window meanwhile
      if (!await edit({ private: d => { for (const each of to) putPast(d, ...each); } }, `${count(to.length, 'day')} corrected. Only you see it.`, to.map(([date]) => ['private', 'was', date]))) return;
      // What is typed while it is being saved stays in the form. A day that was saved by then counts as
      // changed from now on, also if it is set back to what it was when the form was drawn.
      if (typed() === before) render('past'); else for (const l of lines.flat()) if (to.some(([date]) => date === l.date)) l.saved = true;
    } catch (error) { problem.textContent = error.message; }
  } }, el('div', { class: 'actions' }, el('span', { class: 'joined' }, button('Earlier', () => turnTo(pastBack + 1), { class: 'small', key: 'earlier', disabled: addDays(from_, -14) < addDays(today, -398) || isEarly(addDays(from_, -1)), title: isEarly(addDays(from_, -1)) && sinceHint() }), button('Later', () => turnTo(pastBack - 1), { class: 'small', key: 'later', disabled: !pastBack }))),
    el('p', { class: 'meta' }, 'How these days really were. Type only a start, and the finish follows. The commute is the minutes to the office and back, like 45 or 45 + 30. The Schedule and the shares of your assignments follow what you save here, and colleagues see nothing of it. Leave is entered in Plan, as always.'),
    el('div', { class: 'planweeks' }, weeks.map((week, i) => el('div', { class: 'planform' }, [withCalendars() ? `Week ${weekNumber(week[0])}` : 'Day', 'Hours', 'Where', 'Commute', 'Desk no.', LUNCH].map(t => el('span', { class: 'meta', 'aria-hidden': 'true' }, t)), lines[i].map(l => l.nodes)))),
    makeCommit(problem, () => render('past'), el('h2', {}, `${first === last ? '' : `${showDate(first)} to `}${fullDate(last)}`)));
  node.unsaved = () => changedIn(node);
  node.follows = true;   // a note that is changed in another window shows here as well
  node.day = today;
  return node;
}
const pastStrip = () => el('div', { class: 'stripin' }, el('h1', {}, el('strong', {}, 'Correcting past days')), el('p', { class: 'grow about' }, 'Only the days you change here are saved. Nothing else on your page changes.'),
  el('a', { href: '/', key: 'back', onclick: event => { if (desk.unsaved()) event.preventDefault(); } }, 'Back to my desk'));

// The hours of a weekday and how long they are, two fields that follow each other. Only the
// hours are saved, so the two can never disagree. A field counts once the cursor leaves it:
// what stands there for a moment on the way to "10", or while it is erased, must not change
// the other one. changed is called after every step.
function makeHours(day, changed, others) {   // others: how long the other days are, for one that is still empty
  const read = text => asSlots(text, day, 'free').sort((a, b) => a.from.localeCompare(b.from));
  const begun = time => ({ day: String(day), from: time, to: time, kind: 'free', label: '' });
  // The hours that both fields stand for, and as they were given: a duration that is made shorter and
  // longer again must not lose the break in them.
  let slots = [], base = [];
  try { slots = base = read(asText(day, 'free')); } catch { /* damaged by hand: the field shows it, and Save explains it */ }
  const longText = () => slots.length ? lengthText(lengthOf(slots)) : '';
  const set = (next, whole = next) => { if (next) { slots = next; base = whole; hours.value = slotText(slots); long.value = longText(); changed(); } return !!next; };
  // Nothing means not working. A start alone keeps the duration, or waits for one.
  const takeHours = () => {
    const text = hours.value.trim(), start = readClock(text), mins = readLength(long.value);
    if (start) return mins && set(startingAt(slots.length ? slots : [begun(start)], start, mins));
    try { set(read(text)); } catch { /* Save explains it */ }
  };
  // What a duration starts from: a start that stands alone in the hours, or the hours as given.
  const given = () => { const start = readClock(hours.value); return start ? begunAt(slots.length ? slots : [begun(start)], start) : base.length ? base : [begun('09:00')]; };
  const takeLength = () => {
    const mins = readLength(long.value);
    if (mins) set(lasting(given(), mins), given());
    else if (!long.value.trim()) long.value = longText();
  };
  const hours = el('input', { type: 'text', maxLength: 300, name: `free${day}`, defaultValue: asText(day, 'free'), 'aria-label': `${DAYS[day]}, hours`, placeholder: 'like 09:00-17:00', onchange: takeHours });
  const long = el('input', { type: 'text', maxLength: 20, name: `long${day}`, defaultValue: longText(), 'aria-label': `${DAYS[day]}, duration`, placeholder: 'duration', onchange: takeLength });
  // The longest that fits until midnight.
  const room = () => given().reduce((sum, s, i, all) => sum + (i < all.length - 1 ? minutes(s.to) : 1440) - minutes(s.from), 0);
  const span = stepped(long, { read: text => text.trim() ? readLength(text) || -1 : 0, write: lengthText, none: null, most: room, empty: () => others().find(n => n) || 480 });
  return {
    nodes: [hours, long, span], slots: () => slots,
    // Begins at another time, or like another day if this one had no hours.
    begin: (time, other) => set(startingAt(slots.length ? slots : other, time)),
    check() {
      if (hours.value !== slotText(slots)) takeHours();
      const mins = readLength(long.value);
      if (long.value.trim() && !mins) throw new Error(`${DAYS[day]}: "${long.value.trim()}" is not a duration. Write it like 7.5 or 7:30.`);
      if (mins && slots.length && mins !== lengthOf(slots)) throw new Error(`${DAYS[day]}: ${lengthText(mins)} from ${readClock(hours.value) || slots[0].from} would end after midnight.`);
    }
  };
}

// What speaks against a day as the first day of work, or '': there is work before it. Hours that were entered
// for a whole week say nothing about the day, so only weeks before that of the day count, or a day that was
// corrected. Less than By week shows is no work.
function workBefore(day) {
  const week = partOf(day)[0], was = state.private.was || {};
  const worked = [...[...measured(state.private, 'all').values()].flatMap(log => Object.keys(log).filter(x => x < week && log[x] >= 3)), ...Object.keys(was).filter(x => x < day && was[x].corrected && was[x].slots.some(s => s.kind === 'free'))].sort()[0];
  const asks = blocks().filter(b => b.date < week && asksFor(b)).map(b => b.date).sort()[0];
  return worked ? `Work is entered for ${fullDate(worked)}, before that day.` : asks ? `Scheduled work of ${fullDate(asks)}, before that day, still waits for an answer.` : '';
}

function makeEditor(key) {
  if (key === 'days') return makePlanner();

  const form_ = FORMS[key], problem = el('p', { class: 'late', role: 'alert' });
  const list = form_.list && makeRows(form_, state.profile[form_.list]);
  const me_ = key === 'me' && Object.assign(el('div', { class: 'edit' }, form_.fields.map(f => field(f, state.profile.me[f.name]))), { original: state.profile.me });
  const times = key === 'hours' && Object.fromEntries([1, 2, 3, 4, 5, 6, 0].map(day => [day, makeHours(day, () => showSum(), () => Object.values(times).map(t => lengthOf(t.slots())))]));
  const sum = el('span', { class: 'meta' }), showSum = () => { sum.textContent = `${lengthText(Object.values(times).reduce((all, t) => all + lengthOf(t.slots()), 0))} a week`; for (const open of opens) open(); }, opens = [];
  const week = times && el('div', { class: 'hoursform' }, ['Day', 'Duration', 'Hours', 'Where', 'Commute', LUNCH, 'Busy'].map(t => el('span', { class: 'meta', 'aria-hidden': 'true' }, t)), [1, 2, 3, 4, 5, 6, 0].map(day => {
    const cell = (kind, label, placeholder, onchange) => el('input', { type: 'text', maxLength: 300, name: `${kind}${day}`, defaultValue: asText(day, kind), 'aria-label': `${DAYS[day]}, ${label}`, placeholder, onchange });
    // A start alone is a break of half an hour.
    // The commute belongs to the office, like the desk: elsewhere the field is closed and empty.
    const ways = el('input', { type: 'text', maxLength: 30, name: `ways${day}`, 'aria-label': `${DAYS[day]}, minutes to the office and back`, onchange: () => { if (!ways.value.trim()) ways.value = waysText(USUAL_WAYS); } });
    const waysToo = () => { const office = where.value === 'office'; if (!ways.disabled && !office) keptWays = ways.value; ways.value = office ? (ways.disabled ? keptWays : ways.value) : ''; ways.disabled = !office; };
    let keptWays = waysText(usualWays(day));
    const [hours, long, span] = times[day].nodes, fields = [long, hours, ways, cell('lunch', 'lunch break', 'lunch, like 13:00', event => { event.target.value = lunchText(event.target.value); }), cell('busy', 'busy every week', 'busy, like 10-11 stand-up')];
    // "Not working" empties the day. What stood in it is there again if another choice follows.
    const place = (state.profile.where || {})[day] || '', chosen = ['free', 'lunch', 'busy'].some(kind => asText(day, kind)) ? place : 'off', tell_ = () => hours.dispatchEvent(new Event('change'));
    let kept = null;
    const where = el('select', { name: `where${day}`, 'aria-label': `${DAYS[day]}, where`, onkeydown: openList, onchange: () => {
      waysToo();
      if (where.value === 'off') { kept = fields.map(f => f.value); for (const f of fields) f.value = ''; tell_(); }
      else if (kept) { fields.forEach((f, i) => { if (f !== ways) f.value = kept[i]; }); kept = null; tell_(); }
      foldRow(where, fields);
      if (where.value !== 'off' && !hours.value) hours.focus();
    } }, Object.entries({ off: 'Not working', ...PLACES, '': 'Place not shown' }).map(([v, text]) => el('option', { value: v, defaultSelected: v === chosen }, text)));
    // Hours that came from elsewhere, such as "Every working day like Monday", open the day as well.
    opens.push(() => { if (where.value === 'off' && times[day].slots().length) {
      where.value = place;
      if (kept) fields.at(-1).value = kept.at(-1);   // its busy times are its own
      kept = null;
      waysToo(); foldRow(where, fields);
    } });
    ways.disabled = where.value !== 'office';
    ways.value = ways.defaultValue = ways.disabled ? '' : keptWays;
    foldRow(where, fields);
    return [el('span', {}, DAYS[day]), span, hours, where, ...fields.slice(2)];
  }));
  if (times) showSum();

  const same = week && button('Every working day like Monday', () => {
    const monday = times[1].slots(), rest = [2, 3, 4, 5], working = rest.filter(day => times[day].slots().length);
    const late = monday.length ? (working.length ? working : rest).filter(day => !times[day].begin(monday[0].from, monday)) : [];
    problem.textContent = !monday.length ? 'Fill in Monday first.' : late.length ? `${DAYS[late[0]]} would end after midnight.` : '';
    if (!monday.length) return;
    // A day that is too short for the lunch break gets none.
    const lunch = day => week.querySelector(`[name=lunch${day}]`), text = lunchText(lunch(1).value.trim());
    try {
      const breaks = asSlots(text, 1, 'lunch');
      checkLunch(DAYS[1], breaks, monday);
      for (const day of working.length ? working : rest) lunch(day).value = breaks.every(s => lunchFits(s, times[day].slots())) ? text : '';
    } catch (error) { problem.textContent = error.message; }
  }, { class: 'text', title: 'The same start and lunch break. Each day keeps its duration, so the finish moves with the start.' });
  // The first day of work is private as well. If there is work before it, the form asks once: it may be a slip.
  const since = week && el('input', { type: 'date', name: 'since', defaultValue: state.private.since });
  const first_ = week && el('div', { class: 'firstday' }, el('label', {}, 'First day of work', since), el('span', { class: 'tag' }, 'Only you'), el('p', { class: 'meta' }, 'The plan by week, the overtime and the corrections begin with it.'));
  let asked = '';
  const readSince = () => {
    const day = since.value;
    if (since.validity.badInput || (day && (day.length !== 10 || day < '2000'))) throw new Error('First day of work: check the date.');   // a year can be typed with five digits
    if (day === since.defaultValue) return undefined;   // another window may have changed it
    if (day > ownerNow().date) throw new Error('Your first day of work cannot be later than today.');
    const before = day && workBefore(day);
    if (before && asked !== day) { asked = day; throw new Error(`${before} It stays saved, but the plan begins later. Save again if that day is right.`); }
    return day;
  };
  // Where the office and the home are. Like the commute it is private, so it is kept apart from the week.
  const { office, home } = state.private.commute, address = (name, text, value) => el('label', {}, text, el('input', { type: 'text', name: `at${name}`, maxLength: 200, defaultValue: value, placeholder: 'street, town' }));
  // The preferred way of travelling, for the links to Google Maps.
  const travel = choice('Travel by', 'by', Object.fromEntries(Object.keys(TRAVEL).map(by => [by, ''])), state.private.commute.by, null);
  for (const input of travel.querySelectorAll('input')) { const [name, , , ...parts] = TRAVEL[input.value]; input.setAttribute('aria-label', name); input.parentElement.title = input.value ? name : 'All of them, side by side'; input.nextElementSibling.append(drawing(...parts)); }
  const commute = week && el('fieldset', { class: 'commute' }, el('legend', {}, 'Where these places are ', el('span', { class: 'tag' }, 'Only you')),
    el('div', { class: 'edit' }, address('home', 'Home', home), address('office', 'Office', office), el('div', { class: 'travel' }, el('span', { 'aria-hidden': 'true' }, 'Travel by'), travel)),
    el('p', { class: 'meta' }, 'The addresses are for the route between the two: a click on a commute in the Schedule opens it for the time of that trip and your way of travelling, and only then Google learns them. The commute, too, is only for you: the minutes to the office and back, like 60 + 60, or 0. The Schedule shows the way there before your hours and the way back after them. It is no working time.'));
  // What was changed of it: { office, home, week: { day: minutes, or null for the usual ones } }, or null.
  const readCommute = () => {
    const next = { week: {} };
    for (const day of [1, 2, 3, 4, 5, 6, 0]) {
      const field = week.querySelector(`[name=ways${day}]`), text = field.value.trim(), read = text ? readWays(text) : USUAL_WAYS;
      if (field.disabled || text === waysText(usualWays(day))) continue;
      if (!read) throw new Error(`${DAYS[day]}: "${text}" is not a commute. Write the minutes for each way, like 45 or 45 + 30.`);
      next.week[day] = waysText(read) === waysText(USUAL_WAYS) ? null : read;
    }
    for (const name of ['office', 'home']) { const field = commute.querySelector(`[name=at${name}]`); if (field.value !== field.defaultValue) next[name] = field.value.trim().replace(/\s+/g, ' '); }
    if (travel.value !== state.private.commute.by) next.by = travel.value;
    return Object.keys(next).length > 1 || Object.keys(next.week).length ? next : null;
  };
  const node = el('form', { class: 'editor', onkeydown: event => { if (event.key === 'Escape' && !desk.unsaved()) closeEditor(); }, onsubmit: async event => {
    event.preventDefault();
    const today = ownerNow().date;
    problem.textContent = '';
    try {
      const to = {};
      if (key === 'me') {
        const me = readRow(me_);
        try { new Intl.DateTimeFormat('en', { timeZone: me.timezone }); } catch { throw new Error('That time zone is not known. Use a name such as Europe/Athens.'); }
        to.me = me;
      } else if (key === 'hours') {
        for (const t of Object.values(times)) t.check();
        const value = name => week.querySelector(`[name="${name}"]`).value.trim();
        to.week = [1, 2, 3, 4, 5, 6, 0].flatMap(day => {
          const hours = asSlots(value(`free${day}`), day, 'free'), field = week.querySelector(`[name=lunch${day}]`);
          // The break of a day that is no working day any more goes with its hours.
          const lunch = hours.length || !week.querySelector(`[name=free${day}]`).defaultValue ? asSlots(lunchText(value(`lunch${day}`)), day, 'lunch') : [];
          checkLunch(DAYS[day], lunch, hours);
          // A place or a busy time says nothing without hours. Whoever empties the hours means a day off work.
          const at = name => week.querySelector(`[name=${name}${day}]`), busy = asSlots(value(`busy${day}`), day, 'busy');
          if (!hours.length && (busy.length && at('busy').value !== at('busy').defaultValue || PLACES[at('where').value] && !at('where').selectedOptions[0].defaultSelected)) throw new Error(`${DAYS[day]}: add the hours as well, or choose Not working.`);
          return hours.length ? [...hours, ...lunch, ...busy] : [];
        });
        to.where = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(day => [day, value(`where${day}`) === 'off' ? '' : value(`where${day}`)]));
      } else {
        const old = new Map(list.rows().map(row => [row.original.id, row.original]));
        to[form_.list] = list.read().map(item => {
          const same = form_.fields.every(f => (old.get(item.id)[f.name] ?? '') === item[f.name]);
          if (key === 'work' && !same) item.updated = today;
          if (key === 'waiting' && !item.since) item.since = today;
          return item;
        });
      }
      // Of the usual week only the days that were changed here are saved, and taken back by Undo:
      // another window may have saved one meanwhile.
      const days = week ? [1, 2, 3, 4, 5, 6, 0] : [], retimed = days.filter(day => ['free', 'lunch', 'busy'].some(name => { const i = week.querySelector(`[name=${name}${day}]`); return i.value !== i.defaultValue; }));
      const moved = days.filter(day => !week.querySelector(`[name=where${day}]`).selectedOptions[0]?.defaultSelected);
      const paths = week ? [...retimed.map(day => ['profile', 'week', String(day)]), ...moved.map(day => ['profile', 'where', String(day)])] : [...Object.keys(to).map(k => ['profile', k]), ...(key === 'work' ? [['profile', 'override']] : [])];   // the sign can carry a title from that list
      const way = week && readCommute(), began = week ? readSince() : undefined;
      if (week && !paths.length && !way && began === undefined) return closeEditor();
      // The form stays until the save has worked, so nothing typed is lost if it does not.
      const put_ = d => {
        const next = structuredClone(to), o = d.override, named = key === 'work' && o && d.work.some(w => w.title === o.note);
        if (list) next[form_.list] = list.merge(d, next[form_.list]);
        if (week) {
          next.week = [1, 2, 3, 4, 5, 6, 0].flatMap(day => (retimed.includes(day) ? next.week : d.week).filter(s => Number(s.day) === day));
          for (const day of Object.keys(next.where)) if (!moved.includes(Number(day))) next.where[day] = (d.where || {})[day] || '';
        }
        Object.assign(d, next);
        // A title that is no longer on the page goes from the sign as well.
        if (named && !d.work.some(w => w.title === o.note)) o.note = '';
      };
      const parts = { ...((way || began !== undefined) && { private: d => { if (began !== undefined) d.since = began; if (!way) return; for (const name of ['office', 'home', 'by']) if (name in way) d.commute[name] = way[name]; for (const [day, to] of Object.entries(way.week)) if (to) d.commute.week[day] = to; else delete d.commute.week[day]; } }), ...((!week || paths.length) && { profile: put_ }) };
      if (await edit(parts, parts.profile ? 'Saved. Colleagues see it now.' : 'Saved. Only you see it.', [...(began !== undefined ? [['private', 'since']] : []), ...(way ? [...Object.keys(way.week), ...['office', 'home', 'by'].filter(name => name in way)].map(name => ['private', 'commute', name]) : []), ...paths]) && node.isConnected) closeEditor();   // unless it was closed meanwhile
    } catch (error) { problem.textContent = error.message; }
  } }, week ? makeViews('hours') : el('h2', {}, form_.title), week && [el('p', { class: 'meta' }, 'Every day follows this, unless you change it under Next two weeks. Hours like 09:00-16:30, or 09:00-13:00, 13:30-17:00 with a break. Type a duration, or only a start, and the finish follows.'), el('p', { class: 'meta' }, 'In the lunch break colleagues see you as away. It counts as part of your hours; one that does not count is a gap in them, as above. Busy is for what comes back every week, such as a stand-up: colleagues see the time as busy, with the text you add, and cannot ask for it.'), week, el('div', { class: 'actions' }, same, sum), first_, commute],
    me_, list && list.node, list && el('div', { class: 'actions' }, button(form_.add, () => list.add(), { class: 'text' })), makeCommit(problem, undefined, week && el('h2', {}, 'Days')));
  node.unsaved = () => changedIn(node) || !!list && list.changed();
  return node;
}
const EDITED = ['me', 'work', 'owe', 'need', 'week', 'tips', 'status', 'plan'];

// ---------- alerts and keys ----------

// A desktop alert for new questions. During focus or busy time only one that blocks someone
// interrupts; the others come as one alert when that time is over. What was announced is
// kept in this browser, so loading the page again neither repeats an alert nor loses one.
function announce() {
  if (fixing) { if (withCalendars()) fetchCalendars(); return; }   // it only needs their holidays
  keepDays();
  if (withCalendars()) tendCalendars();
  if (state.private.assignments.length) keepSpans();
  // The note of a status that is over is nobody's business any more.
  const o = state.profile.override, now = ownerNow();
  if (o && !jobs.length && (o.until || `${o.day}T24:00`) <= `${now.date}T${now.time}`) edit({ profile: d => { if (d.override && d.override.set === o.set) d.override = null; } });
  const open = queue().active, quiet = ['focus', 'busy'].includes(availability().kind);
  if (!memory.told) { memory.told = open.map(a => a.id); return remember(); }
  const fresh = open.filter(a => !memory.told.includes(a.id) && (!quiet || a.urgency === 'now'));
  const r = state.private.running, over = r && handNow()?.set !== r.set && memory.over !== r.set;
  if (!fresh.length && !over) return;
  memory.told = [...memory.told.filter(id => state.asks.some(a => a.id === id && a.status === 'open')), ...fresh.map(a => a.id)];
  if (over) memory.over = r.set;
  remember();
  if (typeof Notification !== 'function' || Notification.permission !== 'granted' || (document.visibilityState === 'visible' && document.hasFocus())) return;
  const one = fresh.length === 1 ? fresh[0] : null, blocked = fresh.some(a => a.urgency === 'now');
  try {
    const note = new Notification(one ? `${blocked ? 'Someone is blocked' : one.slot ? 'Asks for a talk' : 'Question'}: ${one.from}` : fresh.length ? `${fresh.length} new questions` : 'Focus time is over', { body: one ? one.text : fresh.length ? fresh.map(a => a.from).join(', ') : nameNow(r) });
    note.onclick = () => { window.focus(); note.close(); };
  } catch { /* some browsers refuse alerts made by a page; the tab title still counts */ }
}

// Outside a text box, keys only move the cursor or fill the command box. The one
// exception is a row in a list that visibly has the focus.
function onKey(event) {
  const target = event.target, typing = target.matches('input:not([type=checkbox], [type=radio]), textarea, select');
  if (event.ctrlKey && event.code === 'KeyZ' && (!typing || target.matches('select') || target.value === target.defaultValue) && undoLast && Date.now() < undoLast.until) { event.preventDefault(); const { run } = undoLast; undoLast = null; document.getElementById('notice').hidden = true; run(); if (fixing && !desk.unsaved(document, false)) render('past'); return; }
  if (fixing || typing || event.ctrlKey || event.metaKey || event.altKey) return;
  const id = (target.dataset.key || '').match(/^(.+):tick$/)?.[1];
  if (id && ['ArrowDown', 'ArrowUp', 'Enter', 'Delete', 'F2'].includes(event.key)) {
    event.preventDefault();
    if (event.repeat && !event.key.startsWith('Arrow')) return;   // a key held down acts once
    const ticks = [...document.querySelectorAll('.row [data-key$=":tick"]')].filter(t => t.checkVisibility()), next = ticks.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1);
    if (event.key.startsWith('Arrow')) return next < 0 ? command.begin('') : ticks[next]?.focus();
    if (event.key === 'Enter') return target.closest('.row').querySelector('[data-key$=":start"]')?.click();
    if (state.private.tasks.some(t => t.id === id)) return event.key === 'F2' ? rename(id) : removeTask(id);
    return;
  }
  // Drawn at once: the browser reports a new address a moment later, and the next key may come first.
  const turnTo = side => { event.preventDefault(); if (face !== side) { location.hash = HASHES[side] || '#'; render(); } };
  const go = (text, from, to) => { event.preventDefault(); if (face === 'public') turnTo('desk'); command.begin(text, from, to); };   // the public page has no box
  if (event.key === '?') { event.preventDefault(); document.getElementById('help').togglePopover(); }
  else if (event.code === 'Slash' || event.key === '/') go('');
  else if (event.code === 'KeyF') go('focus 50 on ', 6, 8);
  else if (event.code === 'KeyQ') { turnTo('desk'); document.querySelector('.question textarea, [data-key="look"]')?.focus(); }
  else if (event.code === 'KeyP') turnTo(face === 'public' ? 'desk' : 'public');
  else if (event.code === 'KeyS' && withCalendars()) turnTo(face === 'schedule' ? 'desk' : 'schedule');
  else if (event.code === 'KeyD') { event.preventDefault(); if (face === 'plan') turnTo('desk'); else openEditor('days'); }
}

// Shown in the window with the keys. A release is only made if its tag names the same, see .github/workflows/release.yml.
const VERSION = '0.9.2';
const KEYS = { '/': 'Command box', F: 'Focus on something', Q: 'Answer the question', P: 'Desk or public page', D: 'Plan', S: 'Desk or schedule', 'Up, Down': 'Along the list', Space: 'Tick', Enter: 'Start the task for 50 minutes', F2: 'Edit the task: start, deadline, effort', Delete: 'Remove the task', 'Ctrl+Enter': 'Post an answer, or keep a promise to yourself', 'Ctrl+Z': 'Undo, for 8 seconds' };

// How high the header is, for what stays in view right below it. It grows when it wraps.
const headerSize = new ResizeObserver(([entry]) => document.documentElement.style.setProperty('--header', `${entry.target.offsetHeight}px`));
function watched(header) { headerSize.disconnect(); headerSize.observe(header); return header; }

// Everything app.js needs from the owner's side.
function makeDesk() {
  document.addEventListener('keydown', onKey);
  // The second click of a double click would hit whatever has moved under the pointer. Only
  // "+30 min" counts each click, if it is still the same button.
  const keyAt = event => event.target.closest('[data-key]')?.dataset.key, rowAt = event => event.target.closest('.row')?.querySelector('[data-key$=":tick"]')?.dataset.key;
  let firstKey, firstRow;
  document.addEventListener('click', event => {
    if (event.detail === 1) { firstKey = keyAt(event); firstRow = rowAt(event); }
    if (event.detail > 1 && ((event.target.closest('.row, .load, .question, .running, .commit')?.contains(event.target.closest('button, label, input')) && !(/:more$/.test(firstKey) && keyAt(event) === firstKey))
      || event.target.closest('.edit button') || (event.target.closest('.assign') && keyAt(event) !== firstKey))) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  document.addEventListener('dblclick', event => { if (rowAt(event) !== firstRow) event.stopPropagation(); }, true);
  // The examples are written when it opens: only then it is known in which order dates are written.
  const examples = el('ul'), write = () => examples.replaceChildren(...Object.keys(VERBS).map(exampleOf).map((example, i) =>
    el('li', {}, button(example, () => { document.getElementById('help').hidePopover(); if (face === 'public') { location.hash = '#'; render(); } command.begin(example); }, { autofocus: i === 0 }))));
  document.body.append(el('div', { id: 'help', popover: 'auto', onbeforetoggle: event => { if (event.newState === 'open') write(); } }, el('div', { class: 'helphead' }, el('h2', {}, 'What you can type'), el('p', { class: 'meta version' }, `Version ${VERSION}`)), examples,
    el('h2', {}, 'Keys'), el('dl', {}, Object.entries(KEYS).map(([key, what]) => [el('dt', {}, key), el('dd', {}, what)]))));
  return {
    editing: '',
    face: () => fixing ? 'past' : location.hash === '#schedule' && !withCalendars() ? 'desk' : Object.keys(HASHES).find(f => HASHES[f] === location.hash) || 'desk',
    // Plan is a page and a form at once: it is open as long as that page is shown.
    back: 'desk',
    turned(to, from) {
      if (to === 'plan') { this.back = from || 'desk'; if (!PLANNING.includes(this.editing)) this.editing = 'days'; }
      else { if (PLANNING.includes(this.editing)) this.editing = ''; monthShown = ''; monthTab = 'weeks'; }
    },
    frame: kind => [watched(el('header', { id: 'strip', class: ['public', 'past'].includes(kind) ? 'strip' : 'field strip' })), ...(['schedule', 'plan', 'past'].includes(kind) ? [el('main', { class: 'desk' }, box('top'), box('wide'))] : kind === 'desk' ? [el('main', { class: 'desk' }, box('top'), el('div', { class: 'pair' }, box('wide'), box('side')))] : FACE())],
    where: makeWhere,
    keepDays,
    keepSpans,
    calendarsSay,
    coming: date => withCalendars() && renderComing(date),
    parts: kind => kind === 'past' ? { strip: ['strip', pastStrip], past: ['top', makePast] } : ({ strip: ['strip', renderStrip], ...(kind === 'public' ? {} : { command: ['strip', () => command || makeCommand()] }), ...(kind === 'schedule' ? { schedule: ['top', renderSchedule], calendars: ['wide', renderCalendars] } : kind === 'plan' ? { plan: ['top', () => makeEditor(desk.editing)], months: ['wide', () => monthTab === 'names' ? makeHoursForm() : monthTab === 'tasks' ? null : makeWeeks()], today: ['wide', () => monthTab === 'tasks' ? makeTasks() : null] } : kind === 'desk' ? {
      hints: ['top', renderHints], day: ['top', renderDay],
      // On the left, with more room, what the owner does; on the right the assignments and what others ask.
      now: ['wide', renderNow], planned: ['wide', renderPlanned], today: ['wide', renderToday], working: ['wide', renderWorking], long: ['wide', renderLong],
      assign: ['side', renderAssign], question: ['side', renderQuestion], chase: ['side', renderChase] } : PUBLIC) }),

    // An open form with changes is never thrown away by going somewhere else.
    unsaved(where = document, say = true) {
      const open = [...where?.querySelectorAll('.editor') || []].some(form => form.unsaved());
      if (open && say) tell('Save or cancel the open form first.');
      return open;
    },
    editButton: (key, text = 'Edit') => button(text, () => openEditor(key), { class: 'small', key: `edit${key}`, 'aria-label': text === 'Edit' ? `Edit: ${FORMS[key].title}` : text }),
    editor: makeEditor,
    alarm() { const { active } = queue(), blocked = active.some(a => a.urgency === 'now'); return { text: active.length ? `(${active.length}${blocked ? '!' : ''}) ` : '', dot: blocked }; },
    announce,
    // Older desks kept one plain list for today and a list of private work. Both become tasks.
    tidy(next, gone) {
      Object.assign(dropped, gone);
      const m = next.private = { notes: {}, long: [], lines: {}, running: null, calendars: [], assignments: [], elsewhere: {}, spans: {}, norms: {}, plans: {}, ...next.private };
      m.notes = m.notes || {};
      for (const name of ['since', 'opened']) if (!/^\d{4}-\d\d-\d\d$/.test(m[name] || '') || isNaN(utc(m[name]))) m[name] = '';   // damaged by hand
      const year = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);   // comments and the notes of past days are kept for a good year, those that the owner corrected for good
      if (m.opened < year) m.opened = '';   // only asked for without a note, so the clock of the computer was wrong then
      m.remarks = Object.fromEntries(Object.entries(m.remarks || {}).filter(([, r]) => r?.text && r.day >= year));
      m.lines = m.lines || {};
      m.cats = Object.fromEntries(Object.entries(m.cats || {}).filter(([key]) => [...m.assignments, ...(m.tasks || [])].some(t => t.cat === key)));   // one that nothing has is gone
      for (const a of m.assignments) { Object.assign(a, { hours: a.hours || {}, log: a.log || {} }); delete a.full; }   // an earlier version could put one before the others
      m.long = m.long || [];
      m.blocks = (m.blocks || []).filter(b => b?.date >= year && isSlot(b));
      // Older ones are kept for as long as planned work of that day still asks.
      if (m.ahead) m.ahead = Object.fromEntries(Object.entries(m.ahead).filter(([day]) => day >= year));   // without it, see keepSpans
      m.ran = (m.ran || []).filter(r => r.until > Date.now() - 31 * 864e5 || (r.in && (m.tasks || []).some(t => t.id === r.item)) || m.blocks.some(b => b.mins === undefined && Math.abs(Date.parse(`${b.date}T12:00:00Z`) - r.set) < 2 * 864e5));
      m.calendars = m.calendars || [];
      for (const c of m.calendars) c.file = c.file || c.id;   // the first version had one number for both
      for (const x of m.long) x.log = x.log || [];
      if (!m.tasks) m.tasks = (m.today || []).map((t, i) => ({ id: `t${i}`, text: t.text, due: m.day || '', done: t.done ? m.day || '' : '' }));
      (m.work || []).forEach((w, i) => {
        let id = `work${i}`;
        while (m.tasks.some(t => t.id === id)) id += 'x';
        m.tasks.push({ id, text: w.title, due: w.column === 'now' ? new Date().toISOString().slice(0, 10) : '', done: '' });
        const line = [w.column === 'blocked' && 'Blocked', w.detail].filter(Boolean).join(': ');
        if (line) m.lines[id] = line;
      });
      for (const key of ['today', 'day', 'work']) delete m[key];
      m.commute = { office: m.commute?.office || m.commute?.place || '', home: m.commute?.home || '', by: m.commute?.by || '', week: m.commute?.week || {}, days: m.commute?.days || {} };
      const gone_ = new Date(Date.now() - 62 * 864e5).toISOString().slice(0, 10), recent = days => Object.fromEntries(Object.entries(days || {}).filter(([date]) => date >= gone_));
      m.commute.days = recent(m.commute.days);
      m.plans = Object.fromEntries(Object.entries(recent(m.plans)).filter(([day]) => /^\d{4}-\d\d-\d\d$/.test(day)).map(([day, x]) => [day, Object.fromEntries(Object.entries(x || {}).filter(([, mins]) => mins >= 0 && Number.isFinite(mins)))]));   // minutes by the first day of a week and the assignment, or 'rest'
      // The first notes had only the hours.
      m.was = Object.fromEntries(Object.entries(m.was || {}).filter(([date, note]) => date >= year || note.corrected).map(([date, note]) => [date, !note.hours ? note : { place: note.place, desk: note.desk, ways: note.ways, slots: [...note.hours.map(h => ({ ...h, kind: 'free' })), ...next.profile.week.filter(s => s.kind === 'lunch' && Number(s.day) === weekday(date) && note.hours.some(h => h.from < s.from && s.to < h.to)).map(({ from, to }) => ({ from, to, kind: 'lunch' }))] }]));
      // Tasks finished over a month ago are dropped when the desk is next saved.
      const old = new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10);
      for (const t of m.tasks) if (t.done && t.done <= old) handOver(m, t);
      m.tasks = m.tasks.filter(t => !t.done || t.done > old);
      numbered(m.tasks, 't');
    }
  };
}
