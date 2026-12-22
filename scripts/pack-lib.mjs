// Copy clips from drop-in folders into the site (docs/clips/<module>/) and merge
// the module's manifest.json. Shared by pack-clips.mjs and add-clips.mjs, and tested.
//
// A source can be a folder (searched recursively), a .zip, a single video or a
// manifest.json. Videos without a manifest entry get their tags from the file name.
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync, unlinkSync, renameSync, openAsBlob } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { buildMetas, isVideoName, manifestEntries, topicColor } from '../docs/js/manifest.js';
import { renameBatches, renamedFile, topicOfId } from '../docs/js/renames.js';
import { readZipEntries, readZipEntry } from '../docs/js/zip.js';

const SKIP_DIRS = new Set(['__MACOSX', '.git', 'node_modules']);

/** Gather manifests and videos from the given paths. Later (newer) sources win. */
export async function collect(paths) {
  const manifests = [];
  const videos = new Map(); // lower-case basename -> { name, size, read, mtime }
  const addVideo = (v) => {
    const k = v.name.toLowerCase();
    const prev = videos.get(k);
    if (!prev || v.mtime >= prev.mtime) videos.set(k, v);
  };
  const files = [];
  const walk = (p, depth = 0) => {
    let st;
    try { st = statSync(p); } catch { return; }
    if (st.isDirectory()) {
      if (depth > 8 || SKIP_DIRS.has(basename(p))) return;
      for (const n of readdirSync(p)) walk(join(p, n), depth + 1);
    } else files.push({ p, st });
  };
  for (const p of paths) walk(p);
  files.sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
  for (const { p, st } of files) {
    const name = basename(p);
    if (name.startsWith('._')) continue;
    const ext = extname(name).toLowerCase();
    if (ext === '.zip') {
      const blob = await openAsBlob(p);
      for (const e of await readZipEntries(blob)) {
        if (e.dir || e.name.includes('__MACOSX/')) continue;
        const en = basename(e.name);
        if (en.toLowerCase() === 'manifest.json') {
          manifests.push(JSON.parse(await (await readZipEntry(blob, e)).text()));
        } else if (isVideoName(e.name)) {
          addVideo({ name: en, size: e.size, mtime: st.mtimeMs, from: `${name} › ${e.name}`, read: async () => Buffer.from(await (await readZipEntry(blob, e)).arrayBuffer()) });
        }
      }
    } else if (name.toLowerCase() === 'manifest.json') {
      manifests.push(JSON.parse(readFileSync(p, 'utf8')));
    } else if (isVideoName(name)) {
      addVideo({ name, size: st.size, mtime: st.mtimeMs, from: p, read: async () => readFileSync(p) });
    }
  }
  return { manifests, videos: [...videos.values()] };
}

const META_KEEP = new Set(['file', 'size']);

/** Old file name (lower case) -> final clip id, following every rename batch in order. */
export function renameMap(manifest) {
  const map = new Map();
  for (const b of renameBatches(manifest)) {
    const byFile = new Map(b.pairs.map((p) => [p.file.toLowerCase(), p.to]));
    for (const [k, to] of map) { const next = byFile.get(renamedFile(k, to).toLowerCase()); if (next) map.set(k, next); }
    for (const [k, to] of byFile) if (!map.has(k)) map.set(k, to);
  }
  return map;
}

/** Give clips that were renumbered on the site their new names, ids and topics. */
function applyRenames(map, manifests, videos) {
  if (!map.size) return;
  for (const v of videos) {
    const to = map.get(v.name.toLowerCase());
    if (to) v.name = renamedFile(v.name, to);
  }
  for (const m of manifests) {
    for (const e of manifestEntries(m)) {
      const to = e && e.file && map.get(basename(e.file).toLowerCase());
      if (!to) continue;
      e.file = renamedFile(e.file, to);
      if (e.id) e.id = to;
      if (e.clip_id) e.clip_id = to;
      e.topic = topicOfId(to);
    }
  }
}

/**
 * Pack sources into dest (a module's clips folder).
 * Returns { added, updated, kept, notesUpdated, removed, total, bytes, warnings }.
 */
