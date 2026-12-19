import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG, createProgress, pickNext, recordServed, rate, applyFilters, isRecall, matchesMode, isEqset, availableModes, clipWeight,
  peekCard, countDue, isNew, describeNext, targetGap, migrateProgress,
} from '../docs/js/scheduler.js';
import { computeStreak, computeStats, cardMastery, daysUntil } from '../docs/js/stats.js';

// Deterministic RNG (mulberry32).
function rngFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeClips({ topics = 2, perTopic = 10, recall = 2, tierB = 2 } = {}) {
  const clips = [];
  for (let t = 1; t <= topics; t++) {
    for (let i = 1; i <= perTopic; i++) {
      const isRecall = i > perTopic - recall;
      const id = `T0${t}_${isRecall ? 'R' : 'C'}${String(isRecall ? i - (perTopic - recall) : i).padStart(2, '0')}`;
      clips.push({ id, topic: t, type: isRecall ? 'recall' : 'concept', tier: i <= tierB ? 'B' : 'A', difficulty: (i % 3) + 1 });
    }
  }
  return clips;
}

const T0 = new Date(2026, 11, 19, 9, 0, 0).getTime();

/** Simulate a session: pick, serve, rate with `rater`. Returns the served sequence. */
function simulate(clips, progress, n, { rater = () => 'got', now = T0, rng = rngFrom(1), cram = false } = {}) {
  const seq = [];
  let last = null;
  for (let i = 0; i < n; i++) {
    const r = pickNext(clips, progress, { rng, cram, lastId: last?.id, lastTopic: last?.topic });
    assert.ok(r, 'pickNext returned a clip');
    recordServed(progress, r.clip, now);
    const rating = rater(r.clip, i);
    if (rating) rate(progress, r.clip, rating, { now, rng });
    seq.push({ ...r, id: r.clip.id, topic: r.clip.topic });
    last = r.clip;
  }
  return seq;
}

test('never shows the same clip twice in a row', () => {
  const clips = makeClips();
  const p = createProgress();
  const rng = rngFrom(7);
  const seq = simulate(clips, p, 600, { rater: () => (rng() < 0.4 ? 'shaky' : rng() < 0.9 ? 'got' : null), rng });
  for (let i = 1; i < seq.length; i++) assert.notEqual(seq[i].id, seq[i - 1].id, `repeat at ${i}`);
});

test('interleaves topics: no back-to-back topic when both topics have clips', () => {
  const clips = makeClips({ topics: 2, perTopic: 12 });
  const p = createProgress();
  const rng = rngFrom(3);
  const seq = simulate(clips, p, 400, { rater: () => (rng() < 0.3 ? 'shaky' : 'got'), rng });
  const same = seq.filter((s, i) => i > 0 && s.topic === seq[i - 1].topic).length;
  assert.equal(same, 0);
});

test('falls back to same topic when only one topic is available', () => {
  const clips = makeClips({ topics: 1, perTopic: 5 });
  const p = createProgress();
  const seq = simulate(clips, p, 20);
  assert.equal(seq.length, 20);
});

test('a single clip can still be served repeatedly', () => {
  const clips = makeClips({ topics: 1, perTopic: 1, recall: 0, tierB: 0 });
  const p = createProgress();
  const seq = simulate(clips, p, 3);
  assert.deepEqual(seq.map((s) => s.id), ['T01_C01', 'T01_C01', 'T01_C01']);
});

test('Shaky clips come back within a few clips', () => {
  const clips = makeClips({ topics: 3, perTopic: 10 });
  for (let seed = 1; seed <= 20; seed++) {
    const p = createProgress();
    const rng = rngFrom(seed);
    let target = null;
    const seq = simulate(clips, p, 40, {
      rng,
      rater: (c, i) => {
        if (i === 5) { target = c.id; return 'shaky'; }
        return c.id === target ? 'got' : 'got';
      },
    });
    const back = seq.findIndex((s, i) => i > 5 && s.id === target);
    assert.ok(back > 5, `seed ${seed}: shaky clip returned`);
    const gap = back - 5 - 1; // clips in between
    assert.ok(gap >= CONFIG.shakyGapMin - 1 && gap <= CONFIG.shakyGapMax + 2, `seed ${seed}: gap ${gap}`);
  }
});

test('Shaky clips are only served once the gap has passed', () => {
  const clips = makeClips();
  const p = createProgress();
  const seq = simulate(clips, p, 30, { rater: () => 'shaky' });
  for (let i = 0; i < seq.length; i++) {
    const firstAgain = seq.findIndex((s, j) => j > i && s.id === seq[i].id);
    if (firstAgain > 0) assert.ok(firstAgain - i - 1 >= CONFIG.shakyGapMin - 1, `clip ${seq[i].id} back too soon`);
  }
});

