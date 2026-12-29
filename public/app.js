import { buildSchedule, formatDay, formatRange, MEALS, WANT, MUST } from './scheduler.js';
import { creditText, creditUse } from './credits.js';

const $ = selector => document.querySelector(selector);
const store = {
  get: key => localStorage.getItem(key) || '',
  set: (key, value) => localStorage.setItem(key, value),
};

let state = null;
// `self` is who signed in on this phone. `me` is whose votes it's changing: self, or someone in
// their family.
let self = store.get('token') ? store.get('self') || store.get('me') : '';
let me = self && store.get('me');
let view = 'join';
let area = 'All';
let editing = false;
let adding = false; // filling in the form for someone new while signed in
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
      if (me !== self) actAs(self); else signOut();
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
  store.set('self', self);
  $('#person-form').reset();
}

function signOut() {
  self = '';
  store.set('token', '');
  actAs('');
}

// Yourself and your family need no PIN once you're signed in.
function canActFor(person) {
  const mine = state.people.find(p => p.id === self);
  return Boolean(mine && person && (person.id === self || (mine.family && person.family === mine.family)));
}

// The first pick of a name chooses its PIN; every later pick asks for it.
let pinFor = null;

function askPin(person, error = '') {
  const isNew = !state.hasPin.includes(person.id);
  pinFor = { id: person.id, isNew };
  $('#pin-title').textContent = isNew ? `Choose a PIN for ${person.name}` : `Enter ${person.name}'s PIN`;
  $('#pin-hint').textContent = isNew ? "4 digits. You'll need it to pick this name again." : '4 digits.';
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
  schedule = null;
  if (self && !state.people.some(p => p.id === self)) signOut();
  else if (me && !canActFor(current())) actAs(self);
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

function render() {
  const person = current();
  $('#who').hidden = !person;
  $('#who').textContent = person ? person.name : '';
  for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== `view-${view}`;
  for (const button of document.querySelectorAll('nav button')) {
    button.classList.toggle('on', button.dataset.view === view);
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  if (view !== 'vote') order = null;
  if (!state) return;
  schedule ||= buildSchedule(state);
  const errors = schedule.alerts.filter(a => a.level === 'error').length;
  $('#badge').hidden = !errors;
  $('#badge').textContent = errors;
  ({ join: renderJoin, vote: renderVote, top: renderTop, plan: renderPlan })[view]();
}

function renderJoin() {
  $('#existing').hidden = !state.people.length;
  const button = p => el('button', {
    className: p.id === me ? 'person on' : 'person',
    onclick: () => {
      if (!canActFor(p)) { askPin(p); return; }
      actAs(p.id);
      view = 'vote';
      render();
      scrollTo(0, 0);
    },
  }, el('span', {}, p.name), el('small', {}, formatRange(p.start, p.end)));
  const alone = state.people.filter(p => !p.family);
  $('#people').replaceChildren(
    ...state.families.flatMap(f => [el('small', { className: 'group' }, f.name), ...membersOf(f).map(button)]),
    ...(alone.length && state.families.length ? [el('small', { className: 'group' }, 'No family')] : []), ...alone.map(button));
  $('#people-title').textContent = current() ? 'Switch person' : 'Who are you?';
  $('#join').classList.toggle('editing', editing || adding);
  renderFamilies();
  const person = current();
  $('#form-title').textContent = editing ? `${me === self ? 'Your' : `${person.name}'s`} name and dates` : 'Add a person';
  $('#form-submit').textContent = editing ? 'Save' : adding ? 'Add' : 'Join';
  $('#cancel-edit').hidden = !editing;
  $('#remove').hidden = !editing;
  $('#remove').textContent = `Remove ${me === self ? 'me' : person?.name} from the trip`;
  if (person && !editing && !adding && !$('#person-form').contains(document.activeElement) && !$('#person-form').name.value) {
    startEditing();
  }
}

// Fields are only refilled when the saved family changes, so typing isn't lost to a background refresh.
function renderFamilies() {
  const select = $('#person-form').elements.family;
  const options = [['', 'None'], ...state.families.map(f => [f.id, f.name]), ['new', 'New family…']];
  if (select.dataset.options !== JSON.stringify(options)) {
    const { value } = select;
    select.replaceChildren(...options.map(([id, name]) => el('option', { value: id }, name)));
    select.value = options.some(([id]) => id === value) ? value : '';
    select.dataset.options = JSON.stringify(options);
  }
  showNewFamily();

  const form = $('#family-form');
  const family = state.families.find(f => f.id === current()?.family);
  form.hidden = !family || adding;
  if (!family) { form.dataset.saved = ''; return; }
  $('#add-kid').hidden = (state.people.find(p => p.id === self).age || 'adult') !== 'adult';
  const ages = { kid: ' (kid)', under3: ' (under 3)' };
  $('#family-members').textContent = membersOf(family).map(p => p.name + (ages[p.age] || '')).join(', ');
  if (form.dataset.saved !== JSON.stringify(family)) {
    for (const key of ['name', 'adult', 'kid']) form.elements[key].value = family[key] || '';
    form.dataset.saved = JSON.stringify(family);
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

function renderVote() {
  const mates = state.people.filter(canActFor).sort((a, b) => (b.id === self) - (a.id === self));
  $('#proxy').hidden = mates.length < 2;
  $('#proxy').classList.toggle('on', me !== self);
  const options = JSON.stringify([self, ...mates.map(p => [p.id, p.name])]);
  if ($('#proxy').dataset.options !== options) { // left alone otherwise, as it may be open
    $('#proxy').replaceChildren(...mates.map(p => el('option', { value: p.id }, p.id === self ? `${p.name} (me)` : `For ${p.name}`)));
    $('#proxy').dataset.options = options;
  }
  $('#proxy').value = me;

  const areas = ['All', 'My picks', ...new Set(state.restaurants.map(r => r.area))];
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
  const total = rid => fans(rid).reduce((n, [, v]) => n + v[rid], 0);
  if (order?.length !== state.restaurants.length) {
    order = [...state.restaurants].sort((a, b) => total(b.id) - total(a.id) || a.name.localeCompare(b.name)).map(r => r.id);
  }
  const rows = state.restaurants
    .filter(r => `${r.name} ${placeOf(r)}`.toLowerCase().includes(search))
    .filter(r => area === 'All' || (area === 'My picks' ? mine[r.id] : r.area === area))
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

  const voteButton = (r, value, name, label) => el('button', {
    className: mine[r.id] === value ? 'vote on' : 'vote',
    ariaPressed: String(mine[r.id] === value),
    onclick: async () => {
      if (!me) { view = 'join'; render(); show('Join or pick your name first.'); return; }
      if (!mine[r.id]) opened = r.id;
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
        ...fans(r.id).sort(([, a], [, b]) => b[r.id] - a[r.id]).map(([id, v]) => el('span', { className: v[r.id] === MUST ? 'tag must' : 'tag', title: v[r.id] === MUST ? 'Must' : 'Want' },
          v[r.id] === MUST ? icon('heart') : null, [names.get(id), (state.meals[id]?.[r.id] || []).join('/')].filter(Boolean).join(' · ')))) : null),
    el('div', {},
      el('div', { className: 'votes' }, voteButton(r, WANT, 'check', 'Want'), voteButton(r, MUST, 'heart', 'Must')),
      mine[r.id] && r.meals.length > 1 ? mealPicker(r) : null),
    self && r.addedBy === self ? manage(r) : null)));
  if (!rows.length) $('#restaurants').append(el('li', { className: 'card' }, 'Nothing here yet.'));
}

function renderTop() {
  const names = new Map(state.people.map(p => [p.id, p.name]));
  const places = new Map(state.restaurants.map(r => [r.id, r]));
  const { ranked, score, sittings } = schedule;
  $('#top').replaceChildren(...ranked.map(rid => {
    const fans = state.people.filter(p => state.votes[p.id]?.[rid]).sort((a, b) => state.votes[b.id][rid] - state.votes[a.id][rid]);
    const musts = fans.filter(p => state.votes[p.id][rid] === MUST).length;
    const wants = fans.length - musts;
    const tables = sittings.filter(s => s.restaurantId === rid);
    const missing = fans.length - tables.reduce((n, s) => n + s.people.length, 0);
    const rank = 1 + ranked.filter(other => score(other) > score(rid)).length; // ties share a place
    return el('li', { className: 'card ranked' },
      el('span', { className: 'rank' }, String(rank)),
      el('div', {},
        heading(places.get(rid), join(placeOf(places.get(rid)), musts && `${musts} must`, wants && `${wants} want`, cost(places.get(rid)))),
        el('small', { className: 'fans' }, ...fans.map(p => el('span', { className: 'tag' },
          state.votes[p.id][rid] === MUST ? icon('heart') : null, names.get(p.id)))),
        el('small', { className: 'planned' }, tables.length
          ? `Planned: ${tables.map(s => `${formatDay(s.date)} ${s.meal}`).join('; ')}${missing ? ` (${missing} left out)` : ''}`
          : 'Not in the plan')));
  }));
  if (!ranked.length) $('#top').append(el('li', { className: 'card' }, 'No votes yet. The favorites appear here as people vote.'));
}

function renderPlan() {
  $('#max').value = state.maxPerDay;
  const onlyMine = $('#scope').value === 'me' && me;
  const names = new Map(state.people.map(p => [p.id, p.name]));
  const places = new Map(state.restaurants.map(r => [r.id, r]));

  const alerts = schedule.alerts.filter(a => !onlyMine || !a.personId || a.personId === me);
  const card = a => el('div', { className: `alert ${a.level}` }, el('strong', {}, a.title), el('p', {}, a.detail));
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
        el('small', { className: 'fans' }, ...s.people.map(id => el('span', { className: 'tag' }, names.get(id))))))))));
  if (!sittings.length) $('#days').append(el('p', { className: 'card' }, 'Vote for some restaurants and the plan appears here.'));
}

