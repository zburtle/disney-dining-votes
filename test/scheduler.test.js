import test from 'node:test';
import assert from 'node:assert/strict';
import { creditUse } from '../public/credits.js';
import { buildSchedule, tripDays, MEALS, MUST, WANT, NO, HECK_NO, points } from '../public/scheduler.js';

const person = (id, start, end = start) => ({ id, name: id, start, end });
const place = (id, ...meals) => ({ id, name: id, area: 'x', meals });

test('people who overlap eat together', () => {
  const { sittings, alerts } = buildSchedule({
    people: [person('a', '2027-03-01', '2027-03-04'), person('b', '2027-03-03', '2027-03-06')],
    restaurants: [place('ohana', 'dinner')],
    votes: { a: { ohana: MUST }, b: { ohana: WANT } },
  });
  assert.equal(sittings.length, 1);
  assert.deepEqual(sittings[0].people.sort(), ['a', 'b']);
  assert.ok(['2027-03-03', '2027-03-04'].includes(sittings[0].date));
  assert.deepEqual(alerts, []);
});

test('separate trips get separate sittings and a warning', () => {
  const { sittings, alerts } = buildSchedule({
    people: [person('a', '2027-03-01'), person('b', '2027-04-01')],
    restaurants: [place('r', 'dinner')],
    votes: { a: { r: MUST }, b: { r: MUST } },
  });
  assert.equal(sittings.length, 2);
  assert.equal(alerts[0].level, 'warning');
});

test('too many dinner-only must-dos is reported as impossible', () => {
  const { sittings, alerts } = buildSchedule({
    people: [person('a', '2027-03-01')],
    restaurants: [place('r', 'dinner'), place('s', 'dinner')],
    votes: { a: { r: MUST, s: MUST } },
  });
  assert.equal(sittings.length, 1);
  assert.equal(alerts[0].level, 'error');
  assert.match(alerts[0].detail, /are dinner only/);
});

test('a flexible meal moves aside for a restricted one', () => {
  const { sittings, alerts } = buildSchedule({
    people: [person('a', '2027-03-01'), person('b', '2027-03-01')],
    restaurants: [place('flexible', 'breakfast', 'dinner'), place('late', 'dinner')],
    votes: { a: { flexible: MUST, late: MUST }, b: { flexible: MUST } },
  });
  assert.equal(sittings.filter(s => s.people.includes('a')).length, 2);
  assert.deepEqual(alerts.filter(a => a.level === 'error'), []);
});

test('meal picks are respected, and can split a group', () => {
  const { sittings, alerts } = buildSchedule({
    people: [person('a', '2027-03-01'), person('b', '2027-03-01')],
    restaurants: [place('r', 'breakfast', 'dinner')],
    votes: { a: { r: MUST }, b: { r: MUST } },
    meals: { a: { r: ['breakfast'] }, b: { r: ['dinner'] } },
  });
  assert.deepEqual(sittings.map(s => [s.meal, s.people]), [['breakfast', ['a']], ['dinner', ['b']]]);
  assert.equal(alerts[0].level, 'warning');
});

test('no and heck no cost the same, but only heck no keeps someone away', () => {
  const people = ['fan1', 'fan2', 'no', 'heck', 'neutral'].map(id => person(id, '2027-03-01'));
  const { sittings, alerts, score } = buildSchedule({
    people,
    restaurants: [place('r', 'dinner')],
    votes: { fan1: { r: MUST }, fan2: { r: WANT }, no: { r: NO }, heck: { r: HECK_NO } },
  });
  assert.equal(score('r'), 2);
  assert.deepEqual(sittings.map(s => s.people.sort()), [['fan1', 'fan2', 'neutral', 'no']]);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /^heck: no dinner group/);
});

test('two dinner groups at most, and people avoid their no when there is another', () => {
  const { sittings, alerts } = buildSchedule({
    people: ['a', 'b', 'c', 'd'].map(id => person(id, '2027-03-01')),
    restaurants: [place('r', 'dinner'), place('s', 'dinner'), place('t', 'dinner')],
    votes: { a: { r: MUST, s: NO }, b: { s: MUST }, c: { t: WANT, r: NO }, d: { s: HECK_NO } },
  });
  assert.deepEqual(sittings.map(s => [s.restaurantId, s.people.sort()]).sort(), [['r', ['a', 'd']], ['s', ['b', 'c']]]);
  assert.deepEqual(alerts.map(a => a.title), ['c: 1 "want" pick didn\'t fit']);
});

