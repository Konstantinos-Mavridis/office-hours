// A large random test of the hours: whole weeks are lived through in random order, thousands of them.
// Entries are scheduled, hours are typed in By week, focus times run, questions are answered, and
// figures and times are changed, taken out and undone. After every step rules are checked that have to
// hold whatever the figures are. It is part of a release, see .github/workflows/release.yml. Here:
//   page-checks.ps1 random -Seed 81 -Weeks 2000           the first 2000 weeks of this seed
//   page-checks.ps1 random -Seed 81 -From 568 -Weeks 1    only week 568, to look at a fault again
//   run.ps1 -Random 2000 -Topic 'Entries that share time' weeks of one kind, see KINDS
//
// Nothing is drawn or saved: the changes of the real page (setWeek, answerBlock, blockChange and so on)
// are applied to its data in memory. page-checks.js has to be loaded as well, for its clock.
(() => {
  const MONTHS = ['2026-12', '2027-01'], WEEKS = ['2026-12-14', '2026-12-28', '2027-01-04', '2027-01-18'];
  let typedEver = false, rooms_ = new Map(); let seed = 1, saying = '', error = '', undoing = null, trace = [], faults = new Map(), counts = {};

  const next = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const rnd = n => Math.floor(next() * n), chance = p => next() < p, pick = list => list[rnd(list.length)], between = (a, b, step = 5) => a + step * rnd(Math.floor((b - a) / step) + 1);
  const clockOf = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  // No two steps at the same moment. And the clock never goes back a little, however long the computer took for a step.
  const go = (date, mins) => { const to = instant(date, clockOf(mins)).valueOf() + 100 * trace.length, now = Date.now(); setClock(new Date(now >= to && now - to < 30000 ? now + 1 : to).toISOString()); };
  const nowIs = () => { const n = ownerNow(); return `${n.date} ${n.time}`; };

  // ---------- the data ----------
  const set = p => { state = { ...state, private: p, days: new Map() }; };
  const block = id => blocks().find(b => b.id === id), answered = b => b.mins !== undefined;
  // What was worked in all, as By week counts it, without a focus time that is running.
  const logged = (p = state.private) => total([...measured(p, false).values()].map(log => total(Object.values(log))));
  // The same with a focus time that is running. It has what the entries leave it of the typed hours.
  const all_ = () => total([...measured(state.private).values()].map(log => total(Object.values(log))));
  const running_ = (days, load) => { const r = state.private.running; return r && days.includes(ranAt({ set: r.set, until: r.set }).date) && (load === undefined || (loadOf({ kind: r.kind, item: r.id }) ?? '') === load) ? ranFor(r) : 0; };
  const addedIn = (p = state.private) => total(p.blocks.map(b => b.mins || 0));
  const show_ = b => `${b.id} ${b.kind === 'task' ? b.item : b.item} ${b.date.slice(5)} ${b.from}-${b.to}${b.plan === undefined ? '' : ` plan ${b.plan}`}${answered(b) ? ` = ${b.mins}+${b.had || 0}${b.in ? ` (in ${b.in})` : ''}${b.no ? ' no' : ''}` : ''}`;

  // The kinds of weeks, each with something that happens more often in it. A seed that ends in 00 to 23 has
  // three of each, in this order, see run.ps1. Any other has a mixture. busy: a full day that is looked back on
  // in the evening; near: beside an entry that is there; start: a focus time begins; hours: the working hours
  // of a day are changed, or it becomes a holiday; upTo: how often each step
  // is chosen, of 100: scheduled, hours typed, focus time, answered, another figure, moved, and the rest is removed.
  const KINDS = {
    'Ordinary days': { busy: 0, near: .1 },
    'Evenings with many answers': { busy: 1 },
    'Entries that share time': { near: .9 },
    'Focus times beside entries': { start: .4, upTo: [28, 38, 56, 76, 86, 95] },
    'Hours typed again and again': { upTo: [24, 52, 56, 76, 86, 95] },
    'Moved and changed afterwards': { busy: .8, upTo: [24, 32, 36, 58, 78, 95] },
    'Working hours changed later': { busy: .8, hours: .15, upTo: [26, 40, 46, 70, 84, 95] },
    'Months planned ahead': { planned: true },   // not a week but a month, see plannedMonth
  };
  let kind_ = {};
  let known = false;   // the known weeks have only one task of an assignment, as when they were found
  function begin(monday) {
    const p = structuredClone(state.private), q = structuredClone(state.profile), short = 1 + rnd(5), lunch = chance(.6);
    q.week = [1, 2, 3, 4, 5].flatMap(d => { const from = pick([480, 510, 540, 600]), long = d === short ? between(240, 420, 30) : between(420, 540, 30); return [{ day: String(d), from: clockOf(from), to: clockOf(from + long), kind: 'free', label: '' }, ...(lunch && from + long > 840 ? [{ day: String(d), from: '13:00', to: '13:30', kind: 'lunch', label: '' }] : [])]; });
    Object.assign(q, { days: {}, daysOff: chance(.15) ? [{ id: 'off', from: addDays(monday, rnd(5)), label: 'Leave' }].map(x => ({ ...x, to: x.from })) : [], override: null, where: {}, waiting: [], work: [] });
    p.cats = { packaging: { name: 'Packaging', hue: 0 }, tracking: { name: 'Tracking', hue: 2 } };
    p.tasks = [{ id: 'free', text: 'Order a badge', due: '', done: '', log: {} }, { id: 'part', text: 'Box plan', cat: 'packaging', due: '', done: '', log: {} }, ...(known ? [] : [{ id: 'more', text: 'Shelf labels', cat: 'packaging', due: '', done: '', log: {} }])];
    p.assignments = [['pkg', 'packaging', between(10, 80, 5)], ['trk', 'tracking', chance(.3) ? 0 : between(5, 60, 5)]].map(([id, cat, h]) => ({ id, cat, note: '', hours: Object.fromEntries(MONTHS.map(m => [m, h * 60])), log: {} }));
    Object.assign(p, { blocks: [], ran: [], running: null, remarks: {}, ahead: {}, plans: {}, since: '', elsewhere: {}, was: {}, spans: {}, norms: {}, calendars: [], lines: {}, long: [], commute: { office: '', home: '', by: '', week: {}, days: {} } });
    state = { ...state, private: p, profile: q, days: new Map() };
  }

  // ---------- what the page does, without its server ----------
  const real = {};
  const stand = {
    edit(parts, say, touched) {
      const before = state.private, back = touched && backwards(touched), p = structuredClone(before);
      parts.private?.(p); set(p);
      if (back) back.record('private', before, state.private);
      saying = say || ''; undoing = back?.private ? { run: back.private, before } : null; return Promise.resolve();
    },
    tell(text, actions, bad) { if (bad) error = text; }, render() {}, show() {},
  };

  function fault(rule, seen) {
    counts[rule] = (counts[rule] || 0) + 1;
    const old = faults.get(rule); if (!old || trace.length < old.trace.length) faults.set(rule, { rule, seen, trace: [...trace], entries: blocks().map(show_), at: nowIs() });
  }

  // ---------- the rules ----------
  // After every step, whatever it was. before: the data before it; typed: hours were typed or measured in it.
  function always(what, before, typed) {
    for (const b of blocks()) {
      if (!answered(b)) { if (['had', 'in', 'no', 'most', 'side'].some(k => k in b)) fault('an open question has nothing left of an answer', [what, show_(b)]); continue; }
      const { mins, had = 0, in: in_ = 0 } = b;
      if (![mins, had, in_].every(n => Number.isInteger(n) && n >= 0) || in_ > had || ('in' in b && !in_)) fault('the parts of a figure are whole minutes and fit', [what, show_(b)]);
      if (b.no && mins) fault('"No" adds nothing', [what, show_(b)]);
    }
    for (const b of blocks()) if (answered(b) && itemOf(b)) { const at_ = measuredIn({ ...b, told: b.told || 0 }), there = b.no ? at_ : Math.min(at_, b.mins + (b.had || 0)), says = (b.had || 0) - (b.in || 0); if (Math.abs(there - says) > state.private.ran.length + 1) fault('what an entry says counted already is what counts of its time', [what, show_(b), says, there, blocks().filter(x => x.date === b.date).map(show_), state.private.ran.map(ranAt)]); if (b.in && !typedEver) fault('nothing is in hours that were never entered', [what, show_(b)]); }
    const p = state.private; for (const [name, log] of [['everything else', p.elsewhere], ...[...p.assignments, ...p.tasks].map(x => [x.id, x.log])]) for (const [day, m] of Object.entries(log || {})) if (!(m > 0) || !Number.isInteger(m)) fault('every log has whole minutes above nothing', [what, name, day, m]);
    if (!typed) { const by = logged() - logged(before), own = addedIn() - addedIn(before); if (by !== own && !clamped(before)) fault('By week changes by exactly what the entries add', [what, by, own]); }
    // The owner can type less than the entries have already. Then they may come back to that, such as when one that had
    // taken some from another is removed again, but they never go beyond it. short: how much was missing when the hours of
    // a week were really changed, and not only typed once more.
    { const now_ = spare(), was = typed ? {} : inData(before, spare), anew = name => JSON.stringify(state.private.ahead?.[name.slice(0, 10)]) !== JSON.stringify(before.ahead?.[name.slice(0, 10)]);
      for (const [name, n] of Object.entries(now_)) if (name in was && n < Math.min(0, was[name], short.get(name) ?? 0) - 2) fault('no more is in the hours that were entered than was entered', [what, name, was[name], n]);
      for (const name of [...short.keys()]) if (anew(name)) short.delete(name);
      for (const [name, n] of Object.entries(now_)) if (n < 0 && anew(name)) short.set(name, n); }
    shares(what);
    if (chance(.04)) for (const month of new Set([...MONTHS.filter(m => m === monthOf(ownerNow().date)), ...blocks().map(b => monthOf(b.date))])) { const bad = addsUp(month); if (bad.length) fault('By week adds up', [what, month, bad[0]]); }
    if (saying) {
      const by = logged() - logged(before), n = saying.match(/^(?:(\d+) h(?: (\d+))?|(\d+) min) added to /);
      if (n && !typed && (Number(n[1] || 0) * 60 + Number(n[2] || 0) + Number(n[3] || 0)) !== by) fault('a notice names what was added', [what, saying, by]);
      const shown = p => inData(p, () => [...measured(p)].map(([id, log]) => `${id} ${Math.round(total(Object.values(log)))}`).sort().join());
      if (/By week stays as it is\./.test(saying) && shown(state.private) !== shown(before)) fault('"By week stays as it is" is true', [what, saying, shown(before), shown(state.private)]);
    }
    if (undoing) { const now = state.private; const p_ = structuredClone(now); undoing.run(p_); const a = JSON.stringify(sorted(p_)), z = JSON.stringify(sorted(undoing.before)); if (a !== z) fault('Undo gives back what was there', [what, differs(sorted(p_), sorted(undoing.before))]); }
  }
  // What is left of the hours that were entered, for the time to come and for each work: never below nothing.
  // For an entry that was answered before the hours were typed, and is changed after that, it is only estimated.
  const early = b => { if (answered(b) && !isSince(b)) for (const x of [partOf(b.date)[0], b.id, ...besides(b).map(x => x.id)]) lowered.add(x); };
  const short = new Map(), lowered = new Set(), spare = () => {
    const out = {}; for (const first of new Set(blocks().map(b => partOf(b.date)[0]))) { if (first > ownerNow().date) continue; const { left, typed, full } = aheadOf(partOf(first)); if (!full && !lowered.has(first)) out[`${first} to come`] = left; for (const [id, n] of typed) out[`${first} ${id || 'everything else'}`] = n; } return out;
  };
  // An hour that several entries for the same work share counts once: if each is planned for as long as it
  // lasts, they have together what they cover, less what a focus time has measured there.
  function shares(what) {
    const day = blocks().filter(b => answered(b) && !b.no && b.mins + (b.had || 0) > 0), groups = Map.groupBy(day, b => `${b.date} ${loadOf(b) || b.item}`);
    for (const list of groups.values()) {
      if (new Set(list.filter(b => b.kind === 'task').map(b => b.item)).size > 1) continue;   // two tasks of an assignment are not the same work
      if (list.some(b => b.mins + (b.had || 0) !== minsOf(b) || cut.has(b.id)) || (state.private.running && list.some(b => sameWork({ ...state.private.running, item: state.private.running.id }, b)))) continue;
      if (state.private.ran.some(x => ranAt(x).date === list[0].date && new Set(list.map(b => sameWork(x, b))).size > 1)) continue;   // a focus time for another task is only for work on the assignment
      const ran = state.private.ran.filter(x => sameWork(x, list[0])).map(ranAt).filter(x => x.date === list[0].date), free = Array.from({ length: 1440 }, (_, m) => list.some(b => minutes(b.from) <= m && m < minutes(b.to)) && !ran.some(x => minutes(x.from) <= m && m < minutes(x.to))).filter(Boolean).length;
      const have = total(list.map(b => b.mins + (b.in || 0))); if (Math.abs(have - free) > list.length * ran.length) fault('an hour that entries share counts once', [what, list.map(show_), have, free]);
    }
  }
  // By week was corrected downwards after an answer: then less than was added can be taken off.
  const clamped = p => p.blocks.some(b => { const days = partOf(b.date), log = bookOf(b, p)?.log || {}; return b.mins && total(days.map(d => log[d] || 0)) < total(p.blocks.filter(x => x.mins && days.includes(x.date) && bookOf(x, p) === bookOf(b, p)).map(x => x.mins)); });
  // The same for the hours of its week: the owner has entered fewer than the entries there have of them.
  const cut = new Set(), corrected = b => clamped(state.private) || (aheadOf(partOf(b.date)).typed.get(loadOf(b) ?? '') || 0) < 0;
  const sorted = p => { const order = x => isMap_(x) ? Object.fromEntries(Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => [k, order(x[k])])) : Array.isArray(x) ? x.map(order) : x; const o = order(p); for (const k of ['cats', 'lines']) delete o[k]; o.blocks.sort((a, b) => a.id < b.id ? -1 : 1); return o; };
  const isMap_ = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const differs = (a, b, at = '') => { if (JSON.stringify(a) === JSON.stringify(b)) return ''; if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return `${at}: ${JSON.stringify(a)} for ${JSON.stringify(b)}`; for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = differs(a[k], b[k], `${at}.${k}`); if (d) return d; } return at; };

  // Tried out beside the week: what does not depend on the way it was reached.
  const trying = run => { const kept = state, told = [saying, error, undoing]; try { return run(); } finally { state = kept; [saying, error, undoing] = told; } };
  // week: By week as it is now. end: with what the open questions of that week will still add, if each is
  // answered with "Yes". Typed hours that one entry gives up wait for another one, so end is what must agree.
  const now_ = b => { const x = block(b.id), days = partOf(b.date); return { week: all_(), sum: x ? (x.mins || 0) + (x.had || 0) : 0, end: all_() + total(offersOf(blocks().filter(y => !answered(y) && itemOf(y) && days.includes(y.date)))) }; };
  // What was scheduled before b, for other work or at another time, has the typed hours first: whatever
  // becomes of b, it is never asked to add more. run says what is done with b. What is in them in any case
  // comes before that: b had begun when they were typed, or they fill the week and b is in working time.
  const tied = b => tiedTo([b], blocks().filter(x => x.id !== b.id && x.date === b.date));
  const firsts = (b, name, run) => {
    // An answered one that shares time with b can take that time over, and it has its own place in that order.
    if (b.most?.keeps || b.side?.off > 0 || (answered(b) && tiedTo([b], besides(b)).length) || aheadOf(partOf(b.date)).share(b, minsOf(b)) || tied(b).some(x => !answered(x))) return;   // one that shares time with b, or with another one that does, needs more or less then, and can come first itself
    const list = () => blocks().filter((y, i, all_) => i < all_.findIndex(x => x.id === b.id) && !answered(y) && itemOf(y) && partOf(b.date).includes(y.date) && !(sameWork(y, b) && y.date === b.date)), ids = list().map(y => y.id); if (!ids.length) return;
    const offers = () => offersOf(ids.map(block)), was = offers(), then = trying(() => { run(); return offers(); }); if (then.some((n, i) => n > was[i])) fault('typed hours stay with what was scheduled first', [name, show_(b), ids, was, then]);
  };
  const change = (id, want, to = {}) => { const { private: put } = blockChange(id, to, want), p = structuredClone(state.private); put(p); set(p); };
  const figureAt = (b, want) => Math.max(want, measuredIn({ ...b, mins: undefined }));

  function open(b) {   // a question that waits for its answer
    const f = figureAt(b, between(15, 240, 15)), at = (how, see = () => now_(b)) => trying(() => { how(); return see(); }), whole = figureOf(b);
    const yes = at(() => answerBlock(b.id, whole)), straight = at(() => answerBlock(b.id, f)), after = b.date < ownerNow().date ? straight : at(() => { answerBlock(b.id, 0, {}, true); change(b.id, f); }), no = at(() => answerBlock(b.id, 0, {}, true));
    // Entries for the same work that share time are worked out in the order of their answers, so there it can.
    // A focus time that is running takes what the entries leave it, so there it can as well.
    const end = now_(b).end; if (Math.abs(yes.end - end) > 5 + running_(partOf(b.date)) && !tied(b).length) fault('"Yes" does not change where the week ends', [show_(b), end, yes, blocks().map(show_)]);
    { const days = partOf(b.date), room = rooms_.get(days[0]), mine = x => (loadOf(x) ?? '') === (loadOf(b) ?? ''), here = x => days.includes(x.date), waits = blocks().filter(x => !answered(x) && here(x)), ends = { date: b.date, time: '24:00' };
      const left = total(days.map(d => measured(state.private, false).get(loadOf(b) ?? '')?.[d] || 0)) - total(blocks().filter(x => answered(x) && here(x) && mine(x)).map(x => x.mins + (x.in || 0))) - total(state.private.ran.filter(x => here({ date: ranAt(x).date }) && mine(x)).map(x => Math.round((x.until - x.set) / 60000))) - running_(days, loadOf(b) ?? '');
      const fits = room && insideOf(b, ends) === minsOf(b) && total(waits.filter(mine).map(x => Math.max(wantOf(x), minsOf(x)))) <= left && (room.full || (!lowered.has(days[0]) && waits.every(x => `${x.date} ${x.from}` >= `${room.at.date} ${room.at.time}`) && room.left >= total(waits.map(x => Math.max(wantOf(x), minsOf(x)))) + total(blocks().filter(x => answered(x) && here(x)).map(x => x.in || 0)) + total(state.private.ran.map(x => x.in || 0)) + running_(days)));
      if (fits && at(() => answerBlock(b.id, whole), logged) !== logged()) fault('work within hours that were typed for the time to come is not added again', [show_(b), room, left, yes, logged()]); }
    if (yes.sum !== whole) fault('"Yes" gives the figure on the button', [show_(b), whole, yes]);
    if (straight.sum !== f) fault('the figure that is entered is the figure that is kept', [show_(b), f, straight]);
    if (after.end !== straight.end || after.sum !== straight.sum) fault('"No" and then a figure is the same as the figure at once', [show_(b), f, straight, after]);
    if (no.week !== all_()) fault('"No" leaves By week alone', [show_(b), no, all_()]);
    firsts(b, `answered with ${f}`, () => answerBlock(b.id, f)); if (after !== straight) firsts(b, `"No", then ${f}`, () => { answerBlock(b.id, 0, {}, true); change(b.id, f); });
    if (straight.week < all_() || straight.week - all_() > f) fault('an answer adds between nothing and its figure', [show_(b), f, straight, all_()]);
  }
  function told(b) {   // an entry that was answered and can still be changed
    const was = now_(b), figure = (b.mins || 0) + (b.had || 0), f = figureAt(b, between(0, 240, 15));
    if (f === figure || figure < measuredIn({ ...b, mins: undefined }) || cut.has(b.id) || corrected(b)) return;   // it cannot go back below what was measured
    // Of minutes that it shares with others, some can come back as added ones that were in the entered hours, or the other way round.
    // And a focus time that is running takes what is given up in between.
    const shared = running_(partOf(b.date)) + total(blocks().filter(x => x.id !== b.id && x.date === b.date && sameWork(x, b)).map(x => Math.max(0, Math.min(minutes(x.to), minutes(b.to)) - Math.max(minutes(x.from), minutes(b.from)))));
    firsts(b, `figure ${f}`, () => change(b.id, f));
    // A focus time that is running takes nothing from the entries: it is as if it had been put aside just before.
    if (state.private.running && isSince(b)) {
      const see = () => { change(b.id, f); return blocks().filter(answered).map(show_).join(' | '); }, runs = trying(see), rests = trying(() => { const w = worked(), d = structuredClone(state.private); w.put(d); d.running = null; set(d); return see(); });
      if (runs !== rests) fault('a focus time that is running takes nothing from an entry that is changed', [show_(b), f, runs, rests]);
    }
    if (lowered.has(b.id)) return;   // after a change to one from before the hours were typed it is only estimated
    const there = trying(() => { change(b.id, f); const mid = now_(b); change(b.id, figure); return { mid, back: now_(b) }; });
    if (allOf(b)) { const to = pick([{ to: clockOf(minutes(b.from) + Math.max(15, minsOf(b) - 30)) }, { from: '06:00', to: clockOf(360 + minsOf(b)) }, { from: '06:00', to: '06:45' }]), at = { from: b.from, to: b.to }; if (isPast({ ...b, ...to })) { const back = trying(() => { change(b.id, undefined, to); const mid = [now_(b), blocks().map(show_)]; change(b.id, undefined, at); return { ...now_(b), mid }; }); if (Math.abs(back.end - was.end) > shared || back.sum !== was.sum) fault('an entry moved away and back leaves the week as it was', [show_(b), to, was, back, blocks().map(show_)]); } }
    if (there.mid.sum !== f) fault('a changed figure is the figure that is kept', [show_(b), f, there]);
    if (Math.abs(there.back.end - was.end) > shared || there.back.sum !== was.sum) fault('a figure changed and changed back leaves the hours of the week as they were', [show_(b), f, was, there]);
    const by = there.mid.week - was.week, most = f - figure;
    if (most > 0 ? by < -shared || by > most + shared : by > shared || by < most - shared) fault('a higher figure never lowers By week, and never by more than itself', [show_(b), f, was, there]);
  }

  // One thing that happens, with the rules after it. typed: hours were typed or measured in it.
  const step = (what, run, typed) => { const before = state.private; saying = error = ''; undoing = null; trace.push(`${nowIs()} ${what}`); try { run(); } catch (e) { error = e.message; if (!/has (only|nothing)|over now|is over|another window/.test(e.message)) fault('nothing breaks', [what, e.stack?.slice(0, 400)]); } if (error) trace[trace.length - 1] += ` -- ${error}`; else if (saying) trace[trace.length - 1] += ` -- ${saying}`; always(what, before, typed); if (typed) for (const b of blocks()) if (answered(b) && corrected(b)) cut.add(b.id); };

  // ---------- a week ----------
  function week(n) {
    const monday = pick(WEEKS); begin(monday); trace = []; saying = error = ''; undoing = null; cut.clear(); short.clear(); lowered.clear(); typedEver = false; rooms_.clear();
    const busy = chance(kind_.busy ?? .5), upTo = kind_.upTo || [28, 42, 50, busy ? 76 : 72, 84, 94]; let day = busy ? rnd(5) : 0, minute = busy ? between(960, 1200, 15) : between(420, 540, 15), id = 0;
    const today = () => addDays(monday, day);
    const time = () => { const from = between(420, 1200, 15), long = pick([15, 30, 45, 60, 60, 90, 120, 180, 240]); return { from: clockOf(from), to: clockOf(Math.min(1425, from + long)) }; };
    const what = () => pick([['assignment', 'pkg', 'Packaging'], ['assignment', 'pkg', 'Packaging'], ['assignment', 'trk', 'Tracking'], ['task', 'part', 'Box plan'], ['task', 'free', 'Order a badge'], ...(known ? [] : [['task', 'more', 'Shelf labels']])]);
    go(today(), minute);
    for (let k = 0, most = 8 + rnd(18); k < most; k++) {
      if (chance(busy ? .15 : .55)) { minute += between(15, busy ? 60 : 300, 5); if (minute > 1380) { day++; minute = between(420, 600, 15); } if (day > 4) break; }
      go(today(), minute); if (nowIs() !== `${today()} ${clockOf(minute)}`) throw new Error('the clock is wrong');
      if (state.private.running && chance(.4)) { step("stop", () => { const was = logged(), r0 = state.private.running, ran_ = ranFor(r0), w = worked(); edit({ private: d => { w.put(d); d.running = null; } }, "Put aside."); undoing = null; const x = state.private.ran.find(y => y.id === String(r0.set)), by = logged() - was; if (ran_ && (!x || by + (x.in || 0) !== ran_)) fault("a focus time counts once: added, or in the typed hours", [ran_, by, x]); }, true); continue; }
      if (!state.private.running && chance(kind_.start ?? .12)) { const [kind, item] = what(), set_ = Date.now(), long = between(20, 180, 5); step(`start ${long} min on ${item}`, () => set({ ...state.private, running: { kind, id: item, set: set_, until: set_ + long * 60000 } }), true); continue; }
      
      if (kind_.hours && chance(kind_.hours)) {
        const on = addDays(monday, chance(.7) ? day : rnd(5)), from = pick([420, 480, 540, 600, 660]), free = chance(.25);
        step(free ? `${on.slice(5)} is a holiday` : `hours of ${on.slice(5)} from ${clockOf(from)}`, () => { const q = structuredClone(state.profile); if (free) q.daysOff = [{ id: 'off', from: on, to: on, label: 'Leave' }]; else { q.daysOff = []; q.days = { ...q.days, [on]: { hours: [{ from: clockOf(from), to: clockOf(from + between(180, 600, 30)) }] } }; } state = { ...state, profile: q, days: new Map() }; rooms_.clear(); }); continue;
      }
      const mine = blocks(), asks = mine.filter(asksFor), done = mine.filter(b => answered(b) && b.date === today()), ahead = mine.filter(b => !answered(b) && b.date >= today()), r = rnd(100);
      // Often beside an entry that is there, for the same work or for its assignment, so that they share time.
      const beside = mine.filter(b => b.date >= today()), near = beside.length && chance(kind_.near ?? .45) && pick(beside), moved = near && Math.max(0, Math.min(1380, minutes(near.from) + between(-60, 60, 15)));
      if (r < upTo[0] || !mine.length) { const [kind, item, text] = near ? (near.kind === 'assignment' && near.item === 'pkg' && chance(.3) ? ['task', 'part', 'Box plan'] : [near.kind, near.item, near.text]) : what(), when = near ? { date: near.date, from: clockOf(moved), to: clockOf(Math.min(1425, moved + pick([15, 30, 60, 60, minsOf(near), 120]))) } : { date: addDays(monday, busy && chance(.8) ? day : day + rnd(5 - day)), ...time() }, b = withPlan({ id: `e${++id}`, ...when, kind, item, text }, chance(.25) ? between(15, 300, 15) : undefined); step(`schedule ${show_(b)}`, () => edit({ private: d => { d.blocks.push(b); } }, 'Scheduled.', [['private', 'blocks', b.id]])); }
      else if (r < upTo[1]) {
        const days = partOf(today()), passed = total(days.map(d => d < today() ? spanOf(d) : d === today() ? lengthOf(passedOn(d, ownerNow())) : 0)), whole = total(days.map(spanOf)), target = pick(['pkg', 'trk', '', '', 'pkg']), there = Math.round(total(days.map(d => measured(state.private).get(target)?.[d] || 0))), rest = Math.max(0, pick([passed, whole, whole, passed + 120]) - (logged() - there));
        const mins = pick([rest, rest, between(0, 1200, 30)]); step(`type ${mins} for ${target || 'everything else'}`, () => { const was = state.private, of_ = (x, p = state.private) => Math.round(total(days.map(d => measured(p).get(x)?.[d] || 0))), others = ['', 'pkg', 'trk'].filter(x => x !== target), had_ = others.map(x => of_(x)); const no = setWeek(target, days, mins, target || 'Everything else'); if (no) { error = no; return; }
          if (hrs(of_(target)) !== hrs(mins)) fault('hours that are typed are the hours By week has', [target, mins, of_(target)]);
          if (others.some((x, i) => of_(x) !== had_[i])) fault('hours that are typed change no other work', [target, had_, others.map(x => of_(x))]);
          if (JSON.stringify(was.blocks) !== JSON.stringify(state.private.blocks)) fault('typed hours leave the entries alone', [target]);
          if (state.private === was) return; typedEver = true;
          // What is typed for the time to come, by simple arithmetic: whole weeks, and weeks in which nothing was answered or measured yet.
          const all_ = total(['', 'pkg', 'trk'].map(x => of_(x))), n = ownerNow(), clean = !blocks().some(b => answered(b) && days.includes(b.date)) && !state.private.ran.some(x => days.includes(ranAt(x).date)) && !state.private.running; if (passed < whole && all_ >= whole) rooms_.set(days[0], { full: true }); else if (clean && all_ - passed >= 30 && all_ < whole - 3) rooms_.set(days[0], { at: n, left: all_ - passed }); else rooms_.delete(days[0]); }, true); }

      else if (r < upTo[2]) { const [kind, item] = what(), long = between(10, 120, 5), set_ = Date.now(); if (minute + long < 1430 && !state.private.running) { minute += long; step(`focus ${long} min on ${item}`, () => { const was = logged(), days = partOf(today()), room = rooms_.get(days[0]), load = loadOf({ kind, item }) ?? '', left = total(days.map(d => measured(state.private, false).get(load)?.[d] || 0)) - total(blocks().filter(x => answered(x) && days.includes(x.date) && (loadOf(x) ?? '') === load).map(x => x.mins + (x.in || 0))) - total(state.private.ran.filter(x => days.includes(ranAt(x).date) && (loadOf(x) ?? '') === load).map(x => Math.round((x.until - x.set) / 60000)));
          set({ ...state.private, running: { kind, id: item, set: set_, until: set_ + long * 60000 } }); go(today(), minute); const w = worked(); edit({ private: d => { w.put(d); d.running = null; } }, 'Put aside.'); undoing = null;
          const x = state.private.ran.find(y => y.id === String(set_)), by = logged() - was; if (!x || Math.round((x.until - x.set) / 60000) !== long || by + (x.in || 0) !== long) fault('a focus time counts once: added, or in the typed hours', [long, by, x]);
          if (room?.full && left >= long && x && insideOf(ranAt(x), { date: today(), time: '24:00' }) === long && by) fault('a focus time within typed hours is not added again', [long, by, left, x]); }, true); } }

      else if (r < upTo[3] && asks.length) { const b = pick(asks), h = rnd(5); open(b); step(h === 4 ? `no ${show_(b)}` : h === 3 ? `other ${show_(b)}` : `yes ${show_(b)}`, () => h === 4 ? answerBlock(b.id, 0, {}, true) : answerBlock(b.id, h === 3 ? figureAt(b, between(15, 240, 15)) : figureOf(b))); }
      else if (r < upTo[4] && done.length) { const b = pick(done), f = figureAt(b, between(0, 240, 15)); told(b); early(b); step(`figure ${f} for ${show_(b)}`, () => { const c = blockChange(b.id, {}, f); edit({ private: c.private }, c.say, c.touched); }); }
      else if (r < upTo[5] && (done.length || ahead.length)) { const b = pick([...done, ...ahead]), to = chance(.4) ? { to: clockOf(Math.min(1435, minutes(b.from) + between(15, 240, 15))) } : { ...time(), ...(chance(.3) && { date: addDays(monday, day + rnd(5 - day)) }) }; early(b); step(`move ${show_(b)} to ${to.date?.slice(5) || ''} ${to.from || ''}-${to.to}`, () => { const all = allOf(b), sum = (b.mins || 0) + (b.had || 0), no = notWorked(b), plan = answered(b) ? undefined : b.plan, was_ = logged(); moveBlock(b.id, to); if (error) return; const x = block(b.id);
          if (Object.keys(to).some(k => x[k] !== to[k]) || x.item !== b.item) fault('an entry is where it was moved to', [show_(b), to, show_(x)]);
          if (!answered(b) && (answered(x) || wantOf(x) !== (plan ?? minsOf(x)))) fault('a plan stays when its entry is moved', [show_(b), show_(x)]);
          if (answered(b) && Object.keys(to).every(k => b[k] === to[k])) { if (show_(x) !== show_(b)) fault('moved to where it is, nothing changes', [show_(b), show_(x)]); }
          else if (answered(b) && answered(x)) { const m = measuredIn({ ...x, told: x.told || 0 }), want = no ? m : Math.max(all ? minsOf(x) : sum, m); if (Math.abs(x.mins + (x.had || 0) - want) > state.private.ran.length) fault('a figure follows the time only if it was all of it', [show_(b), show_(x), want]);
            // What was typed after an answer stands wherever its entry goes, with nothing else for the same work on these days. One that
            // was answered later can change the week, such as by reaching into the evening. But the notice says so, and only then.
            const load = y => loadOf(y) || y.item, beside = y => [b.date, x.date].includes(y.date) && load(y) === load(b), alone = !blocks().some(y => y.id !== b.id && answered(y) && beside(y)) && ![...state.private.ran, ...(state.private.running ? [state.private.running] : [])].some(y => [y.set, y.until].some(at => beside({ kind: y.kind, item: y.item || y.id, date: zoned(at).date })));
            const by = logged() - was_, same = x.mins + (x.had || 0) === sum; if (alone && !no && same && !isSince(b) && partOf(b.date)[0] === partOf(x.date)[0] && Math.abs(by) > 1) fault('an entry that is moved alone, with the same figure, leaves what was typed after its answer', [show_(b), show_(x), by]);
            if (!state.private.running && (Math.abs(by) >= 3 && Math.abs(by - x.mins - (x.had || 0) + sum) >= 3) !== /By week has/.test(saying)) fault('what changes By week besides the figure is said, and nothing else', [show_(b), show_(x), by, saying]);
            // And back again, only to see where it would end. A figure that is as long as the entry by now follows its time from then on.
            if (alone && !no && same && !isSince(b) && allOf(b) === allOf(x)) { const { from, to, date } = b, end = blockChange(b.id, { from, to, date }).after, y = end.blocks.find(z => z.id === b.id); if (Math.abs(logged(end) - was_) > 1 || y.mins !== b.mins || (y.in || 0) !== (b.in || 0)) fault('there and back an entry has what it had', [show_(b), show_(x), show_(y), logged(end) - was_]); } } }); }

      else if (done.length || ahead.length) { const b = pick([...done, ...ahead]); early(b); step(`remove ${show_(b)}`, () => dropBlock(b.id)); }
    }
  }

  // ---------- a month that is planned ahead ----------
  // The rules for the plan of a month, whatever was done before. The owner's figures are in private.plans.
  function planRules(what, month) {
    const p = monthPlan(month), { rows } = p, own = (r, w) => state.private.plans[w.days[0]]?.[r.id], later = p.weeks.filter(w => !w.past && !w.now && w.span), now = p.week?.span ? p.week : null, all = now ? [now, ...later] : later;
    const mine = rows.some(r => all.some(w => own(r, w) !== undefined)), loose = mine ? 1 : 31, plan = (r, w) => w === now ? r.soon : r.plan[w.at], figures = () => [what, rows.map(r => `${r.id} ${[r.hours, r.used, ...all.map(w => `${own(r, w) ?? ''}/${Math.round(r.placed[w.at])}/${Math.round(plan(r, w) * 10) / 10}`), Math.round(r.lapse)].join(' ')}`), all.map(w => [w.days[0], w.span, w.left, w.kept])];   // loose: the page by itself plans in half hours
    const fine = n => Number.isFinite(n) && n > -.01, text = monthText(p);
    if (!rows.every(r => [r.used, r.soon, r.planned, r.lapse, ...later.map(w => r.plan[w.at]), ...(now ? [r.goal] : [])].every(fine)) || !all.every(w => fine(w.kept)) || !fine(p.free) || /NaN|Infinity|-\d/.test(text)) return fault('every figure of a plan is a number, and none is below nothing', [...figures(), text]);
    for (const r of rows) {
      if (Math.abs(r.used + r.planned + r.lapse - Math.max(r.hours, r.used + r.planned)) > 1) fault('used, planned and lapsing make the hours', [r.id, ...figures()]);
      for (const w of later) { const least = Math.max(own(r, w) ?? 0, r.placed[w.at]); if (own(r, w) === undefined ? plan(r, w) < least - .5 : Math.abs(plan(r, w) - least) > .5) fault('a figure of the owner stands, or what is scheduled if that is more', [r.id, w.days[0], ...figures()]); }
    }
    for (const w of later) { const firm = w.kept + total(rows.map(r => Math.max(own(r, w) ?? 0, r.placed[w.at]))), sum = w.kept + total(rows.map(r => plan(r, w))); if (sum > Math.max(w.span, firm) + loose) fault('the page fills no week beyond its time', [w.days[0], sum, ...figures()]); if (Math.abs((w.plan ?? sum) - sum) > .5 || (w.beyond >= 3) !== (firm - w.span >= 3)) fault('a total is the sum of its week, and warns only of what the owner did', [w.days[0], sum, firm, w.plan, w.beyond, ...figures()]); }
    if (now) { const firm = total(rows.map(r => r.placed[now.at])), sum = total(rows.map(r => r.soon)); if (sum > Math.max(0, now.left - now.kept, firm) + loose) fault('no more is asked of this week than it has left', [sum, ...figures()]); }
    if (p.hours && !p.over && p.span && p.hours - p.used >= 3) {
      const lapse = total(rows.map(r => r.lapse)), more = total(p.weeks.map(w => w.past || w.now ? 0 : w.beyond || 0)), planned = p.weeks.some(w => own({ id: 'rest' }, w) !== undefined || rows.some(r => own(r, w) !== undefined));
      if (/it all fits/.test(text) !== (lapse < 3 && !p.beyond)) fault('"it all fits" is true', [text, ...figures()]);
      if (lapse >= 3 ? !text.includes(` ${hrs(lapse)} h will lapse`) : / will lapse[.,]/.test(text)) fault('the hours that lapse are the ones that are said', [text, lapse, ...figures()]);
      if (p.beyond ? !text.includes(` ${hrs(p.beyond)} h more are planned than the weeks have`) : p.free >= 30 && lapse < 3 && !text.includes(` ${hrs(p.free)} h to spare`)) fault('the time to spare, or that is missing, is the one that is said', [text, p.beyond, p.free, ...figures()]);
      if (planned && Math.abs(p.beyond - more) > .5) fault('in a month with a figure of the owner a week that is too full is said, until its end', [text, p.beyond, more, ...figures()]);
    }
    // Before a month begins all those the owner left to the page are treated alike: they get the same share of
    // their hours, and the same part of each week that has room.
    if (mine && !now && rows.every(r => !r.used)) {
      const open = rows.filter(r => r.hours && !total(r.placed) && all.every(w => own(r, w) === undefined)), share = r => r.planned / r.hours, time = w => w.span - w.kept - total(rows.map(r => own(r, w) === undefined ? 0 : Math.max(own(r, w), r.placed[w.at]))), roomy = all.filter(w => time(w) > 0 && w.span - w.kept - total(rows.map(r => plan(r, w))) > 60);
      if (open.some(r => open.some(s => (share(r) - share(s)) * r.hours > 31))) fault('all get the same share of their hours', [open.map(r => [r.id, Math.round(share(r) * 100)]), ...figures()]);
      if (open.some(r => roomy.some(v => roomy.some(w => (plan(r, v) / time(v) - plan(r, w) / time(w)) * Math.min(time(v), time(w)) > 61)))) fault('the weeks are filled evenly', [roomy.map(w => [w.days[0], time(w)]), ...figures()]);
    }
    if (mine) {
      const firm = rows.map(r => all.map(w => w === now && own(r, w) !== undefined ? r.soon : Math.max(own(r, w) ?? 0, r.placed[w.at]))), room = all.map((w, k) => Math.max(0, (w === now ? Math.max(0, w.left - w.kept) : w.span - w.kept) - total(firm.map(row => row[k])))), need = rows.map((r, i) => Math.max(0, r.hours - r.used - total(firm[i]) - (r.planned - total(all.map(w => plan(r, w))))));   // in a week without time only what is scheduled there is planned
      const best = mostThatFits(need, room, rows.map(r => all.map(w => own(r, w) === undefined))), done = total(rows.map((r, i) => total(all.map((w, k) => plan(r, w) - firm[i][k])))); if (best - done > 1) fault('nothing lapses that has room', [best, done, ...figures()]);
    }
  }
  function plannedMonth(n) {
    const month = '2027-01', ids = ['pkg', 'trk', 'a3', 'a4', 'a5'].slice(0, 2 + rnd(4)), names = ['Packaging', 'Tracking', 'Labels', 'Returns', 'Boxes'], name = id => names[ids.indexOf(id)] || 'Everything else';
    begin('2027-01-04'); trace = []; saying = error = ''; undoing = null; cut.clear(); short.clear(); lowered.clear(); typedEver = false; rooms_.clear();
    { const p = structuredClone(state.private), span = total(daysOf(month).map(normOf)), cap = span * pick([.5, .8, 1, 1, 1, 1.2, 1.6]), parts = ids.map(() => 1 + rnd(9)), unit = pick([30, 30, 60, 6]); p.cats = Object.fromEntries(ids.map((id, i) => [names[i].toLowerCase(), { name: names[i], hue: i }])); p.assignments = ids.map((id, i) => ({ id, cat: names[i].toLowerCase(), note: '', hours: { [month]: chance(.06) ? 0 : Math.round(cap * parts[i] / total(parts) / unit) * unit }, log: {} })); set(p); }
    let date = pick(['2026-12-30', '2027-01-01', '2027-01-03', '2027-01-04', '2027-01-08', '2027-01-13']), minute = between(420, 1200, 5), id = 0, goals = null;
    // While one works, the goal of the week stays. Anything else may move it, and scheduled work that is done does.
    const steady = () => { const p = monthPlan(month), owned = p.weeks.some(w => p.rows.some(r => state.private.plans[w.days[0]]?.[r.id] !== undefined)), calm = p.week?.span && !state.private.tasks.some(t => t.deadline) && !blocks().some(b => p.week.days.includes(b.date) || (!owned && !answered(b))); return calm ? { week: p.week.days[0], by: Object.fromEntries(p.rows.map(r => [r.id, r.goal])) } : null; };
    const after = work => { const now = steady(); if (work && goals && now && goals.week === now.week && Object.entries(goals.by).some(([x, goal]) => x in now.by && Math.abs(now.by[x] - goal) > .5)) fault('the goal of a week stays while one works on it', [goals, now]); goals = now; planRules(trace.at(-1) || 'the start', month); if (chance(.15)) { const bad = addsUp(month); if (bad.length) fault('By week adds up', [trace.at(-1), month, bad[0]]); } };
    const act = (what, run, typed, work) => { step(what, run, typed); after(work); };
    // Time passes. From Sunday to Monday nothing may change: the goals are what Sunday showed for that week.
    const pass = (to, mins) => {
      while (weekStart(to) > weekStart(date)) {
        const sunday = weekEnd(date), monday = addDays(sunday, 1); go(sunday, 1390); const was = monthPlan(month), w = was.weeks.find(x => x.days[0] === monday); go(monday, 300); const is = monthPlan(month); date = monday;
        const late = state.private.tasks.some(t => t.deadline && !t.done && t.deadline < monday);   // what is late moves on into the week that begins

        if (w?.span && is.week?.span && !late) for (const r of is.rows) { const planned = was.rows.find(x => x.id === r.id)?.plan[w.at] ?? 0; if (Math.abs(r.goal - planned) > 31 || (!w.beyond && Math.abs(r.soon - Math.max(0, r.goal - r.by[is.week.at])) > 31)) fault('on Monday a week is as Sunday showed it', [r.id, monday, planned, r.goal, r.soon]); }
      }
      date = to; minute = mins; go(date, minute);
    };
    go(date, minute); goals = steady(); after(false);
    for (let k = 0, most = 8 + rnd(14); k < most; k++) {
      if (chance(.6)) { const on = addDays(date, pick([0, 0, 1, 1, 2, 3, 5])), later = on === date ? minute + between(15, 300, 5) : between(400, 1260, 5); if (monthOf(on) > month) break; if (later < 1380) { pass(on, later); after(true); } }
      const p = monthPlan(month), coming = p.weeks.filter(w => w.days[0] > date && w.span), target = pick([...p.rows.map(x => x.id), ...p.rows.map(x => x.id), '']), r = rnd(100), row = p.rows.find(x => x.id === target), here = partOf(date), item = target && { kind: 'assignment', id: target, text: name(target) };
      if (r < 42 && coming.length) { const w = pick(coming), faint = Math.round(target ? row?.plan[w.at] ?? 0 : w.kept), mins = pick([undefined, 0, faint, between(30, 1500, 30), between(30, 900, 30), between(5, 900, 5)]); act(`plan ${mins ?? 'nothing'} for ${target || 'everything else'} from ${w.days[0].slice(5)}`, () => {
        const others = () => Object.entries(state.private.plans).flatMap(([day, by]) => Object.entries(by).filter(([id]) => day !== w.days[0] || id !== (target || 'rest')).map(([id, m]) => `${day} ${id} ${m}`)).sort().join(', '), before = others(), no = setPlan(target, w, mins, name(target)); if (no) error = no;
        const has = state.private.plans[w.days[0]]?.[target || 'rest']; if (!no && (mins === undefined ? has !== undefined : hrs(has ?? -99) !== hrs(mins))) fault('a figure that is planned is kept', [target, w.days[0], mins, has]); if (others() !== before) fault('no other figure changes with it', [target, w.days[0], mins, before, others()]); }); }
      else if (r < 56 && monthOf(date) === month) { const mins = pick([Math.round(target ? row?.goal || 0 : 0), between(0, 1200, 30), between(0, 700, 5)]); act(`type ${mins} for ${target || 'everything else'}`, () => { const was = state.private, no = setWeek(target, here, mins, name(target)); if (no) error = no; else if (state.private !== was) typedEver = true; }, true, true); }
      else if (r < 64 && item && monthOf(date) === month) act(`did on ${target}`, () => { addWork({ item, mins: between(10, 300, 5), day: date }); undoing = null; }, true, true);
      else if (r < 78) { const from = between(420, 1020, 15), on = addDays(date, rnd(12)), [kind, item_, text] = pick([['assignment', pick(ids), ''], ['assignment', pick(ids), ''], ['task', 'part', 'Box plan'], ['task', 'free', 'Order a badge']]), b = withPlan({ id: `e${++id}`, date: on, from: clockOf(from), to: clockOf(from + pick([30, 60, 120, 240, 360])), kind, item: item_, text }, chance(.25) ? between(15, 300, 15) : undefined); if (monthOf(on) === month) act(`schedule ${show_(b)}`, () => edit({ private: d => { d.blocks.push(b); } }, 'Scheduled.', [['private', 'blocks', b.id]])); }
      else if (r < 87) { const asks = blocks().filter(asksFor); if (asks.length) { const b = pick(asks), no = chance(.2); act(`${no ? 'no' : 'yes'} ${show_(b)}`, () => no ? answerBlock(b.id, 0, {}, true) : answerBlock(b.id, figureOf(b))); } }
      else if (r < 92) { const from = addDays(date, rnd(14)), free = chance(.3); act(free ? 'no leave' : `leave from ${from.slice(5)}`, () => { const q = structuredClone(state.profile); q.daysOff = free ? [] : [{ id: 'off', from, to: addDays(from, rnd(7)), label: 'Leave' }]; state = { ...state, profile: q, days: new Map() }; rooms_.clear(); }); }
      else if (r < 96 && item) { const hours = between(0, 4800, 30); act(`${target} has ${hours} this month`, () => { const d = structuredClone(state.private); d.assignments.find(a => a.id === target).hours[month] = hours; set(d); }); }
      else { const has = state.private.tasks.some(t => t.id === 'due'), by = addDays(date, 1 + rnd(15)); act(has ? 'the deadline is gone' : `a task by ${by.slice(5)}`, () => { const d = structuredClone(state.private); d.tasks = d.tasks.filter(t => t.id !== 'due'); if (!has) d.tasks.push({ id: 'due', text: 'Talk', due: '', deadline: by, effort: between(60, 1500, 30), done: '', log: {}, ...(chance(.3) && { cat: 'packaging' }) }); set(d); }); }
    }
  }

  // Runs weeks for so many seconds and says how many there were and what was found. from: the number of the
  // first, to: the one after the last.
  // before: the weeks as they were before there were kinds (2), or before there were two tasks (1).
  window.randomWeeks = (seed_, from, to, seconds, before = 0) => {
    known = before === 1; kind_ = !before && Object.values(KINDS)[Math.floor(seed_ % 100 / 3)] || {}; const kept = state, end = performance.now() + seconds * 1000; let n = from, steps = 0;
    for (const name of Object.keys(stand)) { real[name] = window[name]; window[name] = stand[name]; }
    try { for (; n < to && performance.now() < end; n++) { seed = Math.imul(seed_, 1000003) + n | 0; try { if (kind_.planned) plannedMonth(n); else week(n); } catch (e) { fault('nothing breaks', [e.stack?.slice(0, 500)]); } steps += trace.length; for (const f of faults.values()) { f.week ??= n; f.seed ??= seed_; } } }
    finally { for (const name of Object.keys(stand)) window[name] = real[name]; state = kept; }
    return { next: n, steps, counts, faults: [...faults.values()] };
  };
  // Weeks in which a fault was found once, by seed and number. They belong to the normal checks (known), so
  // that it does not come back unseen until the next release. If the choice of steps above is changed they
  // are other weeks, no better than any: then these can go, and new ones come when something is found.
  const KNOWN = [[1999412100, 10918], [1999412100, 11332], [1999412100, 6925], [1999412101, 11585], [1999412101, 1989], [1999412101, 4819], [1999412101, 8077], [1999412102, 11313], [1999412102, 2865], [1999412103, 3356], [1999412103, 7172], [1999412104, 11096], [1999412105, 11318], [1999412105, 4113], [1999412105, 8503], [1999412106, 6853], [1999412106, 8522], [1999412107, 1261], [1999412107, 7408], [1999412108, 7726], [1999412109, 229], [1999412110, 871], [1999412110, 9909], [1999412111, 9763], [1999412112, 10638], [1999412112, 4145], [1999412112, 873], [1999412114, 5533], [1999412115, 7303], [1999412115, 9222], [1999412116, 1530], [1999412116, 4314], [1999412117, 1883], [1999412117, 9435], [1010357900, 3181], [1010357901, 6495], [1010357903, 11242], [1010357904, 8106], [1010357905, 9872], [1010357906, 3925], [1010357906, 90], [1010357909, 11058], [1010357910, 7315], [1010357912, 2783], [1010357913, 11124], [1010357917, 11992], [1390604400, 10474], [1390604401, 5080], [1390604407, 11788], [1390604413, 4516], [1390604414, 2094], [1390604417, 2929], [1611007409, 3256], [1611007409, 489], [1611007413, 9457], [180716504, 5467], [180716506, 11258], [181626204, 6860], [470570205, 9620], [470570214, 3679], [471493412, 11945]];
  const LATER = [[302421100, 2420], [302421110, 9856], [302421111, 11981], [303187901, 643], [303187911, 3558], [303187912, 8771], [303187913, 7878], [303187914, 11070], [303187917, 7141], [655948114, 801], [656817313, 4974], [656817308, 7502]];   // since there are two tasks of an assignment
  const KINDS_ = [[966787013, 411], [966787015, 7425], [1549665216, 1782], [1218, 450], [1212, 182], [307377317, 7098], [307377318, 11959], [307377320, 6148], [308206718, 7374], [308206720, 2345], [8831123, 13], [9921, 608], [9922, 554], [526959205, 1610], [835644103, 10375]];   // since there are kinds of weeks
  window.knownWeeks = () => { let last, weeks = 0; [KINDS_, KNOWN, LATER].forEach((list, before) => { for (const [seed_, n] of list) { last = randomWeeks(seed_, n, n + 1, 60, before); weeks++; } }); return { ...last, weeks }; };
})();
