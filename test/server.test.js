import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';

test('join, vote, persist, and reject bad input', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dining-'));
  const dataFile = join(dir, 'party.json');
  const start = async () => {
    const app = await createApp({ dataFile, partyCode: 'mouse' });
    await new Promise(done => app.listen(0, done));
    const call = async (method, path, body, code = 'mouse', token = '') => {
      const res = await fetch(`http://localhost:${app.address().port}/api/${path}`, {
        method, headers: { 'content-type': 'application/json', 'x-party-code': code, 'x-person-token': token }, body: body && JSON.stringify(body),
      });
      return [res.status, await res.json()];
    };
    return { app, call };
  };
  let { app, call } = await start();
  t.after(async () => { app.close(); await rm(dir, { recursive: true }); });

  assert.equal((await call('GET', 'state', undefined, 'wrong'))[0], 401);
  const trip = { name: 'Sam', start: '2027-03-01', end: '2027-03-05' };
  const [, joined] = await call('POST', 'people', trip);
  assert.equal((await call('POST', 'people', { ...trip, name: 'sam' }))[0], 409);
  assert.equal((await call('POST', 'people', { ...trip, name: 'Bo', end: '2027-02-01' }))[0], 400);
  assert.equal((await call('POST', 'people', { ...trip, name: 'Bo', end: '2027-02-30' }))[0], 400);
  const pin = (value, create) => call('POST', 'pin', { personId: joined.added, pin: value, create });
  assert.equal((await pin('1234', false))[0], 409);
  assert.equal((await pin('12345', true))[0], 400);
  const [, { token }] = await pin('1234', true);
  const mine = (method, path, body) => call(method, path, body, 'mouse', token);
  assert.equal((await pin('9999', true))[0], 409, 'a set PIN cannot be replaced');

  // Someone else's token, or none, changes nothing.
  const [, bo] = await call('POST', 'people', { ...trip, name: 'Bo' });
  const [, { token: boToken }] = await call('POST', 'pin', { personId: bo.added, pin: '5678', create: true });
  for (const other of ['', 'nonsense', boToken]) {
    assert.equal((await call('PUT', 'votes', { personId: joined.added, restaurantId: 'space-220', value: 1 }, 'mouse', other))[0], 403);
    assert.equal((await call('PUT', `people/${joined.added}`, { ...trip, name: 'X' }, 'mouse', other))[0], 403);
    assert.equal((await call('DELETE', `people/${joined.added}`, undefined, 'mouse', other))[0], 403);
  }
  assert.equal((await call('DELETE', `people/${bo.added}`, undefined, 'mouse', boToken))[0], 200);

  // Nothing secret reaches the page.
  const [, visible] = await call('GET', 'state');
  assert.deepEqual(visible.hasPin, [joined.added]);
  assert.equal(visible.pins, undefined);
  assert.equal(visible.sessions, undefined);

  const vote = { personId: joined.added, restaurantId: 'space-220', value: 3, meals: ['dinner'] };
  assert.equal((await mine('PUT', 'votes', vote))[0], 200);
  assert.equal((await mine('PUT', 'votes', { ...vote, value: 9 }))[0], 400);
  assert.equal((await mine('PUT', 'votes', { ...vote, meals: ['breakfast'] }))[0], 400);

  // Lunch picks saved before lunch was dropped are cleaned up on start.
  app.close();
  const saved = JSON.parse(await readFile(dataFile, 'utf8'));
  saved.meals[joined.added]['jaleo'] = ['lunch'];
  saved.meals[joined.added]['the-plaza-restaurant'] = ['breakfast'];
  saved.custom.push({ id: 'c1', name: 'Lunch spot', area: 'x', meals: ['lunch'] }, { id: 'c2', name: 'Both', area: 'x', meals: ['lunch', 'dinner'] });
  saved.maxPerDay = 3;
  saved.people[0].plan = 'table';
  await writeFile(dataFile, JSON.stringify(saved));
  ({ app, call } = await start());
  const [, state] = await call('GET', 'state');
  assert.equal(state.votes[joined.added]['space-220'], 3);
  assert.deepEqual(state.meals[joined.added]['space-220'], ['dinner']);
  assert.equal(state.meals[joined.added].jaleo, undefined);
  assert.equal(state.meals[joined.added]['the-plaza-restaurant'], undefined);
  assert.deepEqual(state.custom.map(r => [r.id, r.meals]), [['c2', ['dinner']]]);
  assert.equal(state.maxPerDay, 2);
  assert.equal('plan' in state.people[0], false);
  assert.ok(state.restaurants.every(r => r.meals.length && !r.meals.includes('lunch')));

  // Signed-in phones survive a restart, the PIN still works, and guessing is cut off.
  assert.equal((await call('PUT', 'votes', vote, 'mouse', token))[0], 200);
  assert.equal((await pin('1234', false))[0], 200);
  for (let i = 0; i < 5; i++) assert.equal((await pin('0000', false))[0], 403);
  assert.equal((await pin('1234', false))[0], 429);

  // The host can clear a forgotten PIN without losing votes.
  app.close();
  await promisify(execFile)(process.execPath, [new URL('../reset-pin.js', import.meta.url).pathname, 'sam'], { env: { ...process.env, DATA_FILE: dataFile } });
  ({ app, call } = await start());
  assert.equal((await call('PUT', 'votes', vote, 'mouse', token))[0], 403);
  const [status, again] = await pin('4321', true);
  assert.equal(status, 200);
  assert.equal(again.votes[joined.added]['space-220'], 3);
});

