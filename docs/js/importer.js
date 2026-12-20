// Import clips from picked files, a folder, a zip, or the site's clips/ folder.
import { readZipEntries, readZipEntry } from './zip.js';
import { buildMetas, basename, isVideoName } from './manifest.js';
import { putClip, requestPersistence } from './db.js';

const isZip = (f) => /\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed';
const isManifest = (name) => basename(name).toLowerCase() === 'manifest.json';
const videoType = (name) => (/\.webm$/i.test(name) ? 'video/webm' : /\.mov$/i.test(name) ? 'video/quicktime' : 'video/mp4');

/**
 * Collect videos and manifests from a FileList (files, folder, and/or zips).
 * Each source has { name, size, load(): Promise<Blob> }.
 */
async function collect(files) {
  const sources = [];
  const manifests = [];
  const errors = [];
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    try {
      if (isZip(file)) {
        const entries = await readZipEntries(file);
        for (const e of entries) {
          if (e.dir || e.name.includes('__MACOSX/')) continue;
          if (isManifest(e.name)) {
            manifests.push(JSON.parse(await (await readZipEntry(file, e)).text()));
          } else if (isVideoName(e.name)) {
            sources.push({ name: e.name, size: e.size, load: () => readZipEntry(file, e, videoType(e.name)) });
          }
        }
      } else if (isManifest(path)) {
        manifests.push(JSON.parse(await file.text()));
      } else if (isVideoName(path)) {
        sources.push({ name: path, size: file.size, load: async () => (file.type ? file : new Blob([file], { type: videoType(path) })) });
      }
    } catch (err) {
      errors.push(`${basename(path)}: ${err.message}`);
    }
  }
  return { sources, manifests, errors };
}

/**
 * Store clips. existing: Map id -> meta already stored (with .size).
 * onProgress({ done, total, name }).
 */
async function store(sources, manifests, existing, onProgress) {
  const metas = buildMetas(manifests, sources.map((s) => s.name), [...existing.values()]);
  const result = { added: 0, updated: 0, unchanged: 0, errors: [] };
  const seen = new Set();
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    const { meta } = metas[i];
    onProgress?.({ done: i, total: sources.length, name: meta.title });
    if (seen.has(meta.id)) continue; // same clip twice in one import
    seen.add(meta.id);
    const old = existing.get(meta.id);
    try {
      if (!src.force && old && old.size === src.size && old.hasVideo) {
        // Same video already stored: refresh the text from the manifest only.
        await putClip({ ...meta, size: old.size, importedAt: old.importedAt });
        result.unchanged++;
      } else {
        const blob = await src.load();
        await putClip({ ...meta, size: blob.size, importedAt: Date.now() }, blob);
        if (old) result.updated++; else result.added++;
      }
    } catch (err) {
      result.errors.push(`${meta.title}: ${err.name === 'QuotaExceededError' ? 'storage is full' : err.message}`);
    }
  }
  onProgress?.({ done: sources.length, total: sources.length, name: '' });
  return result;
}

export async function importFiles(fileList, existing, onProgress) {
  await requestPersistence();
  const files = [...fileList];
  const { sources, manifests, errors } = await collect(files);
  if (!sources.length) {
    return { added: 0, updated: 0, unchanged: 0, errors: errors.length ? errors : ['No video clips found in what you picked'] };
  }
  const r = await store(sources, manifests, existing, onProgress);
  r.errors.unshift(...errors);
  if (!manifests.length) r.warning = 'No manifest.json found: titles and tags were read from file names';
  return r;
}

/** Does the deployed site host clips for this module? base: e.g. 'clips/structures/'. Returns its manifest or null. */
export async function fetchSiteManifest(base = 'clips/') {
  try {
    const res = await fetch(`${base}manifest.json`, { cache: 'no-store' });
    if (!res.ok) return null;
    const m = await res.json();
    return Array.isArray(m.clips) ? m : null;
  } catch {
    return null;
  }
}

/** Download clips from the site that aren't stored yet (or changed size). */
export async function importFromSite(manifest, existing, onProgress, base = 'clips/') {
  await requestPersistence();
  const wanted = manifest.clips.filter((c) => {
    const old = existing.get(c.id);
    return !old || !old.hasVideo || (c.size && old.size !== c.size) || old.file !== basename(c.file);
  });
  const known = manifest.clips.filter((c) => !wanted.includes(c));
  // Refresh text of clips we already have, without re-downloading.
  const refresh = buildMetas([manifest], known.map((c) => c.file), [...existing.values()]);
  for (const { meta } of refresh) {
    const old = existing.get(meta.id);
    await putClip({ ...meta, size: old.size, importedAt: old.importedAt });
  }
  const sources = wanted.map((c) => ({
    name: c.file,
    force: true,
    size: c.size || 0,
    load: async () => {
      // no-cache: revalidate, so a clip replaced under the same name is never served stale.
      const res = await fetch(`${base}${encodeURIComponent(basename(c.file))}`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      const blob = await res.blob();
      return blob.type.startsWith('video/') ? blob : new Blob([blob], { type: videoType(c.file) });
    },
  }));
  const r = await store(sources, [manifest], existing, onProgress);
  r.unchanged += known.length;
  return r;
}