test('someone with no preference goes with their family', () => {
  const inFamily = (id, family) => ({ ...person(id, '2027-03-01'), family });
  const { sittings } = buildSchedule({
    people: [inFamily('baby', 'f'), inFamily('mum', 'f'), inFamily('x', 'g'), inFamily('y', 'g'), inFamily('z', 'g')],
    restaurants: [place('r', 'dinner'), place('s', 'dinner')],
    votes: { mum: { r: MUST }, x: { s: MUST }, y: { s: MUST }, z: { s: MUST } },
  });
  assert.deepEqual(sittings.find(s => s.restaurantId === 'r').people.sort(), ['baby', 'mum']);
});

test('nobody is put in a breakfast they did not ask for', () => {
  const { sittings } = buildSchedule({
    people: [person('a', '2027-03-01'), person('b', '2027-03-01')],
    restaurants: [place('r', 'breakfast')],
    votes: { a: { r: MUST } },
  });
  assert.deepEqual(sittings.map(s => s.people), [['a']]);
});

test('a group below the minimum size is not planned, and the alert says why', () => {
  const party = {
    people: ['a', 'b', 'c', 'd'].map(id => person(id, '2027-03-01')),
    restaurants: [place('r', 'dinner'), place('early', 'breakfast')],
    votes: { a: { r: MUST, early: WANT }, b: { early: WANT }, d: { r: HECK_NO } },
  };
  assert.deepEqual(buildSchedule({ ...party, minParty: 3 }).sittings.map(s => [s.restaurantId, s.people.length]), [['r', 3]]);
  const { sittings, alerts } = buildSchedule({ ...party, minParty: 4 });
  assert.deepEqual(sittings, []);
  assert.match(alerts[0].detail, /at least 4 people/);
});

test('on days with fewer people than the minimum, everyone there makes a group', () => {
  const { sittings } = buildSchedule({
    people: [person('a', '2027-03-01', '2027-03-02'), person('b', '2027-03-01', '2027-03-02'), ...['c', 'd', 'e'].map(id => person(id, '2027-03-02'))],
    restaurants: [place('early', 'breakfast'), place('r', 'dinner'), place('s', 'dinner'), place('late', 'breakfast')],
    votes: { a: { early: MUST, r: MUST, late: WANT }, b: { early: WANT }, c: { s: MUST } },
    minParty: 4,
  });
  // Just a and b on the 1st: both want "early", only a wants "late".
  assert.deepEqual(sittings.map(s => [s.date.slice(-1), s.restaurantId, s.people.length]), [['1', 'early', 2], ['1', 'r', 2], ['2', 's', 5]]);
});

test('a breakfast must-do with too few voters says so, and does not talk about dinners', () => {
  const { alerts } = buildSchedule({
    people: ['Ann', 'Bob', 'Cy', 'Di', 'Ed'].map(id => person(id, '2027-03-01', '2027-03-04')),
    restaurants: [place('castle', 'breakfast', 'dinner')],
    votes: { Ann: { castle: MUST }, Bob: { castle: WANT }, Cy: { castle: NO } },
    meals: { Ann: { castle: ['breakfast'] }, Bob: { castle: ['breakfast'] } },
    minParty: 4, minAdults: 2,
  });
  assert.equal(alerts[0].level, 'error');
  assert.match(alerts[0].detail, /breakfast is only for people who voted for it and the families of adults who said Must: Ann, Bob\. A group needs at least 4 people/);
  assert.doesNotMatch(alerts[0].detail, /dinner/);
});

