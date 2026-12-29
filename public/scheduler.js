// Arranges voted restaurants into meal slots. Pure functions, shared by the page and the tests.
//
// The party holds at most two dinners a night, and everyone there that night joins one of them.
// Once the sittings are chosen, each person's best plan is a small matching problem (restaurant ->
// sitting) that is solved exactly. Choosing the sittings is a search: add whichever helps most,
// then repeatedly take a few away and refill, keeping anything better. It is seeded, so every phone
// works out the same plan.

// The party isn't booking lunches. To bring them back, add 'lunch' here and to the add form.
export const MEALS = ['breakfast', 'dinner'];
export const WANT = 1;
export const MUST = 3;
export const NO = -1;
export const HECK_NO = -2; // a code, not a score: see points()
export const DINNER_GROUPS = 2;

// What a vote is worth. No and heck no count the same, but heck no also rules the place out.
export const points = vote => (vote === HECK_NO ? NO : vote || 0);

export function tripDays(start, end) {
  const days = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

export function formatDay(date, weekday = true) {
  return new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: weekday ? 'short' : undefined, month: 'short', day: 'numeric' });
}

export function formatRange(start, end) {
  return start === end ? formatDay(start, false) : `${formatDay(start, false)} – ${formatDay(end, false)}`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// What a group needs, in words.
export function groupNeeds({ minParty, minAdults }) {
  const size = Math.max(minParty, minAdults);
  const needs = [size > minAdults && `${size} people`, minAdults && plural(minAdults, 'adult')].filter(Boolean).join(', including ');
  return `at least ${needs}, or everyone there on days with fewer`;
}

// The meals someone would go to a restaurant for: their picks, or everything it serves.
export function mealsFor(meals, personId, restaurant) {
  const picked = restaurant.meals.filter(m => meals?.[personId]?.[restaurant.id]?.includes(m));
  return picked.length ? picked : restaurant.meals;
}

export function buildSchedule({ people, restaurants, votes, meals = {}, maxPerDay = 2, minParty = 1, minAdults = 0 }) {
  const byId = new Map(restaurants.map(r => [r.id, r]));
  const wanted = new Map(); // restaurant id -> [{ person, value, meals }], for Want and Must only
  const totals = new Map(); // restaurant id -> points
  for (const person of people) {
    for (const [rid, value] of Object.entries(votes[person.id] || {})) {
      if (!byId.has(rid) || !value) continue;
      totals.set(rid, (totals.get(rid) || 0) + points(value));
      if (value < 0) continue;
      if (!wanted.has(rid)) wanted.set(rid, []);
      wanted.get(rid).push({ person, value, meals: mealsFor(meals, person.id, byId.get(rid)) });
    }
  }
  const score = rid => totals.get(rid) || 0;
  const ranked = [...totals.keys()].sort((a, b) =>
    score(b) - score(a) || byId.get(a).meals.length - byId.get(b).meals.length || byId.get(a).name.localeCompare(byId.get(b).name));

  const sittings = arrange({ people, byId, wanted, votes, ranked, maxPerDay, minParty, minAdults });
  for (const rid of ranked) if (byId.get(rid).repeat) goAgain({ rid, sittings, people, votes, wanted, byId, maxPerDay, minParty, minAdults });
  sittings.sort((a, b) => a.date.localeCompare(b.date) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal) || b.people.length - a.people.length || a.restaurantId.localeCompare(b.restaurantId));
  return { sittings, alerts: findAlerts({ people, byId, wanted, votes, ranked, sittings, maxPerDay, minParty, minAdults }), ranked, score };
}

const BIG = 10000; // one more must-do beats any number of points
const worth = value => (value === MUST ? BIG : 0) + points(value);

