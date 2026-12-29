export const COSTS = [0, 1, 2, 'quick'];

const label = cost => ({ 0: 'not on dining plans', 1: '1 credit', 2: '2 credits', quick: '1 quick credit' })[cost];

// "2 credits", or "breakfast 1, dinner 2 credits". Empty when the cost isn't known.
export function creditText(restaurant, meals = restaurant.meals) {
  const costs = meals.map(meal => restaurant.credits?.[meal]);
  if (costs.some(cost => cost === undefined)) return '';
  if (new Set(costs).size === 1) return label(costs[0]);
  return `${meals.map((meal, i) => `${meal} ${costs[i]}`).join(', ')} credits`;
}

// What the plan would use of each person's table-service credits. They enter their own total, and it
// lasts the whole stay. Quick-service credits are separate and not counted.
export function creditUse({ people, restaurants }, sittings) {
  const places = new Map(restaurants.map(r => [r.id, r]));
  return people.filter(p => p.credits).map(p => {
    const use = { person: p, used: 0, quick: [], notCovered: [], unknown: [] };
    for (const s of sittings.filter(x => x.people.includes(p.id))) {
      const place = places.get(s.restaurantId);
      const cost = place.credits?.[s.meal];
      if (cost === undefined) use.unknown.push(place.name);
      else if (cost === 0) use.notCovered.push(place.name);
      else if (cost === 'quick') use.quick.push(place.name);
      else use.used += cost;
    }
    use.over = Math.max(0, use.used - p.credits);
    return use;
  });
}
