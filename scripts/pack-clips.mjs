// Copy clip packs into docs/clips/ so the deployed site can offer
// "Download clips from this site". Merges every manifest.json it finds.
//
// Usage:
//   npm run pack                      (scans this project folder for packs)
//   npm run pack -- "path/to/Shorts_T3-T4" "another/pack"
//
// A "pack" is any folder containing manifest.json; its videos may be in that
// folder or any subfolder. Clips without a manifest entry are skipped.
import { readdirSync, readFileSync, statSync, mkdirSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dest = join(root, 'docs', 'clips');
const SKIP = new Set(['node_modules', '.git', 'docs', 'tests', 'scripts']);

function walk(dir, fn, depth = 0) {
  if (depth > 6) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) { if (!SKIP.has(name) && !name.startsWith('.')) walk(p, fn, depth + 1); }
    else fn(p, name, st);
  }
}

const args = process.argv.slice(2);
const packDirs = [];
if (args.length) {
  for (const a of args) packDirs.push(resolve(a));
} else {
  walk(root, (p, name) => { if (name === 'manifest.json') packDirs.push(join(p, '..')); });
}
if (!packDirs.length) {
  console.error('No folders with manifest.json found. Pass the clip folder path as an argument.');
  process.exit(1);
}

mkdirSync(dest, { recursive: true });
const existing = existsSync(join(dest, 'manifest.json')) ? JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8')) : { clips: [] };
const byId = new Map(existing.clips.map((c) => [c.id, c]));
let copied = 0, kept = 0, missing = 0;

for (const dir of packDirs) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const files = new Map();
  walk(dir, (p, name) => { if (/\.(mp4|m4v|mov|webm)$/i.test(name)) files.set(name.toLowerCase(), p); });
  for (const entry of manifest.clips || []) {
    const src = files.get(basename(entry.file).toLowerCase());
    if (!src) { console.warn(`  missing video for ${entry.id}: ${entry.file}`); missing++; continue; }
    const size = statSync(src).size;
    const target = join(dest, basename(entry.file));
    if (existsSync(target) && statSync(target).size === size) kept++;
    else { copyFileSync(src, target); copied++; }
    byId.set(entry.id, { ...entry, file: basename(entry.file), size });
  }
  console.log(`Pack: ${relative(root, dir) || '.'} (${(manifest.clips || []).length} clips)`);
}

const clips = [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
writeFileSync(join(dest, 'manifest.json'), JSON.stringify({ version: 1, generated: new Date().toISOString(), clips }, null, 2));
const total = clips.reduce((a, c) => a + (c.size || 0), 0);
console.log(`docs/clips: ${clips.length} clips, ${(total / 1e6).toFixed(1)} MB (${copied} copied, ${kept} unchanged${missing ? `, ${missing} missing` : ''})`);