test('the fill-in place takes nights with no dinner, and votes for it are ignored', () => {
  const party = {
    people: ['a', 'b', 'c', 'd'].map(id => person(id, '2027-03-01', '2027-03-03')),
    restaurants: [{ ...place('cafe', 'dinner'), fillsIn: true }, place('r', 'dinner')],
    votes: { a: { r: MUST, cafe: MUST }, b: { cafe: HECK_NO } },
    minParty: 4,
  };
  const { sittings, ranked } = buildSchedule(party);
  assert.deepEqual(sittings.map(s => s.restaurantId).sort(), ['cafe', 'cafe', 'r']);
  assert.ok(sittings.every(s => s.people.length === 4));
  assert.deepEqual(ranked, ['r']);
  assert.deepEqual(buildSchedule({ ...party, votes: {} }).sittings, [], 'no plan before anyone votes');
  // Someone who can't join the only dinner goes too, but a kid doesn't go alone.
  const left = age => buildSchedule({ ...party, votes: { ...party.votes, e: { r: HECK_NO } }, people: [...party.people, { ...person('e', '2027-03-01', '2027-03-03'), age }] })
    .sittings.filter(s => s.restaurantId === 'cafe').map(s => s.people.length).sort();
  assert.deepEqual([left('adult'), left('kid')], [[1, 5, 5], [5, 5]]);
});

test('people with no preference make up the numbers for a second dinner', () => {
  const inFamily = (id, family) => ({ ...person(id, '2027-03-01'), family });
  const { sittings } = buildSchedule({
    people: [...['a', 'b', 'c', 'd'].map(id => inFamily(id, 'big')), inFamily('e', 'loose'), inFamily('x', 'loose'), inFamily('y', 'other'), inFamily('z', 'third')],
    restaurants: [place('r', 'dinner'), place('s', 'dinner')],
    votes: { a: { r: MUST }, b: { r: MUST }, c: { r: MUST }, d: { r: MUST }, z: { s: MUST } },
    minParty: 4,
  });
  assert.deepEqual(sittings.map(s => [s.restaurantId, s.people.length]).sort(), [['r', 4], ['s', 4]]);
});

test('every group has enough adults, and adults with no preference make up the numbers', () => {
  const kid = id => ({ ...person(id, '2027-03-01'), age: 'kid' });
  const party = {
    people: [...['a', 'b', 'c', 'd'].map(id => person(id, '2027-03-01')), ...['k', 'l', 'm', 'n'].map(kid), ...['t', 'u'].map(id => ({ ...kid(id), age: 'teen' }))],
    restaurants: [place('r', 'dinner'), place('s', 'dinner'), place('early', 'breakfast')],
    votes: { a: { r: MUST }, b: { r: MUST }, k: { s: MUST, early: MUST }, l: { s: MUST, early: MUST }, m: { early: MUST }, n: { early: MUST } },
    minParty: 4,
  };
  const { sittings } = buildSchedule({ ...party, minAdults: 2 });
  assert.deepEqual(sittings.map(s => s.restaurantId).sort(), ['r', 's'], 'no breakfast for kids alone');
  assert.deepEqual(sittings.find(s => s.restaurantId === 's').people.filter(id => 'abcd'.includes(id)).sort(), ['c', 'd'], '10-17s do not count as adults');
  // With one adult there, that's enough.
  const few = buildSchedule({ ...party, people: party.people.filter(p => !['b', 'c', 'd'].includes(p.id)), votes: { ...party.votes, a: { early: WANT } }, minAdults: 2 });
  assert.ok(few.sittings.length && few.sittings.every(s => s.people.includes('a')));
});

const fam = (id, family, more) => ({ ...person(id, '2027-03-01', '2027-03-03'), family, ...more });
const priced = (id, credits, ...meals) => ({ ...place(id, ...meals), credits: Object.fromEntries(meals.map(m => [m, credits])) });