function arrange({ people, byId, wanted, votes, ranked, maxPerDay, minParty, minAdults }) {
  // Numbered for speed: this runs on phones. A slot is a date's breakfast (even) or dinner (odd).
  const dates = [...new Set(people.flatMap(p => tripDays(p.start, p.end)))].sort();
  const slotOf = (date, meal) => dates.indexOf(date) * 2 + (meal === 'dinner' ? 1 : 0);
  const isDinner = slot => slot % 2 === 1;
  const places = ranked.filter(rid => wanted.has(rid));
  const areas = places.map(rid => byId.get(rid).area);
  const offers = Array.from({ length: dates.length * 2 }, () => []); // slot -> numbers of places
  // With one meal a day, a day's breakfast and dinner compete for the same spot in the plan.
  const spotOf = offers.map((_, slot) => (maxPerDay === 1 ? slot >> 1 : slot));

  const guests = people.map(person => {
    const days = tripDays(person.start, person.end);
    const mine = votes[person.id] || {};
    return {
      person,
      nights: days.map(d => slotOf(d, 'dinner')),
      vote: places.map(rid => mine[rid] || 0),
      picks: places.map((rid, r) => ({ r, fan: wanted.get(rid).find(v => v.person === person) })).filter(x => x.fan)
        .map(({ r, fan }) => ({ r, worth: worth(fan.value), slots: days.flatMap(d => fan.meals.map(m => slotOf(d, m))) }))
        .sort((a, b) => b.worth - a.worth),
    };
  });

  const heldBy = new Array(offers.length).fill(null), heldAt = new Int32Array(offers.length); // spot -> pick, slot
  const seen = new Int32Array(offers.length);
  let stamp = 0;
  function fit(pick) {
    for (const slot of pick.slots) {
      const spot = spotOf[slot];
      if (seen[spot] === stamp || !offers[slot].includes(pick.r)) continue;
      seen[spot] = stamp;
      if (!heldBy[spot] || fit(heldBy[spot])) { heldBy[spot] = pick; heldAt[spot] = slot; return true; }
    }
    return false;
  }

  // One person's best plan from the sittings on offer. Taking picks best first and rearranging to
  // fit each one in gives the most must-dos, then the most wants.
  function planFor(guest, prefer) {
    heldBy.fill(null);
    let total = 0, best = 0; // best: the most valuable pick left out
    const been = [];
    for (const pick of guest.picks) {
      stamp++;
      if (fit(pick)) { total += pick.worth; been.push(pick.r); } else best ||= pick.worth;
    }
    const openAt = slot => offers[slot].filter(r => !been.includes(r) && guest.vote[r] !== HECK_NO);
    const cost = r => (guest.vote[r] === NO ? 1 : 0);
    // A free night whose only dinners are places they said no to: have one of their picks then instead,
    // if that leaves a better night free.
    const isBad = slot => { const open = openAt(slot); return !heldBy[spotOf[slot]] && open.length > 0 && open.every(cost); };
    for (const slot of guest.nights) {
      if (!isBad(slot)) continue;
      for (let spot = 0; spot < heldBy.length; spot++) {
        const pick = heldBy[spot], from = heldAt[spot];
        const to = pick && pick.slots.find(x => spotOf[x] === spotOf[slot] && offers[x].includes(pick.r));
        if (to === undefined || to === null) continue;
        heldBy[spot] = null;
        if (!isBad(from | 1)) { heldBy[spotOf[to]] = pick; heldAt[spotOf[to]] = to; break; }
        heldBy[spot] = pick;
      }
    }
    const seats = [];
    for (let spot = 0; spot < heldBy.length; spot++) if (heldBy[spot]) seats.push({ slot: heldAt[spot], r: heldBy[spot].r, extra: false });
    // Everyone joins a dinner on nights there is one, unless it's a heck no or a repeat visit.
    // Least choice first, so an open night doesn't use up the only place left for another.
    const forced = [];
    const free = guest.nights.filter(slot => offers[slot].length && !heldBy[spotOf[slot]])
      .map(slot => [openAt(slot).length, slot]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [, slot] of free) {
      const open = openAt(slot);
      if (!open.length) continue;
      const r = open.reduce((a, b) => (cost(a) - cost(b) || (prefer ? prefer(slot, b) - prefer(slot, a) : 0)) > 0 ? b : a);
      if (cost(r)) { forced.push(slot); total -= 1; }
      been.push(r);
      seats.push({ slot, r, extra: true });
    }
    // A nudge toward breakfast and dinner in the same area.
    for (const a of seats) {
      if (!isDinner(a.slot) && seats.some(b => b.slot === a.slot + 1 && areas[b.r] === areas[a.r])) total += 0.0001;
    }
    return { total, best, forced, seats, been };
  }

  const plans = guests.map(g => planFor(g));
  const present = offers.map((_, slot) => guests.flatMap((g, i) => (g.nights.includes(slot | 1) ? [i] : [])));

  // On days with fewer people or adults than the minimum, whoever is there is enough.
  const grownUp = people.map(isAdult);
  const adultsIn = who => who.filter(i => grownUp[i]).length;
  const least = present.map(who => Math.min(minParty, who.length));
  const leastAdults = present.map(who => Math.min(minAdults, adultsIn(who)));
  const limited = minParty > 1 || minAdults > 0;

  // Every sitting that someone wants, with the people who want it. Each costs a little, so people
  // share one when it makes no difference to anybody.
  const candidates = [];
  offers.forEach((_, slot) => places.forEach((_rid, r) => {
    const fans = present[slot].filter(i => guests[i].picks.some(p => p.r === r && p.slots.includes(slot)));
    const able = isDinner(slot) ? present[slot].filter(i => guests[i].vote[r] !== HECK_NO) : fans;
    if (fans.length && able.length >= least[slot] && adultsIn(able) >= leastAdults[slot]) candidates.push({ slot, r, fans, affected: isDinner(slot) ? present[slot] : fans, price: isDinner(slot) ? 0.007 : 0.01 });
  }));
  const isOn = c => offers[c.slot].includes(c.r);
  const put = c => { offers[c.slot] = [...offers[c.slot], c.r]; };
  const drop = c => { offers[c.slot] = offers[c.slot].filter(r => r !== c.r); };

  // How many more people the offered sittings need to reach the minimum party size. Someone with no
  // preference between a night's two dinners can make up the numbers at either.
  const canMove = (i, slot, from, to) => to !== from && !plans[i].been.includes(to) && guests[i].vote[to] !== HECK_NO
    && (guests[i].vote[to] === NO) === (guests[i].vote[from] === NO);
  const size = offers.length * places.length;
  const heads = new Int32Array(size), adults = new Int32Array(size); // slot and place -> people settled there
  const floaters = new Int32Array(offers.length), adultFloaters = new Int32Array(offers.length);
  function shortfall() {
    if (!limited) return 0;
    for (const counts of [heads, adults, floaters, adultFloaters]) counts.fill(0);
    plans.forEach((plan, i) => {
      for (const { slot, r, extra } of plan.seats) {
        const floats = extra && offers[slot].some(to => canMove(i, slot, r, to));
        const at = floats ? slot : slot * places.length + r;
        (floats ? floaters : heads)[at]++;
        if (grownUp[i]) (floats ? adultFloaters : adults)[at]++;
      }
    });
    let short = 0;
    offers.forEach((list, slot) => {
      // Adults who fill an adult's place count toward the size too.
      let needAdults = 0, needMore = 0;
      for (const r of list) {
        const at = slot * places.length + r;
        const missing = Math.max(0, leastAdults[slot] - adults[at]);
        needAdults += missing;
        needMore += Math.max(0, least[slot] - heads[at] - missing);
      }
      const used = Math.min(needAdults, adultFloaters[slot]);
      short += needAdults - used + Math.max(0, needMore - (floaters[slot] - used));
    });
    return short;
  }
  let short = 0;
  // What the change just made to the sittings gains. Leaving a group too small outweighs everything.
  const gainFor = (c, who, atLeast) => {
    const next = who.map(i => planFor(guests[i]));
    const gain = next.reduce((n, plan, k) => n + plan.total - plans[who[k]].total, 0);
    if (!limited || (!short && gain <= atLeast)) return gain;
    const before = who.map(i => plans[i]);
    who.forEach((i, k) => { plans[i] = next[k]; });
    const after = shortfall();
    who.forEach((i, k) => { plans[i] = before[k]; });
    return gain - (after - short) * 1e9;
  };
  const update = who => { who.forEach(i => { plans[i] = planFor(guests[i]); }); short = shortfall(); };

  function fill(noise) {
    for (;;) {
      const open = [];
      for (const c of candidates) {
        if (isOn(c) || (isDinner(c.slot) && offers[c.slot].length >= DINNER_GROUPS)) continue;
        // No one can gain more than their best pick still left out, or a dinner they said no to.
        let bound = 0;
        for (const i of c.fans) bound += plans[i].best;
        if (isDinner(c.slot)) for (const i of c.affected) bound += plans[i].forced.length;
        if (bound > 0) open.push({ c, bound, luck: 1 + noise() });
      }
      open.sort((a, b) => b.bound * b.luck - a.bound * a.luck);
      let choice = null, value = 0;
      for (const { c, bound, luck } of open) {
        if (bound * luck <= value) break;
        // Only people who'd notice: fans, those there against their wishes, and those who'd have to go.
        const who = isDinner(c.slot) && !limited ? c.affected.filter(i => c.fans.includes(i) || plans[i].forced.length || guests[i].vote[c.r] === NO) : c.affected;
        put(c);
        const gain = (gainFor(c, who, value / luck + c.price) - c.price) * luck;
        drop(c);
        if (gain > value) { choice = c; value = gain; }
      }
      if (!choice) break;
      put(choice);
      update(choice.affected);
    }
    // Take away anything that turned out not to help.
    for (const c of candidates) {
      if (!isOn(c)) continue;
      drop(c);
      if (gainFor(c, c.affected, -c.price) + c.price > 1e-9) update(c.affected); else put(c);
    }
  }

  const value = () => plans.reduce((n, plan) => n + plan.total, 0) - candidates.reduce((n, c) => n + (isOn(c) ? c.price : 0), 0);
  const random = seeded(1);
  const shuffle = list => list.map(x => [random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  fill(() => 0);
  let best = value();
  const rounds = Math.max(15, Math.min(150, Math.round(1500 / (people.length || 1))));
  for (let round = 0; round < rounds; round++) {
    const kept = [[...offers], [...plans], guests.map(g => g.picks)];
    const on = candidates.filter(isOn);
    if (!on.length) break;
    // Clear a night, a restaurant, or a few at random, then refill.
    const near = on[Math.floor(random() * on.length)];
    const count = 1 + Math.floor(random() * 4);
    const kind = random();
    const gone = kind < 0.35 ? on.filter(c => c.slot >> 1 === near.slot >> 1)
      : kind < 0.5 ? on.filter(c => c.r === near.r)
        : on.map(c => [random(), c]).sort((a, b) => a[0] - b[0]).slice(0, count).map(x => x[1]);
    gone.forEach(drop);
    // Someone with two equally good options may be needed at the other one to make up a group.
    const swayed = limited ? guests.flatMap((g, i) => (g.picks.length && random() < 0.4 ? [i] : [])) : [];
    for (const i of swayed) {
      guests[i].picks = shuffle(guests[i].picks).sort((a, b) => b.worth - a.worth).map(pick => ({ ...pick, slots: shuffle(pick.slots) }));
    }
    update([...new Set([...gone.flatMap(c => c.affected), ...swayed])]);
    fill(() => random() * 0.6);
    const now = value();
    if (!short && now >= best - 1e-9) { best = now; continue; }
    kept[0].forEach((list, slot) => { offers[slot] = list; });
    kept[1].forEach((plan, i) => { plans[i] = plan; });
    kept[2].forEach((picks, i) => { guests[i].picks = picks; });
    short = 0;
  }

  // Seat everyone. When someone has no preference between the two dinners, they go with their family,
  // or failing that with the bigger group, unless they're needed to make up the numbers at the other.
  const familyOf = people.map(p => p.family);
  function seat() {
    const tables = new Map();
    const table = (slot, r) => {
      const key = slot * places.length + r;
      if (!tables.has(key)) tables.set(key, { slot, r, who: [] });
      return tables.get(key).who;
    };
    const family = (i, who) => (familyOf[i] ? who.filter(k => k !== i && familyOf[k] === familyOf[i]).length : 0);
    plans.forEach((plan, i) => { for (const s of plan.seats) if (!s.extra) table(s.slot, s.r).push(i); });
    guests.forEach((guest, i) => {
      plans[i] = planFor(guest, (slot, r) => table(slot, r).length + 1000 * family(i, table(slot, r)));
      for (const s of plans[i].seats) if (s.extra) table(s.slot, s.r).push(i);
    });
    // Moves people over to a dinner until it has enough, as long as the one they leave is still allowed.
    const makeUp = (slot, to, enough, allowed) => {
      const there = table(slot, to);
      while (!enough(there)) {
        let move = null;
        for (const from of offers[slot]) {
          if (from === to) continue;
          const here = table(slot, from);
          for (const i of here) {
            const seat = plans[i].seats.find(s => s.slot === slot);
            if (!seat.extra || !canMove(i, slot, from, to) || !allowed(here.filter(k => k !== i), i)) continue;
            const pull = family(i, there) - family(i, here);
            if (!move || pull > move.pull) move = { i, seat, here, from, pull };
          }
        }
        if (!move) return;
        move.here.splice(move.here.indexOf(move.i), 1);
        there.push(move.i);
        move.seat.r = to;
        plans[move.i].been = plans[move.i].been.map(r => (r === move.from ? to : r));
      }
    };
    // Adults first, whatever that does to the sizes; then the sizes.
    offers.forEach((list, slot) => {
      const adultsOk = who => adultsIn(who) >= leastAdults[slot];
      const sizeOk = who => who.length >= least[slot];
      for (const to of list) makeUp(slot, to, adultsOk, (left, i) => grownUp[i] && adultsOk(left));
      for (const to of list) makeUp(slot, to, sizeOk, left => adultsOk(left) && sizeOk(left));
    });
    return [...tables.values()];
  }

  let tables = seat();
  // Moving people about can, rarely, leave a group short after all. Never plan one that is.
  for (;;) {
    const small = tables.filter(t => t.who.length && (t.who.length < least[t.slot] || adultsIn(t.who) < leastAdults[t.slot]));
    if (!small.length) break;
    small.sort((a, b) => a.who.length - b.who.length);
    drop(small[0]);
    update(guests.map((_, i) => i));
    tables = seat();
  }
  return tables.filter(t => t.who.length)
    .map(({ slot, r, who }) => ({ date: dates[slot >> 1], meal: isDinner(slot) ? 'dinner' : 'breakfast', restaurantId: places[r], people: who.map(i => people[i].id) }));
}

const isAdult = person => (person.age || 'adult') === 'adult';
const isThere = (person, date) => person.start <= date && date <= person.end;

// Whether these people are enough for a group, given everyone who is there that day.
function isEnough(group, there, { minParty, minAdults }) {
  return group.length >= Math.min(minParty, there.length)
    && group.filter(isAdult).length >= Math.min(minAdults, there.filter(isAdult).length);
}

// A place marked "repeat" can be visited on any number of days. Once everything else is settled, it
// fills the meals still open: breakfast for those who asked for it, dinner for everyone without one.
function goAgain({ rid, sittings, people, votes, wanted, byId, maxPerDay, minParty, minAdults }) {
  const fans = wanted.get(rid) || [];
  const dates = [...new Set(people.flatMap(p => tripDays(p.start, p.end)))].sort();
  for (const date of dates) {
    for (const meal of ['dinner', 'breakfast'].filter(m => byId.get(rid).meals.includes(m))) {
      const there = people.filter(p => isThere(p, date));
      const today = sittings.filter(s => s.date === date);
      const wants = p => fans.some(v => v.person === p && v.meals.includes(meal));
      const open = there.filter(p => {
        const mine = today.filter(s => s.people.includes(p.id));
        return mine.length < maxPerDay && !mine.some(s => s.meal === meal) && votes[p.id]?.[rid] !== HECK_NO && (meal === 'dinner' || wants(p));
      });
      const table = today.find(s => s.meal === meal && s.restaurantId === rid);
      if (table) { table.people.push(...open.map(p => p.id)); continue; }
      if (meal === 'dinner' && today.filter(s => s.meal === 'dinner').length >= DINNER_GROUPS) continue;
      if (open.some(wants) && isEnough(open, there, { minParty, minAdults })) sittings.push({ date, meal, restaurantId: rid, people: open.map(p => p.id) });
    }
  }
}

function findAlerts({ people, byId, wanted, votes, ranked, sittings, maxPerDay, minParty, minAdults }) {
  const alerts = [];
  const name = new Map(people.map(p => [p.id, p.name]));
  const got = new Set(sittings.flatMap(s => s.people.map(p => `${p}|${s.restaurantId}`)));

  // Why one place could never have had a group while this person is there. Empty if it could.
  const tooFew = (person, rid) => {
    const fans = wanted.get(rid);
    const mine = fans.find(v => v.person === person).meals;
    const days = tripDays(person.start, person.end);
    const could = meal => p => (meal === 'dinner' ? votes[p.id]?.[rid] !== HECK_NO : fans.some(v => v.person === p && v.meals.includes(meal)));
    const possible = mine.some(meal => days.some(date => {
      const there = people.filter(p => isThere(p, date));
      return isEnough(there.filter(could(meal)), there, { minParty, minAdults });
    }));
    if (possible) return '';
    const needs = `A group needs ${groupNeeds({ minParty, minAdults })}.`;
    if (mine.includes('dinner')) return `${byId.get(rid).name}: too many people said heck no, or aren't there on the same days. ${needs}`;
    const others = people.filter(p => p !== person && could('breakfast')(p) && days.some(d => isThere(p, d))).map(p => p.name);
    return `${byId.get(rid).name} is a breakfast pick, and breakfast is only for people who voted for it: ${[person.name, ...others].join(', ')}. ${needs}`;
  };

  for (const person of people) {
    const missed = level => ranked.filter(rid =>
      !got.has(`${person.id}|${rid}`) && wanted.get(rid)?.some(v => v.person.id === person.id && v.value === level));
    const musts = missed(MUST);
    if (musts.length) {
      const days = tripDays(person.start, person.end).length;
      const all = ranked.filter(rid => wanted.get(rid)?.some(v => v.person.id === person.id && v.value === MUST));
      const limits = MEALS.map(meal => {
        const only = all.filter(rid => wanted.get(rid).find(v => v.person.id === person.id).meals.join() === meal).length;
        return only > days ? `${only} must-dos are ${meal} only, but the trip has ${plural(days, meal)}.` : '';
      }).filter(Boolean);
      const reasons = musts.map(rid => tooFew(person, rid)).filter(Boolean);
      const room = days * Math.min(maxPerDay, MEALS.length);
      if (all.length > room) limits.unshift(`${plural(all.length, 'must-do')} picked, but there's room for ${plural(room, 'meal')} (${plural(days, 'day')}, ${maxPerDay} a day).`);
      alerts.push({
        level: 'error', personId: person.id,
        title: `${person.name} can't fit ${plural(musts.length, 'must-do')}`,
        detail: [`Left out: ${musts.map(r => byId.get(r).name).join(', ')}`, ...reasons, ...limits, ...(reasons.length + limits.length ? [] : [`The plan has at most ${DINNER_GROUPS} dinners a night${minParty > 1 || minAdults ? `, and every group needs ${groupNeeds({ minParty, minAdults })}` : ''}.`])].join('\n'),
      });
    }
    const wants = missed(WANT);
    if (wants.length) {
      alerts.push({
        level: 'info', personId: person.id,
        title: `${person.name}: ${plural(wants.length, '"want" pick')} didn't fit`,
        detail: wants.map(r => byId.get(r).name).join(', '),
      });
    }
    const alone = tripDays(person.start, person.end).filter(date => {
      const today = sittings.filter(s => s.date === date);
      const mine = today.filter(s => s.people.includes(person.id));
      return today.some(s => s.meal === 'dinner') && !mine.some(s => s.meal === 'dinner') && mine.length < maxPerDay;
    });
    if (alone.length) {
      alerts.push({
        level: 'warning', personId: person.id,
        title: `${person.name}: no dinner group on ${alone.map(d => formatDay(d)).join('; ')}`,
        detail: 'Every dinner then is a heck no for them, or somewhere they\'ve already been.',
      });
    }
  }

  for (const rid of ranked) {
    const fans = (wanted.get(rid) || []).map(v => v.person);
    if (fans.length < 2 || byId.get(rid).repeat) continue;
    // Merge overlapping trips into waves that could never share a table.
    const waves = [];
    for (const p of [...fans].sort((a, b) => a.start.localeCompare(b.start))) {
      const last = waves.at(-1);
      if (last && p.start <= last.end) { last.people.push(p); if (p.end > last.end) last.end = p.end; }
      else waves.push({ start: p.start, end: p.end, people: [p] });
    }
    const tables = sittings.filter(s => s.restaurantId === rid)
      .map(s => ({ ...s, people: s.people.filter(id => fans.some(p => p.id === id)) })).filter(s => s.people.length);
    const list = ids => ids.map(id => name.get(id)).join(', ');
    if (waves.length > 1) {
      alerts.push({
        level: 'warning',
        title: `${byId.get(rid).name}: trips don't overlap`,
        detail: waves.map(w => `${formatRange(w.start, w.end)}: ${list(w.people.map(p => p.id))}`).join('\n'),
      });
    } else if (tables.length > 1) {
      alerts.push({
        level: 'warning',
        title: `${byId.get(rid).name}: split into ${tables.length} sittings`,
        detail: tables.map(t => `${formatDay(t.date)}, ${t.meal}: ${list(t.people)}`).join('\n'),
      });
    }
  }

  const rank = { error: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => rank[a.level] - rank[b.level]);
}

function seeded(seed) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}