export async function packModule({ sources, dest }) {
  mkdirSync(dest, { recursive: true });
  const manifestPath = join(dest, 'manifest.json');
  const current = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
  const before = current.clips ? manifestBody(current.clips, current.renames) : null;
  const existing = manifestEntries(current);
  const byId = new Map(existing.map((c) => [c.id, c]));
  const { manifests, videos } = await collect(sources);
  applyRenames(renameMap(current), manifests, videos);
  const r = { added: 0, updated: 0, kept: 0, notesUpdated: 0, removed: 0, total: 0, bytes: 0, warnings: [] };
  if (!videos.length && !manifests.length) return { ...r, empty: true, total: existing.length };

  const metas = buildMetas(manifests, videos.map((v) => v.name), existing);
  const described = new Set(manifests.flatMap((m) => manifestEntries(m)).filter((e) => e && e.file).map((e) => basename(e.file).toLowerCase()));
  const supplied = new Set();
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    const { meta } = metas[i];
    if (supplied.has(meta.id)) { r.warnings.push(`two videos share id ${meta.id}; kept ${v.name}`); }
    supplied.add(meta.id);
    const old = byId.get(meta.id);
    const target = join(dest, v.name);
    // The same clip under a new file name: drop the old copy so no orphan is left.
    if (old && old.file !== v.name && existsSync(join(dest, old.file))) { unlinkSync(join(dest, old.file)); r.removed++; }
    if (existsSync(target) && statSync(target).size === v.size && old && old.file === v.name) r.kept++;
    else {
      writeFileSync(target, await v.read());
      if (old) r.updated++; else r.added++;
    }
    // No manifest entry for this video: keep the notes already on the site, take the new length.
    const next = old && !described.has(v.name.toLowerCase()) ? { ...meta, ...old, duration_s: meta.duration_s } : { ...(old || {}), ...meta };
    byId.set(meta.id, { ...next, file: v.name, size: statSync(target).size });
  }
  // Manifest entries for clips already on the site but not supplied now: refresh their notes and tags.
  for (const m of manifests) {
    for (const e of manifestEntries(m)) {
      const old = e && byId.get(e.id);
      if (!old || supplied.has(e.id)) continue;
      const changed = Object.keys(e).filter((k) => !META_KEEP.has(k) && JSON.stringify(e[k]) !== JSON.stringify(old[k]));
      if (changed.length) {
        for (const k of changed) old[k] = e[k];
        r.notesUpdated++;
      }
    }
  }
  const clips = [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  for (const c of clips) if (!existsSync(join(dest, c.file))) r.warnings.push(`${c.id}: video ${c.file} is missing`);
  writeManifest(manifestPath, current, clips, before);
  r.total = clips.length;
  r.bytes = clips.reduce((a, c) => a + (c.size || 0), 0);
  return r;
}

/** What a manifest says, without its date: to tell whether anything changed. */
const manifestBody = (clips, renames) => JSON.stringify({ clips, renames: renames && renames.length ? renames : undefined });

function writeManifest(path, current, clips, before) {
  const renames = Array.isArray(current.renames) && current.renames.length ? current.renames : undefined;
  if (before === manifestBody(clips, renames)) return; // nothing changed: leave the file and its date alone
  const out = { version: 1, generated: new Date().toISOString(), clips };
  if (renames) out.renames = renames;
  writeFileSync(path, JSON.stringify(out, null, 2) + '\n');
}

/**
 * Renumber topics in a module's clips folder: moves = { oldTopic: newTopic }, all at once
 * (so 1 -> 5 and 8 -> 1 can be done together). Renames the videos, updates the manifest and
 * records a rename batch so the app moves stored clips and progress, and later packs follow it.
 */
export function renumberTopics(dest, moves, batchId) {
  const manifestPath = join(dest, 'manifest.json');
  const current = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const clips = manifestEntries(current);
  const map = new Map(Object.entries(moves).map(([a, b]) => [Number(a), Number(b)]));
  const files = {};
  const renames = [];
  for (const c of clips) {
    const to = map.get(Number(c.topic));
    if (to === undefined || to === Number(c.topic)) continue;
    const oldId = c.id;
    const newId = String(oldId).replace(/^T\d+/i, `T${String(to).padStart(2, '0')}`);
    renames.push({ c, oldFile: c.file, newFile: renamedFile(c.file, newId), oldId, newId, to });
  }
  const finalIds = new Set(clips.map((c) => c.id));
  for (const r of renames) finalIds.delete(r.oldId);
  for (const r of renames) {
    if (finalIds.has(r.newId)) throw new Error(`${r.oldId} -> ${r.newId}: a clip with that id already exists`);
    finalIds.add(r.newId);
  }
  // Two steps through temporary names, so swapped names never overwrite each other.
  for (const r of renames) renameSync(join(dest, r.oldFile), join(dest, `${r.oldFile}.renumber-tmp`));
  for (const r of renames) {
    renameSync(join(dest, `${r.oldFile}.renumber-tmp`), join(dest, r.newFile));
    const oldTopic = Number(r.c.topic);
    if (r.c.topic_color === topicColor(oldTopic)) r.c.topic_color = topicColor(r.to);
    Object.assign(r.c, { id: r.newId, file: r.newFile, topic: r.to });
    files[r.oldFile] = r.newId;
  }
  if (renames.length) current.renames = [...(current.renames || []), { id: batchId, files }];
  clips.sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  writeManifest(manifestPath, current, clips, null);
  return renames.map((r) => `${r.oldId} -> ${r.newId}`);
}

/** Inbox folders hold a README.md for the user; anything else counts as content. */
export function inboxHasContent(dir) {
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some((n) => n.toLowerCase() !== 'readme.md' && !n.startsWith('.'));
}

export function describe(r) {
  if (r.empty) return 'nothing to add';
  const parts = [r.added && `${r.added} new`, r.updated && `${r.updated} replaced`, r.notesUpdated && `${r.notesUpdated} notes updated`, r.kept && `${r.kept} unchanged`].filter(Boolean);
  return `${parts.join(', ') || 'no changes'} → ${r.total} clips, ${(r.bytes / 1e6).toFixed(1)} MB`;
}
