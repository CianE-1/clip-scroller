// Spaced-repetition scheduler for the clip feed. Pure functions, no DOM:
// everything here is unit tested in tests/scheduler.test.js.
//
// All spacing is counted in CLIPS WATCHED, not days.
//
//  - Every rated clip has a target gap (in clips) before it should come back.
//    Its "readiness" is clips-since-rated / target gap; 1 means due.
//  - "Shaky": back after 3-5 other clips (short-gap relearning).
//  - "Got it": the gap expands ×2 per consecutive Got it (Leitner / SM-2 style
//    expanding retrieval). The first gap is a third of the pool, never just a
//    couple of clips: research on retrieval practice (Karpicke & Bauernschmidt
//    2011; Cepeda et al. 2006) finds the size of the gaps matters most and
//    near-immediate re-tests add little, while longer gaps between successful
//    recalls ("lag effect") give better long-term retention.
//  - Gaps scale with the number of clips in the feed and are capped at twice
//    the pool size, so even mastered clips keep coming round to be rewatched.
//  - The feed always serves the most overdue clip (highest readiness), so it is
//    infinite by construction and automatically balances Shaky vs Got-it clips.
//  - Unseen clips are mixed in steadily (at least 1 in every 3) until all are seen.
//  - Recall clips get 20% shorter gaps (retrieval practice helps most); tier B
//    clips get 40% longer gaps. Exam cram keeps tier A only and shortens gaps.

export const CONFIG = {
  shakyGapMin: 3, // a Shaky clip comes back after 3-5 other clips
  shakyGapMax: 5,
  baseFraction: 1 / 3, // first Got-it gap = a third of the pool...
  minBase: 6, // ...but at least 6 clips
  growth: 2, // each further Got it doubles the gap
  capMultiple: 2, // gaps never exceed 2× the pool size...
  minCap: 24, // ...(or 24 clips for small pools)
  cramFactor: 0.6, // exam cram: gaps 40% shorter
  recallFactor: 0.8, // retrieval clips (recall + equation sets) come back 20% sooner
  tierBFactor: 1.4, // "good to know" clips come back 40% later
  jitter: 0.15, // ±15% so clips don't move in lockstep
  maxBox: 10,
  newEvery: 3, // at most 2 non-new serves in a row while unseen clips remain
  recentWindow: 3, // soft-avoid clips seen in the last 3 serves
  weights: { recall: 1.3, tierA: 1.5 },
};

export function createProgress() {
  return { version: 2, pos: 0, sinceNew: 0, cards: {}, days: {} };
}

const EMPTY_CARD = Object.freeze({
  box: 0, reps: 0, got: 0, shaky: 0, last: null, ratedAt: 0, ratedPos: null,
  shakyGap: 0, jitter: 1, views: 0, seenAt: 0, seenPos: null,
});

/** Read a card without creating it. */
export function peekCard(progress, id) {
  return progress.cards[id] || EMPTY_CARD;
}

/** Get a card, creating it if needed. */
export function getCard(progress, id) {
  if (!progress.cards[id]) progress.cards[id] = { ...EMPTY_CARD };
  return progress.cards[id];
}

export const isNew = (card) => card.reps === 0 && card.views === 0;

/** Clips served since this card was last rated (or seen, if never rated). */
export function clipsSince(card, pos) {
  const ref = card.reps ? (card.ratedPos ?? card.seenPos ?? 0) : (card.seenPos ?? 0);
  return pos - ref;
}

/**
 * Target gap in clips before this card should come back.
 * opts: { poolSize, cram }
 */
export function targetGap(card, clip = {}, { poolSize = 20, cram = false } = {}) {
  if (card.reps && card.last === 'shaky') return card.shakyGap || CONFIG.shakyGapMin;
  const n = Math.max(1, poolSize);
  let gap;
  if (!card.reps) {
    gap = n; // watched but never rated: normal rotation through the pool
  } else {
    const base = Math.max(CONFIG.minBase, n * CONFIG.baseFraction);
    const cap = Math.max(CONFIG.minCap, n * CONFIG.capMultiple);
    gap = Math.min(base * CONFIG.growth ** (Math.max(1, card.box) - 1), cap);
    gap *= card.jitter || 1;
  }
  if (isRetrieval(clip)) gap *= CONFIG.recallFactor;
  if (clip.tier === 'B') gap *= CONFIG.tierBFactor;
  if (cram) gap *= CONFIG.cramFactor;
  return Math.max(CONFIG.shakyGapMax + 1, Math.round(gap));
}

/** clips-since / target gap; >= 1 means due. New (never seen) cards: Infinity. */
export function readiness(card, clip, pos, opts) {
  if (isNew(card)) return Infinity;
  return clipsSince(card, pos) / targetGap(card, clip, opts);
}

