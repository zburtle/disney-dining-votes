import { buildSchedule, formatDay, formatRange, MEALS, WANT, MUST, NO, HECK_NO, points, groupNeeds } from './scheduler.js';
import { creditText, creditUse } from './credits.js';

const $ = selector => document.querySelector(selector);
const store = {
  get: key => localStorage.getItem(key) || '',
  set: (key, value) => localStorage.setItem(key, value),
};

let state = null;
// A phone signs in to a family with its PIN, then `me` is whichever member it's voting as.
let family = store.get('token') && store.get('family');
let me = store.get('token') && store.get('me');
let view = 'join';
let area = 'All';
let editing = false;
let adding = false; // filling in the form for someone new while signed in
let setup = null; // first-time setup: { step, newFamily, pin, queue, at }
let seen = '';
let schedule = null;
let opened = ''; // restaurant whose meal buttons should animate in
let order = null; // restaurant order, kept still while someone is voting

// Everything typed by people goes in as text nodes, never as HTML.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, attrs);
  node.append(...children.filter(c => c !== null && c !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

async function api(method, path, body) {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-party-code': encodeURIComponent(store.get('code')), 'x-person-token': store.get('token') },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

let version = 0; // bumps on every change, so a slow poll can't undo a newer vote

async function change(method, path, body) {
  version++;
  try {
    const result = await api(method, path, body);
    version++;
    apply(result);
    show('');
    return result;
  } catch (error) {
    if (error.status === 403) {
      signOut();
      view = 'join';
      render();
    }
    show(error.message);
    return null;
  }
}

async function refresh() {
  const before = version;
  try {
    const result = await api('GET', 'state');
    if (before !== version) return;
    $('#code-form').hidden = true;
    $('#join').hidden = false;
    apply(result);
    show('');
  } catch (error) {
    if (error.status === 401) {
      state = null;
      view = 'join';
      $('#code-form').hidden = false;
      $('#join').hidden = true;
      render();
      if (store.get('code')) show('That code is not right.');
    } else show("Can't reach the server. Retrying…");
  }
}

function actAs(id) {
  me = id;
  editing = false;
  adding = false;
  order = null;
  store.set('me', me);
  store.set('family', family);
  $('#person-form').reset();
}

function signOut() {
  family = '';
  setup = null;
  store.set('token', '');
  actAs('');
}

// Signed in to a family, a phone can act for anyone in it.
const canActFor = person => Boolean(family && person?.family === family);

// After anything that may have signed this phone in: carry on as that person.
function carryOnAs(id, result) {
  if (result.token) store.set('token', result.token);
  family = result.people.find(p => p.id === id)?.family || '';
  actAs(id);
  apply(result);
  show('');
}

// Asks for a family's PIN, or for a new one if it has none, then runs `send` with it.
let pinFor = null;

function askPin(request, error = '') {
  const isNew = !state.hasPin.includes(request.familyId);
  pinFor = { ...request, isNew };
  $('#pin-title').textContent = isNew ? `Create a PIN for ${request.name}` : `Enter the PIN for ${request.name}`;
  $('#pin-hint').textContent = isNew ? '4 digits. Everyone in the family uses this same PIN.' : "Your family's 4 digits.";
  $('#pin-error').textContent = error;
  const input = $('#pin input');
  input.classList.toggle('masked', !isNew); // not type=password: some phones then drop the number pad
  input.value = '';
  if (!$('#pin').open) $('#pin').showModal();
  input.focus();
}

function show(message) {
  $('#message').textContent = message;
  $('#message').hidden = !message;
}

function apply(result) {
  const { added, token, ...next } = result;
  const snapshot = JSON.stringify(next) + me;
  if (snapshot === seen) return;
  const first = !state;
  seen = snapshot;
  state = next;
  family ||= current()?.family || ''; // signed in before PINs belonged to families
  if (family && !state.families.some(f => f.id === family)) signOut();
  else if (me && !canActFor(current())) actAs('');
  if (first && me) view = 'vote';
  render();
}

const placeOf = r => r.resort || r.area;
// A restaurant's name and details, with a link to its menu when there is one.
const heading = (r, details) => el('div', { className: 'heading' },
  el('div', {}, el('strong', {}, r.name), el('small', {}, details)),
  r.menu ? el('a', { href: r.menu, target: '_blank', rel: 'noopener noreferrer', className: 'menu', ariaLabel: `Menu for ${r.name}, opens in a new tab` }, 'Menu') : null);
// Credit costs are only worth showing once a family has dining credits.
const cost = (r, meals) => (state.families.some(f => f.adult || f.kid) ? creditText(r, meals) : '');
const join = (...parts) => parts.filter(Boolean).join('\u00a0· ');
const membersOf = f => state.people.filter(p => p.family === f.id);
const current = () => state?.people.find(p => p.id === me);

const ages = { teen: ' (10–17)', kid: ' (kid)', under3: ' (under 3)' };

// The plan is worked out in the background. Until a new one is ready the last one stays up, without
// any people or places that have gone since.
let planner = null; // the worker, while it's busy or ready for more
let planning = false;
let plannedFor = '';
let planTimer = 0;
function requestPlan() {
  const { people, restaurants, votes, meals, cash, families, maxPerDay, minParty, minAdults } = state;
  const input = { people, restaurants, votes, meals, cash, families, maxPerDay, minParty, minAdults };
  const key = JSON.stringify(input);
  if (key === plannedFor) return;
  plannedFor = key;
  if (schedule) {
    const here = new Set(people.map(p => p.id)), open = new Set(restaurants.map(r => r.id));
    schedule = { ...schedule,
      ranked: schedule.ranked.filter(rid => open.has(rid)),
      alerts: schedule.alerts.filter(a => (!a.personId || here.has(a.personId)) && (a.pay || []).every(({ rid }) => open.has(rid))),
      sittings: schedule.sittings.filter(s => open.has(s.restaurantId)).map(s => ({ ...s, people: s.people.filter(id => here.has(id)) })).filter(s => s.people.length) };
  }
  if (planning) { planner?.terminate(); planner = null; } // what it's working on is out of date
  planning = true;
  clearTimeout(planTimer);
  planTimer = setTimeout(() => {
    // Without background workers, do it here.
    const fallBack = () => { planner = null; showPlan(buildSchedule(input)); };
    try {
      planner ||= new Worker('/planner.js', { type: 'module' });
      planner.onmessage = ({ data: { points: totals, ...plan } }) => showPlan({ ...plan, score: rid => totals[rid] || 0 });
      planner.onerror = event => { event.preventDefault(); fallBack(); };
      planner.postMessage(input);
    } catch { fallBack(); }
  }, 150);
}
function showPlan(plan) {
  planning = false;
  schedule = plan;
  const errors = schedule.alerts.filter(a => a.level === 'error').length;
  $('#badge').hidden = !errors;
  $('#badge').textContent = errors;
  if (view === 'top' || view === 'plan') render();
}

function render() {
  const person = current();
  if (view === 'setup' && !setup) view = 'join';
  $('#who').hidden = !person || Boolean(setup);
  $('nav').hidden = Boolean(setup);
  $('#setup-bar').hidden = $('#setup-picks').hidden = setup?.step !== 'picks';
  $('#who').textContent = person ? person.name : '';
  for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== `view-${view}`;
  for (const button of document.querySelectorAll('nav button')) {
    button.classList.toggle('on', button.dataset.view === view);
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  if (view !== 'vote') order = null;
  if (!state) return;
  requestPlan();
  const needsPlan = view === 'top' || view === 'plan';
  $('#planning').hidden = !needsPlan || !planning;
  $('#planning').textContent = schedule ? 'Updating the plan…' : 'Working out the plan…';
  if (needsPlan) $(`#view-${view}`).hidden = !schedule;
  if (needsPlan && !schedule) return;
  ({ join: renderJoin, setup: renderSetup, vote: renderVote, top: renderTop, plan: renderPlan })[view]();
}

function renderJoin() {
  $('#welcome').hidden = Boolean(me);
  $('#person-form').hidden = !me;
  $('#existing').hidden = !state.people.length;
  const button = p => el('button', {
    className: p.id === me ? 'person on' : 'person',
    onclick: () => {
      const go = () => { actAs(p.id); view = 'vote'; render(); scrollTo(0, 0); };
      if (canActFor(p)) { go(); return; }
      askPin({
        familyId: p.family,
        name: state.families.find(f => f.id === p.family).name,
        send: pin => api('POST', 'pin', { familyId: p.family, ...pin }),
        done: result => { carryOnAs(p.id, result); if (me) go(); },
      });
    },
  }, el('span', {}, p.name), el('small', {}, formatRange(p.start, p.end)));
  $('#people').replaceChildren(...state.families.flatMap(f => [el('small', { className: 'group' }, f.name), ...membersOf(f).map(button)]));
  $('#people-title').textContent = current() ? 'Switch person' : 'Already added? Pick your name';
  $('#join').classList.toggle('editing', editing || adding);
  renderFamilies();
  const person = current();
  $('#form-title').textContent = editing ? `${person.name}'s details` : 'Add a person';
  $('#form-submit').textContent = editing ? 'Save' : 'Add';
  $('#cancel-edit').hidden = !editing;
  $('#remove').hidden = !editing;
  $('#remove').textContent = `Remove ${person?.name} from the trip`;
  if (person && !editing && !adding && !$('#person-form').contains(document.activeElement) && !$('#person-form').name.value) {
    startEditing();
  }
}

// Fields are only refilled when the saved family changes, so typing isn't lost to a background refresh.
function renderFamilies() {
  const select = $('#person-form').elements.family;
  const options = [['', 'Choose…'], ...state.families.map(f => [f.id, f.name]), ['new', 'Create a new family…']];
  if (select.dataset.options !== JSON.stringify(options)) {
    const { value } = select;
    select.replaceChildren(...options.map(([id, name]) => el('option', { value: id }, name)));
    select.value = options.some(([id]) => id === value) ? value : '';
    select.dataset.options = JSON.stringify(options);
  }
  showNewFamily();

  const form = $('#family-form');
  const mine = state.families.find(f => f.id === current()?.family);
  form.hidden = !mine || adding;
  if (!mine) { form.dataset.saved = ''; return; }
  $('#add-kid').hidden = (current().age || 'adult') !== 'adult';
  $('#family-members').textContent = membersOf(mine).map(p => p.name + (ages[p.age] || '')).join(', ');
  if (form.dataset.saved !== JSON.stringify(mine)) {
    for (const key of ['name', 'adult', 'kid']) form.elements[key].value = mine[key] || '';
    form.dataset.saved = JSON.stringify(mine);
  }
}

function showNewFamily() {
  const { family, newFamily } = $('#person-form').elements;
  $('#new-family').hidden = family.value !== 'new';
  newFamily.required = family.value === 'new';
}

function startAdding(filled) {
  const form = $('#person-form');
  form.reset();
  editing = false;
  adding = true;
  for (const [key, value] of Object.entries(filled)) form.elements[key].value = value;
  render();
  scrollTo(0, 0);
}

function startEditing() {
  const person = current();
  editing = true;
  const form = $('#person-form');
  for (const key of ['name', 'start', 'end', 'family']) form.elements[key].value = person[key] || '';
  form.elements.age.value = person.age || 'adult';
  renderJoin();
}

// First-time setup: family, people, credits, then each person's picks on the usual Vote screen.
function goTo(step, more = {}) {
  setup = { ...setup, ...more, step };
  view = step === 'picks' ? 'vote' : 'setup';
  if (step === 'picks') {
    actAs(setup.queue[setup.at]);
    $('#search').value = '';
    area = 'All';
  }
  show('');
  render();
  scrollTo(0, 0);
}

// The same places, each a Want or Must for the same meals.
const picksKey = id => JSON.stringify(Object.entries(state.votes[id] || {}).map(([rid, v]) => [rid, v, state.meals[id]?.[rid]]).sort());
const picksOf = id => Object.values(state.votes[id] || {}).filter(v => v > 0).length; // Want and Must
const votesOf = id => Object.keys(state.votes[id] || {}).length; // including No and Heck no

function renderSetup() {
  if (setup.step === 'people' && !family && !setup.newFamily) setup.step = 'family';
  for (const step of ['family', 'people', 'credits', 'done']) $(`#setup-${step}`).hidden = setup.step !== step;
  const members = family ? state.people.filter(canActFor) : [];

  const { family: select } = $('#setup-family').elements;
  const options = [['new', 'Create a new family'], ...state.families.map(f => [f.id, f.name])];
  if (select.dataset.options !== JSON.stringify(options)) {
    const { value } = select;
    select.replaceChildren(...options.map(([id, name]) => el('option', { value: id }, name)));
    select.value = options.some(([id]) => id === value) ? value : 'new';
    select.dataset.options = JSON.stringify(options);
  }
  $('#setup-which').hidden = !state.families.length;
  showSetupFamily();

  const name = state.families.find(f => f.id === family)?.name || setup.newFamily;
  $('#setup-people-title').textContent = members.length ? `Who else is in ${name}?` : `Who's in ${name}? Start with yourself`;
  $('#setup-members').replaceChildren(...members.map(p => el('li', {},
    el('span', {}, p.name + (ages[p.age] || '')), el('small', {}, formatRange(p.start, p.end)))));
  $('#setup-people .back').hidden = members.length > 0; // the family is saved with its first person
  $('#setup-summary').replaceChildren(...members.filter(p => p.age !== 'under3').map(p => el('li', {},
    el('span', {}, p.name), el('small', {}, picksOf(p.id) === 1 ? '1 pick' : `${picksOf(p.id)} picks`))));
}

function showSetupFamily() {
  const { family: select, name, pin } = $('#setup-family').elements;
  const creating = select.value === 'new';
  const needsPin = creating || !state.hasPin.includes(select.value);
  $('#setup-name').hidden = !creating;
  name.required = creating;
  $('#setup-pin-label').textContent = needsPin ? 'Create a family PIN' : 'Family PIN';
  $('#setup-pin-hint').textContent = needsPin
    ? '4 digits. Your family uses it to sign in on other phones, so share it with them.'
    : 'The 4 digits your family uses.';
  pin.classList.toggle('masked', !needsPin);
}

function renderPicksStep() {
  const { queue, at } = setup;
  const nameOf = id => state.people.find(p => p.id === id)?.name;
  $('#setup-picks-title').textContent = `${nameOf(me)}'s picks`;
  $('#setup-count').textContent = `${picksOf(me)} picked`;
  $('#setup-picks-next').textContent = at + 1 < queue.length ? `Next: ${nameOf(queue[at + 1])}` : 'Finish';
}

// One button for each family member whose picks differ from this person's.
function renderCopy() {
  const others = state.people.filter(p => me && canActFor(p) && p.id !== me && votesOf(p.id) && picksKey(p.id) !== picksKey(me));
  for (const list of document.querySelectorAll('.copy')) {
    list.replaceChildren(...others.map(p => el('button', { type: 'button', onclick: () => copyPicks(p) }, `Same picks as ${p.name}`)));
  }
  $('#copy-picks').hidden = !others.length || Boolean(setup);
}

function copyPicks(from) {
  const count = votesOf(me);
  if (count && !confirm(`Replace ${current().name}'s ${count === 1 ? '1 vote' : `${count} votes`} with ${from.name}'s?`)) return;
  $('#copy-picks').open = false;
  change('PUT', 'picks', { from: from.id, to: me });
}

function renderVote() {
  const mates = state.people.filter(canActFor);
  $('#proxy').hidden = !me || mates.length < 2 || Boolean(setup);
  if (setup) renderPicksStep();
  renderCopy();
  const options = JSON.stringify(mates.map(p => [p.id, p.name]));
  if ($('#proxy').dataset.options !== options) { // left alone otherwise, as it may be open
    $('#proxy').replaceChildren(...mates.map(p => el('option', { value: p.id }, `For ${p.name}`)));
    $('#proxy').dataset.options = options;
  }
  $('#proxy').value = me;

  const votable = state.restaurants.filter(r => !r.fillsIn);
  const areas = ['All', 'My picks', ...new Set(votable.map(r => r.area))];
  if (!areas.includes(area)) area = 'All'; // its last place was moved or deleted
  $('#areas').replaceChildren(...areas.map(a => el('button', {
    className: a === area ? 'chip on' : 'chip',
    onclick: () => { area = a; order = null; renderVote(); },
  }, a)));
  $('#area-list').replaceChildren(...areas.slice(2).map(a => el('option', { value: a })));

  const mine = state.votes[me] || {};
  const myMeals = rid => state.meals[me]?.[rid] || [];
  const search = $('#search').value.trim().toLowerCase();
  const names = new Map(state.people.map(p => [p.id, p.name]));
  const fans = rid => Object.entries(state.votes).filter(([, v]) => v[rid]);
  const total = rid => fans(rid).reduce((n, [, v]) => n + points(v[rid]), 0);
  if (order?.length !== votable.length) {
    order = [...votable].sort((a, b) => total(b.id) - total(a.id) || a.name.localeCompare(b.name)).map(r => r.id);
  }
  const rows = votable
    .filter(r => `${r.name} ${placeOf(r)}`.toLowerCase().includes(search))
    .filter(r => area === 'All' || (area === 'My picks' ? mine[r.id] > 0 : r.area === area))
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

  const voteButton = (r, value, name, label) => el('button', {
    className: `vote${mine[r.id] === value ? ' on' : ''}${value === NO ? ' no' : value === HECK_NO ? ' heck' : ''}`,
    ariaPressed: String(mine[r.id] === value),
    onclick: async () => {
      if (!me) { view = 'join'; render(); show('Get started or pick your name first.'); return; }
      if (!(mine[r.id] > 0) && value > 0) opened = r.id;
      await change('PUT', 'votes', { personId: me, restaurantId: r.id, value: mine[r.id] === value ? 0 : value, meals: myMeals(r.id) });
      if (opened === r.id) opened = '';
    },
  }, icon(name), label);

  const mealPicker = r => {
    const picked = myMeals(r.id);
    return el('div', { className: opened === r.id ? 'meals appear' : 'meals' }, el('div', {},
      el('small', {}, picked.length ? 'Only for:' : 'Any meal, or pick:'),
      el('div', { className: 'meal-buttons' }, ...r.meals.map(meal => el('button', {
        className: picked.includes(meal) ? 'meal-button on' : 'meal-button',
        ariaPressed: String(picked.includes(meal)),
        onclick: () => change('PUT', 'votes', {
          personId: me, restaurantId: r.id, value: mine[r.id],
          meals: picked.includes(meal) ? picked.filter(m => m !== meal) : [...picked, meal],
        }),
      }, meal)))));
  };

  const manage = r => el('div', { className: 'manage' },
    el('button', { ariaLabel: `Edit ${r.name}`, onclick: () => editPlace(r) }, 'Edit'),
    el('button', { className: 'danger', ariaLabel: `Delete ${r.name}`, onclick: () => deletePlace(r) }, 'Delete'));

  $('#restaurants').replaceChildren(...rows.map(r => el('li', { className: 'card' },
    el('div', {},
      heading(r, join(placeOf(r), r.meals.join(', '), cost(r).replace(/(\d) /g, '$1\u00a0'))),
      fans(r.id).length ? el('small', { className: 'fans' },
        ...fans(r.id).sort(([, a], [, b]) => b[r.id] - a[r.id]).map(([id, v]) => voteTag(v[r.id], [names.get(id), (state.meals[id]?.[r.id] || []).join('/')].filter(Boolean).join(' · ')))) : null),
    el('div', {},
      el('div', { className: 'votes scale' }, voteButton(r, WANT, 'check', 'Want'), voteButton(r, MUST, 'heart', 'Must'), voteButton(r, NO, 'no', 'No'), voteButton(r, HECK_NO, 'heck', 'Heck no')),
      mine[r.id] > 0 && r.meals.length > 1 ? mealPicker(r) : null),
    me && r.addedBy === me ? manage(r) : null)));
  if (!rows.length) $('#restaurants').append(el('li', { className: 'card' }, 'Nothing here yet.'));
}

// A person's name, marked with how they feel about the place.
const MARKS = { [MUST]: ['heart', 'Must'], [WANT]: ['', 'Want'], [NO]: ['no', 'No'], [HECK_NO]: ['heck', 'Heck no'] };
function voteTag(vote, label) {
  const [mark, title] = MARKS[vote] || ['', ''];
  return el('span', { className: vote < 0 ? 'tag against' : 'tag', title }, mark ? icon(mark) : null, label);
}

function renderTop() {
  const names = new Map(state.people.map(p => [p.id, p.name]));
  const places = new Map(state.restaurants.map(r => [r.id, r]));
  const { ranked, score, sittings } = schedule;
  $('#top').replaceChildren(...ranked.map(rid => {
    const fans = state.people.filter(p => state.votes[p.id]?.[rid]).sort((a, b) => state.votes[b.id][rid] - state.votes[a.id][rid]);
    const count = vote => fans.filter(p => state.votes[p.id][rid] === vote).length;
    const [musts, wants, noes, hecks] = [MUST, WANT, NO, HECK_NO].map(count);
    const tables = sittings.filter(s => s.restaurantId === rid);
    const missing = fans.filter(p => state.votes[p.id][rid] > 0 && !tables.some(s => s.people.includes(p.id))).length;
    const rank = 1 + ranked.filter(other => score(other) > score(rid)).length; // ties share a place
    return el('li', { className: 'card ranked' },
      el('span', { className: 'rank' }, String(rank)),
      el('div', {},
        heading(places.get(rid), join(placeOf(places.get(rid)), musts && `${musts} must`, wants && `${wants} want`, noes && `${noes} no`, hecks && `${hecks} heck no`, cost(places.get(rid)))),
        el('small', { className: 'fans' }, ...fans.map(p => voteTag(state.votes[p.id][rid], names.get(p.id)))),
        el('small', { className: 'planned' }, tables.length
          ? `Planned: ${tables.map(s => `${formatDay(s.date)} ${s.meal}`).join('; ')}${missing ? ` (${missing} left out)` : ''}`
          : 'Not in the plan')));
  }));
  if (!ranked.length) $('#top').append(el('li', { className: 'card' }, 'No votes yet. The favorites appear here as people vote.'));
}

// Lets family members join a planned meal, or pay for one they're at, without using credits.
let payOpen = ''; // the meal whose list is open
function payFor(personIds, restaurantId, meal, paying) {
  return change('PUT', 'cash', { personIds, restaurantId, meal, paying });
}
function payList({ restaurantId, meal, date }) {
  const family = state.people.filter(p => me && canActFor(p) && p.start <= date && date <= p.end && state.votes[p.id]?.[restaurantId] !== HECK_NO);
  if (!family.length || state.restaurants.find(r => r.id === restaurantId).fillsIn) return null;
  const key = `${restaurantId}|${meal}`, isOpen = payOpen === key;
  const pays = p => state.cash[p.id]?.[restaurantId] === meal;
  const chip = (label, who) => el('button', { type: 'button', className: who.every(pays) ? 'chip on' : 'chip', ariaPressed: String(who.every(pays)),
    onclick: () => payFor(who.map(p => p.id), restaurantId, meal, !who.every(pays)) }, label);
  return el('div', { className: 'pay' },
    el('button', { type: 'button', className: 'link', ariaExpanded: String(isOpen), onclick: () => { payOpen = isOpen ? '' : key; renderPlan(); } }, 'Pay out of pocket'),
    isOpen ? el('div', { className: 'pay-who' }, el('small', {}, 'Tap who is going and paying for themselves, without credits.'),
      family.length > 1 ? chip('Whole family', family) : null, ...family.map(p => chip(p.name, [p]))) : null);
}

function renderPlan() {
  $('#max').value = state.maxPerDay;
  const onlyMine = $('#scope').value === 'me' && me;
  const names = new Map(state.people.map(p => [p.id, p.name]));
  const places = new Map(state.restaurants.map(r => [r.id, r]));

  const alerts = schedule.alerts.filter(a => !onlyMine || !a.personId || a.personId === me);
  const card = a => el('div', { className: `alert ${a.level}` }, el('strong', {}, a.title), el('p', {}, a.detail),
    ...(a.pay || []).filter(() => canActFor(state.people.find(p => p.id === a.personId))).map(({ rid, meal }) => {
      const paying = state.cash[a.personId]?.[rid] === meal;
      return el('button', { type: 'button', onclick: () => payFor([a.personId], rid, meal, !paying) }, `${paying ? 'Stop paying' : 'Pay'} out of pocket for ${places.get(rid).name}`);
    }));
  const notes = alerts.filter(a => a.level !== 'error');
  $('#alerts').replaceChildren(...alerts.filter(a => a.level === 'error').map(card));
  $('#notes').hidden = !notes.length;
  $('#notes summary').textContent = `Split groups and missed picks (${notes.length})`;
  $('#notes-list').replaceChildren(...notes.map(card));

  renderCredits(onlyMine);

  const sittings = schedule.sittings.filter(s => !onlyMine || s.people.includes(me));
  const days = Map.groupBy ? Map.groupBy(sittings, s => s.date) : group(sittings);
  $('#days').replaceChildren(...[...days].map(([date, list]) => el('div', { className: 'card' },
    el('h2', {}, formatDay(date)),
    ...list.map(s => el('div', { className: 'sitting' },
      el('span', { className: 'meal' }, s.meal),
      el('div', {},
        heading(places.get(s.restaurantId), join(placeOf(places.get(s.restaurantId)), s.people.length === 1 ? '1 person' : `${s.people.length} people`, cost(places.get(s.restaurantId), [s.meal]))),
        el('small', { className: 'fans' }, ...s.people.map(id => voteTag(state.votes[id]?.[s.restaurantId], names.get(id) + (state.cash[id]?.[s.restaurantId] === s.meal ? ' · paying' : '')))),
        payList(s)))))));
  if (!sittings.length) $('#days').append(el('p', { className: 'card' }, schedule.ranked.length && !onlyMine ? `Nothing planned yet. Every group needs ${groupNeeds(state)}.` : 'Vote for some restaurants and the plan appears here.'));
}

function renderCredits(onlyMine) {
  const rows = creditUse(state, schedule.sittings).filter(u => !onlyMine || u.family.id === current().family);
  const over = rows.filter(u => u.over).length;
  $('#credits').hidden = !rows.length;
  $('#credits summary').textContent = `Dining credits${over ? ` (${over} over)` : ''}`;
  const list = (label, names) => (names.length ? el('small', {}, `${label}: ${names.join(', ')}`) : null);
  const pool = ({ age, total, used, over: extra, members }) => el('div', {},
    el('div', { className: 'credit-top' }, el('span', {}, age === 'kid' ? 'Kids (3–9)' : 'Adults (10+)'),
      el('span', { className: extra ? 'danger' : '' }, `${used} of ${total} credits${extra ? `, ${extra} over` : ''}`)),
    members.length ? el('small', {}, members.map(m => `${m.name} ${m.used}`).join(', ')) : null);
  $('#credits-list').replaceChildren(...rows.sort((a, b) => b.over - a.over).map(u => el('div', { className: 'credit' },
    el('strong', {}, u.family.name),
    ...u.pools.filter(p => p.total || p.used).map(pool),
    u.over ? el('small', { className: 'danger' }, 'More than the credits entered. Check the number, or pay for a meal.') : null,
    list('Paying out of pocket', u.paying), list('Pay separately', u.notCovered), list('Uses quick-service credits', u.quick), list('Not counted', u.unknown))));
}

function group(sittings) {
  const days = new Map();
  for (const s of sittings) days.set(s.date, [...(days.get(s.date) || []), s]);
  return days;
}

for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    if (adding) actAs(me);
    view = button.dataset.view;
    render();
    scrollTo(0, 0);
  };
}
$('#who').onclick = () => { adding = false; view = 'join'; render(); if (me) startEditing(); };
$('#proxy').onchange = event => { actAs(event.target.value); render(); };
$('#search').oninput = () => state && renderVote();
$('#scope').onchange = () => schedule && renderPlan();
$('#max').onchange = event => change('PUT', 'settings', { maxPerDay: Number(event.target.value) });

$('#code-form').onsubmit = event => {
  event.preventDefault();
  store.set('code', event.target.elements.code.value);
  refresh();
};

for (const form of [$('#person-form'), $('#setup-people')]) {
  form.elements.start.onchange = event => {
    const { end } = form.elements;
    end.min = event.target.value;
    if (!end.value || end.value < event.target.value) end.value = event.target.value;
  };
}

$('#person-form').elements.family.onchange = event => {
  showNewFamily();
  if (event.target.value === 'new') $('#person-form').elements.newFamily.focus();
};

$('#family-form').onsubmit = async event => {
  event.preventDefault();
  const { name, adult, kid } = event.target.elements;
  const before = state.families.find(f => f.id === family);
  const credits = { adult: Number(adult.value), kid: Number(kid.value) };
  if (await change('PUT', `families/${family}`, { name: name.value, ...credits })) {
    document.activeElement.blur();
    $('#family-save').textContent = 'Saved';
    setTimeout(() => { $('#family-save').textContent = 'Save'; }, 2000);
    // New credits are best seen against the plan; a new name is already on screen.
    if (credits.adult === before.adult && credits.kid === before.kid) return;
    if (!credits.adult && !credits.kid) return;
    view = 'plan';
    render();
    $('#credits').open = true;
    scrollTo(0, 0);
  }
};

$('#person-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  const body = Object.fromEntries(new FormData(form));
  const creating = body.family === 'new';
  const familyId = creating ? '' : body.family;
  if (creating) delete body.family; else delete body.newFamily;
  const [method, path] = editing ? ['PUT', `people/${me}`] : ['POST', 'people'];
  const done = result => {
    form.elements.end.min = '';
    document.activeElement.blur();
    if (result.added) view = 'vote';
    carryOnAs(result.added || me, result);
    render();
    scrollTo(0, 0);
  };
  if (familyId && familyId === family) {
    const result = await change(method, path, body);
    if (result) done(result);
    return;
  }
  askPin({
    familyId,
    name: creating ? body.newFamily.trim() : state.families.find(f => f.id === familyId).name,
    send: pin => api(method, path, { ...body, ...pin }),
    done,
  });
};

for (const input of [$('#pin input'), $('#setup-family').elements.pin]) {
  input.oninput = () => {
    // Rewriting the value turns off the browser's length check, so only do it when needed.
    if (/\D/.test(input.value)) input.value = input.value.replace(/\D/g, '');
  };
}
$('#pin-cancel').onclick = () => $('#pin').close();
$('#pin form').onsubmit = async event => {
  event.preventDefault();
  const request = pinFor;
  $('#pin-submit').disabled = true;
  try {
    version++;
    const result = await request.send({ pin: $('#pin input').value, create: request.isNew });
    version++;
    $('#pin').close();
    request.done(result);
  } catch (error) {
    // Someone else may have set or cleared this PIN since the page last updated.
    if (error.status === 409) await refresh();
    askPin(request, error.message);
  } finally {
    $('#pin-submit').disabled = false;
  }
};

$('#start-setup').onclick = () => {
  for (const step of ['family', 'people', 'credits']) $(`#setup-${step}`).reset();
  goTo('family');
};
for (const button of document.querySelectorAll('.back')) {
  button.onclick = () => {
    const { step, at } = setup;
    if (step === 'family') { setup = null; view = 'join'; render(); }
    else if (step === 'picks' && at > 0) goTo('picks', { at: at - 1 });
    else goTo({ people: 'family', credits: 'people', picks: 'credits' }[step]);
  };
}
$('#setup-family').elements.family.onchange = showSetupFamily;
$('#setup-family').onsubmit = async event => {
  event.preventDefault();
  const { family: select, name, pin } = event.target.elements;
  if (select.value === 'new') {
    const newFamily = name.value.trim();
    if (state.families.some(f => f.name.toLowerCase() === newFamily.toLowerCase())) { show(`"${newFamily}" is already a family. Pick it from the list to join it.`); return; }
    goTo('people', { newFamily, pin: pin.value });
    return;
  }
  const familyId = select.value;
  try {
    version++;
    const result = await api('POST', 'pin', { familyId, pin: pin.value, create: !state.hasPin.includes(familyId) });
    version++;
    store.set('token', result.token);
    family = familyId;
    actAs('');
    apply(result);
    goTo('people', { newFamily: '', pin: '' });
  } catch (error) {
    pin.value = '';
    if (error.status === 409) await refresh(); // someone just set or cleared this PIN
    show(error.message);
  }
};

async function addMember() {
  const form = $('#setup-people');
  const body = Object.fromEntries(new FormData(form));
  Object.assign(body, family ? { family } : { newFamily: setup.newFamily, pin: setup.pin });
  const result = await change('POST', 'people', body);
  if (!result) return false;
  carryOnAs(result.added, result);
  form.elements.name.value = ''; // dates stay, as most families travel together
  form.elements.age.value = 'adult';
  return true;
}
$('#setup-people').onsubmit = async event => {
  event.preventDefault();
  if (await addMember()) { render(); scrollTo(0, 0); event.target.elements.name.focus(); }
};
$('#setup-people-next').onclick = async () => {
  const form = $('#setup-people');
  const someone = family && state.people.some(canActFor);
  // Anyone still typed in is added too, not lost.
  if (!someone || form.elements.name.value.trim()) {
    if (!form.reportValidity() || !await addMember()) return;
  }
  const mine = state.families.find(f => f.id === family);
  for (const key of ['adult', 'kid']) $('#setup-credits').elements[key].value = mine[key] || '';
  goTo('credits');
};

$('#setup-credits').onsubmit = async event => {
  event.preventDefault();
  const { adult, kid } = event.target.elements;
  const { name } = state.families.find(f => f.id === family);
  if (!await change('PUT', `families/${family}`, { name, adult: Number(adult.value), kid: Number(kid.value) })) return;
  // Under 3s don't need picks of their own, and nobody goes twice when joining a family that has voted.
  const queue = state.people.filter(p => canActFor(p) && p.age !== 'under3' && (setup.queue?.includes(p.id) || !votesOf(p.id))).map(p => p.id);
  if (queue.length) goTo('picks', { queue, at: 0 }); else goTo('done');
};
$('#setup-picks-next').onclick = () => {
  if (setup.at + 1 < setup.queue.length) goTo('picks', { at: setup.at + 1 }); else goTo('done');
};
$('#setup-finish').onclick = () => {
  const first = setup.queue?.[0] || state.people.find(canActFor)?.id;
  setup = null;
  $('#search').value = '';
  actAs(first);
  view = 'plan';
  render();
  scrollTo(0, 0);
};

$('#cancel-edit').onclick = () => {
  startAdding({ family: current().family }); // the next person is often in the same one
};
$('#add-kid').onclick = () => {
  const { start, end } = current();
  startAdding({ family, start, end, age: 'kid' });
  $('#person-form').elements.name.focus();
};

$('#remove').onclick = async () => {
  if (!confirm(`Remove ${current().name} and their votes?`)) return;
  await change('DELETE', `people/${me}`);
};

const placeFrom = form => ({
  name: form.elements.name.value,
  area: form.elements.area.value,
  menu: form.elements.menu.value.trim(),
  credits: /^\d$/.test(form.elements.credits.value) ? Number(form.elements.credits.value) : form.elements.credits.value,
  meals: MEALS.filter(m => form.elements[m].checked),
});

$('#add-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  if (!me) { view = 'join'; render(); scrollTo(0, 0); show('Get started or pick your name first.'); return; }
  if (await change('POST', 'restaurants', { ...placeFrom(form), personId: me })) form.reset();
};

$('#edit-title').after(...[...document.querySelectorAll('#add-form > label, #add-form > fieldset')].map(field => field.cloneNode(true)));
let editingPlace = '';

function editPlace(r) {
  editingPlace = r.id;
  const { elements } = $('#edit-form');
  for (const key of ['name', 'area', 'menu']) elements[key].value = r[key] || '';
  elements.credits.value = Object.values(r.credits || {})[0] ?? '';
  for (const meal of MEALS) elements[meal].checked = r.meals.includes(meal);
  $('#edit-error').textContent = '';
  $('#edit-place').showModal();
}

$('#edit-cancel').onclick = () => $('#edit-place').close();
$('#edit-form').onsubmit = async event => {
  event.preventDefault();
  const saved = await change('PUT', `restaurants/${editingPlace}`, placeFrom(event.target));
  if (saved || !me) { $('#edit-place').close(); return; }
  // The usual message would sit behind the dialog.
  $('#edit-error').textContent = $('#message').textContent;
  show('');
};

function deletePlace(r) {
  const votes = Object.values(state.votes).filter(v => v[r.id]).length;
  const warning = votes ? ` This also removes ${votes === 1 ? '1 vote' : `${votes} votes`} for it.` : '';
  if (confirm(`Delete ${r.name}?${warning}`)) change('DELETE', `restaurants/${r.id}`);
}

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
