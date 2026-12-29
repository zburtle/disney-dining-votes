import { MEALS } from './public/scheduler.js';
import menuFor from './menus.js';
import creditsFor from './credits.js';

// Starting list. Breakfasts were checked in December 2026. Menus, meal periods and closures change often: check Disney's site before booking.
// Meals served: B = breakfast, L = lunch, D = dinner. Only those in MEALS are offered.
// A resort's name goes in parentheses, or last on the line. Votes are saved under an id made from
// the second column, so renaming a place there loses its votes.
const list = `
Magic Kingdom|Be Our Guest Restaurant|LD
Magic Kingdom|Cinderella's Royal Table|BLD
Magic Kingdom|The Crystal Palace|BLD
Magic Kingdom|Jungle Navigation Co. Skipper Canteen|LD
Magic Kingdom|Liberty Tree Tavern|LD
Magic Kingdom|The Plaza Restaurant|LD
Magic Kingdom|Tony's Town Square Restaurant|LD
EPCOT|Akershus Royal Banquet Hall|BLD
EPCOT|Biergarten Restaurant|LD
EPCOT|Chefs de France|LD
EPCOT|Coral Reef Restaurant|LD
EPCOT|Epcot Around The World|D
EPCOT|Garden Grill Restaurant|BLD
EPCOT|La Hacienda de San Angel|D
EPCOT|Le Cellier Steakhouse|LD
EPCOT|Monsieur Paul|D
EPCOT|Nine Dragons Restaurant|LD
EPCOT|Rose & Crown Dining Room|LD
EPCOT|San Angel Inn Restaurante|LD
EPCOT|Shiki-Sai: Sushi Izakaya|LD
EPCOT|Space 220|LD
EPCOT|Spice Road Table|LD
EPCOT|Takumi-Tei|D
EPCOT|Teppan Edo|LD
EPCOT|Tutto Italia Ristorante|LD
EPCOT|Via Napoli|LD
Hollywood Studios|50's Prime Time Café|LD
Hollywood Studios|The Hollywood Brown Derby|LD
Hollywood Studios|Hollywood & Vine|BLD
Hollywood Studios|Roundup Rodeo BBQ|LD
Hollywood Studios|Sci-Fi Dine-In Theater|LD
Hollywood Studios|Oga's Cantina|LD
Animal Kingdom|Tiffins Restaurant|LD
Animal Kingdom|Tusker House Restaurant|BLD
Animal Kingdom|Yak & Yeti Restaurant|LD
Animal Kingdom|Satu'li Canteen|LD
Resorts|'Ohana (Polynesian)|BD
Resorts|Kona Cafe (Polynesian)|BLD
Resorts|Chef Mickey's (Contemporary)|BLD
Resorts|California Grill (Contemporary)|D
Resorts|Steakhouse 71 (Contemporary)|BLD
Resorts|Narcoossee's (Grand Floridian)|D
Resorts|1900 Park Fare (Grand Floridian)|BD
Resorts|Grand Floridian Cafe|BLD|Grand Floridian
Resorts|Topolino's Terrace (Riviera)|BD
Resorts|Boma (Animal Kingdom Lodge)|BD
Resorts|Sanaa (Animal Kingdom Lodge)|LD
Resorts|Jiko (Animal Kingdom Lodge)|D
Resorts|Whispering Canyon Cafe (Wilderness Lodge)|BLD
Resorts|Geyser Point (Wilderness Lodge)|LD
Resorts|Ale & Compass (Yacht Club)|BLD
Resorts|Yachtsman Steakhouse (Yacht Club)|D
Resorts|Cape May Cafe (Beach Club)|BD
Resorts|Trail's End (Fort Wilderness)|BLD
Resorts|Hoop-Dee-Doo Musical Revue|D|Fort Wilderness
Resorts|Resort Cafeteria|D|Any resort
Disney Springs|The BOATHOUSE|LD
Disney Springs|Chef Art Smith's Homecomin'|LD
Disney Springs|The Edison|LD
Disney Springs|Frontera Cocina|LD
Disney Springs|Jaleo|LD
Disney Springs|Morimoto Asia|LD
Disney Springs|Raglan Road Irish Pub|LD
Disney Springs|Rainforest Cafe|LD
Disney Springs|T-REX|LD
Disney Springs|Wine Bar George|LD
BoardWalk|Flying Fish|D
BoardWalk|Trattoria al Forno|BD
`;

// Nobody votes on this one: the plan uses it on nights with no dinner.
const filler = 'resort-cafeteria';

const meals = { B: 'breakfast', L: 'lunch', D: 'dinner' };

export default list.trim().split('\n').map(line => {
  const [area, fullName, codes, listedResort] = line.split('|');
  const [, name, resort = listedResort] = fullName.match(/^(.*?)(?: \((.*)\))?$/);
  const id = fullName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const served = [...codes].map(c => meals[c]).filter(m => MEALS.includes(m));
  return { id, name, area, resort, menu: menuFor(id), fillsIn: id === filler || undefined, credits: creditsFor(id, served), meals: served };
});
