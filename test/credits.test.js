import test from 'node:test';
import assert from 'node:assert/strict';
import restaurants from '../restaurants.js';
import { listed } from '../credits.js';
import { creditText, creditUse, COSTS } from '../public/credits.js';

const find = id => restaurants.find(r => r.id === id);

test('every restaurant has a known cost for each meal, except the walk around EPCOT', () => {
  for (const id of listed) assert.ok(find(id), `${id} is not a restaurant`);
  assert.equal(new Set(listed).size, listed.length, 'listed twice');
  assert.deepEqual(restaurants.filter(r => !r.credits).map(r => r.id), ['epcot-around-the-world']);
  for (const r of restaurants.filter(x => x.credits)) {
    assert.deepEqual(Object.keys(r.credits), r.meals);
    assert.ok(Object.values(r.credits).every(c => COSTS.includes(c)));
  }
});

test('costs read naturally', () => {
  assert.equal(creditText(find('ohana-polynesian')), '1 credit');
  assert.equal(creditText(find('topolino-s-terrace-riviera')), 'breakfast 1, dinner 2 credits');
  assert.equal(creditText(find('topolino-s-terrace-riviera'), ['breakfast']), '1 credit');
  assert.equal(creditText(find('space-220')), 'not on dining plans');
  assert.equal(creditText(find('satu-li-canteen')), '1 quick credit');
  assert.equal(creditText(find('epcot-around-the-world')), '');
});

test('credits come from nights, not days, and overspending shows', () => {
  const who = (id, plan, end = '2027-03-03') => ({ id, name: id, plan, start: '2027-03-01', end });
  const people = [who('table', 'table'), who('deluxe', 'deluxe'), who('quick', 'quick'), who('none', ''), who('day', 'table', '2027-03-01')];
  const eat = (restaurantId, meal) => ({ restaurantId, meal, people: people.map(p => p.id) });
  const uses = creditUse({ people, restaurants }, [
    eat('topolino-s-terrace-riviera', 'breakfast'), eat('jaleo', 'dinner'), eat('space-220', 'dinner'),
    eat('satu-li-canteen', 'dinner'), eat('epcot-around-the-world', 'dinner'),
  ]);
  const row = id => uses.find(u => u.person.id === id);
  assert.equal(row('none'), undefined);
  assert.deepEqual(row('table').total, { table: 2, quick: 2 });
  assert.deepEqual(row('table').used, { table: 3, quick: 1 });
  assert.deepEqual(row('table').over, { table: 1, quick: 0 });
  assert.deepEqual(row('table').notCovered, ['Space 220']);
  assert.deepEqual(row('table').unknown, ['Epcot Around The World']);
  assert.deepEqual(row('deluxe').total, { table: 4, quick: 2 });
  assert.deepEqual(row('deluxe').over, { table: 0, quick: 0 });
  assert.deepEqual(row('quick').used, { table: 0, quick: 1 });
  assert.equal(row('quick').notCovered.length, 3);
  assert.deepEqual(row('day').total, { table: 0, quick: 0 });
});
