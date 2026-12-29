// What each built-in restaurant costs on a Disney dining plan, per person. From each restaurant's
// page on disneyworld.disney.go.com in December 2026; Disney can change these at any time.
// Costs: 1 or 2 table-service credits, 'quick' for one quick-service credit, 0 for not accepted.
const notAccepted = ['california-grill-contemporary', 'monsieur-paul', 'oga-s-cantina', 'space-220', 'takumi-tei', 'wine-bar-george'];
const quick = ['geyser-point-wilderness-lodge', 'resort-cafeteria', 'satu-li-canteen', 'trail-s-end-fort-wilderness'];
// "Resort Cafeteria" stands for any resort's food court; those are quick service.
const two = [
  'be-our-guest-restaurant', 'cinderella-s-royal-table', 'flying-fish', 'hoop-dee-doo-musical-revue', 'jaleo',
  'jiko-animal-kingdom-lodge', 'le-cellier-steakhouse', 'morimoto-asia', 'narcoossee-s-grand-floridian',
  'the-boathouse', 'the-hollywood-brown-derby', 'tiffins-restaurant', 'yachtsman-steakhouse-yacht-club',
];
const twoAtDinner = ['akershus-royal-banquet-hall', 'topolino-s-terrace-riviera']; // breakfast is 1
const unknown = ['epcot-around-the-world']; // many small stops, so there's no one price

export default function creditsFor(id, meals) {
  if (unknown.includes(id)) return undefined;
  const cost = meal => {
    if (notAccepted.includes(id)) return 0;
    if (quick.includes(id)) return 'quick';
    return two.includes(id) || (twoAtDinner.includes(id) && meal === 'dinner') ? 2 : 1;
  };
  return Object.fromEntries(meals.map(meal => [meal, cost(meal)]));
}
export const listed = [...notAccepted, ...quick, ...two, ...twoAtDinner, ...unknown];
