import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID, randomBytes, timingSafeEqual, createHash, scryptSync } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import seed from './restaurants.js';
import { MEALS, WANT, MUST, NO, HECK_NO, tripDays } from './public/scheduler.js';
import { COSTS, AGES } from './public/credits.js';

const root = dirname(fileURLToPath(import.meta.url));
const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/scheduler.js': ['scheduler.js', 'text/javascript'],
  '/planner.js': ['planner.js', 'text/javascript'],
  '/credits.js': ['credits.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

// PINs, sign-ins and credits used to belong to each person. Now they belong to a family, and everyone
// is in one. The PINs a family's members already chose all keep working. Returns whether it changed anything.
function moveIntoFamilies(data) {
  const before = JSON.stringify(data);
  for (const p of data.people) {
    if (!data.families.some(f => f.id === p.family)) {
      p.family = randomUUID();
      data.families.push({ id: p.family, name: `${p.name}'s family`, adult: p.credits || 0, kid: 0 });
    }
    delete p.credits;
    delete p.plan;
    for (const kept of [data.pins, data.sessions]) {
      if (kept[p.id]) kept[p.family] = [...(kept[p.family] || []), kept[p.id]].flat();
      delete kept[p.id];
    }
  }
  return JSON.stringify(data) !== before;
}

export async function createApp({ dataFile, partyCode = '', minParty = 4, minAdults = 2 }) {
  minParty = Number(minParty);
  if (!Number.isInteger(minParty) || minParty < 1) throw new Error('MIN_PARTY must be a whole number, 1 or more.');
  minAdults = Number(minAdults);
  if (!Number.isInteger(minAdults) || minAdults < 0) throw new Error('MIN_ADULTS must be a whole number, 0 or more.');
  let data = { people: [], families: [], votes: {}, meals: {}, pins: {}, sessions: {}, cash: {}, custom: [], maxPerDay: 2 };
  try {
    data = { ...data, ...JSON.parse(await readFile(dataFile, 'utf8')) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error; // never overwrite a file we can't read
  }
  // Drop anything saved for a meal the party no longer books or the restaurant no longer serves.
  const booked = list => list.filter(m => MEALS.includes(m));
  data.custom = data.custom.map(r => ({ ...r, meals: booked(r.meals) })).filter(r => r.meals.length);
  const dropUnservedMeals = () => {
    for (const mine of Object.values(data.meals)) {
      for (const id of Object.keys(mine)) {
        const served = [...seed, ...data.custom].find(r => r.id === id)?.meals || [];
        mine[id] = mine[id].filter(m => served.includes(m));
        if (!mine[id].length) delete mine[id];
      }
    }
    for (const mine of Object.values(data.cash)) {
      for (const [id, meal] of Object.entries(mine)) {
        if (![...seed, ...data.custom].find(r => r.id === id)?.meals.includes(meal)) delete mine[id];
      }
    }
  };
  dropUnservedMeals();
  for (const { id } of seed.filter(r => r.fillsIn)) {
    for (const mine of [...Object.values(data.votes), ...Object.values(data.meals)]) delete mine[id];
  }
  const migrated = moveIntoFamilies(data);
  data.maxPerDay = Math.min(data.maxPerDay, MEALS.length);
  await mkdir(dirname(dataFile), { recursive: true });

  let saving = Promise.resolve();
  const save = () => {
    saving = saving.catch(() => {}).then(async () => {
      await writeFile(`${dataFile}.tmp`, JSON.stringify(data));
      await rename(`${dataFile}.tmp`, dataFile);
    });
    return saving;
  };

  if (migrated) await save(); // so new family ids stay the same after a restart

  // Everything the page sees. PINs and sessions stay here; only which families have a PIN is shared.
  const state = () => {
    const { pins, sessions, ...shared } = data;
    return { ...shared, minParty, minAdults, hasPin: Object.keys(pins), restaurants: [...seed, ...data.custom] };
  };
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  const text = (value, label, max) => {
    const s = typeof value === 'string' ? value.trim() : '';
    if (!s || s.length > max) fail(400, `${label} must be 1 to ${max} characters.`);
    return s;
  };
  // Web addresses only: a "javascript:" link would run in everyone's browser.
  const webLink = value => {
    if (value === undefined || value === '') return undefined;
    const s = text(value, 'Menu link', 500);
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s) ? s : `https://${s}`);
      if (/^https?:$/.test(url.protocol) && url.hostname.includes('.') && !url.username) return url.href;
    } catch { /* not an address */ }
    return fail(400, "That menu link isn't a web address.");
  };
  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
  const familyName = (value, id) => {
    const name = text(value, 'Family name', 60);
    if (data.families.some(f => f.id !== id && f.name.toLowerCase() === name.toLowerCase())) fail(409, `"${name}" is already a family. Pick it from the list.`);
    return name;
  };
  const creditCount = value => (Number.isInteger(value) && value >= 0 && value <= 999 ? value : fail(400, 'Dining credits must be a whole number up to 999.'));
  const dropEmptyFamilies = () => {
    for (const { id } of data.families.filter(f => !data.people.some(p => p.family === f.id))) {
      data.families = data.families.filter(f => f.id !== id);
      delete data.pins[id];
      delete data.sessions[id];
    }
  };
  const person = (body, id) => {
    const name = text(body.name, 'Name', 40);
    const { start, end } = body;
    if (!isDate(start) || !isDate(end)) fail(400, 'Enter both trip dates.');
    if (end < start) fail(400, 'The last day is before the first day.');
    if (tripDays(start, end).length > 30) fail(400, 'Trips can be at most 30 days.');
    if (data.people.some(p => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
      fail(409, `"${name}" is already on the list. Use a different name, or pick them from the list.`);
    }
    const result = { id, name, start, end };
    if (body.age !== undefined) {
      if (!AGES.includes(body.age)) fail(400, 'Choose an age group.');
      result.age = body.age;
    }
    return result;
  };
  const place = (body, id) => {
    const name = text(body.name, 'Name', 60);
    const meals = MEALS.filter(m => Array.isArray(body.meals) && body.meals.includes(m));
    if (!meals.length) fail(400, 'Choose at least one meal.');
    if (state().restaurants.some(r => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) fail(409, 'Already listed.');
    const cost = body.credits ?? '';
    if (cost !== '' && !COSTS.includes(cost)) fail(400, 'Bad credit cost.');
    const credits = cost === '' ? undefined : Object.fromEntries(meals.map(m => [m, cost]));
    return { id, name, area: text(body.area, 'Area', 30), menu: webLink(body.menu), credits, meals };
  };
  // Only whoever added a place can change it; the built-in list can't be changed from the app.
  const ownPlace = (id, token) => {
    if (!data.families.some(f => signedInTo(f.id, token))) fail(403, 'Pick your name and enter your PIN first.');
    const found = data.custom.find(r => r.id === id) || fail(404, "That place was deleted or can't be changed.");
    // Not a 403: the page takes that to mean the sign-in has ended.
    if (!signedInTo(data.people.find(p => p.id === found.addedBy)?.family, token)) fail(400, 'Only the person who added this place can change it.');
    return found;
  };
  const findPerson = id => data.people.find(p => p.id === id) || fail(404, 'That person was removed.');

  const digest = s => createHash('sha256').update(s).digest();
  const hashPin = (pin, salt) => scryptSync(pin, salt, 32).toString('hex');
  const misses = new Map(); // family id -> { count, until }
  const newPin = pin => {
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) fail(400, 'A PIN is 4 digits.');
    const salt = randomBytes(16).toString('hex');
    return { salt, hash: hashPin(pin, salt) };
  };
  const signedInTo = (familyId, token) => Boolean(token && data.sessions[familyId]?.includes(digest(token).toString('hex')));

  // Sets a family's PIN the first time, checks it after that. Returns a token for their changes.
  function signIn({ familyId, pin, create }) {
    if (!data.families.some(f => f.id === familyId)) fail(404, 'That family is gone. Pick another.');
    const saved = data.pins[familyId];
    if (!saved && !create) fail(409, 'No PIN is set yet. Create one.');
    if (saved && create) fail(409, 'This family already has a PIN. Enter it.');
    const entered = newPin(pin);
    if (saved) {
      const miss = misses.get(familyId) || { count: 0, until: 0 };
      if (miss.until > Date.now()) fail(429, `Too many wrong PINs. Try again in ${Math.ceil((miss.until - Date.now()) / 60000)} min.`);
      if (!saved.some(s => timingSafeEqual(Buffer.from(hashPin(pin, s.salt), 'hex'), Buffer.from(s.hash, 'hex')))) {
        miss.count++;
        if (miss.count >= 5) { miss.count = 0; miss.until = Date.now() + 15 * 60000; }
        misses.set(familyId, miss);
        fail(403, 'That PIN is not right.');
      }
      misses.delete(familyId);
    } else data.pins[familyId] = [entered];
    const token = randomBytes(32).toString('hex');
    data.sessions[familyId] = [...(data.sessions[familyId] || []), digest(token).toString('hex')].slice(-30);
    return token;
  }

  // Getting into a family takes its PIN, unless this phone is already signed in to it. Creating one
  // sets its PIN. Call it last, so nothing is created when something else is wrong.
  function enterFamily(body, token) {
    if (body.newFamily !== undefined) {
      const family = { id: randomUUID(), name: familyName(body.newFamily), adult: 0, kid: 0 };
      newPin(body.pin); // checks it
      data.families.push(family);
      return { family: family.id, token: signIn({ familyId: family.id, pin: body.pin, create: true }) };
    }
    if (!body.family) fail(400, 'Choose a family, or create a new one.');
    if (signedInTo(body.family, token)) return { family: body.family };
    return { family: body.family, token: signIn({ familyId: body.family, pin: body.pin, create: body.create }) };
  }

  // Anyone signed in to a family can act for everyone in it.
  function authorize(personId, token) {
    if (!signedInTo(findPerson(personId).family, token)) fail(403, 'Pick your name and enter your PIN first.');
  }

  async function api(method, path, body, token) {
    const [, , kind, id] = path.split('/');
    if (method === 'GET' && kind === 'state') return state();
    if (method === 'POST' && kind === 'people') {
      if (data.people.length >= 100) fail(400, 'The party is full.');
      const added = person(body, randomUUID());
      const entered = enterFamily(body, token);
      data.people.push({ ...added, family: entered.family });
      await save();
      return { ...state(), added: added.id, token: entered.token };
    }
    if (method === 'POST' && kind === 'pin') {
      const signedIn = signIn(body);
      await save();
      return { ...state(), token: signedIn };
    }
    if (method === 'PUT' && kind === 'people') {
      authorize(id, token);
      const changes = person(body, id);
      const moving = body.newFamily !== undefined || (body.family !== undefined && body.family !== findPerson(id).family);
      const entered = moving ? enterFamily(body, token) : {};
      Object.assign(findPerson(id), changes, moving ? { family: entered.family } : {});
      dropEmptyFamilies();
      await save();
      return { ...state(), token: entered.token };
    } else if (method === 'DELETE' && kind === 'people') {
      authorize(id, token);
      data.people = data.people.filter(p => p.id !== id);
      delete data.votes[id];
      delete data.meals[id];
      delete data.cash[id];
      dropEmptyFamilies();
    } else if (method === 'PUT' && kind === 'families') {
      const family = data.families.find(f => f.id === id) || fail(404, 'That family is gone.');
      if (!signedInTo(id, token)) fail(403, 'Enter this family\'s PIN first.');
      Object.assign(family, { name: familyName(body.name, id), adult: creditCount(body.adult), kid: creditCount(body.kid) });
    } else if (method === 'PUT' && kind === 'votes') {
      authorize(body.personId, token);
      const restaurant = state().restaurants.find(r => r.id === body.restaurantId) || fail(404, 'No such restaurant.');
      if (restaurant.fillsIn) fail(400, `${restaurant.name} isn't voted on. The plan uses it on free nights.`);
      if (![0, WANT, MUST, NO, HECK_NO].includes(body.value)) fail(400, 'Bad vote.');
      // Which meals they'd go for; none picked means any.
      const picked = body.meals ?? [];
      if (!Array.isArray(picked) || picked.some(m => !restaurant.meals.includes(m))) fail(400, 'That meal is not served there.');
      const meals = restaurant.meals.filter(m => picked.includes(m));
      const mine = (data.votes[body.personId] ||= {});
      const myMeals = (data.meals[body.personId] ||= {});
      if (body.value > 0 && meals.length) myMeals[body.restaurantId] = meals;
      else delete myMeals[body.restaurantId];
      if (body.value) mine[body.restaurantId] = body.value;
      else delete mine[body.restaurantId];
      // Turning a place down, or picking another meal there, ends paying for it.
      const paidMeal = data.cash[body.personId]?.[body.restaurantId];
      if (paidMeal && (body.value <= 0 || (meals.length && !meals.includes(paidMeal)))) delete data.cash[body.personId][body.restaurantId];
    } else if (method === 'PUT' && kind === 'cash') {
      // Family members paying for one meal themselves instead of using credits.
      const { personIds, restaurantId, meal, paying } = body;
      if (!Array.isArray(personIds) || !personIds.length || personIds.length > 100) fail(400, 'Choose who is paying.');
      for (const person of personIds) authorize(person, token);
      const restaurant = state().restaurants.find(r => r.id === restaurantId) || fail(404, 'No such restaurant.');
      if (restaurant.fillsIn || !restaurant.meals.includes(meal)) fail(400, 'That meal is not served there.');
      if (paying && personIds.some(person => data.votes[person]?.[restaurantId] === HECK_NO)) fail(400, 'Someone there said heck no. Change that vote first.');
      for (const person of personIds) {
        if (paying) (data.cash[person] ||= {})[restaurantId] = meal;
        else delete data.cash[person]?.[restaurantId];
      }
    } else if (method === 'PUT' && kind === 'picks') {
      // Replaces one person's picks with a copy of a family member's.
      authorize(body.from, token);
      authorize(body.to, token);
      for (const kept of [data.votes, data.meals]) kept[body.to] = structuredClone(kept[body.from] || {});
      delete data.cash[body.to];
    } else if (method === 'POST' && kind === 'restaurants') {
      authorize(body.personId, token);
      if (data.custom.length >= 100) fail(400, 'Too many added restaurants.');
      data.custom.push({ ...place(body, `custom-${randomUUID()}`), addedBy: body.personId });
    } else if (method === 'PUT' && kind === 'restaurants') {
      Object.assign(ownPlace(id, token), place(body, id));
      dropUnservedMeals();
    } else if (method === 'DELETE' && kind === 'restaurants') {
      ownPlace(id, token);
      data.custom = data.custom.filter(r => r.id !== id);
      for (const mine of [...Object.values(data.votes), ...Object.values(data.meals), ...Object.values(data.cash)]) delete mine[id];
    } else if (method === 'PUT' && kind === 'settings') {
      if (![1, 2].includes(body.maxPerDay)) fail(400, 'Choose 1 or 2.');
      data.maxPerDay = body.maxPerDay;
    } else {
      fail(404, 'Not found.');
    }
    await save();
    return state();
  }

  return createServer(async (req, res) => {
    const send = (status, type, content) => {
      res.writeHead(status, {
        'content-type': `${type}; charset=utf-8`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'self'",
      });
      res.end(content);
    };
    try {
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && files[path]) {
        const [file, type] = files[path];
        return send(200, type, await readFile(join(root, 'public', file)));
      }
      if (!path.startsWith('/api/')) return send(404, 'text/plain', 'Not found');
      if (partyCode && !timingSafeEqual(digest(String(req.headers['x-party-code'] || '')), digest(encodeURIComponent(partyCode)))) {
        fail(401, 'Enter the party code.');
      }
      let body = {};
      if (req.method === 'POST' || req.method === 'PUT') {
        // Requiring JSON keeps other websites from posting here with a plain form.
        if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'JSON only.');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > 10000) fail(413, 'Too big.');
          chunks.push(chunk);
        }
        try { body = JSON.parse(Buffer.concat(chunks)) || {}; } catch { fail(400, 'Bad JSON.'); }
      }
      send(200, 'application/json', JSON.stringify(await api(req.method, path, body, req.headers['x-person-token'])));
    } catch (error) {
      if (!error.status) console.error(error);
      send(error.status || 500, 'application/json', JSON.stringify({ error: error.status ? error.message : 'Something went wrong.' }));
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT || 3000;
  const app = await createApp({
    dataFile: process.env.DATA_FILE || join(root, 'data', 'party.json'),
    partyCode: process.env.PARTY_CODE,
    minParty: process.env.MIN_PARTY || undefined,
    minAdults: process.env.MIN_ADULTS || undefined,
  });
  app.listen(port, () => console.log(`Disney dining planner on http://localhost:${port}`));
}