test('the plan stays within a family\'s credits, must-dos first, and the rest fill in elsewhere', () => {
  const party = {
    people: [fam('a', 'f'), fam('b', 'f'), fam('k', 'f', { age: 'kid' }), fam('u', 'f', { age: 'under3' }), fam('x', 'g')],
    families: [{ id: 'f', adult: 2, kid: 1 }, { id: 'g', adult: 0, kid: 0 }],
    restaurants: [priced('r', 1, 'dinner'), priced('s', 1, 'dinner'), priced('t', 1, 'dinner'), { ...place('cafe', 'dinner'), fillsIn: true }],
    votes: { a: { r: WANT, s: MUST }, x: { r: MUST, s: MUST, t: MUST } },
  };
  const { sittings } = buildSchedule(party);
  const who = rid => sittings.filter(s => s.restaurantId === rid).flatMap(s => s.people).sort().join('');
  assert.deepEqual(['s', 'cafe'].map(who), ['abkux', 'aabbkkuu'], 'the family goes to its must-do together, then has no credits');
  assert.deepEqual([who('r'), who('t')], ['x', 'x']);
  // One of them pays: they join, and only they do.
  const paid = buildSchedule({ ...party, cash: { b: { t: 'dinner' } } }).sittings;
  assert.ok(paid.find(s => s.restaurantId === 't').people.includes('b'));
  // Paying for the must-do frees its credits for something else.
  const freed = buildSchedule({ ...party, cash: Object.fromEntries(['a', 'b', 'k'].map(id => [id, { s: 'dinner' }])) }).sittings;
  assert.equal(freed.filter(s => s.people.includes('a') && s.restaurantId !== 'cafe').length, 2);
});

test('a must-do beyond the family\'s credits says so and offers paying', () => {
  const party = { people: [fam('a', 'f')], families: [{ id: 'f', adult: 1, kid: 0 }], restaurants: [priced('r', 2, 'dinner')], votes: { a: { r: MUST } } };
  const { sittings, alerts } = buildSchedule(party);
  assert.deepEqual([sittings, alerts[0].pay], [[], [{ rid: 'r', meal: 'dinner' }]]);
  assert.match(alerts[0].detail, /takes 2 credits each, and their family has 1 left/);
  assert.equal(buildSchedule({ ...party, cash: { a: { r: 'dinner' } } }).sittings.length, 1);
});

test('an adult\'s must-do breakfast brings their family, but a want or a kid\'s must does not', () => {
  const party = {
    people: [fam('mum', 'f'), fam('dad', 'f'), fam('teen', 'f', { age: 'teen' }), fam('kid', 'f', { age: 'kid' }), fam('picky', 'f', { age: 'kid' }), fam('x', 'g'), fam('y', 'g')],
    restaurants: [place('castle', 'breakfast', 'dinner')],
    meals: { mum: { castle: ['breakfast'] }, teen: { castle: ['breakfast'] }, kid: { castle: ['breakfast'] } },
    minParty: 4, minAdults: 2,
  };
  const plan = votes => buildSchedule({ ...party, votes });
  const { sittings, alerts, score } = plan({ mum: { castle: MUST }, dad: { castle: NO }, picky: { castle: HECK_NO } });
  assert.deepEqual(sittings.map(s => [s.meal, s.people.sort()]), [['breakfast', ['dad', 'kid', 'mum', 'teen']]]);
  assert.deepEqual([score('castle'), alerts], [1, []], 'points and alerts only count real votes');
  assert.deepEqual(plan({ mum: { castle: WANT } }).sittings, []);
  assert.deepEqual(plan({ teen: { castle: MUST }, kid: { castle: MUST } }).sittings, []);
});

test('an adult\'s must-do dinner brings their family rather than letting them go to the other one', () => {
  const day = (id, family, more) => ({ ...person(id, '2027-03-01'), family, ...more });
  const { sittings } = buildSchedule({
    people: [day('mum', 'f'), day('dad', 'f'), day('kid', 'f', { age: 'kid' }), day('teen', 'f', { age: 'teen' }), ...['w', 'x', 'y', 'z'].map(id => day(id, 'g'))],
    restaurants: [place('r', 'dinner'), place('s', 'dinner')],
    votes: { mum: { r: MUST }, dad: { s: WANT }, kid: { s: WANT }, teen: { s: MUST }, w: { s: MUST } },
  });
  assert.deepEqual(sittings.map(s => [s.restaurantId, s.people.sort().join()]).sort(), [['r', 'dad,kid,mum'], ['s', 'teen,w,x,y,z']]);
});

