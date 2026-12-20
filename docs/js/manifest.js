// Manifest + file-name parsing. Pure functions (tested).
// File names: T<topic>_<C|R><nn>_<type>_<slug>_tier<A|B>_d<1-3>_<seconds>s.mp4

export const TYPES = ['concept', 'derivation', 'equation', 'worked', 'recall', 'eqset'];
export const TYPE_LABELS = { eqset: 'Equation set' };
export const typeLabel = (t) => TYPE_LABELS[t] || (t ? t.charAt(0).toUpperCase() + t.slice(1) : '');

/** core: true/false from JSON or CSV ("true", "1", "yes"); undefined when the pack has no core tag. */
export function parseCore(v) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'boolean') return v;
  return /^(true|1|yes|y)$/i.test(String(v).trim());
}
export const PALETTE = ['#f8961e', '#4cc9f0', '#90be6d', '#f94144', '#b388ff', '#f9c74f', '#43aa8b', '#ff70a6', '#4d96ff', '#ffd166'];

const NAME_RE = /^T(\d+)_([A-Za-z])(\d+)_([a-z]+)_(.+)_tier([A-Za-z])_d(\d+)_(\d+(?:\.\d+)?)s\.mp4$/i;

export function basename(path) {
  return String(path).split(/[\\/]/).pop();
}

export function isVideoName(name) {
  return /\.(mp4|m4v|mov|webm)$/i.test(name) && !basename(name).startsWith('._');
}

/** Topic number from 3, "3", "03" or "T03" (0 if none). */
export function topicNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const m = /^\s*T?\s*0*(\d+)\s*$/i.exec(String(v ?? ''));
  return m ? Number(m[1]) : 0;
}

export function topicColor(topic) {
  const n = topicNumber(topic);
  return PALETTE[((n - 1) % PALETTE.length + PALETTE.length) % PALETTE.length];
}

/** Parse tags from a clip file name, or null if it doesn't follow the pattern. */
export function parseFileName(name) {
  const m = NAME_RE.exec(basename(name));
  if (!m) return null;
  const topic = Number(m[1]);
  return {
    id: `T${m[1]}_${m[2].toUpperCase()}${m[3]}`,
    topic,
    type: m[4].toLowerCase(),
    title: m[5].replace(/[-_]+/g, ' '),
    tier: m[6].toUpperCase(),
    difficulty: Number(m[7]),
    duration_s: Number(m[8]),
  };
}

/** Make a complete clip record from a manifest entry and/or the file name. */
export function normalizeEntry(entry = {}, fileName = entry.file, topicInfo = new Map()) {
  const parsed = fileName ? parseFileName(fileName) : null;
  const pick = (k, fallback) => (entry[k] !== undefined && entry[k] !== null && entry[k] !== '' ? entry[k] : (parsed && parsed[k] !== undefined ? parsed[k] : fallback));
  const file = basename(fileName || entry.file || '');
  const topic = topicNumber(pick('topic', 0));
  const info = topicInfo.get(topic) || {};
  return {
    id: String(entry.id || entry.clip_id || (parsed && parsed.id) || file.replace(/\.[^.]+$/, '')),
    file,
    topic,
    topic_name: String(entry.topic_name || info.name || (topic ? `Topic ${topic}` : 'Other')),
    topic_color: String(entry.topic_color || info.color || topicColor(topic)),
    type: String(pick('type', 'concept')).toLowerCase(),
    tier: String(pick('tier', 'A')).toUpperCase(),
    difficulty: Number(pick('difficulty', 1)) || 1,
    duration_s: Number(pick('duration_s', 0)) || 0,
    title: String(pick('title', file.replace(/\.[^.]+$/, ''))),
    // hook doubles as a summary only when the pack gives no title (some hooks are written for the narrator)
    summary: String(entry.summary || (entry.title ? '' : entry.hook) || ''),
    takeaway: String(entry.takeaway || ''),
    recall_question: String(entry.recall_question || ''),
    recall_answer: String(entry.recall_answer || ''),
    ...(parseCore(entry.core) !== undefined ? { core: parseCore(entry.core) } : {}),
  };
}

/** Accept { clips: [...] } or a bare array. */
export function manifestEntries(manifest) {
  if (!manifest) return [];
  if (Array.isArray(manifest)) return manifest;
  if (Array.isArray(manifest.clips)) return manifest.clips;
  return [];
}

/**
 * Match video files to manifest entries.
 * manifests: parsed manifest.json objects; fileNames: names/paths of videos.
 * existing: optional list of clip records already stored (for topic names/colours).
 * Returns [{ name, meta }] in the order of fileNames.
 */
export function buildMetas(manifests, fileNames, existing = []) {
  const byFile = new Map();
  const topicInfo = new Map();
  for (const c of existing) topicInfo.set(topicNumber(c.topic), { name: c.topic_name, color: c.topic_color });
  for (const m of manifests) {
    for (const e of manifestEntries(m)) {
      if (!e || !e.file) continue;
      byFile.set(basename(e.file).toLowerCase(), e);
      if (e.topic != null && (e.topic_name || e.topic_color)) {
        const prev = topicInfo.get(topicNumber(e.topic)) || {};
        topicInfo.set(topicNumber(e.topic), { name: e.topic_name || prev.name, color: e.topic_color || prev.color });
      }
    }
  }
  return fileNames.map((name) => {
    const entry = byFile.get(basename(name).toLowerCase()) || {};
    return { name, meta: normalizeEntry(entry, name, topicInfo) };
  });
}
