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

test('a family pools adult and kid credits separately, and 10-17s use adult ones', () => {
  const people = [
    { id: 'a', name: 'A', family: 'f' }, { id: 'b', name: 'B', family: 'f', age: 'teen' },
    { id: 'k', name: 'K', family: 'f', age: 'kid' }, { id: 'u', name: 'U', family: 'f', age: 'under3' },
    { id: 'x', name: 'X' }, { id: 'z', name: 'Z', family: 'none' },
  ];
  const families = [{ id: 'f', adult: 6, kid: 2 }, { id: 'none', adult: 0, kid: 0 }];
  const eat = (restaurantId, meal, ids = people.map(p => p.id)) => ({ restaurantId, meal, people: ids });
  const uses = creditUse({ people, families, restaurants }, [
    eat('topolino-s-terrace-riviera', 'breakfast'), eat('jaleo', 'dinner'), eat('space-220', 'dinner'),
    eat('satu-li-canteen', 'dinner', ['k']), eat('epcot-around-the-world', 'dinner'), eat('ohana-polynesian', 'dinner', ['x']),
  ]);
  assert.equal(uses.length, 1, 'families without credits are left out');
  const [{ pools: [adult, kid], ...use }] = uses;
  assert.deepEqual([adult.used, adult.total, adult.over], [6, 6, 0]);
  assert.deepEqual([kid.used, kid.total, kid.over], [3, 2, 1], 'spare adult credits do not cover kids');
  assert.deepEqual(adult.members, [{ name: 'A', used: 3 }, { name: 'B', used: 3 }]);
  assert.equal(use.over, 1);
  assert.deepEqual([use.notCovered, use.quick, use.unknown], [['Space 220'], ["Satu'li Canteen"], ['Epcot Around The World']]);
});