test('Got-it gaps are counted in clips and double with each Got it', () => {
  const clip = { id: 'X', topic: 1, tier: 'A', type: 'concept' };
  const p = createProgress();
  const gaps = [];
  for (let i = 0; i < 6; i++) {
    const card = rate(p, clip, 'got', { rng: () => 0.5 }); // jitter = 1
    gaps.push(targetGap(card, clip, { poolSize: 30 }));
  }
  // pool 30: base 10, doubling, capped at 2 x 30 = 60
  assert.deepEqual(gaps, [10, 20, 40, 60, 60, 60]);
});

test('gaps scale with the number of clips in the feed', () => {
  const clip = { id: 'X', topic: 1, tier: 'A', type: 'concept' };
  const card = { reps: 2, box: 2, last: 'got', jitter: 1 };
  assert.equal(targetGap(card, clip, { poolSize: 24 }), 16);
  assert.equal(targetGap(card, clip, { poolSize: 90 }), 60);
  assert.equal(targetGap({ ...card, box: 1 }, clip, { poolSize: 3 }), 6); // small pool: at least 6
  assert.ok(targetGap({ ...card, box: 9 }, clip, { poolSize: 24 }) <= 48); // capped at 2 x pool
});

test('recall clips come back sooner, tier B later, cram shortens gaps', () => {
  const card = { reps: 2, box: 2, last: 'got', jitter: 1 };
  const base = targetGap(card, { type: 'concept', tier: 'A' }, { poolSize: 60 });
  assert.ok(targetGap(card, { type: 'recall', tier: 'A' }, { poolSize: 60 }) < base);
  assert.ok(targetGap(card, { type: 'concept', tier: 'B' }, { poolSize: 60 }) > base);
  assert.ok(targetGap(card, { type: 'concept', tier: 'A' }, { poolSize: 60, cram: true }) < base);
  const crammed = applyFilters(makeClips(), {}, true);
  assert.ok(crammed.length > 0 && crammed.every((c) => c.tier === 'A'));
});

test('Got-it gaps are always longer than Shaky gaps', () => {
  for (const poolSize of [1, 2, 5, 24, 200]) {
    const g = targetGap({ reps: 1, box: 1, last: 'got', jitter: 0.85 }, { type: 'recall', tier: 'A' }, { poolSize, cram: true });
    assert.ok(g > CONFIG.shakyGapMax, `pool ${poolSize}: ${g}`);
  }
});

test('Shaky resets the box; the next Got it starts the expanding gaps again', () => {
  const clip = { id: 'X', topic: 1, tier: 'A', type: 'concept' };
  const p = createProgress();
  rate(p, clip, 'got', { rng: () => 0.5 });
  rate(p, clip, 'got', { rng: () => 0.5 });
  const c = rate(p, clip, 'shaky', { rng: () => 0 });
  assert.equal(c.box, 0);
  assert.equal(targetGap(c, clip, { poolSize: 30 }), CONFIG.shakyGapMin);
  const c2 = rate(p, clip, 'got', { rng: () => 0.5 });
  assert.equal(targetGap(c2, clip, { poolSize: 30 }), 10);
});

test('a Got-it clip is not served again before its gap when others are available', () => {
  const clips = makeClips({ topics: 2, perTopic: 12 });
  const p = createProgress();
  const seq = simulate(clips, p, 400, { rng: rngFrom(4) });
  for (let i = 0; i < seq.length; i++) {
    const j = seq.findIndex((s, k) => k > i && s.id === seq[i].id);
    if (j < 0) continue;
    const clip = clips.find((c) => c.id === seq[i].id);
    // every serve here was rated Got it; the gap was at least the box-1 gap (pool 24: 8, x0.85 jitter, x0.8 recall)
    assert.ok(j - i >= 5, `${seq[i].id} back after ${j - i} clips`);
    void clip;
  }
});

test('gaps between viewings grow as a clip keeps getting Got it', () => {
  const clips = makeClips({ topics: 3, perTopic: 20 }); // pool 60
  const p = createProgress();
  const seq = simulate(clips, p, 1500, { rng: rngFrom(8) });
  const id = seq[0].id;
  const at = seq.map((s, i) => (s.id === id ? i : -1)).filter((i) => i >= 0);
  const gaps = at.slice(1).map((v, i) => v - at[i]);
  assert.ok(gaps.length >= 4, `seen ${at.length} times`);
  assert.ok(gaps[2] > gaps[0], `gaps ${gaps}`);
});