function renderCredits(onlyMine) {
  const rows = creditUse(state, schedule.sittings).filter(u => !onlyMine || u.family.id === current().family);
  const over = rows.filter(u => u.over).length;
  $('#credits').hidden = !rows.length;
  $('#credits summary').textContent = `Dining credits${over ? ` (${over} over)` : ''}`;
  const list = (label, names) => (names.length ? el('small', {}, `${label}: ${names.join(', ')}`) : null);
  const pool = ({ age, total, used, over: extra, members }) => el('div', {},
    el('div', { className: 'credit-top' }, el('span', {}, age === 'kid' ? 'Kids' : 'Adults'),
      el('span', { className: extra ? 'danger' : '' }, `${used} of ${total} credits${extra ? `, ${extra} over` : ''}`)),
    members.length ? el('small', {}, members.map(m => `${m.name} ${m.used}`).join(', ')) : null);
  $('#credits-list').replaceChildren(...rows.sort((a, b) => b.over - a.over).map(u => el('div', { className: 'credit' },
    el('strong', {}, u.family.name),
    ...u.pools.filter(p => p.total || p.used).map(pool),
    u.over ? el('small', { className: 'danger' }, 'Pay for a meal or drop one to stay within credits') : null,
    list('Pay separately', u.notCovered), list('Uses quick-service credits', u.quick), list('Not counted', u.unknown))));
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
$('#scope').onchange = () => renderPlan();
$('#max').onchange = event => change('PUT', 'settings', { maxPerDay: Number(event.target.value) });

$('#code-form').onsubmit = event => {
  event.preventDefault();
  store.set('code', event.target.elements.code.value);
  refresh();
};

$('#person-form').elements.start.onchange = event => {
  const end = $('#person-form').elements.end;
  end.min = event.target.value;
  if (!end.value || end.value < event.target.value) end.value = event.target.value;
};

$('#person-form').elements.family.onchange = event => {
  showNewFamily();
  if (event.target.value === 'new') $('#person-form').elements.newFamily.focus();
};

$('#family-form').onsubmit = async event => {
  event.preventDefault();
  const { name, adult, kid } = event.target.elements;
  if (await change('PUT', `families/${current().family}`, { name: name.value, adult: Number(adult.value), kid: Number(kid.value) })) {
    document.activeElement.blur();
    view = 'plan';
    render();
    $('#credits').open = true;
    scrollTo(0, 0);
  }
};

$('#person-form').onsubmit = async event => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.target));
  if (body.family === 'new') delete body.family; else delete body.newFamily;
  const wasEditing = editing;
  const result = await change(wasEditing ? 'PUT' : 'POST', wasEditing ? `people/${me}` : 'people', body);
  if (!result) return;
  editing = false;
  adding = false;
  event.target.reset();
  event.target.elements.end.min = '';
  document.activeElement.blur();
  render();
  const added = state.people.find(p => p.id === result.added);
  if (!added) return;
  if (!canActFor(added)) { askPin(added); return; }
  actAs(added.id);
  view = 'vote';
  render();
  scrollTo(0, 0);
};

