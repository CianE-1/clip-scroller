// Modules (one per course, e.g. "Structures 3"). Each module is completely separate:
// its own clip database, progress, settings and stats. The list lives in modules.json;
// a module's clips are served from clips/<id>/.

/** Its data predates modules, so it keeps the original storage names (no re-download). */
export const LEGACY_MODULE = 'propulsion';
const LS_CURRENT = 'clipscroller.module';

/** Where a module keeps its data on the device. Pure (tested). */
export function storageNames(id) {
  if (id === LEGACY_MODULE) {
    return { db: 'clip-scroller', progress: 'clipscroller.progress', settings: 'clipscroller.settings' };
  }
  return { db: `clip-scroller-${id}`, progress: `clipscroller.${id}.progress`, settings: `clipscroller.${id}.settings` };
}

/** Folder on the site that holds a module's clips and manifest.json. */
export const clipsBase = (id) => `clips/${encodeURIComponent(id)}/`;

/** Accept { modules: [...] } or a bare array; drop entries without an id. Pure (tested). */
export function normalizeModules(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.modules) ? json.modules : [];
  const seen = new Set();
  return list
    .filter((m) => m && typeof m.id === 'string' && /^[a-z0-9][a-z0-9-]*$/i.test(m.id) && !seen.has(m.id) && seen.add(m.id))
    .map((m) => ({
      id: String(m.id),
      name: String(m.name || m.id),
      short: String(m.short || m.name || m.id),
      folder: String(m.folder || m.name || m.id),
      examDate: m.examDate ? String(m.examDate) : '',
    }));
}

export function currentModuleId() {
  try { return localStorage.getItem(LS_CURRENT) || LEGACY_MODULE; } catch { return LEGACY_MODULE; }
}

export function setCurrentModuleId(id) {
  try { localStorage.setItem(LS_CURRENT, id); } catch { /* ignore */ }
}

export async function loadModules() {
  try {
    const res = await fetch('modules.json', { cache: 'no-cache' });
    if (res.ok) {
      const list = normalizeModules(await res.json());
      if (list.length) return list;
    }
  } catch { /* offline and not cached: fall through */ }
  return [{ id: LEGACY_MODULE, name: 'Clips', short: 'Clips', folder: '', examDate: '' }];
}