test('every clip keeps coming round when you watch a lot (no starvation)', () => {
  const clips = makeClips({ topics: 2, perTopic: 12 });
  const p = createProgress();
  const rng = rngFrom(21);
  const seq = simulate(clips, p, 2400, { rng, rater: () => (rng() < 0.15 ? 'shaky' : 'got') });
  const counts = {};
  for (const s of seq) counts[s.id] = (counts[s.id] || 0) + 1;
  const n = Object.values(counts);
  assert.equal(n.length, 24);
  assert.ok(Math.min(...n) >= 40, `least-watched clip seen ${Math.min(...n)} times`);
  // Tier A clips never wait much past the cap (2 x pool, +15% jitter); tier B
  // ("good to know") clips get longer gaps but still come round.
  const last = {};
  const maxGap = { A: 0, B: 0 };
  const tier = Object.fromEntries(clips.map((c) => [c.id, c.tier]));
  seq.forEach((s, i) => { if (last[s.id] != null) maxGap[tier[s.id]] = Math.max(maxGap[tier[s.id]], i - last[s.id]); last[s.id] = i; });
  assert.ok(maxGap.A <= 75, `tier A max gap ${maxGap.A}`);
  assert.ok(maxGap.B <= 140, `tier B max gap ${maxGap.B}`);
});

test('Shaky clips are served more often than Got-it clips', () => {
  const clips = makeClips({ topics: 2, perTopic: 12 });
  const p = createProgress();
  const hard = new Set(['T01_C05', 'T02_C05']);
  const seq = simulate(clips, p, 1200, { rng: rngFrom(13), rater: (c) => (hard.has(c.id) ? 'shaky' : 'got') });
  const count = (id) => seq.filter((s) => s.id === id).length;
  assert.ok(count('T01_C05') > 2 * count('T01_C06'), `${count('T01_C05')} vs ${count('T01_C06')}`);
});

test('unseen clips are mixed in steadily while reviews are due', () => {
  const clips = makeClips({ topics: 2, perTopic: 12 });
  const p = createProgress();
  simulate(clips, p, 8); // 8 seen, all Got it
  p.pos += 50; // ...and long enough ago that they're all due
  assert.equal(countDue(clips, p), 8);
  const seq = simulate(clips, p, 12, { rng: rngFrom(5) });
  const reasons = seq.map((s) => s.reason);
  assert.ok(reasons.includes('due') && reasons.includes('new'));
  let run = 0;
  for (const r of reasons) {
    run = r === 'new' ? 0 : run + 1;
    assert.ok(run <= CONFIG.newEvery - 1, `run of ${run} without new: ${reasons}`);
  }
});

test('new clips are introduced in clip order within each topic', () => {
  const clips = makeClips({ topics: 2, perTopic: 6 });
  const p = createProgress();
  const seq = simulate(clips, p, 12);
  for (const t of [1, 2]) {
    const ids = seq.filter((s) => s.topic === t && s.reason === 'new').map((s) => s.id);
    const sorted = [...ids].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    assert.deepEqual(ids, sorted);
  }
});

test('feed stays infinite when nothing is due', () => {
  const clips = makeClips({ topics: 2, perTopic: 6 });
  const p = createProgress();
  simulate(clips, p, 60); // all seen and Got it
  for (const c of Object.values(p.cards)) c.ratedPos = p.pos; // ...as if all just now
  const r = pickNext(clips, p, { rng: rngFrom(1) });
  assert.equal(r.reason, 'extra');
  const seq = simulate(clips, p, 300);
  assert.equal(seq.length, 300);
});

test('among due clips, recall and tier A are favoured', () => {
  const clips = [
    { id: 'C1', topic: 1, tier: 'A', type: 'concept' },
    { id: 'R1', topic: 2, tier: 'A', type: 'recall' },
    { id: 'B1', topic: 3, tier: 'B', type: 'concept' },
  ];
  const p = createProgress();
  p.pos = 500;
  for (const c of clips) p.cards[c.id] = { box: 1, reps: 1, got: 1, shaky: 0, last: 'got', ratedAt: T0, ratedPos: 400, shakyGap: 3, jitter: 1, views: 1, seenAt: T0, seenPos: 400 };
  const rng = rngFrom(2);
  const n = { C1: 0, R1: 0, B1: 0 };
  for (let i = 0; i < 10000; i++) {
    const pick = pickNext(clips, p, { rng });
    assert.equal(pick.reason, 'due');
    n[pick.clip.id]++;
  }
  assert.ok(n.R1 > n.C1 && n.C1 > n.B1, JSON.stringify(n));
});

