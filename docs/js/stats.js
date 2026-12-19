// Stats derived from progress. Pure functions (tested).
import { peekCard, dayKey, countDue } from './scheduler.js';

const DAY = 86_400_000;

/** Consecutive days with at least one rating, ending today (or yesterday if today is empty). */
export function computeStreak(days, now = Date.now()) {
  const active = (t) => {
    const d = days[dayKey(t)];
    return !!d && d.got + d.shaky > 0;
  };
  // Step by calendar day using local dates (DST-safe: use noon).
  const noon = new Date(now); noon.setHours(12, 0, 0, 0);
  let t = noon.getTime();
  if (!active(t)) t -= DAY;
  let streak = 0;
  while (active(t)) {
    streak++;
    const d = new Date(t); d.setDate(d.getDate() - 1); t = d.getTime();
  }
  return streak;
}

/** Mastery of one card in 0..1: three Got-its in a row = mastered. */
export function cardMastery(card) {
  if (!card.reps || card.last === 'shaky') return 0;
  return Math.min(card.box, 3) / 3;
}

export function computeStats(clips, progress, opts = {}) {
  const now = opts.now ?? Date.now();
  let seen = 0, gotTotal = 0, shakyTotal = 0;
  const topics = new Map();
  const shakyList = [];
  for (const c of clips) {
    const k = peekCard(progress, c.id);
    const wasSeen = k.views > 0 || k.reps > 0;
    if (wasSeen) seen++;
    gotTotal += k.got;
    shakyTotal += k.shaky;
    if (k.reps > 0 && k.last === 'shaky') shakyList.push(c);
    if (!topics.has(c.topic)) {
      topics.set(c.topic, { topic: c.topic, name: c.topic_name, color: c.topic_color, total: 0, seen: 0, masterySum: 0, shaky: 0 });
    }
    const t = topics.get(c.topic);
    t.total++;
    if (wasSeen) t.seen++;
    t.masterySum += cardMastery(k);
    if (k.reps > 0 && k.last === 'shaky') t.shaky++;
  }
  const perTopic = [...topics.values()]
    .sort((a, b) => a.topic - b.topic)
    .map(({ masterySum, ...t }) => ({ ...t, coverage: t.total ? t.seen / t.total : 0, mastery: t.total ? masterySum / t.total : 0 }));
  const today = progress.days[dayKey(now)] || { got: 0, shaky: 0 };
  return {
    total: clips.length,
    seen,
    gotTotal,
    shakyTotal,
    perTopic,
    shakyList,
    streak: computeStreak(progress.days, now),
    today: { ...today },
    due: countDue(clips, progress, { ...opts, now }),
  };
}

export function daysUntil(dateStr, now = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return null;
  const exam = new Date(+m[1], +m[2] - 1, +m[3]);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  return Math.round((exam - today) / DAY);
}
