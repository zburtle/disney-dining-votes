// Clears a forgotten PIN so that person chooses a new one next time. Stop the app first:
//   node reset-pin.js "Sam"
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.env.DATA_FILE || join(dirname(fileURLToPath(import.meta.url)), 'data', 'party.json');
const name = (process.argv[2] || '').trim();
const data = JSON.parse(await readFile(file, 'utf8'));
const person = data.people.find(p => p.name.toLowerCase() === name.toLowerCase());
if (!person) {
  console.error(`Usage: node reset-pin.js "Name". People: ${data.people.map(p => p.name).join(', ')}`);
  process.exit(1);
}
delete data.pins?.[person.id];
delete data.sessions?.[person.id];
await writeFile(`${file}.tmp`, JSON.stringify(data));
await rename(`${file}.tmp`, file);
console.log(`${person.name} can choose a new PIN. Votes are unchanged.`);