test('describeNext explains when a clip comes back, in clips', () => {
  assert.equal(describeNext({ last: 'shaky' }, {}), 'back in a few clips');
  assert.equal(describeNext({ last: 'got', box: 2, reps: 2, jitter: 1 }, { type: 'concept', tier: 'A' }, { poolSize: 24 }), 'back in ~16 clips');
});

test('progress saved by the first version is migrated', () => {
  const old = { version: 1, pos: 40, sinceNew: 1, days: {}, cards: { X: { box: 1, reps: 1, got: 1, shaky: 0, last: 'got', ratedAt: T0, duePos: 0, views: 1, seenAt: T0, seenPos: 30 } } };
  const p = migrateProgress(old);
  assert.equal(p.cards.X.ratedPos, 30);
  assert.equal(p.cards.X.jitter, 1);
  assert.equal(p.cards.X.duePos, undefined);
  assert.ok(pickNext([{ id: 'X', topic: 1 }, { id: 'Y', topic: 2 }], p));
});

test('skipping (no rating) does not trap the feed on one unseen clip', () => {
  const clips = makeClips({ topics: 2, perTopic: 8 });
  const p = createProgress();
  const seq = simulate(clips, p, 16, { rater: () => null });
  assert.equal(new Set(seq.map((s) => s.id)).size, 16);
  assert.ok(clips.every((c) => !isNew(peekCard(p, c.id))));
});

test('filters are multi-select and empty means all', () => {
  const clips = makeClips({ topics: 3, perTopic: 6 });
  assert.equal(applyFilters(clips, {}).length, clips.length);
  const f = applyFilters(clips, { topics: [1, 3], types: ['recall'], tiers: ['A'] });
  assert.ok(f.length > 0 && f.every((c) => [1, 3].includes(c.topic) && c.type === 'recall' && c.tier === 'A'));
  assert.ok(applyFilters(clips, { difficulties: ['2'] }).every((c) => c.difficulty === 2));
  assert.equal(pickNext([], createProgress()), null);
});

test('learn and revise modes split teaching clips from recall clips', () => {
  const clips = makeClips({ topics: 2, perTopic: 12, recall: 3 });
  const learn = applyFilters(clips, {}, false, 'learn');
  const revise = applyFilters(clips, {}, false, 'revise');
  assert.equal(learn.length, 18);
  assert.equal(revise.length, 6);
  assert.ok(learn.every((c) => /_C\d+$/.test(c.id)) && revise.every((c) => /_R\d+$/.test(c.id)));
  assert.equal(applyFilters(clips, {}, false, 'mix').length, clips.length);
  // Recall is recognised from the id when the type tag is missing or different.
  assert.ok(isRecall({ id: 'T03_R02', type: 'concept' }));
  assert.ok(!matchesMode({ id: 'T03_R02', type: 'concept' }, 'learn'));
  // Modes combine with the other filters.
  const t2 = applyFilters(clips, { topics: [2] }, false, 'revise');
  assert.ok(t2.length === 3 && t2.every((c) => c.topic === 2));
  // A revise-only feed keeps going and never repeats a clip back to back.
  const p = createProgress();
  const seq = simulate(revise, p, 60, { rater: (c, i) => (i % 5 === 0 ? 'shaky' : 'got') });
  assert.ok(seq.every((s) => isRecall(s)));
  assert.ok(seq.every((s, i) => i === 0 || s.id !== seq[i - 1].id));
});

