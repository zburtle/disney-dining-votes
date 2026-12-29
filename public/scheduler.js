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

// The meals someone would go to a restaurant for: their picks, or everything it serves.
export function mealsFor(meals, personId, restaurant) {
  const picked = restaurant.meals.filter(m => meals?.[personId]?.[restaurant.id]?.includes(m));
  return picked.length ? picked : restaurant.meals;
}

export function buildSchedule({ people, restaurants, votes, meals = {}, maxPerDay = 2 }) {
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

  const sittings = arrange({ people, byId, wanted, votes, ranked, maxPerDay })
    .sort((a, b) => a.date.localeCompare(b.date) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal) || b.people.length - a.people.length || a.restaurantId.localeCompare(b.restaurantId));
  return { sittings, alerts: findAlerts({ people, byId, wanted, ranked, sittings, maxPerDay }), ranked, score };
}

const BIG = 10000; // one more must-do beats any number of points
const worth = value => (value === MUST ? BIG : 0) + points(value);

function arrange({ people, byId, wanted, votes, ranked, maxPerDay }) {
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
    return { total, best, forced, seats };
  }

  const plans = guests.map(g => planFor(g));
  const present = offers.map((_, slot) => guests.flatMap((g, i) => (g.nights.includes(slot | 1) ? [i] : [])));

  // Every sitting that someone wants, with the people who want it. Each costs a little, so people
  // share one when it makes no difference to anybody.
  const candidates = [];
  offers.forEach((_, slot) => places.forEach((_rid, r) => {
    const fans = present[slot].filter(i => guests[i].picks.some(p => p.r === r && p.slots.includes(slot)));
    if (fans.length) candidates.push({ slot, r, fans, affected: isDinner(slot) ? present[slot] : fans, price: isDinner(slot) ? 0.007 : 0.01 });
  }));
  const isOn = c => offers[c.slot].includes(c.r);
  const put = c => { offers[c.slot] = [...offers[c.slot], c.r]; };
  const drop = c => { offers[c.slot] = offers[c.slot].filter(r => r !== c.r); };
  const gainFor = (c, who) => who.reduce((n, i) => n + planFor(guests[i]).total - plans[i].total, 0);
  const update = who => who.forEach(i => { plans[i] = planFor(guests[i]); });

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
        const who = isDinner(c.slot) ? c.affected.filter(i => c.fans.includes(i) || plans[i].forced.length || guests[i].vote[c.r] === NO) : c.fans;
        put(c);
        const gain = (gainFor(c, who) - c.price) * luck;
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
      if (gainFor(c, c.affected) + c.price > 1e-9) update(c.affected); else put(c);
    }
  }

  const value = () => plans.reduce((n, plan) => n + plan.total, 0) - candidates.reduce((n, c) => n + (isOn(c) ? c.price : 0), 0);
  const random = seeded(1);
  fill(() => 0);
  let best = value();
  const rounds = Math.max(15, Math.min(150, Math.round(1500 / (people.length || 1))));
  for (let round = 0; round < rounds; round++) {
    const kept = [[...offers], [...plans]];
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
    update([...new Set(gone.flatMap(c => c.affected))]);
    fill(() => random() * 0.6);
    const now = value();
    if (now >= best - 1e-9) { best = now; continue; }
    kept[0].forEach((list, slot) => { offers[slot] = list; });
    kept[1].forEach((plan, i) => { plans[i] = plan; });
  }

  // Seat everyone. When someone has no preference between the two dinners, they go with their family,
  // or failing that with the bigger group.
  const tables = new Map();
  const table = (slot, r) => {
    const key = `${slot}|${r}`;
    if (!tables.has(key)) tables.set(key, { date: dates[slot >> 1], meal: isDinner(slot) ? 'dinner' : 'breakfast', restaurantId: places[r], people: [] });
    return tables.get(key).people;
  };
  guests.forEach((g, i) => { for (const s of plans[i].seats) if (!s.extra) table(s.slot, s.r).push(g.person.id); });
  const familyOf = new Map(people.map(p => [p.id, p.family]));
  const pull = ({ person }) => (slot, r) => {
    const there = table(slot, r);
    return there.length + (person.family ? 1000 * there.filter(id => familyOf.get(id) === person.family).length : 0);
  };
  for (const guest of guests) {
    for (const s of planFor(guest, pull(guest)).seats) if (s.extra) table(s.slot, s.r).push(guest.person.id);
  }
  return [...tables.values()].filter(t => t.people.length);
}

function findAlerts({ people, byId, wanted, ranked, sittings, maxPerDay }) {
  const alerts = [];
  const name = new Map(people.map(p => [p.id, p.name]));
  const got = new Set(sittings.flatMap(s => s.people.map(p => `${p}|${s.restaurantId}`)));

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
      const room = days * Math.min(maxPerDay, MEALS.length);
      if (all.length > room) limits.unshift(`${plural(all.length, 'must-do')} picked, but there's room for ${plural(room, 'meal')} (${plural(days, 'day')}, ${maxPerDay} a day).`);
      alerts.push({
        level: 'error', personId: person.id,
        title: `${person.name} can't fit ${plural(musts.length, 'must-do')}`,
        detail: [`Left out: ${musts.map(r => byId.get(r).name).join(', ')}`, ...(limits.length ? limits : [`The party has ${DINNER_GROUPS} dinners a night at most, and those nights went to other places.`])].join('\n'),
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
    if (fans.length < 2) continue;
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
