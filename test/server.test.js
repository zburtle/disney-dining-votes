import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';

const trip = { start: '2027-03-01', end: '2027-03-05' };

async function start(t, saved, partyCode) {
  const dir = await mkdtemp(join(tmpdir(), 'dining-'));
  const dataFile = join(dir, 'party.json');
  if (saved) await writeFile(dataFile, JSON.stringify(saved));
  let app;
  const open = async () => {
    app = await createApp({ dataFile, partyCode });
    await new Promise(done => app.listen(0, done));
  };
  await open();
  t.after(async () => { app.close(); await rm(dir, { recursive: true }); });
  const call = async (method, path, body, token = '', code = partyCode || '') => {
    const res = await fetch(`http://localhost:${app.address().port}/api/${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-party-code': code, 'x-person-token': token }, body: body && JSON.stringify(body),
    });
    return [res.status, await res.json()];
  };
  return { dataFile, call, close: () => app.close(), restart: async () => { app.close(); await open(); } };
}

// Joins with a new family and returns { id, family, token }.
async function found(call, name, newFamily, pin = '1234', more = {}) {
  const [status, r] = await call('POST', 'people', { ...trip, name, newFamily, pin, ...more });
  assert.equal(status, 200, r.error);
  return { id: r.added, family: r.people.find(p => p.id === r.added).family, token: r.token };
}

test('the first member creates the family PIN, and joining takes it', async t => {
  const { call } = await start(t, null, 'mouse');
  assert.equal((await call('GET', 'state', undefined, '', 'wrong'))[0], 401);
  const add = (body, token) => call('POST', 'people', { ...trip, ...body }, token);

  // Nothing is left behind when something is wrong.
  for (const [body, status] of [
    [{ name: 'Sam' }, 400],
    [{ name: 'Sam', newFamily: 'Smith' }, 400],
    [{ name: 'Sam', newFamily: 'Smith', pin: '12345' }, 400],
    [{ name: 'Sam', newFamily: ' ', pin: '1234' }, 400],
    [{ name: 'Sam', newFamily: 'Smith', pin: '1234', end: '2027-02-01' }, 400],
    [{ name: 'Sam', newFamily: 'Smith', pin: '1234', end: '2027-02-30' }, 400],
    [{ name: 'Sam', newFamily: 'Smith', pin: '1234', age: 'grown' }, 400],
    [{ name: 'Sam', family: 'nope', pin: '1234' }, 404],
  ]) assert.equal((await add(body))[0], status, JSON.stringify(body));
  let [, state] = await call('GET', 'state');
  assert.deepEqual([state.people, state.families, state.hasPin], [[], [], []]);

  const sam = await found(call, 'Sam', 'Smith');
  assert.equal((await add({ name: 'sam', newFamily: 'Other', pin: '1234' }))[0], 409);
  assert.equal((await add({ name: 'Cy', newFamily: 'smith', pin: '1234' }))[0], 409);

  // Joining: no PIN, a wrong one, or trying to replace it all fail and add nobody.
  assert.equal((await add({ name: 'Kit', family: sam.family }))[0], 400);
  assert.equal((await add({ name: 'Kit', family: sam.family, pin: '0000' }))[0], 403);
  assert.equal((await add({ name: 'Kit', family: sam.family, pin: '9999', create: true }))[0], 409);
  assert.equal((await add({ name: 'Kit', family: sam.family }, 'nonsense'))[0], 400);
  [, state] = await call('GET', 'state');
  assert.deepEqual(state.people.map(p => p.name), ['Sam']);

  const [, kit] = await add({ name: 'Kit', age: 'kid', family: sam.family, pin: '1234' });
  assert.ok(kit.token);
  const [ok, lily] = await add({ name: 'Lily', age: 'teen', family: sam.family }, sam.token);
  assert.equal(ok, 200, 'a phone already signed in to the family needs no PIN');
  assert.equal(lily.token, undefined);

  // Nothing secret reaches the page.
  assert.deepEqual(lily.hasPin, [sam.family]);
  assert.equal(lily.pins, undefined);
  assert.equal(lily.sessions, undefined);
});

test('a family acts for its own members and nobody else', async t => {
  const { call } = await start(t);
  const sam = await found(call, 'Sam', 'Smith');
  const bo = await found(call, 'Bo', 'Jones', '5678');
  const [, { added: kit }] = await call('POST', 'people', { ...trip, name: 'Kit', family: sam.family }, sam.token);
  const vote = (personId, token, more) => call('PUT', 'votes', { personId, restaurantId: 'space-220', value: 3, meals: ['dinner'], ...more }, token);

  assert.equal((await vote(sam.id, sam.token))[0], 200);
  assert.equal((await vote(kit, sam.token))[0], 200);
  assert.equal((await vote(sam.id, sam.token, { value: 9 }))[0], 400);
  for (const value of [-1, -2]) {
    const [status, state] = await vote(kit, sam.token, { value });
    assert.deepEqual([status, state.votes[kit]['space-220'], state.meals[kit]['space-220']], [200, value, undefined], 'no meals on a no');
  }
  assert.equal((await vote(kit, sam.token, { value: -3 }))[0], 400);
  assert.equal((await vote(sam.id, sam.token, { meals: ['breakfast'] }))[0], 400);
  for (const token of ['', 'nonsense', bo.token]) {
    assert.equal((await vote(kit, token))[0], 403);
    assert.equal((await call('PUT', `people/${kit}`, { ...trip, name: 'X' }, token))[0], 403);
    assert.equal((await call('DELETE', `people/${kit}`, undefined, token))[0], 403);
    assert.equal((await call('PUT', `families/${sam.family}`, { name: 'X', adult: 1, kid: 1 }, token))[0], 403);
  }

  const credits = body => call('PUT', `families/${sam.family}`, { name: 'Smith', adult: 8, kid: 4, ...body }, sam.token);
  for (const adult of [-1, 1.5, 1000, '5', null]) assert.equal((await credits({ adult }))[0], 400, String(adult));
  assert.equal((await credits({ name: 'jones' }))[0], 409);
  assert.deepEqual((await credits())[1].families[0], { id: sam.family, name: 'Smith', adult: 8, kid: 4 });

  // Copying picks replaces them, and the copy is separate from the original.
  const copy = (from, to, token = sam.token) => call('PUT', 'picks', { from, to }, token);
  await vote(sam.id, sam.token, { restaurantId: 'jaleo', value: 1 });
  await vote(kit, sam.token, { restaurantId: 'kona-cafe-polynesian' });
  for (const [from, to, token] of [[sam.id, kit, ''], [sam.id, bo.id], [bo.id, kit], [sam.id, kit, bo.token]]) assert.equal((await copy(from, to, token))[0], 403);
  assert.equal((await copy('nobody', kit))[0], 404);
  const [, copied] = await copy(sam.id, kit);
  assert.deepEqual(copied.votes[kit], { 'space-220': 3, jaleo: 1 });
  assert.deepEqual(copied.meals[kit], { 'space-220': ['dinner'], jaleo: ['dinner'] });
  const [, changed] = await vote(kit, sam.token, { restaurantId: 'jaleo', value: 0 });
  assert.equal(changed.votes[sam.id].jaleo, 1);

  // Moving to another family takes that family's PIN, and gives access there instead.
  const move = body => call('PUT', `people/${kit}`, { ...trip, name: 'Kit', ...body }, sam.token);
  assert.equal((await move({}))[1].people.find(p => p.id === kit).family, sam.family);
  assert.equal((await move({ family: bo.family, pin: '1234' }))[0], 403);
  const [, moved] = await move({ family: bo.family, pin: '5678' });
  assert.equal(moved.people.find(p => p.id === kit).family, bo.family);
  assert.equal(moved.votes[kit]['space-220'], 3);
  assert.equal((await vote(kit, sam.token))[0], 403);
  assert.equal((await vote(kit, moved.token))[0], 200);

  // An empty family goes away, along with its PIN.
  const [, after] = await call('DELETE', `people/${sam.id}`, undefined, sam.token);
  assert.deepEqual(after.families.map(f => f.name), ['Jones']);
  assert.deepEqual(after.hasPin, [bo.family]);
});

test('sign-ins survive a restart, guessing is cut off, and the host can clear a PIN', async t => {
  const { call, restart, close, dataFile } = await start(t);
  const sam = await found(call, 'Sam', 'Smith');
  const vote = token => call('PUT', 'votes', { personId: sam.id, restaurantId: 'space-220', value: 3 }, token);
  const pin = (value, create = false) => call('POST', 'pin', { familyId: sam.family, pin: value, create });
  assert.equal((await vote(sam.token))[0], 200);
  await restart();
  assert.equal((await vote(sam.token))[0], 200);
  assert.equal((await vote((await pin('1234'))[1].token))[0], 200);
  assert.equal((await pin('9999', true))[0], 409, 'a set PIN cannot be replaced');
  for (let i = 0; i < 5; i++) assert.equal((await pin('0000'))[0], 403);
  assert.equal((await pin('1234'))[0], 429);
  assert.equal((await call('POST', 'people', { ...trip, name: 'Bo', family: sam.family, pin: '1234' }))[0], 429, 'joining is cut off too');

  close();
  await promisify(execFile)(process.execPath, [new URL('../reset-pin.js', import.meta.url).pathname, 'smith'], { env: { ...process.env, DATA_FILE: dataFile } });
  await restart();
  assert.equal((await vote(sam.token))[0], 403);
  assert.equal((await pin('4321'))[0], 409);
  const [status, again] = await pin('4321', true);
  assert.equal(status, 200);
  assert.equal(again.votes[sam.id]['space-220'], 3);
});

test('data saved when PINs belonged to each person carries over', async t => {
  const hashed = pin => ({ salt: 'ab', hash: scryptSync(pin, 'ab', 32).toString('hex') });
  const session = token => [createHash('sha256').update(token).digest('hex')];
  const { call, restart } = await start(t, {
    people: [
      { id: 'sam', name: 'Sam', ...trip, family: 'f' }, { id: 'mia', name: 'Mia', ...trip, family: 'f' }, { id: 'kit', name: 'Kit', ...trip, family: 'f', age: 'kid' },
      { id: 'bo', name: 'Bo', ...trip, plan: 'table', credits: 6 }, { id: 'cy', name: 'Cy', ...trip },
    ],
    families: [{ id: 'f', name: 'Smith', adult: 8, kid: 4 }],
    pins: { sam: hashed('1111'), mia: hashed('2222'), bo: hashed('3333') },
    sessions: { sam: session('samphone'), mia: session('miaphone'), bo: session('bophone') },
    votes: { sam: { 'space-220': 3, jaleo: 1 } },
    meals: { sam: { 'space-220': ['dinner'], jaleo: ['lunch'], 'the-plaza-restaurant': ['breakfast'] } },
    custom: [{ id: 'c1', name: 'Lunch spot', area: 'x', meals: ['lunch'] }, { id: 'c2', name: 'Both', area: 'x', meals: ['lunch', 'dinner'], addedBy: 'mia' }],
    maxPerDay: 3,
  });
  const [, state] = await call('GET', 'state');
  assert.deepEqual(state.families.map(f => [f.name, f.adult, f.kid]), [['Smith', 8, 4], ["Bo's family", 6, 0], ["Cy's family", 0, 0]]);
  assert.ok(state.people.every(p => !('plan' in p) && !('credits' in p)));
  await restart();
  assert.deepEqual((await call('GET', 'state'))[1].families, state.families, 'new families keep their ids');

  const vote = (personId, token) => call('PUT', 'votes', { personId, restaurantId: 'space-220', value: 3 }, token);
  for (const token of ['samphone', 'miaphone']) assert.equal((await vote('kit', token))[0], 200, 'signed-in phones stay signed in');
  assert.equal((await vote('bo', 'bophone'))[0], 200);
  assert.equal((await vote('bo', 'samphone'))[0], 403);
  const pin = (familyId, value, create = false) => call('POST', 'pin', { familyId, pin: value, create });
  assert.equal((await pin('f', '1111'))[0], 200);
  assert.equal((await pin('f', '2222'))[0], 200);
  assert.equal((await pin('f', '3333'))[0], 403);
  assert.equal((await pin(state.families[1].id, '3333'))[0], 200);
  assert.equal((await pin(state.families[2].id, '4444', true))[0], 200, 'nobody had a PIN, so the first one in creates it');

  // Meals the party no longer books, or the place doesn't serve, are dropped.
  assert.equal(state.votes.sam['space-220'], 3);
  assert.deepEqual(state.meals.sam, { 'space-220': ['dinner'] });
  assert.deepEqual(state.custom.map(r => [r.id, r.meals]), [['c2', ['dinner']]]);
  assert.equal(state.maxPerDay, 2);
  assert.ok(state.restaurants.every(r => r.meals.length && !r.meals.includes('lunch')));
});

test('every listed restaurant links to its menu, except the two that are not one place', async () => {
  const { default: list } = await import('../restaurants.js');
  assert.deepEqual(list.filter(r => !r.menu).map(r => r.id), ['epcot-around-the-world', 'resort-cafeteria']);
  assert.equal(new Set(list.map(r => r.menu).filter(Boolean)).size, list.length - 2, 'two places share a link');
});

test('an added restaurant can carry a menu link and a credit cost, both checked', async t => {
  const { call } = await start(t);
  const sam = await found(call, 'Sam', 'Smith');
  let n = 0;
  const add = async (more, token = sam.token) => {
    const [status, r] = await call('POST', 'restaurants', { name: `Place ${n++}`, area: 'x', meals: ['breakfast', 'dinner'], personId: sam.id, ...more }, token);
    return [status, r.custom?.at(-1)];
  };
  assert.equal((await add({}, ''))[0], 403, 'adding needs a sign-in');
  for (const [menu, saved] of [[undefined], [''], ['https://example.com/menu?x=1', 'https://example.com/menu?x=1'], ['example.com/menu', 'https://example.com/menu'], ['example.com:8080/menu', 'https://example.com:8080/menu']]) {
    const [status, place] = await add({ menu });
    assert.deepEqual([status, place.menu], [200, saved]);
  }
  for (const menu of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'just words', 'menu', 'https://a@example.com', 5]) {
    assert.equal((await add({ menu }))[0], 400, String(menu));
  }
  assert.equal((await add({ credits: 3 }))[0], 400);
  assert.deepEqual((await add({ credits: 0 }))[1].credits, { breakfast: 0, dinner: 0 });
  assert.equal((await add({ credits: '' }))[1].credits, undefined);
});

test('only the family of whoever added a place can edit or delete it', async t => {
  const { call } = await start(t);
  const sam = await found(call, 'Sam', 'Smith'), bo = await found(call, 'Bo', 'Jones');
  const spot = { name: 'Pizza Place', area: 'Kissimmee', menu: 'example.com', meals: ['breakfast', 'dinner'] };
  assert.equal((await call('POST', 'restaurants', { ...spot, personId: sam.id }, bo.token))[0], 403);
  const [, { custom: [{ id }] }] = await call('POST', 'restaurants', { ...spot, personId: bo.id }, bo.token);
  await call('POST', 'restaurants', { ...spot, name: 'Other', personId: sam.id }, sam.token);
  const vote = (who, meals) => call('PUT', 'votes', { personId: who.id, restaurantId: id, value: 3, meals }, who.token);
  await vote(sam, ['breakfast']);
  await vote(bo, ['dinner']);

  for (const [token, status] of [['', 403], ['nonsense', 403], [sam.token, 400]]) {
    assert.equal((await call('PUT', `restaurants/${id}`, spot, token))[0], status);
    assert.equal((await call('DELETE', `restaurants/${id}`, undefined, token))[0], status);
  }
  assert.equal((await call('PUT', 'restaurants/space-220', { ...spot, name: 'X' }, bo.token))[0], 404);
  assert.equal((await call('DELETE', 'restaurants/space-220', undefined, bo.token))[0], 404);

  const put = body => call('PUT', `restaurants/${id}`, { ...spot, ...body }, bo.token);
  assert.equal((await put({ name: 'other' }))[0], 409);
  assert.equal((await put({ name: 'Space 220' }))[0], 409);
  assert.equal((await put({ meals: [] }))[0], 400);
  assert.equal((await put({ menu: 'javascript:alert(1)' }))[0], 400);
  const [status, edited] = await put({ name: 'pizza place', menu: '', meals: ['dinner'] });
  assert.equal(status, 200);
  assert.deepEqual(edited.custom[0], { id, name: 'pizza place', area: 'Kissimmee', meals: ['dinner'], addedBy: bo.id });
  assert.equal(edited.votes[sam.id][id], 3, 'votes survive an edit');
  assert.equal(edited.meals[sam.id][id], undefined, 'a meal no longer served is dropped');
  assert.deepEqual(edited.meals[bo.id][id], ['dinner']);

  const [, after] = await call('DELETE', `restaurants/${id}`, undefined, bo.token);
  assert.deepEqual(after.custom.map(r => r.name), ['Other']);
  assert.equal(JSON.stringify([after.votes, after.meals]).includes(id), false);
  assert.equal((await call('DELETE', `restaurants/${id}`, undefined, bo.token))[0], 404);
});

test('groups are at least 4 people and 2 adults unless set, and a bad number stops the server', async t => {
  const { call, dataFile } = await start(t);
  const [, state] = await call('GET', 'state');
  assert.deepEqual([state.minParty, state.minAdults], [4, 2]);
  await assert.rejects(createApp({ dataFile, minParty: 'four' }), /MIN_PARTY/);
  await assert.rejects(createApp({ dataFile, minAdults: -1 }), /MIN_ADULTS/);
});

test('nobody votes on the fill-in place, and older votes for it are dropped', async t => {
  const { call } = await start(t, {
    people: [{ id: 'sam', name: 'Sam', ...trip }], votes: { sam: { 'resort-cafeteria': 3, 'space-220': 1 } }, meals: { sam: { 'resort-cafeteria': ['dinner'] } },
  });
  const [, state] = await call('GET', 'state');
  assert.deepEqual([state.votes.sam, state.meals.sam], [{ 'space-220': 1 }, {}]);
  const bo = await found(call, 'Bo', 'Jones');
  assert.equal((await call('PUT', 'votes', { personId: bo.id, restaurantId: 'resort-cafeteria', value: 1 }, bo.token))[0], 400);
});

test('family members can pay for a meal themselves, and only for their own family', async t => {
  const { call } = await start(t);
  const sam = await found(call, 'Sam', 'Smith');
  const bo = await found(call, 'Bo', 'Jones');
  const pay = (personIds, more, token = sam.token) => call('PUT', 'cash', { personIds, restaurantId: 'jaleo', meal: 'dinner', paying: true, ...more }, token);
  assert.deepEqual((await pay([sam.id]))[1].cash, { [sam.id]: { jaleo: 'dinner' } });
  assert.equal((await pay([sam.id, bo.id]))[0], 403);
  assert.equal((await pay([]))[0], 400);
  assert.equal((await pay([sam.id], { meal: 'breakfast' }))[0], 400);
  assert.equal((await pay([sam.id], { restaurantId: 'resort-cafeteria' }))[0], 400);
  assert.deepEqual((await pay([sam.id], { paying: false }))[1].cash, { [sam.id]: {} });
  await pay([sam.id]);
  const [, state] = await call('PUT', 'votes', { personId: sam.id, restaurantId: 'jaleo', value: -2 }, sam.token);
  assert.deepEqual(state.cash[sam.id], {}, 'heck no ends it');
  assert.equal((await pay([sam.id]))[0], 400);
});