export const isLearning = (card, pos) =>
  card.reps > 0 && card.last === 'shaky' && clipsSince(card, pos) >= (card.shakyGap || CONFIG.shakyGapMin);

/** Filters: each list empty = no restriction. Cram limits to tier A. */
/** Quick recall (R) clips: question, countdown, answer. */
export function isRecall(clip) {
  return clip.type === 'recall' || /_R\d+$/i.test(String(clip.id));
}

/** Equation-set (E) clips: which equations does this question part need? */
export function isEqset(clip) {
  return clip.type === 'eqset' || /_E\d+$/i.test(String(clip.id));
}

/** Clips that test you (retrieval practice) rather than teach. */
export function isRetrieval(clip) {
  return isRecall(clip) || isEqset(clip);
}

/**
 * Feed modes: 'mix' = everything, 'learn' = teaching (C) clips,
 * 'revise' = recall and equation-set clips, 'equations' = equation sets only.
 */
export const MODES = ['mix', 'learn', 'revise', 'equations'];

export function matchesMode(clip, mode = 'mix') {
  if (mode === 'learn') return !isRetrieval(clip);
  if (mode === 'revise') return isRetrieval(clip);
  if (mode === 'equations') return isEqset(clip);
  return true;
}

/** Modes that would play at least one of these clips (mix always). */
export function availableModes(clips) {
  return MODES.filter((m) => m === 'mix' || clips.some((c) => matchesMode(c, m)));
}

/**
 * Narrow the clip list to what the feed may play.
 * filters: { topics, types, tiers, difficulties } (multi-select; empty = all)
 * opts: { cram, mode, coreOnly, hiddenTopics }. A boolean opts means cram (old signature).
 * coreOnly keeps clips with core !== false, so packs without the tag are unaffected.
 */
export function applyFilters(clips, filters = {}, opts = {}, legacyMode) {
  if (typeof opts === 'boolean') opts = { cram: opts, mode: legacyMode };
  const { cram = false, mode = 'mix', coreOnly = false, hiddenTopics = [] } = opts;
  const hidden = new Set(hiddenTopics.map(String));
  const has = (list, v) => !list || !list.length || list.map(String).includes(String(v));
  return clips.filter((c) =>
    has(filters.topics, c.topic) &&
    !hidden.has(String(c.topic)) &&
    has(filters.types, c.type) &&
    has(filters.tiers, c.tier) &&
    has(filters.difficulties, c.difficulty) &&
    (!cram || c.tier === 'A') &&
    (!coreOnly || c.core !== false) &&
    matchesMode(c, mode));
}

export function clipWeight(clip) {
  let w = 1;
  if (isRetrieval(clip)) w *= CONFIG.weights.recall;
  if (clip.tier === 'A') w *= CONFIG.weights.tierA;
  return w;
}

export function weightedPick(items, weightFn, rng = Math.random) {
  if (!items.length) return null;
  const ws = items.map((x) => Math.max(0, weightFn(x)));
  const total = ws.reduce((a, b) => a + b, 0);
  if (!(total > 0) || !Number.isFinite(total)) return items[Math.floor(rng() * items.length)];
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= ws[i];
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
}

const byId = (a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true });

/** Unseen clips: the first unseen clip of each topic, so topics build up in order. */
function newCandidates(pool, progress) {
  const heads = new Map();
  for (const c of [...pool].sort(byId)) {
    if (!isNew(peekCard(progress, c.id))) continue;
    if (!heads.has(c.topic)) heads.set(c.topic, c);
  }
  return [...heads.values()];
}

function pickFromPool(pool, progress, opts) {
  const { rng } = opts;
  const pos = progress.pos;
  const card = (c) => peekCard(progress, c.id);
  const ready = (c) => readiness(card(c), c, pos, opts);

  // 1. Shaky clips whose short gap has passed: most overdue first.
  const learning = pool.filter((c) => isLearning(card(c), pos));
  if (learning.length) {
    const best = Math.max(...learning.map(ready));
    const top = learning.filter((c) => ready(c) === best);
    return { clip: weightedPick(top, clipWeight, rng), reason: 'shaky' };
  }

  // 2. Unseen clips, mixed in steadily.
  const fresh = newCandidates(pool, progress);
  const due = pool.filter((c) => !isNew(card(c)) && ready(c) >= 1);
  if (fresh.length && (progress.sinceNew >= CONFIG.newEvery - 1 || !due.length)) {
    return { clip: weightedPick(fresh, clipWeight, rng), reason: 'new' };
  }

  // 3. Due reviews: one of the 3 most overdue (a little randomness, no long waits).
  if (due.length) {
    const score = (c) => ready(c) * clipWeight(c);
    const top = [...due].sort((x, y) => score(y) - score(x)).slice(0, 3);
    return { clip: weightedPick(top, (c) => score(c) ** 2, rng), reason: 'due' };
  }

  // 4. Nothing due: the clips closest to due (keeps the feed infinite).
  const seen = pool.filter((c) => !isNew(card(c)));
  const from = seen.length ? seen : pool;
  return { clip: weightedPick(from, (c) => Math.min(ready(c), 1e6) ** 3 * clipWeight(c), rng), reason: 'extra' };
}

