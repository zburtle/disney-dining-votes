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

test('credits used are counted against what each person entered', () => {
  const people = [{ id: 'few', credits: 2 }, { id: 'exact', credits: 3 }, { id: 'none' }];
  const eat = (restaurantId, meal) => ({ restaurantId, meal, people: people.map(p => p.id) });
  const uses = creditUse({ people, restaurants }, [
    eat('topolino-s-terrace-riviera', 'breakfast'), eat('jaleo', 'dinner'), eat('space-220', 'dinner'),
    eat('satu-li-canteen', 'dinner'), eat('epcot-around-the-world', 'dinner'),
  ]);
  assert.deepEqual(uses.map(u => [u.person.id, u.used, u.over]), [['few', 3, 1], ['exact', 3, 0]]);
  assert.deepEqual(uses[0].notCovered, ['Space 220']);
  assert.deepEqual(uses[0].quick, ["Satu'li Canteen"]);
  assert.deepEqual(uses[0].unknown, ['Epcot Around The World']);
});
