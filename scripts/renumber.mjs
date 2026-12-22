// Renumber a module's topics, e.g. when a pack numbered them by importance, not course order.
//
// Usage:  npm run renumber -- aerodynamics 8=1 1=5
//
// All moves happen at once. Videos are renamed (the id prefix changes), the manifest is updated,
// and a rename batch is recorded so the app moves stored clips and progress to the new ids and
// later packs of the old files follow the new numbers.
import { join } from 'node:path';
import { ROOT, MODULES } from './pack-clips.mjs';
import { renumberTopics } from './pack-lib.mjs';

const [id, ...pairs] = process.argv.slice(2);
const mod = MODULES.find((m) => m.id === id);
if (!mod || !pairs.length) {
  console.error(`Usage: npm run renumber -- <module> <old>=<new> ...   modules: ${MODULES.map((m) => m.id).join(', ')}`);
  process.exit(1);
}
const moves = {};
for (const p of pairs) {
  const m = /^(\d+)=(\d+)$/.exec(p);
  if (!m) { console.error(`Bad move "${p}": use old=new, e.g. 8=1`); process.exit(1); }
  moves[m[1]] = Number(m[2]);
}
const batchId = `${new Date().toISOString().slice(0, 10)}-topics-${pairs.join('-')}`;
const done = renumberTopics(join(ROOT, 'docs', 'clips', mod.id), moves, batchId);
console.log(`${mod.name}: ${done.length} clips renumbered`);
for (const d of done) console.log(`  ${d}`);