/**
 * Choose the next clip from `clips` (already filtered).
 * opts: { rng, cram, lastId, lastTopic }
 * Returns { clip, reason } with reason in shaky | new | due | extra | only, or null.
 */
export function pickNext(clips, progress, opts = {}) {
  const o = { rng: Math.random, cram: false, lastId: null, lastTopic: null, ...opts, poolSize: clips.length };
  if (!clips.length) return null;
  const notLast = clips.filter((c) => c.id !== o.lastId);
  if (!notLast.length) return { clip: clips[0], reason: 'only' };

  const pos = progress.pos;
  const recent = (c) => {
    const p = peekCard(progress, c.id).seenPos;
    return p != null && pos - p < CONFIG.recentWindow;
  };
  const otherTopic = (c) => o.lastTopic == null || c.topic !== o.lastTopic;
  // Preference passes: interleave topics and avoid repeats where possible.
  const passes = [
    (c) => !recent(c) && otherTopic(c),
    (c) => !recent(c),
    (c) => otherTopic(c),
    () => true,
  ];
  for (const pass of passes) {
    const pool = notLast.filter(pass);
    if (pool.length) return pickFromPool(pool, progress, o);
  }
  return null;
}

/** Record that a clip was put on screen by the scheduler. */
export function recordServed(progress, clip, now = Date.now()) {
  const card = getCard(progress, clip.id);
  const wasNew = isNew(card);
  progress.pos += 1;
  card.views += 1;
  card.seenPos = progress.pos;
  card.seenAt = now;
  progress.sinceNew = wasNew ? 0 : progress.sinceNew + 1;
  return card;
}

export function dayKey(time) {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Apply a rating ('got' | 'shaky'). Returns the updated card. */
export function rate(progress, clip, rating, { now = Date.now(), rng = Math.random } = {}) {
  if (rating !== 'got' && rating !== 'shaky') throw new Error(`bad rating ${rating}`);
  const card = getCard(progress, clip.id);
  card.reps += 1;
  card[rating] += 1;
  card.last = rating;
  card.ratedAt = now;
  card.ratedPos = progress.pos;
  if (card.seenPos == null) { card.seenPos = progress.pos; card.seenAt = now; }
  if (rating === 'shaky') {
    card.box = 0;
    const span = CONFIG.shakyGapMax - CONFIG.shakyGapMin + 1;
    card.shakyGap = CONFIG.shakyGapMin + Math.floor(rng() * span);
  } else {
    card.box = Math.min(card.box + 1, CONFIG.maxBox);
    card.jitter = 1 - CONFIG.jitter + rng() * 2 * CONFIG.jitter;
  }
  const day = dayKey(now);
  progress.days[day] = progress.days[day] || { got: 0, shaky: 0 };
  progress.days[day][rating] += 1;
  return card;
}

/** Clips that need attention now: Shaky ones plus Got-it ones past their gap. */
export function countDue(clips, progress, opts = {}) {
  const o = { ...opts, poolSize: clips.length };
  let n = 0;
  for (const c of clips) {
    const k = peekCard(progress, c.id);
    if (k.reps > 0 && (k.last === 'shaky' || readiness(k, c, progress.pos, o) >= 1)) n++;
  }
  return n;
}

/** Human description of when a clip comes back, for the rating toast. */
export function describeNext(card, clip, opts = {}) {
  if (card.last === 'shaky') return 'back in a few clips';
  return `back in ~${targetGap(card, clip, opts)} clips`;
}

/** Bring progress saved by older versions up to date. */
export function migrateProgress(p) {
  const out = { ...createProgress(), ...p, version: 2 };
  for (const card of Object.values(out.cards)) {
    if (card.ratedPos === undefined) card.ratedPos = card.reps ? (card.seenPos ?? 0) : null;
    if (card.shakyGap === undefined) card.shakyGap = CONFIG.shakyGapMin;
    if (card.jitter === undefined) card.jitter = 1;
    delete card.duePos;
  }
  return out;
}
