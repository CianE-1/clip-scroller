// One step to publish new clips: pack the "Add clips here" folders into the site,
// run the tests, then commit and push so GitHub Pages updates.
//
// Usage: npm run add-clips
import { spawnSync } from 'node:child_process';
import { packAll, ROOT } from './pack-clips.mjs';

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: opts.quiet ? 'pipe' : 'inherit', encoding: 'utf8', shell: false });
  if (r.status !== 0 && !opts.allowFail) {
    console.error(`\n${cmd} ${args.join(' ')} failed.${r.stderr ? `\n${r.stderr}` : ''}`);
    process.exit(1);
  }
  return r;
};

const results = (await packAll()).filter(({ r }) => !r.empty);
if (!results.length) process.exit(0);

console.log('\nChecking…');
run(process.execPath, ['--test', 'tests/*.test.js']);

run('git', ['add', 'docs']);
if (run('git', ['diff', '--cached', '--quiet'], { allowFail: true, quiet: true }).status === 0) {
  console.log('No changes to publish (those clips are already on the site).');
  process.exit(0);
}
const summary = results.map(({ mod, r }) => `${mod.short}: ${[r.added && `${r.added} new`, r.updated && `${r.updated} replaced`, r.notesUpdated && `${r.notesUpdated} notes`].filter(Boolean).join(', ')}`).join('; ');
run('git', ['commit', '-q', '-m', `Add clips (${summary})`]);
console.log('\nUploading to GitHub…');
run('git', ['push', '-q', 'origin', 'HEAD']);
console.log(`
Done. The site updates in a minute or two.
On your phone: open the app, switch to the module, and tap "Download … clips".
The files in "Add clips here" are now on the site, so you can delete them.`);
