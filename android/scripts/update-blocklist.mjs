// Génère app/src/main/assets/blocklist.txt : domaines publicitaires et traqueurs extraits
// d'EasyList, EasyPrivacy et de la liste de Peter Lowe (mêmes sources que la version bureau).
// Usage : node scripts/update-blocklist.mjs
import { writeFileSync } from 'node:fs';

const BASE = 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets';
const LISTS = ['easylist/easylist.txt', 'easylist/easyprivacy.txt', 'peter-lowe/serverlist.txt'];
const domains = new Set();
const allowed = new Set();

for (const name of LISTS) {
  const res = await fetch(`${BASE}/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  for (const raw of (await res.text()).split('\n')) {
    const line = raw.trim();
    // Règles réseau de domaine entier : ||exemple.com^ (options limitées à third-party)
    const m = line.match(/^(@@)?\|\|([a-z0-9.-]+\.[a-z]{2,})\^(\$(third-party|3p|all|important)(,(third-party|3p|all|important))*)?$/i);
    if (m) (m[1] ? allowed : domains).add(m[2].toLowerCase());
  }
}
for (const d of allowed) domains.delete(d);
const sorted = [...domains].sort();
const header = [
  '# Raven — liste de blocage (générée par scripts/update-blocklist.mjs)',
  '# Sources : EasyList et EasyPrivacy (https://easylist.to, GPLv3 / CC BY-SA 3.0), Peter Lowe (https://pgl.yoyo.org/adservers/)',
  `# ${sorted.length} domaines — ${new Date().toISOString().slice(0, 10)}`,
];
writeFileSync(new URL('../app/src/main/assets/blocklist.txt', import.meta.url), [...header, ...sorted].join('\n') + '\n');
console.log(`${sorted.length} domaines`);