test('random families never go over their credits', () => {
  let seed = 9;
  const random = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 120; round++) {
    const restaurants = Array.from({ length: 3 + random(6) }, (_, i) => priced(`r${i}`, [0, 1, 1, 2, 'quick'][random(5)], ...[['dinner'], ['breakfast'], MEALS][random(3)]));
    const people = Array.from({ length: 4 + random(9) }, (_, i) => fam(`p${i}`, `f${random(3)}`, { age: ['adult', 'teen', 'kid', 'under3'][random(4)] }));
    const families = [0, 1, 2].map(i => ({ id: `f${i}`, adult: random(3) ? 1 + random(12) : 0, kid: random(8) }));
    const votes = Object.fromEntries(people.map(p => [p.id, Object.fromEntries(restaurants.map(r => [r.id, [0, WANT, MUST, NO, HECK_NO][random(5)]]))]));
    const cash = Object.fromEntries(people.filter(() => !random(4)).map(p => { const r = restaurants[random(restaurants.length)]; return [p.id, { [r.id]: r.meals[0] }]; }));
    const { sittings } = buildSchedule({ people, families, restaurants, votes, cash, minParty: 1 + random(4), minAdults: random(3) });
    for (const use of creditUse({ people, families, restaurants, cash }, sittings)) {
      for (const pool of use.pools) if (pool.total) assert.equal(pool.over, 0, `round ${round}: ${pool.used} of ${pool.total}`);
    }
  }
});

test('random parties: no group is ever below the minimum', () => {
  let seed = 5;
  const random = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 150; round++) {
    const minParty = 1 + random(5), minAdults = random(4);
    const restaurants = Array.from({ length: 2 + random(6) }, (_, i) => place(`r${i}`, ...[['dinner'], ['breakfast'], MEALS][random(3)]));
    const people = Array.from({ length: 2 + random(12) }, (_, i) => {
      const first = 1 + random(4);
      return { ...person(`p${i}`, `2027-03-0${first}`, `2027-03-0${first + random(4)}`), family: `f${random(4)}`, age: ['adult', 'adult', 'teen', 'kid', 'under3'][random(5)] };
    });
    const votes = Object.fromEntries(people.map(p => [p.id, Object.fromEntries(restaurants.map(r => [r.id, [0, WANT, WANT, MUST, NO, HECK_NO][random(6)]]))]));
    const { sittings } = buildSchedule({ people, restaurants, votes, minParty, minAdults });
    for (const s of sittings) {
      const there = people.filter(p => p.start <= s.date && s.date <= p.end).length;
      assert.ok(s.people.length >= Math.min(minParty, there), `round ${round}: group of ${s.people.length}, minimum ${minParty}`);
      const adults = people.filter(p => p.age === 'adult' && p.start <= s.date && s.date <= p.end).map(p => p.id);
      assert.ok(s.people.filter(id => adults.includes(id)).length >= Math.min(minAdults, adults.length), `round ${round}: too few adults`);
      assert.ok(s.people.every(id => votes[id][s.restaurantId] !== HECK_NO));
    }
    for (const p of people) {
      const mine = sittings.filter(s => s.people.includes(p.id));
      assert.equal(new Set(mine.map(s => s.date + s.meal)).size, mine.length, 'double booked');
      assert.equal(new Set(mine.map(s => s.restaurantId)).size, mine.length, 'repeat visit');
    }
  }
});

