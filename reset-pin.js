// Clears a family's forgotten PIN so they create a new one next time. Stop the app first:
//   node reset-pin.js "The Smiths"
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.env.DATA_FILE || join(dirname(fileURLToPath(import.meta.url)), 'data', 'party.json');
const name = (process.argv[2] || '').trim().toLowerCase();
const data = JSON.parse(await readFile(file, 'utf8'));
// A person's name works too: it means their family.
const person = data.people.find(p => p.name.toLowerCase() === name);
const family = data.families.find(f => f.name.toLowerCase() === name) || data.families.find(f => f.id === person?.family);
if (!family) {
  console.error(`Usage: node reset-pin.js "Family name". Families: ${data.families.map(f => f.name).join(', ')}`);
  process.exit(1);
}
delete data.pins[family.id];
delete data.sessions[family.id];
await writeFile(`${file}.tmp`, JSON.stringify(data));
await rename(`${file}.tmp`, file);
console.log(`${family.name} can create a new PIN. Votes are unchanged.`);
