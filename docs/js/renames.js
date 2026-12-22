// Renumbered clips. Pure functions (tested).
//
// When topics are renumbered, a module's site manifest gets a rename batch:
//   "renames": [{ "id": "2026-12-22-topics", "files": { "<old file name>": "<new clip id>" } }]
// Batches apply in order; inside a batch every rename happens at once, so swaps work.
// - Stored videos are matched by their old file name, so moving them is safe to repeat.
// - Progress cards and hidden topics are keyed by id/topic, so each batch is applied
//   once and its id remembered (progress.appliedRenames, settings.appliedRenames).
import { basename, topicNumber } from './manifest.js';

const ID_RE = /^(T(\d+)_[A-Za-z]\d+)/i;

/** "T05_C01_concept_x_tierA_d1_53s.mp4" -> "T05_C01" */
export function idFromFile(file) {
  const m = ID_RE.exec(basename(String(file || '')));
  return m ? m[1] : null;
}

/** Topic number of a clip id ("T05_C01" -> 5). */
export const topicOfId = (id) => topicNumber((ID_RE.exec(String(id || '')) || [])[2]);

/** Same file under its new id: the id prefix is swapped, the rest of the name kept. */
export function renamedFile(file, newId) {
  const name = basename(file);
  const oldId = idFromFile(name);
  return oldId ? newId + name.slice(oldId.length) : name;
}

/** Valid rename batches from a site manifest, in order. */
export function renameBatches(manifest) {
  const list = manifest && Array.isArray(manifest.renames) ? manifest.renames : [];
  return list.filter((b) => b && typeof b.id === 'string' && b.files && typeof b.files === 'object')
    .map((b) => ({ id: b.id, pairs: Object.entries(b.files).map(([file, to]) => ({ file: basename(file), from: idFromFile(file), to: String(to) })).filter((p) => p.from && p.to) }));
}

/** Topic moves in a batch, e.g. Map { 1 => 5, 8 => 1 }. */
export function topicMoves(batch) {
  const moves = new Map();
  for (const p of batch.pairs) {
    const a = topicOfId(p.from), b = topicOfId(p.to);
    if (a && b && a !== b) moves.set(a, b);
  }
  return moves;
}

/** Move progress cards to their new ids. Mutates progress; returns true if anything changed. */
export function applyProgressRenames(progress, batches) {
  const applied = new Set(Array.isArray(progress.appliedRenames) ? progress.appliedRenames : []);
  let changed = false;
  for (const batch of batches) {
    if (applied.has(batch.id)) continue;
    const moved = {};
    for (const p of batch.pairs) if (progress.cards[p.from]) moved[p.to] = progress.cards[p.from];
    for (const p of batch.pairs) delete progress.cards[p.from];
    Object.assign(progress.cards, moved);
    applied.add(batch.id);
    changed = true;
  }
  progress.appliedRenames = [...applied];
  return changed;
}

/** Renumber switched-off topics. Mutates settings; returns true if anything changed. */
export function applySettingsRenames(settings, batches) {
  const applied = new Set(Array.isArray(settings.appliedRenames) ? settings.appliedRenames : []);
  let changed = false;
  for (const batch of batches) {
    if (applied.has(batch.id)) continue;
    const moves = topicMoves(batch);
    settings.hiddenTopics = (settings.hiddenTopics || []).map((t) => moves.get(topicNumber(t)) ?? t);
    applied.add(batch.id);
    changed = true;
  }
  settings.appliedRenames = [...applied];
  return changed;
}

/**
 * Stored clips to move: [{ from, to, meta }], with meta already renamed (id, file, topic).
 * Clips are matched by file name, so clips already moved are left alone.
 */
export function planClipRenames(metas, batches) {
  let current = metas.map((m) => ({ origin: m.id, meta: m }));
  for (const batch of batches) {
    const byFile = new Map(batch.pairs.map((p) => [p.file.toLowerCase(), p]));
    current = current.map((c) => {
      const p = byFile.get(basename(c.meta.file || '').toLowerCase());
      if (!p || c.meta.id === p.to) return c;
      return { origin: c.origin, meta: { ...c.meta, id: p.to, topic: topicOfId(p.to) || c.meta.topic, file: renamedFile(c.meta.file, p.to) } };
    });
  }
  return current.filter((c) => c.meta !== metas.find((m) => m.id === c.origin))
    .map((c) => ({ from: c.origin, to: c.meta.id, meta: c.meta }));
}