$('#pin input').oninput = event => {
  // Rewriting the value turns off the browser's length check, so only do it when needed.
  if (/\D/.test(event.target.value)) event.target.value = event.target.value.replace(/\D/g, '');
};
$('#pin-cancel').onclick = () => $('#pin').close();
$('#pin form').onsubmit = async event => {
  event.preventDefault();
  const { id, isNew } = pinFor;
  $('#pin-submit').disabled = true;
  try {
    version++;
    const result = await api('POST', 'pin', { personId: id, pin: $('#pin input').value, create: isNew });
    version++;
    self = id;
    store.set('token', result.token);
    actAs(id);
    view = 'vote';
    show('');
    $('#pin').close();
    apply(result);
    render();
  } catch (error) {
    // Someone else may have set or cleared this PIN since the page last updated.
    if (error.status === 409) await refresh();
    const person = state?.people.find(p => p.id === id);
    if (person) askPin(person, error.message);
    else { $('#pin').close(); show(error.message); }
  } finally {
    $('#pin-submit').disabled = false;
  }
};

$('#cancel-edit').onclick = () => {
  startAdding({ family: current().family || '' }); // the next person is often in the same one
};
$('#add-kid').onclick = () => {
  const { family, start, end } = state.people.find(p => p.id === self);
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
  if (!me) { view = 'join'; render(); scrollTo(0, 0); show('Join or pick your name first.'); return; }
  if (await change('POST', 'restaurants', placeFrom(form))) form.reset();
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
