// Copy clips from drop-in folders into the site (docs/clips/<module>/) and merge
// the module's manifest.json. Shared by pack-clips.mjs and add-clips.mjs, and tested.
//
// A source can be a folder (searched recursively), a .zip, a single video or a
// manifest.json. Videos without a manifest entry get their tags from the file name.
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync, unlinkSync, openAsBlob } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { buildMetas, isVideoName, manifestEntries } from '../docs/js/manifest.js';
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

/**
 * Pack sources into dest (a module's clips folder).
 * Returns { added, updated, kept, notesUpdated, removed, total, bytes, warnings }.
 */
export async function packModule({ sources, dest }) {
  mkdirSync(dest, { recursive: true });
  const manifestPath = join(dest, 'manifest.json');
  const existing = existsSync(manifestPath) ? manifestEntries(JSON.parse(readFileSync(manifestPath, 'utf8'))) : [];
  const byId = new Map(existing.map((c) => [c.id, c]));
  const { manifests, videos } = await collect(sources);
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
  writeFileSync(manifestPath, JSON.stringify({ version: 1, generated: new Date().toISOString(), clips }, null, 2) + '\n');
  r.total = clips.length;
  r.bytes = clips.reduce((a, c) => a + (c.size || 0), 0);
  return r;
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