test('random parties: every rule holds, and the plan matches the best found by brute force', () => {
  let seed = 7;
  const random = n => (seed = (seed * 48271) % 2147483647) % n;
  let short = 0;
  for (let round = 0; round < 150; round++) {
    const restaurants = Array.from({ length: 2 + random(3) }, (_, i) => {
      const meals = MEALS.filter(() => random(2));
      return place(`r${i}`, ...(meals.length ? meals : ['dinner']));
    });
    const people = Array.from({ length: 1 + random(5) }, (_, i) => {
      const first = 1 + random(2);
      return person(`p${i}`, `2027-03-0${first}`, `2027-03-0${first + random(2)}`);
    });
    const votes = Object.fromEntries(people.map(p =>
      [p.id, Object.fromEntries(restaurants.map(r => [r.id, [0, WANT, WANT, MUST, NO, HECK_NO][random(6)]]))]));
    const maxPerDay = 1 + random(2);
    const picks = Object.fromEntries(people.map(p =>
      [p.id, Object.fromEntries(restaurants.map(r => [r.id, r.meals.filter(() => random(2))]))]));
    const mealsOf = (p, r) => (picks[p.id][r.id].length ? picks[p.id][r.id] : r.meals);
    const { sittings } = buildSchedule({ people, restaurants, votes, meals: picks, maxPerDay });
    const find = id => restaurants.find(r => r.id === id);
    const dates = [...new Set(people.flatMap(p => tripDays(p.start, p.end)))];

    // What a seat is worth to someone: a must-do beats any number of points.
    const worth = (p, r, meal) => {
      const v = votes[p.id][r.id];
      if (v > 0) return mealsOf(p, r).includes(meal) ? (v === MUST ? 1000 : 0) + v : 0;
      return points(v);
    };
    for (const d of dates) assert.ok(sittings.filter(s => s.date === d && s.meal === 'dinner').length <= 2, 'too many dinners');
    let actual = 0;
    for (const p of people) {
      const mine = sittings.filter(s => s.people.includes(p.id));
      assert.equal(new Set(mine.map(s => s.date + s.meal)).size, mine.length, 'double booked');
      assert.equal(new Set(mine.map(s => s.restaurantId)).size, mine.length, 'repeat visit');
      for (const s of mine) {
        assert.ok(tripDays(p.start, p.end).includes(s.date));
        assert.notEqual(votes[p.id][s.restaurantId], HECK_NO);
        if (s.meal === 'breakfast') assert.ok(votes[p.id][s.restaurantId] > 0 && mealsOf(p, find(s.restaurantId)).includes('breakfast'));
        actual += worth(p, find(s.restaurantId), s.meal);
      }
      for (const d of dates) {
        assert.ok(mine.filter(s => s.date === d).length <= maxPerDay);
        // Anyone free on a night with a dinner they could join is in it.
        const open = sittings.filter(s => s.date === d && s.meal === 'dinner' && votes[p.id][s.restaurantId] !== HECK_NO && !mine.some(m => m.restaurantId === s.restaurantId));
        if (open.length && tripDays(p.start, p.end).includes(d) && mine.filter(s => s.date === d).length < maxPerDay) assert.ok(mine.some(s => s.date === d && s.meal === 'dinner'), 'left at home');
      }
    }

    // Try every choice of dinners. Breakfasts have no limit, so they are always on offer.
    const dinner = restaurants.filter(r => r.meals.includes('dinner'));
    const nights = [[]];
    dinner.forEach((r, i) => { nights.push([r]); dinner.slice(i + 1).forEach(q => nights.push([r, q])); });
    const bestFor = (p, menu) => {
      const days = tripDays(p.start, p.end);
      const from = (k, been, skipped) => {
        // Staying in is only allowed when every dinner that night is a heck no or a place they go another time.
        if (k === days.length) return skipped.every(r => been.includes(r)) ? 0 : -Infinity;
        const d = days[k];
        const mornings = [null, ...restaurants.filter(r => r.meals.includes('breakfast') && votes[p.id][r.id] > 0 && mealsOf(p, r).includes('breakfast') && !been.includes(r))];
        let top = -Infinity;
        for (const b of mornings) {
          const after = b ? [...been, b] : been;
          const gain = b ? worth(p, b, 'breakfast') : 0;
          const evenings = b && maxPerDay === 1 ? [] : menu[d].filter(r => votes[p.id][r.id] !== HECK_NO);
          top = Math.max(top, gain + from(k + 1, after, [...skipped, ...evenings]));
          for (const r of evenings) if (!after.includes(r)) top = Math.max(top, gain + worth(p, r, 'dinner') + from(k + 1, [...after, r], skipped));
        }
        return top;
      };
      return from(0, [], []);
    };
    let best = -Infinity;
    const tryAll = (k, menu) => {
      if (k === dates.length) { best = Math.max(best, people.reduce((n, p) => n + bestFor(p, menu), 0)); return; }
      for (const night of nights) tryAll(k + 1, { ...menu, [dates[k]]: night });
    };
    tryAll(0, {});
    assert.ok(actual <= best, 'better than possible');
    assert.equal(Math.floor((actual + 100) / 1000), Math.floor((best + 100) / 1000), `round ${round}: a must-do was missed`);
    if (actual < best) short++;
  }
  assert.ok(short <= 3, `${short} of 150 plans fell short on points`);
});
