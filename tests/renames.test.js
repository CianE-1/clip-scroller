import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  idFromFile, renamedFile, renameBatches, topicMoves, applyProgressRenames, applySettingsRenames, planClipRenames,
} from '../docs/js/renames.js';
import { packModule, renumberTopics, renameMap } from '../scripts/pack-lib.mjs';

// Topic 1 -> 5 and topic 8 -> 1 at once (the Aerodynamics renumbering).
const SWAP = { renames: [{ id: 'b1', files: {
  'T01_C01_concept_llt_tierA_d1_53s.mp4': 'T05_C01',
  'T01_R02_recall_theta_tierA_d1_38s.mp4': 'T05_R02',
  'T08_C01_concept_phi_tierA_d1_52s.mp4': 'T01_C01',
} }] };

test('file and id helpers', () => {
  assert.equal(idFromFile('x/T08_C01_concept_phi_tierA_d1_52s.mp4'), 'T08_C01');
  assert.equal(idFromFile('notes.mp4'), null);
  assert.equal(renamedFile('T01_C01_concept_llt_tierA_d1_53s.mp4', 'T05_C01'), 'T05_C01_concept_llt_tierA_d1_53s.mp4');
  const [b] = renameBatches(SWAP);
  assert.deepEqual([...topicMoves(b)], [[1, 5], [8, 1]]);
  assert.deepEqual(renameBatches({}), []);
  assert.deepEqual(renameBatches({ renames: [{ files: {} }, null] }), []);
});

test('progress moves to the new ids once, swaps included', () => {
  const progress = { cards: { T01_C01: { box: 3 }, T01_R02: { box: 1 }, T09_C01: { box: 2 } } };
  const batches = renameBatches(SWAP);
  assert.equal(applyProgressRenames(progress, batches), true);
  // Lifting-line T01_C01 is now T05_C01; the new T01_C01 (potential flow) starts fresh.
  assert.deepEqual(progress.cards, { T05_C01: { box: 3 }, T05_R02: { box: 1 }, T09_C01: { box: 2 } });
  assert.deepEqual(progress.appliedRenames, ['b1']);
  // Ratings made after the move are never moved again.
  progress.cards.T01_C01 = { box: 1 };
  assert.equal(applyProgressRenames(progress, batches), false);
  assert.deepEqual(progress.cards.T01_C01, { box: 1 });
  assert.deepEqual(progress.cards.T05_C01, { box: 3 });
});

test('switched-off topics follow the renumbering once', () => {
  const settings = { hiddenTopics: [1, 3] };
  applySettingsRenames(settings, renameBatches(SWAP));
  assert.deepEqual(settings.hiddenTopics, [5, 3]);
  applySettingsRenames(settings, renameBatches(SWAP));
  assert.deepEqual(settings.hiddenTopics, [5, 3]);
  const s2 = { hiddenTopics: [8] };
  applySettingsRenames(s2, renameBatches(SWAP));
  assert.deepEqual(s2.hiddenTopics, [1]);
});

test('stored clips are matched by file name, so moving is safe to repeat', () => {
  const metas = [
    { id: 'T01_C01', file: 'T01_C01_concept_llt_tierA_d1_53s.mp4', topic: 1, title: 'LLT' },
    { id: 'T02_C01', file: 'T02_C01_concept_other_tierA_d1_40s.mp4', topic: 2 },
  ];
  const moves = planClipRenames(metas, renameBatches(SWAP));
  assert.deepEqual(moves, [{ from: 'T01_C01', to: 'T05_C01', meta: { id: 'T05_C01', file: 'T05_C01_concept_llt_tierA_d1_53s.mp4', topic: 5, title: 'LLT' } }]);
  // After the move, the new T01_C01 (a different file) is left alone.
  const after = [moves[0].meta, metas[1], { id: 'T01_C01', file: 'T01_C01_concept_phi_tierA_d1_52s.mp4', topic: 1 }];
  assert.deepEqual(planClipRenames(after, renameBatches(SWAP)), []);
  // Batches chain: 1 -> 5, then later 5 -> 6.
  const two = renameBatches({ renames: [...SWAP.renames, { id: 'b2', files: { 'T05_C01_concept_llt_tierA_d1_53s.mp4': 'T06_C01' } }] });
  assert.equal(planClipRenames(metas, two)[0].to, 'T06_C01');
  assert.equal(planClipRenames(metas, two)[0].meta.file, 'T06_C01_concept_llt_tierA_d1_53s.mp4');
});

test('renumbering a clips folder, then packing the old zips again changes nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clip-renumber-'));
  try {
    const inbox = join(root, 'inbox'); const dest = join(root, 'site');
    mkdirSync(inbox);
    const vid = (name, n) => writeFileSync(join(inbox, name), Buffer.alloc(n, n & 255));
    vid('T01_C01_concept_llt_tierA_d1_53s.mp4', 100);
    vid('T01_R02_recall_theta_tierA_d1_38s.mp4', 101);
    vid('T08_C01_concept_phi_tierA_d1_52s.mp4', 102);
    writeFileSync(join(inbox, 'manifest.json'), JSON.stringify({ clips: [
      { file: 'T01_C01_concept_llt_tierA_d1_53s.mp4', clip_id: 'T01_C01', topic: 'T01', topic_name: 'Lifting line', title: 'LLT terms' },
      { file: 'T08_C01_concept_phi_tierA_d1_52s.mp4', clip_id: 'T08_C01', topic: 8, topic_name: 'Potential flow', title: 'phi vs psi' },
    ] }));
    await packModule({ sources: [inbox], dest });
    const done = renumberTopics(dest, { 8: 1, 1: 5 }, 'b1');
    assert.deepEqual(done.sort(), ['T01_C01 -> T05_C01', 'T01_R02 -> T05_R02', 'T08_C01 -> T01_C01']);
    const m = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
    const byId = Object.fromEntries(m.clips.map((c) => [c.id, c]));
    assert.equal(byId.T05_C01.title, 'LLT terms');
    assert.equal(byId.T05_C01.topic, 5);
    assert.equal(byId.T01_C01.title, 'phi vs psi');
    assert.equal(byId.T01_C01.topic_name, 'Potential flow');
    assert.equal(readFileSync(join(dest, 'T01_C01_concept_phi_tierA_d1_52s.mp4')).length, 102);
    assert.equal(readFileSync(join(dest, 'T05_C01_concept_llt_tierA_d1_53s.mp4')).length, 100);
    assert.deepEqual(readdirSync(dest).sort(), ['T01_C01_concept_phi_tierA_d1_52s.mp4', 'T05_C01_concept_llt_tierA_d1_53s.mp4', 'T05_R02_recall_theta_tierA_d1_38s.mp4', 'manifest.json']);
    assert.equal(renameMap(m).get('t08_c01_concept_phi_tierA_d1_52s.mp4'.toLowerCase()), 'T01_C01');
    // The old-numbered files are still in the inbox: packing again must follow the new numbers.
    const r = await packModule({ sources: [inbox], dest });
    assert.deepEqual([r.added, r.updated, r.kept, r.removed], [0, 0, 3, 0]);
    const m2 = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
    assert.deepEqual(m2.clips.map((c) => `${c.id}:${c.topic}`), ['T01_C01:1', 'T05_C01:5', 'T05_R02:5']);
    assert.equal(m2.renames.length, 1, 'rename record is kept');
    // Renumbering onto an id that is already taken is refused before anything moves.
    assert.throws(() => renumberTopics(dest, { 5: 1 }, 'b2'), /already exists/);
    assert.equal(readdirSync(dest).length, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
