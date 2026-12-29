// A "teen" is 10 to 17: Disney gives them adult credits, but a group still needs grown-ups with them.
// Under 3s eat free and get no credits.
export const AGES = ['adult', 'teen', 'kid', 'under3'];
const poolAge = person => (person.age === 'teen' ? 'adult' : person.age || 'adult');
export const COSTS = [0, 1, 2, 'quick'];

const label = cost => ({ 0: 'not on dining plans', 1: '1 credit', 2: '2 credits', quick: '1 quick credit' })[cost];

// "2 credits", or "breakfast 1, dinner 2 credits". Empty when the cost isn't known.
export function creditText(restaurant, meals = restaurant.meals) {
  const costs = meals.map(meal => restaurant.credits?.[meal]);
  if (costs.some(cost => cost === undefined)) return '';
  if (new Set(costs).size === 1) return label(costs[0]);
  return `${meals.map((meal, i) => `${meal} ${costs[i]}`).join(', ')} credits`;
}

// The credits someone draws on, or null if they have no limit: under 3s, and pools with no number entered.
const poolCache = new WeakMap(); // family -> its pools, so members of a family share the same object
export function poolOf(person, families) {
  const age = poolAge(person);
  const family = families.find(f => f.id === person.family);
  if (!family?.[age]) return null;
  if (!poolCache.has(family)) poolCache.set(family, {});
  const known = poolCache.get(family);
  if (known[age]?.total !== family[age]) known[age] = { age, total: family[age] };
  return known[age];
}

// Table-service credits a meal takes from the family. None if they're paying for it themselves.
export function creditCost(person, place, meal, cash = {}) {
  if (person.age === 'under3' || cash[person.id]?.[place.id] === meal) return 0;
  return Number(place.credits?.[meal]) || 0; // 'quick' and unknown costs aren't counted
}

// What the plan would use of each family's table-service credits. A family shares one pool for adults
// and one for kids, for the whole stay. Quick-service credits are separate and not counted.
export function creditUse({ people, families, restaurants, cash = {} }, sittings) {
  const places = new Map(restaurants.map(r => [r.id, r]));
  return families.filter(f => f.adult || f.kid).map(family => {
    const notCovered = new Set(), quick = new Set(), unknown = new Set(), paying = new Map();
    const pools = ['adult', 'kid'].map(age => {
      const members = people.filter(p => p.family === family.id && poolAge(p) === age).map(person => {
        let used = 0;
        for (const s of sittings.filter(x => x.people.includes(person.id))) {
          const place = places.get(s.restaurantId);
          const cost = place.credits?.[s.meal];
          if (cash[person.id]?.[place.id] === s.meal) paying.set(place.name, [...(paying.get(place.name) || []), person.name]);
          else if (cost === undefined) unknown.add(place.name);
          else if (cost === 0) notCovered.add(place.name);
          else if (cost === 'quick') quick.add(place.name);
          else used += cost;
        }
        return { name: person.name, used };
      });
      const used = members.reduce((n, m) => n + m.used, 0);
      return { age, total: family[age], used, over: Math.max(0, used - family[age]), members };
    });
    return { family, pools, over: pools[0].over + pools[1].over, notCovered: [...notCovered], quick: [...quick], unknown: [...unknown],
      paying: [...paying].map(([name, who]) => `${name} (${who.join(', ')})`) };
  });
}
