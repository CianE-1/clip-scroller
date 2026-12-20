import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, crc32 } from 'node:zlib';
import { existsSync, openAsBlob, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseFileName, buildMetas, normalizeEntry, basename, isVideoName, parseCore, typeLabel, topicNumber } from '../docs/js/manifest.js';
import { readZipEntries, readZipEntry } from '../docs/js/zip.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('parses tags from clip file names', () => {
  assert.deepEqual(parseFileName('Shorts/T01_C03_concept_exponential-propellant-trap_tierA_d1_45s.mp4'), {
    id: 'T01_C03', topic: 1, type: 'concept', title: 'exponential propellant trap', tier: 'A', difficulty: 1, duration_s: 45,
  });
  const r = parseFileName('T12_R02_recall_circular-speed_leo_tierB_d3_26s.mp4');
  assert.equal(r.id, 'T12_R02');
  assert.equal(r.topic, 12);
  assert.equal(r.type, 'recall');
  assert.equal(r.tier, 'B');
  assert.equal(r.difficulty, 3);
  assert.equal(parseFileName('holiday.mp4'), null);
});

test('manifest entries win, file names fill the gaps', () => {
  const manifest = { clips: [{ id: 'T01_C01', file: 'T01_C01_concept_thrust_tierA_d1_42s.mp4', topic: 1, topic_name: 'Rocket fundamentals', topic_color: '#f8961e', type: 'concept', tier: 'A', difficulty: 1, duration_s: 42.2, title: 'Thrust', summary: 'S', takeaway: 'F = mdot c', recall_question: '', recall_answer: '' }] };
  const out = buildMetas([manifest], [
    'Shorts/T01_C01_concept_thrust_tierA_d1_42s.mp4',
    'T01_C02_derivation_rocket-eq_tierB_d2_49s.mp4', // not in manifest: inherits topic name/colour
    'T07_C01_worked_new-topic_tierA_d3_30s.mp4', // unknown topic: palette colour
    'random clip.mp4',
  ]);
  assert.equal(out[0].meta.title, 'Thrust');
  assert.equal(out[0].meta.duration_s, 42.2);
  assert.equal(out[0].meta.file, 'T01_C01_concept_thrust_tierA_d1_42s.mp4');
  assert.equal(out[1].meta.id, 'T01_C02');
  assert.equal(out[1].meta.topic_name, 'Rocket fundamentals');
  assert.equal(out[1].meta.topic_color, '#f8961e');
  assert.equal(out[1].meta.tier, 'B');
  assert.equal(out[2].meta.topic_name, 'Topic 7');
  assert.match(out[2].meta.topic_color, /^#[0-9a-f]{6}$/i);
  assert.equal(out[3].meta.id, 'random clip');
  assert.equal(out[3].meta.topic, 0);
  assert.equal(normalizeEntry({ file: 'x.mp4', difficulty: '2' }).difficulty, 2);
  assert.equal(basename('a\\b/c.mp4'), 'c.mp4');
  assert.ok(isVideoName('a/b.MP4') && !isVideoName('__MACOSX/._b.mp4') && !isVideoName('m.json'));
});

// Build a small zip in memory with one stored and one deflated entry.
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, deflate } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = deflate ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(0x800, 6);
    loc.writeUInt16LE(deflate ? 8 : 0, 8); loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(comp.length, 18); loc.writeUInt32LE(data.length, 22); loc.writeUInt16LE(nameBuf.length, 26);
    locals.push(loc, nameBuf, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(deflate ? 8 : 0, 10); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Blob([Buffer.concat([...locals, cd, end])]);
}

test('zip reader handles stored and deflated entries', async () => {
  const video = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) & 255));
  const json = Buffer.from(JSON.stringify({ clips: [{ id: 'é', file: 'v.mp4' }] }).repeat(20));
  const zip = makeZip([
    { name: 'pack/v.mp4', data: video, deflate: false },
    { name: 'pack/manifest.json', data: json, deflate: true },
  ]);
  const entries = await readZipEntries(zip);
  assert.deepEqual(entries.map((e) => [e.name, e.method, e.size]), [['pack/v.mp4', 0, 5000], ['pack/manifest.json', 8, json.length]]);
  const v = await readZipEntry(zip, entries[0], 'video/mp4');
  assert.equal(v.type, 'video/mp4');
  assert.deepEqual(Buffer.from(await v.arrayBuffer()), video);
  const j = await readZipEntry(zip, entries[1]);
  assert.equal(await j.text(), json.toString());
  await assert.rejects(readZipEntries(new Blob(['not a zip at all'])), /Not a zip/);
});