test('every listed restaurant links to its menu, except the walk around EPCOT', async () => {
  const { default: list } = await import('../restaurants.js');
  assert.deepEqual(list.filter(r => !r.menu).map(r => r.id), ['epcot-around-the-world']);
  assert.equal(new Set(list.map(r => r.menu)).size, list.length, 'two places share a link');
});

test('an added restaurant can carry a menu link, but only a web address', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dining-'));
  const app = await createApp({ dataFile: join(dir, 'party.json') });
  await new Promise(done => app.listen(0, done));
  t.after(async () => { app.close(); await rm(dir, { recursive: true }); });
  let n = 0, token = '';
  const post = (path, body) => fetch(`http://localhost:${app.address().port}/api/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-person-token': token }, body: JSON.stringify(body),
  });
  const add = async menu => {
    const res = await post('restaurants', { name: `Place ${n++}`, area: 'x', meals: ['dinner'], menu });
    return [res.status, (await res.json()).custom?.at(-1).menu];
  };
  assert.equal((await add(undefined))[0], 403, 'adding needs a sign-in');
  const { added } = await (await post('people', { name: 'Sam', start: '2027-03-01', end: '2027-03-05' })).json();
  ({ token } = await (await post('pin', { personId: added, pin: '1234', create: true })).json());
  assert.deepEqual(await add(undefined), [200, undefined]);
  assert.deepEqual(await add(''), [200, undefined]);
  assert.deepEqual(await add('https://example.com/menu?x=1'), [200, 'https://example.com/menu?x=1']);
  assert.deepEqual(await add('example.com/menu'), [200, 'https://example.com/menu']);
  assert.deepEqual(await add('example.com:8080/menu'), [200, 'https://example.com:8080/menu']);
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'just words', 'menu', 'https://a@example.com', 5]) {
    assert.equal((await add(bad))[0], 400, String(bad));
  }
});

test('only the person who added a place can edit or delete it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dining-'));
  const app = await createApp({ dataFile: join(dir, 'party.json') });
  await new Promise(done => app.listen(0, done));
  t.after(async () => { app.close(); await rm(dir, { recursive: true }); });
  const call = async (method, path, body, token = '') => {
    const res = await fetch(`http://localhost:${app.address().port}/api/${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-person-token': token }, body: body && JSON.stringify(body),
    });
    return [res.status, await res.json()];
  };
  const join1 = async name => {
    const [, { added }] = await call('POST', 'people', { name, start: '2027-03-01', end: '2027-03-05' });
    const [, { token }] = await call('POST', 'pin', { personId: added, pin: '1234', create: true });
    return { id: added, token };
  };
  const sam = await join1('Sam'), bo = await join1('Bo');
  const spot = { name: 'Pizza Place', area: 'Kissimmee', menu: 'example.com', meals: ['breakfast', 'dinner'] };
  const [, { custom: [{ id }] }] = await call('POST', 'restaurants', spot, bo.token);
  await call('POST', 'restaurants', { ...spot, name: 'Other', addedBy: bo.id }, sam.token);
  const vote = (who, meals) => call('PUT', 'votes', { personId: who.id, restaurantId: id, value: 3, meals }, who.token);
  await vote(sam, ['breakfast']);
  await vote(bo, ['dinner']);

  for (const token of ['', 'nonsense']) {
    assert.equal((await call('PUT', `restaurants/${id}`, spot, token))[0], 403);
    assert.equal((await call('DELETE', `restaurants/${id}`, undefined, token))[0], 403);
  }
  assert.equal((await call('PUT', `restaurants/${id}`, { ...spot, name: 'Mine' }, sam.token))[0], 400);
  assert.equal((await call('DELETE', `restaurants/${id}`, undefined, sam.token))[0], 400);
  const [, { custom }] = await call('GET', 'state');
  assert.deepEqual(custom.map(c => [c.name, c.addedBy]), [['Pizza Place', bo.id], ['Other', sam.id]]);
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

test('dining credits and added costs are checked and saved', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dining-'));
  const app = await createApp({ dataFile: join(dir, 'party.json') });
  await new Promise(done => app.listen(0, done));
  t.after(async () => { app.close(); await rm(dir, { recursive: true }); });
  let token = '';
  const call = async (method, path, body) => {
    const res = await fetch(`http://localhost:${app.address().port}/api/${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-person-token': token }, body: JSON.stringify(body),
    });
    return [res.status, await res.json()];
  };
  const trip = { name: 'Sam', start: '2027-03-01', end: '2027-03-05' };
  for (const credits of [-1, 1.5, 100, '5', 'x', true]) assert.equal((await call('POST', 'people', { ...trip, credits }))[0], 400, String(credits));
  const [, { added }] = await call('POST', 'people', { ...trip, credits: 5 });
  ({ token } = (await call('POST', 'pin', { personId: added, pin: '1234', create: true }))[1]);
  const save = async body => (await call('PUT', `people/${added}`, { ...trip, ...body }))[1].people[0].credits;
  assert.equal(await save({}), 5, 'an older page does not wipe the credits');
  assert.equal(await save({ credits: 8 }), 8);
  assert.equal(await save({ credits: null }), undefined);
  assert.equal(await save({ credits: 0 }), undefined);

  const spot = { name: 'Spot', area: 'x', meals: ['breakfast', 'dinner'] };
  assert.equal((await call('POST', 'restaurants', { ...spot, credits: 3 }))[0], 400);
  const [, { custom: [{ id, credits }] }] = await call('POST', 'restaurants', { ...spot, credits: 0 });
  assert.deepEqual(credits, { breakfast: 0, dinner: 0 });
  assert.equal((await call('PUT', `restaurants/${id}`, { ...spot, credits: '' }))[1].custom[0].credits, undefined);
});
