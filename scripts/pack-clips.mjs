// Copy clips from the "Add clips here" folders into the site.
//
// Usage:
//   npm run pack                                   every module's "Add clips here/<folder>"
//   npm run pack -- structures "path/to/pack.zip"  one module, from any folders/zips/files
//
// Module ids and folder names come from docs/modules.json.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packModule, inboxHasContent, describe } from './pack-lib.mjs';
import { normalizeModules } from '../docs/js/modules.js';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const INBOX = join(ROOT, 'Add clips here');
export const MODULES = normalizeModules(JSON.parse(readFileSync(join(ROOT, 'docs', 'modules.json'), 'utf8')));

/** Pack every module whose inbox has something in it, or one module from explicit paths. Returns results per module. */
export async function packAll(args = []) {
  const results = [];
  if (args.length) {
    const [id, ...paths] = args;
    const mod = MODULES.find((m) => m.id === id);
    if (!mod) throw new Error(`Unknown module "${id}". Known: ${MODULES.map((m) => m.id).join(', ')}`);
    if (!paths.length) paths.push(join(INBOX, mod.folder));
    results.push({ mod, r: await packModule({ sources: paths.map((p) => resolve(p)), dest: join(ROOT, 'docs', 'clips', mod.id) }) });
  } else {
    for (const mod of MODULES) {
      const dir = join(INBOX, mod.folder);
      if (!inboxHasContent(dir)) continue;
      results.push({ mod, r: await packModule({ sources: [dir], dest: join(ROOT, 'docs', 'clips', mod.id) }) });
    }
  }
  for (const { mod, r } of results) {
    console.log(`${mod.name}: ${describe(r)}`);
    for (const w of r.warnings) console.warn(`  warning: ${w}`);
  }
  if (!results.length) console.log('Nothing to add: the "Add clips here" folders are empty.');
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  packAll(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