const realZip = `${root}Shorts_T1-T2.zip`;
test('reads the real clip pack zip', { skip: !existsSync(realZip) && 'Shorts_T1-T2.zip not present' }, async () => {
  const zip = await openAsBlob(realZip);
  const entries = await readZipEntries(zip);
  const videos = entries.filter((e) => isVideoName(e.name));
  assert.equal(videos.length, 24);
  const mEntry = entries.find((e) => basename(e.name) === 'manifest.json');
  const manifest = JSON.parse(await (await readZipEntry(zip, mEntry)).text());
  const metas = buildMetas([manifest], videos.map((e) => e.name));
  assert.equal(new Set(metas.map((m) => m.meta.id)).size, 24);
  assert.ok(metas.every((m) => m.meta.summary && m.meta.topic_name));
  // Byte-compare a stored and a deflated entry against the extracted copies.
  for (const method of [0, 8]) {
    const e = videos.find((v) => v.method === method);
    if (!e) continue;
    const extracted = `${root}Shorts_T1-T2/${e.name}`;
    if (!existsSync(extracted)) continue;
    const blob = await readZipEntry(zip, e, 'video/mp4');
    assert.equal(blob.size, statSync(extracted).size);
    assert.ok(Buffer.from(await blob.arrayBuffer()).equals(readFileSync(extracted)), `${e.name} matches`);
  }
});

test('manifests that write topics as "T01" and use clip_id / hook', () => {
  assert.equal(topicNumber('T01'), 1);
  assert.equal(topicNumber('t12'), 12);
  assert.equal(topicNumber('03'), 3);
  assert.equal(topicNumber(7), 7);
  assert.equal(topicNumber('abc'), 0);
  const [{ meta }] = buildMetas([{ clips: [{
    file: 'T01_E01_eqset_biaxial-plate-2026_tierA_d2_59s.mp4', clip_id: 'T01_E01', topic: 'T01',
    topic_name: 'Plate buckling', type: 'eqset', core: true, duration_s: 59.3, hook: 'Which equations?', takeaway: 'Pi = U - W',
  }] }], ['T01_E01_eqset_biaxial-plate-2026_tierA_d2_59s.mp4']);
  assert.equal(meta.id, 'T01_E01');
  assert.equal(meta.topic, 1);
  assert.equal(meta.topic_name, 'Plate buckling');
  assert.equal(meta.summary, 'Which equations?');
  assert.equal(meta.core, true);
  assert.equal(meta.duration_s, 59.3);  const [{ meta: titled }] = buildMetas([{ clips: [{ file: 'T01_C03_worked_x_tierA_d2_50s.mp4', topic: 'T01', title: 'Worked: elliptic Gamma', hook: 'Twenty twenty two, two bee.' }] }], ['T01_C03_worked_x_tierA_d2_50s.mp4']);
  assert.equal(titled.title, 'Worked: elliptic Gamma');
  assert.equal(titled.summary, '');
});

test('equation-set file names, core tag and type labels', () => {
  const p = parseFileName('T03_E01_eqset_nozzle-performance-question_tierA_d2_47s.mp4');
  assert.equal(p.id, 'T03_E01');
  assert.equal(p.type, 'eqset');
  assert.equal(p.duration_s, 47);
  assert.equal(parseCore('True'), true);
  assert.equal(parseCore('False'), false);
  assert.equal(parseCore(true), true);
  assert.equal(parseCore(''), undefined);
  assert.equal(normalizeEntry({ id: 'x', core: false }, 'T01_C01_concept_a_tierA_d1_40s.mp4').core, false);
  assert.ok(!('core' in normalizeEntry({}, 'T01_C01_concept_a_tierA_d1_40s.mp4')));
  assert.equal(typeLabel('eqset'), 'Equation set');
  assert.equal(typeLabel('worked'), 'Worked');
});

const MODULES = JSON.parse(readFileSync(new URL('../docs/modules.json', import.meta.url), 'utf8')).modules;
for (const mod of MODULES) {
  const manifestUrl = new URL(`../docs/clips/${mod.id}/manifest.json`, import.meta.url);
  test(`${mod.name}: site manifest parses, matches file names and every video is present`, { skip: !existsSync(manifestUrl) && 'no clips yet' }, () => {
    const m = JSON.parse(readFileSync(manifestUrl, 'utf8'));
    const ids = new Set();
    for (const e of m.clips) {
      const p = parseFileName(e.file);
      assert.ok(p, e.file);
      assert.equal(p.id, e.id);
      assert.equal(p.type, e.type);
      assert.equal(p.tier, e.tier);
      assert.ok(e.core === undefined || typeof e.core === 'boolean', `core of ${e.id}`);
      assert.ok(!ids.has(e.id), `duplicate id ${e.id}`);
      ids.add(e.id);
      const video = fileURLToPath(new URL(`../docs/clips/${mod.id}/${e.file}`, import.meta.url));
      assert.ok(existsSync(video), `missing ${e.file}`);
      assert.equal(statSync(video).size, e.size, `size of ${e.file}`);
    }
  });
}
