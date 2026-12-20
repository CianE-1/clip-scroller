import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, crc32 } from 'node:zlib';
import { storageNames, normalizeModules, clipsBase, LEGACY_MODULE } from '../docs/js/modules.js';
import { packModule, inboxHasContent } from '../scripts/pack-lib.mjs';

test('each module stores its data separately; the original module keeps its old names', () => {
  const legacy = storageNames(LEGACY_MODULE);
  assert.deepEqual(legacy, { db: 'clip-scroller', progress: 'clipscroller.progress', settings: 'clipscroller.settings' });
  const s = storageNames('structures');
  const a = storageNames('aerodynamics');
  for (const k of ['db', 'progress', 'settings']) {
    assert.notEqual(s[k], legacy[k]);
    assert.notEqual(s[k], a[k]);
  }
  assert.equal(clipsBase('structures'), 'clips/structures/');
});

test('modules.json is read leniently', () => {
  const list = normalizeModules({ modules: [{ id: 'a', name: 'A one' }, { id: 'a', name: 'dupe' }, { name: 'no id' }, { id: 'bad id!' }, { id: 'b', name: 'B', short: 'Bee', examDate: '2027-01-15' }] });
  assert.deepEqual(list.map((m) => m.id), ['a', 'b']);
  assert.equal(list[0].short, 'A one');
  assert.equal(list[0].folder, 'A one');
  assert.equal(list[1].examDate, '2027-01-15');
  const real = normalizeModules(JSON.parse(readFileSync(new URL('../docs/modules.json', import.meta.url), 'utf8')));
  assert.ok(real.length >= 1 && real.some((m) => m.id === LEGACY_MODULE));
});

// Minimal zip writer (stored or deflated entries) for the pack tests.
function zipBytes(files) {
  const locals = []; const centrals = []; let offset = 0;
  for (const { name, data, deflate } of files) {
    const nameBuf = Buffer.from(name); const comp = deflate ? deflateRawSync(data) : data; const crc = crc32(data);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(deflate ? 8 : 0, 8); loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(comp.length, 18); loc.writeUInt32LE(data.length, 22); loc.writeUInt16LE(nameBuf.length, 26);
    locals.push(loc, nameBuf, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(deflate ? 8 : 0, 10);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * seed) & 255));
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).clips;

test('packing: zip packs, loose videos, replacements and note updates', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'clip-pack-'));
  try {
    const inbox = join(tmp, 'inbox'); const dest = join(tmp, 'site');
    mkdirSync(inbox);
    writeFileSync(join(inbox, 'README.md'), 'instructions');
    assert.equal(inboxHasContent(inbox), false);

    // 1. A zip pack with a manifest and two videos (one deflated).
    const A = 'T01_C01_concept_beam-bending_tierA_d1_40s.mp4';
    const B = 'T01_R01_recall_second-moment_tierA_d2_25s.mp4';
    const manifest = { clips: [
      { id: 'T01_C01', file: A, topic: 1, topic_name: 'Beams', topic_color: '#123456', type: 'concept', core: true, tier: 'A', difficulty: 1, duration_s: 40, title: 'beam bending', summary: 'S1' },
      { id: 'T01_R01', file: B, topic: 1, topic_name: 'Beams', type: 'recall', core: false, tier: 'A', difficulty: 2, duration_s: 25, title: 'second moment' },
    ] };
    writeFileSync(join(inbox, 'Shorts_T1.zip'), zipBytes([
      { name: 'Shorts/manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
      { name: `Shorts/${A}`, data: bytes(3000, 7), deflate: true },
      { name: `Shorts/${B}`, data: bytes(2000, 3) },
      { name: '__MACOSX/Shorts/._x.mp4', data: bytes(10, 1) },
    ]));
    assert.equal(inboxHasContent(inbox), true);
    let r = await packModule({ sources: [inbox], dest });
    assert.equal(r.added, 2);
    assert.deepEqual(readFileSync(join(dest, A)), bytes(3000, 7));
    let clips = readManifest(dest);
    assert.equal(clips.length, 2);
    assert.equal(clips[0].summary, 'S1');
    assert.equal(clips[0].size, 3000);

    // 2. Same inbox again: nothing changes.
    r = await packModule({ sources: [inbox], dest });
    assert.equal(r.kept, 2);
    assert.equal(r.added + r.updated, 0);

    // 3. A loose video with no manifest: tags from its name, topic name inherited.
    rmSync(join(inbox, 'Shorts_T1.zip'));
    const C = 'T01_E01_eqset_cantilever-question_tierA_d2_33s.mp4';
    writeFileSync(join(inbox, C), bytes(1500, 5));
    r = await packModule({ sources: [inbox], dest });
    assert.equal(r.added, 1);
    clips = readManifest(dest);
    const e = clips.find((c) => c.id === 'T01_E01');
    assert.equal(e.type, 'eqset');
    assert.equal(e.topic_name, 'Beams');

    // 4. A fixed video for an existing id under a new name replaces the old file.
    rmSync(join(inbox, C));
    const A2 = 'T01_C01_concept_beam-bending_tierA_d1_44s.mp4';
    writeFileSync(join(inbox, A2), bytes(3300, 11));
    r = await packModule({ sources: [inbox], dest });
    assert.equal(r.updated, 1);
    assert.equal(r.removed, 1);
    assert.ok(!existsSync(join(dest, A)) && existsSync(join(dest, A2)));
    clips = readManifest(dest);
    assert.equal(clips.find((c) => c.id === 'T01_C01').file, A2);
    assert.equal(clips.find((c) => c.id === 'T01_C01').summary, 'S1', 'notes survive a video replacement');

    // 5. A manifest alone updates notes of clips already on the site.
    rmSync(join(inbox, A2));
    writeFileSync(join(inbox, 'manifest.json'), JSON.stringify({ clips: [{ ...manifest.clips[1], core: true, summary: 'new note' }] }));
    r = await packModule({ sources: [inbox], dest });
    assert.equal(r.notesUpdated, 1);
    clips = readManifest(dest);
    const rec = clips.find((c) => c.id === 'T01_R01');
    assert.equal(rec.core, true);
    assert.equal(rec.summary, 'new note');
    assert.equal(rec.file, B);
    assert.deepEqual(readdirSync(dest).sort(), [A2, B, C, 'manifest.json'].sort());
    assert.deepEqual(r.warnings, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
