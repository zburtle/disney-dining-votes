import { tripDays } from './scheduler.js';

// Credits per night of the stay, for each person on the plan.
export const PLANS = {
  quick: { name: 'Quick-Service', table: 0, quick: 2 },
  table: { name: 'Table-Service', table: 1, quick: 1 },
  deluxe: { name: 'Deluxe Table-Service', table: 2, quick: 1 },
};
export const COSTS = [0, 1, 2, 'quick'];

const label = cost => ({ 0: 'not on dining plans', 1: '1 credit', 2: '2 credits', quick: '1 quick credit' })[cost];

// "2 credits", or "breakfast 1, dinner 2 credits". Empty when the cost isn't known.
export function creditText(restaurant, meals = restaurant.meals) {
  const costs = meals.map(meal => restaurant.credits?.[meal]);
  if (costs.some(cost => cost === undefined)) return '';
  if (new Set(costs).size === 1) return label(costs[0]);
  return `${meals.map((meal, i) => `${meal} ${costs[i]}`).join(', ')} credits`;
}

// What the plan would use of each person's credits. Credits last the whole stay, so only totals matter.
export function creditUse({ people, restaurants }, sittings) {
  const places = new Map(restaurants.map(r => [r.id, r]));
  return people.filter(p => PLANS[p.plan]).map(p => {
    const plan = PLANS[p.plan];
    const nights = tripDays(p.start, p.end).length - 1;
    const use = { person: p, plan, nights, total: { table: plan.table * nights, quick: plan.quick * nights }, used: { table: 0, quick: 0 }, notCovered: [], unknown: [] };
    for (const s of sittings.filter(x => x.people.includes(p.id))) {
      const place = places.get(s.restaurantId);
      const cost = place.credits?.[s.meal];
      if (cost === undefined) use.unknown.push(place.name);
      else if (cost === 0 || (cost !== 'quick' && !plan.table)) use.notCovered.push(place.name);
      else if (cost === 'quick') use.used.quick++;
      else use.used.table += cost;
    }
    use.over = { table: Math.max(0, use.used.table - use.total.table), quick: Math.max(0, use.used.quick - use.total.quick) };
    return use;
  });
}