test('equation sets: revise and equations modes, weighting, core only and hidden topics', () => {
  const clips = [
    { id: 'T01_C01', topic: 1, type: 'concept', tier: 'A', difficulty: 1, core: true },
    { id: 'T01_C02', topic: 1, type: 'worked', tier: 'B', difficulty: 2, core: false },
    { id: 'T01_E01', topic: 1, type: 'eqset', tier: 'A', difficulty: 2, core: true },
    { id: 'T01_R01', topic: 1, type: 'recall', tier: 'A', difficulty: 1, core: true },
    { id: 'T02_C01', topic: 2, type: 'concept', tier: 'A', difficulty: 1, core: true },
    { id: 'T02_E01', topic: 2, type: 'eqset', tier: 'B', difficulty: 3, core: false },
  ];
  const ids = (opts) => applyFilters(clips, {}, opts).map((c) => c.id).join(',');
  assert.equal(ids({ mode: 'learn' }), 'T01_C01,T01_C02,T02_C01');
  assert.equal(ids({ mode: 'revise' }), 'T01_E01,T01_R01,T02_E01');
  assert.equal(ids({ mode: 'equations' }), 'T01_E01,T02_E01');
  assert.equal(ids({ coreOnly: true }), 'T01_C01,T01_E01,T01_R01,T02_C01');
  assert.equal(ids({ hiddenTopics: [1] }), 'T02_C01,T02_E01');
  assert.equal(ids({ hiddenTopics: ['2'], mode: 'equations', coreOnly: true }), 'T01_E01');
  assert.equal(ids({ hiddenTopics: [1, 2] }), '');
  // Packs without a core tag are not emptied by "core only".
  assert.equal(applyFilters([{ id: 'T09_C01', topic: 9, type: 'concept', tier: 'A' }], {}, { coreOnly: true }).length, 1);
  assert.ok(isEqset({ id: 'T05_E03', type: '' }));
  assert.deepEqual(availableModes(clips), ['mix', 'learn', 'revise', 'equations']);
  assert.deepEqual(availableModes(clips.filter((c) => c.type !== 'eqset')), ['mix', 'learn', 'revise']);
  assert.equal(clipWeight(clips[2]), clipWeight({ ...clips[2], type: 'recall', id: 'T01_R09' }));
  assert.ok(clipWeight(clips[2]) > clipWeight(clips[0]));
});

test('daily streak counts consecutive days, allowing today to be empty', () => {
  const day = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const days = {
    [day(2026, 12, 17)]: { got: 1, shaky: 0 },
    [day(2026, 12, 18)]: { got: 0, shaky: 2 },
    [day(2026, 12, 19)]: { got: 3, shaky: 1 },
    [day(2026, 12, 15)]: { got: 1, shaky: 0 },
  };
  assert.equal(computeStreak(days, new Date(2026, 11, 19, 20).getTime()), 3);
  assert.equal(computeStreak(days, new Date(2026, 11, 20, 8).getTime()), 3); // nothing yet today
  assert.equal(computeStreak(days, new Date(2026, 11, 21, 8).getTime()), 0);
  // Across a month/year boundary.
  const d2 = { '2026-12-31': { got: 1, shaky: 0 }, '2027-01-01': { got: 1, shaky: 0 } };
  assert.equal(computeStreak(d2, new Date(2027, 0, 1, 12).getTime()), 2);
});

test('stats: seen, counts, per-topic coverage and mastery, shaky list', () => {
  const clips = makeClips({ topics: 2, perTopic: 4, recall: 1, tierB: 0 }).map((c) => ({ ...c, topic_name: `Topic ${c.topic}`, topic_color: '#fff' }));
  const p = createProgress();
  const [a, b, c] = clips;
  recordServed(p, a, T0); rate(p, a, 'got', { now: T0 });
  recordServed(p, b, T0); rate(p, b, 'shaky', { now: T0 });
  recordServed(p, c, T0);
  const s = computeStats(clips, p, { now: T0 });
  assert.equal(s.total, 8);
  assert.equal(s.seen, 3);
  assert.equal(s.gotTotal, 1);
  assert.equal(s.shakyTotal, 1);
  assert.deepEqual(s.shakyList.map((x) => x.id), [b.id]);
  assert.equal(s.streak, 1);
  assert.deepEqual(s.today, { got: 1, shaky: 1 });
  const t1 = s.perTopic.find((t) => t.topic === 1);
  assert.equal(t1.total, 4);
  assert.equal(t1.seen, 3);
  assert.equal(t1.coverage, 0.75);
  assert.ok(Math.abs(t1.mastery - (1 / 3) / 4) < 1e-9);
  assert.equal(s.due, 1); // the shaky one
  assert.equal(cardMastery({ reps: 3, box: 3, last: 'got' }), 1);
});

test('daysUntil counts calendar days to the exam', () => {
  assert.equal(daysUntil('2027-01-15', new Date(2026, 11, 19, 23).getTime()), 27);
  assert.equal(daysUntil('2027-01-15', new Date(2027, 0, 15, 8).getTime()), 0);
  assert.equal(daysUntil('', T0), null);
});

test('progress survives a JSON round trip', () => {
  const clips = makeClips();
  const p = createProgress();
  simulate(clips, p, 30, { rater: (c, i) => (i % 3 ? 'got' : 'shaky') });
  const p2 = JSON.parse(JSON.stringify(p));
  const a = pickNext(clips, p, { rng: rngFrom(9) });
  const b = pickNext(clips, p2, { rng: rngFrom(9) });
  assert.equal(a.clip.id, b.clip.id);
});
