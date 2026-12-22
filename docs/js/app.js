import {
  createProgress, pickNext, recordServed, rate, applyFilters, peekCard, countDue, availableModes, MODES,
  describeNext, getCard, dayKey, migrateProgress,
} from './scheduler.js';
import { computeStats, daysUntil } from './stats.js';
import { getAllMeta, videoKeys, getVideo, clearAll, storageInfo, useDatabase, renameClips } from './db.js';
import { renameBatches, planClipRenames, applyProgressRenames, applySettingsRenames } from './renames.js';
import { currentModuleId, setCurrentModuleId, storageNames, loadModules, clipsBase } from './modules.js';
import { importFiles, fetchSiteManifest, importFromSite } from './importer.js';
import { TYPES, typeLabel } from './manifest.js';

const APP_VERSION = '1.0.0';
const SPEEDS = [0.75, 1, 1.25, 1.5];
// Everything below belongs to the current module; switching module reloads the app.
const MODULE_ID = currentModuleId();
const STORE = storageNames(MODULE_ID);
useDatabase(STORE.db);
const LS_PROGRESS = STORE.progress;
const LS_SETTINGS = STORE.settings;
const CLIPS_BASE = clipsBase(MODULE_ID);
const DEFAULT_SETTINGS = {
  speed: 1,
  filters: { topics: [], types: [], tiers: [], difficulties: [] },
  cram: false,
  mode: 'mix', // 'mix' | 'learn' | 'revise' | 'equations'
  coreOnly: true, // only clips tagged core (when the pack tags them)
  hiddenTopics: [], // topics switched off; new topics start switched on
  timerMin: 0,
  examDate: '', // '' = use the module's date from modules.json
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMB = (b) => (b == null ? '?' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(b >= 1e8 ? 0 : 1)} MB`);

// ---------------------------------------------------------------- state
const S = {
  clips: [], // stored clips that have a video
  byId: new Map(),
  allMeta: new Map(), // id -> meta (+hasVideo)
  progress: migrateProgress(loadJSON(LS_PROGRESS, null) || createProgress()),
  settings: { ...DEFAULT_SETTINGS, ...loadJSON(LS_SETTINGS, {}) },
  history: [], // { id, reason }
  idx: -1,
  started: false,
  objectUrl: null,
  loadToken: 0,
  ended: false,
  session: null, // { elapsed, limit, got, shaky, startedAt }
  siteManifest: null,
  modules: [],
  module: { id: MODULE_ID, name: '', short: '', folder: '', examDate: '' },
  importing: false,
};
S.settings.filters = { ...DEFAULT_SETTINGS.filters, ...S.settings.filters };
if (!MODES.includes(S.settings.mode)) S.settings.mode = 'mix';
if (!Array.isArray(S.settings.hiddenTopics)) S.settings.hiddenTopics = [];

function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function saveProgress() { try { localStorage.setItem(LS_PROGRESS, JSON.stringify(S.progress)); } catch (e) { toast('Could not save progress: storage full?'); } }
function saveSettings() { try { localStorage.setItem(LS_SETTINGS, JSON.stringify(S.settings)); } catch { /* ignore */ } }

const examDate = () => S.settings.examDate || S.module.examDate || '';
const schedOpts = () => ({ now: Date.now(), cram: S.settings.cram });
const modes = () => availableModes(S.clips);
const modeAvailable = () => modes().length > 1;
const activeMode = () => (modes().includes(S.settings.mode) ? S.settings.mode : 'mix');
const coreAvailable = () => S.clips.some((c) => c.core === false);
const coreOn = () => coreAvailable() && S.settings.coreOnly;
const filterOpts = () => ({ cram: S.settings.cram, mode: activeMode(), coreOnly: coreOn(), hiddenTopics: S.settings.hiddenTopics });
const eligible = () => applyFilters(S.clips, S.settings.filters, filterOpts());
const topicList = () => [...new Map(S.clips.map((c) => [c.topic, c])).values()].sort((a, b) => a.topic - b.topic);
const topicOn = (t) => !S.settings.hiddenTopics.map(String).includes(String(t));
const current = () => (S.idx >= 0 ? S.byId.get(S.history[S.idx]?.id) : null);
const filtersActive = () => Object.values(S.settings.filters).some((l) => l.length) || S.settings.hiddenTopics.length > 0;

// ---------------------------------------------------------------- elements
const video = $('#video');
const stage = $('#stage');
const feed = $('#feed');

// ---------------------------------------------------------------- library
async function loadLibrary() {
  const [metas, keys] = await Promise.all([getAllMeta(), videoKeys()]);
  const have = new Set(keys);
  S.allMeta = new Map(metas.map((m) => [m.id, { ...m, hasVideo: have.has(m.id) }]));
  S.clips = metas.filter((m) => have.has(m.id)).sort((a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  S.byId = new Map(S.clips.map((c) => [c.id, c]));
  // Older versions stored chosen topics in filters.topics; topics are now switched off instead.
  const chosen = S.settings.filters.topics || [];
  if (chosen.length && S.clips.length) {
    S.settings.hiddenTopics = topicList().map((c) => c.topic).filter((t) => !chosen.map(String).includes(String(t)));
    S.settings.filters.topics = [];
    saveSettings();
  }
}

/**
 * Topics renumbered on the site: move stored clips, progress and switched-off topics to the
 * new ids. Clips first; if that fails nothing else changes, and it is retried next launch.
 */
async function applySiteRenames() {
  const batches = renameBatches(S.siteManifest);
  if (!batches.length) return;
  let moved = 0;
  try {
    const moves = planClipRenames([...S.allMeta.values()].map(({ hasVideo, ...m }) => m), batches);
    await renameClips(moves);
    moved = moves.length;
  } catch (err) {
    toast(`Could not renumber clips: ${err.message}`, { ms: 8000 });
    return;
  }
  if (applyProgressRenames(S.progress, batches)) saveProgress();
  if (applySettingsRenames(S.settings, batches)) saveSettings();
  if (moved) {
    await loadLibrary();
    toast(`Topics renumbered: ${moved} clip${moved === 1 ? '' : 's'} moved, progress kept`);
  }
}

// ---------------------------------------------------------------- feed navigation
function showFeedEmpty(show) {
  $('#emptyFilter').hidden = !show;
  if (show) { video.pause(); video.removeAttribute('src'); video.load(); setCard(null); }
}

function nextClip() {
  if (S.idx < S.history.length - 1) {
    S.idx++;
    return showClip(+1);
  }
  const pool = eligible();
  const last = current();
  const pick = pickNext(pool, S.progress, { ...schedOpts(), lastId: last?.id, lastTopic: last?.topic });
  if (!pick) { showFeedEmpty(true); updateChrome(); return; }
  showFeedEmpty(false);
  recordServed(S.progress, pick.clip);
  saveProgress();
  S.history.push({ id: pick.clip.id, reason: pick.reason });
  if (S.history.length > 300) S.history.splice(0, S.history.length - 300);
  S.idx = S.history.length - 1;
  showClip(+1);
}

function prevClip() {
  if (S.idx <= 0) { bump(); return; }
  S.idx--;
  showFeedEmpty(false);
  showClip(-1);
}

/** Play a specific clip now (e.g. from the Shaky list), keeping it in history. */
function playNow(id) {
  const clip = S.byId.get(id);
  if (!clip) return;
  S.history.length = S.idx + 1;
  recordServed(S.progress, clip);
  saveProgress();
  S.history.push({ id, reason: 'picked' });
  S.idx = S.history.length - 1;
  showFeedEmpty(false);
  showClip(+1);
}

function bump() {
  stage.classList.add('animating');
  stage.style.transform = 'translateY(30px)';
  setTimeout(() => { stage.style.transform = ''; }, 120);
}

async function showClip(dir = 1) {
  const entry = S.history[S.idx];
  const clip = entry && S.byId.get(entry.id);
  if (!clip) return nextClip();
  const token = ++S.loadToken;
  setCard(clip, entry.reason);
  setEnded(false);
  $('#progressFill').style.width = '0';

  // Enter animation: start offset in the swipe direction, settle to 0.
  stage.classList.remove('animating');
  stage.style.transform = `translateY(${dir >= 0 ? 18 : -18}%)`;
  stage.style.opacity = '0.2';
  const ph = $('#placeholder');
  $('.ph-title', ph).textContent = clip.title;
  ph.style.setProperty('--topic', clip.topic_color);
  ph.hidden = false;
  requestAnimationFrame(() => {
    stage.classList.add('animating');
    stage.style.transform = '';
    stage.style.opacity = '';
  });

  let blob;
  try { blob = await getVideo(clip.id); } catch (e) { blob = null; }
  if (token !== S.loadToken) return;
  if (!blob) { toast(`Video missing for “${clip.title}”: re-import it`); return; }
  const url = URL.createObjectURL(blob);
  const old = S.objectUrl;
  S.objectUrl = url;
  video.src = url;
  video.defaultPlaybackRate = S.settings.speed;
  video.playbackRate = S.settings.speed;
  if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
  play();
}

function play() {
  if (!S.started || !$('#breakScreen').hidden || openSheetId()) return;
  const p = video.play();
  if (p && p.catch) {
    p.catch((err) => {
      if (err.name === 'NotAllowedError') flashIcon('play', true);
    });
  }
}

function togglePlay() {
  if (!video.src) return;
  if (S.ended) { replay(); return; }
  if (video.paused) { play(); flashIcon('play'); } else { video.pause(); flashIcon('pause', true); }
}

function replay() {
  setEnded(false);
  video.currentTime = 0;
  play();
}

let iconTimer = null;
function flashIcon(kind, stay = false) {
  const el = $('#bigIcon');
  $('use', el).setAttribute('href', `#i-${kind}`);
  el.classList.add('show');
  clearTimeout(iconTimer);
  if (!stay) iconTimer = setTimeout(() => el.classList.remove('show'), 500);
}

function setEnded(ended) {
  S.ended = ended;
  $('#endOverlay').hidden = !ended;
  $('#rateBar').classList.toggle('pulse', ended);
}

const REASON_LABEL = { new: 'New', due: 'Review', shaky: 'Shaky again', extra: 'Extra practice', picked: 'Picked', only: '' };

function setCard(clip, reason) {
  const card = $('#clipCard');
  if (!clip) { card.hidden = true; return; }
  card.hidden = false;
  card.style.setProperty('--topic', clip.topic_color);
  $('.cc-topic', card).textContent = `T${clip.topic} · ${clip.topic_name}`;
  $('.cc-tags', card).textContent = [typeLabel(clip.type).toLowerCase(), `Tier ${clip.tier}`, REASON_LABEL[reason]].filter(Boolean).join(' · ');
  $('.cc-title', card).textContent = clip.title;
}

// ---------------------------------------------------------------- rating
let undoState = null;

function doRate(rating) {
  const clip = current();
  if (!clip || !S.started) return;
  const before = JSON.stringify(peekCard(S.progress, clip.id));
  const day = dayKey(Date.now());
  const dayBefore = JSON.stringify(S.progress.days[day] || null);
  const card = rate(S.progress, clip, rating, schedOpts());
  saveProgress();
  if (S.session) S.session[rating]++;
  undoState = { id: clip.id, before, day, dayBefore, rating, idx: S.idx };

  flashRate(rating);
  toast(`${rating === 'got' ? 'Got it' : 'Shaky'} · ${describeNext(card, clip, { ...schedOpts(), poolSize: eligible().length })}`, { action: 'Undo', onAction: undo, ms: 3500 });
  nextClip();
  updateChrome();
}

function undo() {
  if (!undoState) return;
  const u = undoState;
  undoState = null;
  S.progress.cards[u.id] = JSON.parse(u.before);
  const d = JSON.parse(u.dayBefore);
  if (d) S.progress.days[u.day] = d; else delete S.progress.days[u.day];
  if (S.session) S.session[u.rating]--;
  saveProgress();
  if (S.history[u.idx]?.id === u.id) { S.idx = u.idx; showClip(-1); }
  updateChrome();
  toast('Rating undone');
}

function flashRate(rating) {
  const f = $('#flash');
  f.className = `flash ${rating}`;
  $('.flash-label', f).textContent = rating === 'got' ? 'Got it' : 'Shaky';
  f.style.opacity = '1';
  setTimeout(() => { f.style.opacity = '0'; }, 380);
}

// ---------------------------------------------------------------- gestures
(function setupGestures() {
  const g = $('#gesture');
  let st = null;
  const f = $('#flash');

  g.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    st = { x: e.clientX, y: e.clientY, t: performance.now(), axis: null, id: e.pointerId };
    try { g.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    stage.classList.remove('animating');
  });
  g.addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.id) return;
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    if (!st.axis && Math.hypot(dx, dy) > 12) st.axis = Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
    if (st.axis === 'y') {
      stage.style.transform = `translateY(${dy * 0.55}px)`;
    } else if (st.axis === 'x') {
      stage.style.transform = `translateX(${dx * 0.25}px) rotate(${dx * 0.01}deg)`;
      const rating = dx > 0 ? 'got' : 'shaky';
      f.className = `flash ${rating}`;
      $('.flash-label', f).textContent = rating === 'got' ? 'Got it' : 'Shaky';
      f.style.opacity = String(Math.min(1, Math.abs(dx) / 110));
    }
  });
  const end = (e) => {
    if (!st || e.pointerId !== st.id) return;
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    const dt = performance.now() - st.t;
    const axis = st.axis;
    st = null;
    stage.classList.add('animating');
    if (e.type === 'pointercancel') { stage.style.transform = ''; f.style.opacity = '0'; return; }
    if (!axis) {
      stage.style.transform = '';
      if (dt < 400) togglePlay();
      return;
    }
    const fast = dt < 280;
    if (axis === 'y') {
      if (dy < -80 || (fast && dy < -35)) return nextClip();
      if (dy > 80 || (fast && dy > 35)) return prevClip();
      stage.style.transform = '';
    } else {
      if (Math.abs(dx) > 100 || (fast && Math.abs(dx) > 50)) {
        stage.style.transform = '';
        return doRate(dx > 0 ? 'got' : 'shaky');
      }
      stage.style.transform = '';
      f.style.opacity = '0';
    }
  };
  g.addEventListener('pointerup', end);
  g.addEventListener('pointercancel', end);

  // Desktop: wheel + keyboard.
  let wheelLock = 0;
  g.addEventListener('wheel', (e) => {
    e.preventDefault();
    const now = performance.now();
    if (now < wheelLock || Math.abs(e.deltaY) < 25) return;
    wheelLock = now + 600;
    if (e.deltaY > 0) nextClip(); else prevClip();
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    if (!S.started || openSheetId() || e.target.closest?.('input, textarea, select')) return;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'j') { e.preventDefault(); nextClip(); }
    else if (k === 'ArrowUp' || k === 'k') { e.preventDefault(); prevClip(); }
    else if (k === ' ') { e.preventDefault(); togglePlay(); }
    else if (k === 'ArrowRight' || k === 'g') doRate('got');
    else if (k === 'ArrowLeft' || k === 's') doRate('shaky');
    else if (k === 'r') replay();
    else if (k === 'm') { const m = modes(); setMode(m[(m.indexOf(activeMode()) + 1) % m.length]); }
  });
})();

// ---------------------------------------------------------------- video events
video.addEventListener('playing', () => { $('#placeholder').hidden = true; $('#bigIcon').classList.remove('show'); });
video.addEventListener('loadeddata', () => { $('#placeholder').hidden = true; });
video.addEventListener('timeupdate', () => {
  if (video.duration) $('#progressFill').style.width = `${(video.currentTime / video.duration) * 100}%`;
});
video.addEventListener('ended', () => { $('#progressFill').style.width = '100%'; setEnded(true); });
video.addEventListener('ratechange', () => { if (video.playbackRate !== S.settings.speed) video.playbackRate = S.settings.speed; });

document.addEventListener('visibilitychange', () => {
  if (document.hidden) video.pause();
});

// ---------------------------------------------------------------- controls
$('#btnShaky').addEventListener('click', () => doRate('shaky'));
$('#btnGot').addEventListener('click', () => doRate('got'));
$('#btnReplay').addEventListener('click', replay);
$('#btnReplayBig').addEventListener('click', replay);
$('#btnSpeed').addEventListener('click', () => {
  const i = SPEEDS.indexOf(S.settings.speed);
  S.settings.speed = SPEEDS[(i + 1) % SPEEDS.length];
  saveSettings();
  video.defaultPlaybackRate = S.settings.speed;
  video.playbackRate = S.settings.speed;
  updateSpeed();
  toast(`Speed ${S.settings.speed}×`, { ms: 1200 });
});
$('#btnInfo').addEventListener('click', openInfo);
$('#clipCard').addEventListener('click', openInfo);
$('#btnMenu').addEventListener('click', () => openSheet('library'));
$('#btnFilter').addEventListener('click', () => openSheet('filters'));
$('#btnStats').addEventListener('click', () => openSheet('stats'));
$('#btnEmptyFilters').addEventListener('click', () => openSheet('filters'));

function updateSpeed() {
  $('#speedLabel').textContent = `${S.settings.speed}×`;
}

function updateChrome() {
  const due = countDue(eligible(), S.progress, schedOpts());
  const dp = $('#duePill');
  dp.hidden = !S.clips.length;
  const unseen = eligible().filter((c) => { const k = peekCard(S.progress, c.id); return !k.views && !k.reps; }).length;
  dp.textContent = [due ? `${due} due` : '', unseen ? `${unseen} new` : ''].filter(Boolean).join(' · ') || 'All caught up';
  $('#cramPill').hidden = !S.settings.cram;
  $('#filterDot').hidden = !filtersActive();
  syncModeSeg();
  updateSpeed();
}

// ---------------------------------------------------------------- sheets
let sheetReturnPlay = false;

function openSheetId() {
  const s = $$('.sheet').find((el) => !el.hidden);
  return s ? s.id.replace('sheet-', '') : null;
}

function openSheet(name) {
  const prev = openSheetId();
  if (prev) closeSheet(prev, { fromSwitch: true });
  const el = $(`#sheet-${name}`);
  if (!el) return;
  if (name === 'filters') renderFilters();
  if (name === 'stats') renderStats();
  if (name === 'library') renderLibrary();
  if (!prev) {
    sheetReturnPlay = S.started && !video.paused;
    video.pause();
    // One history entry so Android's back button closes the sheet. Reuse a
    // leftover entry from a sheet that was closed with its X button.
    if (history.state && history.state.sheet) history.replaceState({ sheet: name }, '');
    else history.pushState({ sheet: name }, '');
  }
  el.hidden = false;
}

function closeSheet(name = openSheetId(), { fromSwitch = false } = {}) {
  if (!name) return;
  $(`#sheet-${name}`).hidden = true;
  if (fromSwitch) return;
  if (name === 'filters') onFiltersClosed();
  if (sheetReturnPlay && S.started && $('#welcome').hidden) play();
  sheetReturnPlay = false;
}

window.addEventListener('popstate', () => {
  const open = openSheetId();
  if (open) closeSheet(open);
});

document.addEventListener('click', (e) => {
  const close = e.target.closest('[data-close]');
  if (close) { const s = close.closest('.sheet'); closeSheet(s.id.replace('sheet-', '')); return; }
  const op = e.target.closest('[data-open]');
  if (op) openSheet(op.dataset.open);
  const act = e.target.closest('[data-action="site-import"]');
  if (act) runSiteImport();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openSheetId()) closeSheet();
});

// ---------------------------------------------------------------- info sheet
function openInfo() {
  const clip = current();
  if (!clip) return;
  $('#infoTitle').textContent = clip.title.charAt(0).toUpperCase() + clip.title.slice(1);
  const body = $('#infoBody');
  body.style.setProperty('--topic', clip.topic_color);
  const card = peekCard(S.progress, clip.id);
  const status = !card.reps ? 'Not rated yet' : card.last === 'shaky' ? 'Last rated Shaky' : `Got it ×${card.box} in a row`;
  body.innerHTML = `
    <div class="tags">
      <span class="tag tag-topic">T${esc(clip.topic)} · ${esc(clip.topic_name)}</span>
      <span class="tag tag-type">${esc(typeLabel(clip.type))}</span>
      <span class="tag">Tier ${esc(clip.tier)} ${clip.tier === 'A' ? '(must know)' : '(good to know)'}</span>
      <span class="tag">Difficulty ${esc(clip.difficulty)}</span>
    </div>
    ${clip.summary ? `<div class="note"><h4>Summary</h4><p>${esc(clip.summary)}</p></div>` : ''}
    ${clip.takeaway ? `<div class="note takeaway"><h4>Takeaway</h4><p>${esc(clip.takeaway)}</p></div>` : ''}
    ${clip.recall_question ? `<div class="note"><h4>Recall question</h4><p>${esc(clip.recall_question)}</p>
      ${clip.recall_answer ? `<button class="btn btn-small reveal" id="btnReveal">Show answer</button><div class="answer" hidden><h4>Answer</h4><p>${esc(clip.recall_answer)}</p></div>` : ''}</div>` : ''}
    <p class="muted small">${esc(status)} · watched ${card.views}× · ${esc(clip.file)}</p>`;
  const rv = $('#btnReveal', body);
  if (rv) rv.addEventListener('click', () => { rv.hidden = true; $('.answer', body).hidden = false; });
  openSheet('info');
}

// ---------------------------------------------------------------- filters sheet
let filtersSnapshot = '';
const poolKey = () => JSON.stringify([S.settings.filters, S.settings.cram, S.settings.coreOnly, S.settings.hiddenTopics]);

function renderFilters() {
  filtersSnapshot = poolKey();
  const f = S.settings.filters;
  const types = TYPES.filter((t) => S.clips.some((c) => c.type === t)).concat([...new Set(S.clips.map((c) => c.type))].filter((t) => !TYPES.includes(t)));
  const tiers = [...new Set(S.clips.map((c) => c.tier))].sort();
  const diffs = [...new Set(S.clips.map((c) => c.difficulty))].sort();
  const count = (key, v) => S.clips.filter((c) => String(c[key]) === String(v)).length;
  const group = (title, key, fkey, items) => `
    <div class="field"><span class="field-label">${title}</span><div class="chips">
      ${items.map((it) => `<button class="chip ${f[fkey].map(String).includes(String(it.value)) ? 'on' : ''}" data-fkey="${fkey}" data-val="${esc(it.value)}" ${it.color ? `style="--c:${esc(it.color)}"` : ''}>
        ${it.color ? `<span class="sw" style="background:${esc(it.color)}"></span>` : ''}${esc(it.label)} <small>${count(key, it.value)}</small></button>`).join('')}
    </div></div>`;
  $('#filterGroups').innerHTML =
    group('Type', 'type', 'types', types.map((t) => ({ value: t, label: typeLabel(t) }))) +
    group('Tier', 'tier', 'tiers', tiers.map((t) => ({ value: t, label: `Tier ${t}` }))) +
    group('Difficulty', 'difficulty', 'difficulties', diffs.map((d) => ({ value: d, label: `${'●'.repeat(d)}${'○'.repeat(Math.max(0, 3 - d))}` })));
  $('#cramToggle').checked = S.settings.cram;
  $('#coreRow').hidden = !coreAvailable();
  $('#coreToggle').checked = S.settings.coreOnly;
  const nCore = S.clips.filter((c) => c.core !== false).length;
  $('#coreHint').textContent = `The must-watch set: ${nCore} of ${S.clips.length} clips.`;
  renderTopicPickers();
  const d = daysUntil(examDate());
  $('#cramHint').textContent = `Tier A only, shorter review intervals.${d != null && d >= 0 ? ` Exam in ${d} day${d === 1 ? '' : 's'}.` : ''}`;
  updateFilterCount();
}

function updateFilterCount() {
  const n = eligible().length;
  $('#filterCount').textContent = `${n} of ${S.clips.length} clips in the feed`;
}

$('#filterGroups').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const key = chip.dataset.fkey;
  const raw = chip.dataset.val;
  const val = key === 'topics' || key === 'difficulties' ? Number(raw) : raw;
  const list = S.settings.filters[key];
  const i = list.map(String).indexOf(String(val));
  if (i >= 0) list.splice(i, 1); else list.push(val);
  chip.classList.toggle('on', i < 0);
  saveSettings();
  updateFilterCount();
  updateChrome();
});
$('#coreToggle').addEventListener('change', (e) => {
  S.settings.coreOnly = e.target.checked;
  saveSettings();
  renderTopicPickers();
  updateFilterCount();
  updateChrome();
});
$('#cramToggle').addEventListener('change', (e) => {
  S.settings.cram = e.target.checked;
  saveSettings();
  updateFilterCount();
  updateChrome();
});
$('#btnClearFilters').addEventListener('click', () => {
  S.settings.filters = { topics: [], types: [], tiers: [], difficulties: [] };
  S.settings.hiddenTopics = [];
  saveSettings();
  renderFilters();
  updateChrome();
});

function onFiltersClosed() {
  if (poolKey() === filtersSnapshot) return;
  poolChanged();
}

// ---------------------------------------------------------------- topic pickers
// Used on the start screen and in Filters. Every topic is on until you switch it off,
// so topics added later show up automatically.
function renderTopicPickers() {
  const base = applyFilters(S.clips, S.settings.filters, { ...filterOpts(), hiddenTopics: [] });
  const topics = topicList();
  const html = topics.map((c) => {
    const n = base.filter((x) => x.topic === c.topic).length;
    return `<button class="chip topic-chip ${topicOn(c.topic) ? 'on' : ''}" data-topic="${esc(c.topic)}" style="--c:${esc(c.topic_color)}" aria-pressed="${topicOn(c.topic)}">
      <span class="sw" style="background:${esc(c.topic_color)}"></span>T${esc(c.topic)} ${esc(c.topic_name)} <small>${n}</small></button>`;
  }).join('');
  for (const el of $$('[data-topic-picker]')) {
    $('.chips', el).innerHTML = html;
    el.hidden = topics.length < 2;
  }
}

function setHiddenTopics(list) {
  S.settings.hiddenTopics = list;
  saveSettings();
  renderTopicPickers();
  if ($('#sheet-filters').hidden === false) updateFilterCount();
  updateChrome();
  // From the start screen apply now; from Filters apply when the sheet closes.
  if (!openSheetId()) poolChanged();
}

for (const el of $$('[data-topic-picker]')) {
  el.addEventListener('click', (e) => {
    const all = e.target.closest('[data-topics-all]');
    if (all) { setHiddenTopics(all.dataset.topicsAll === 'on' ? [] : topicList().map((c) => c.topic)); return; }
    const chip = e.target.closest('.topic-chip');
    if (!chip) return;
    const t = Number(chip.dataset.topic);
    const hidden = S.settings.hiddenTopics.filter((x) => String(x) !== String(t));
    if (topicOn(t)) hidden.push(t);
    setHiddenTopics(hidden);
  });
}

/** The set of playable clips changed (filters, cram or feed mode). */
function poolChanged() {
  refreshWelcome();
  // Drop queued forward history so the next clip respects the new filters.
  S.history.length = S.idx + 1;
  const cur = current();
  if (S.started && (!cur || !eligible().some((c) => c.id === cur.id))) {
    sheetReturnPlay = false;
    nextClip();
  } else if (S.started && $('#emptyFilter').hidden === false) {
    nextClip();
  }
}

// ---------------------------------------------------------------- feed mode
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MODE_TOAST = {
  mix: (n) => `Mix · all ${plural(n, 'clip')}`,
  learn: (n) => `Learn · ${plural(n, 'teaching clip')}`,
  revise: (n) => `Revise · ${plural(n, 'test-yourself clip')}`,
  equations: (n) => `Equations · ${plural(n, 'equation set')}`,
};

function syncModeSeg() {
  const show = modeAvailable();
  const avail = modes();
  for (const wrap of $$('[data-mode-wrap]')) wrap.hidden = !show;
  for (const seg of $$('.mode-seg')) {
    for (const b of $$('button', seg)) {
      const on = b.dataset.mode === activeMode();
      b.hidden = !avail.includes(b.dataset.mode);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  }
}

function setMode(mode) {
  if (!modes().includes(mode) || mode === activeMode()) return;
  S.settings.mode = mode;
  saveSettings();
  syncModeSeg();
  updateChrome();
  renderTopicPickers();
  poolChanged();
  toast(MODE_TOAST[mode](eligible().length), { ms: 1600 });
}

for (const seg of $$('.mode-seg')) {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) setMode(b.dataset.mode);
  });
}

// ---------------------------------------------------------------- modules
// Each module is a separate world (clips, progress, settings), so switching reloads the app.
function switchModule(id) {
  if (id === MODULE_ID) return;
  try { saveProgress(); saveSettings(); } catch { /* ignore */ }
  setCurrentModuleId(id);
  location.reload();
}

function renderModule() {
  const many = S.modules.length > 1;
  document.title = many ? `${S.module.name} · Clip Scroller` : 'Clip Scroller';
  $('#welcomeTitle').textContent = many ? S.module.name : 'Clip Scroller';
  for (const seg of $$('[data-module-seg]')) {
    seg.hidden = !many;
    seg.innerHTML = S.modules.map((m) => `<button data-module="${esc(m.id)}" role="radio" aria-checked="${m.id === MODULE_ID}" class="${m.id === MODULE_ID ? 'on' : ''}" title="${esc(m.name)}">${esc(m.short)}</button>`).join('');
  }
  for (const el of $$('[data-module-wrap]')) el.hidden = !many;
  const pill = $('#modulePill');
  pill.hidden = !many;
  pill.textContent = S.module.short;
  $('#emptyModuleNote').innerHTML = many
    ? `No clips for <b>${esc(S.module.name)}</b> yet. Put the videos in the <b>Add clips here › ${esc(S.module.folder)}</b> folder and publish them.`
    : '';
  refreshWelcome();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-module-seg] button[data-module]');
  if (b) switchModule(b.dataset.module);
});
$('#modulePill').addEventListener('click', () => openSheet('library'));

// ---------------------------------------------------------------- stats sheet
function renderStats() {
  const s = computeStats(S.clips, S.progress, schedOpts());
  const pct = (x) => `${Math.round(x * 100)}%`;
  const sess = S.session ? `<p class="muted small">This session: ${S.session.got} Got it, ${S.session.shaky} Shaky, ${Math.floor(S.session.elapsed / 60)} min.</p>` : '';
  $('#statsBody').innerHTML = `
    <div class="tiles">
      <div class="tile"><b>${s.seen}<small style="font-size:15px;color:var(--muted)"> / ${s.total}</small></b><span>Clips seen</span></div>
      <div class="tile"><b>${s.streak}</b><span>Day streak${s.streak ? ' 🔥' : ''}</span></div>
      <div class="tile got"><b>${s.gotTotal}</b><span>Got it ratings</span></div>
      <div class="tile shaky"><b>${s.shakyTotal}</b><span>Shaky ratings</span></div>
      <div class="tile"><b>${s.today.got + s.today.shaky}</b><span>Rated today</span></div>
      <div class="tile"><b>${s.due}</b><span>Due now</span></div>
    </div>
    ${sess}
    <section class="group">
      <h3>Topics</h3>
      ${s.perTopic.map((t) => `
        <div class="topic-row" style="--topic:${esc(t.color)}">
          <div class="tr-head"><span>T${esc(t.topic)} · ${esc(t.name)}</span><span>${t.seen}/${t.total} seen${t.shaky ? ` · ${t.shaky} shaky` : ''}</span></div>
          <div class="meter"><span>Coverage</span><div class="track"><div class="fill soft" style="width:${pct(t.coverage)}"></div></div><em>${pct(t.coverage)}</em></div>
          <div class="meter"><span>Mastery</span><div class="track"><div class="fill" style="width:${pct(t.mastery)}"></div></div><em>${pct(t.mastery)}</em></div>
        </div>`).join('') || '<p class="muted">No clips yet.</p>'}
      <p class="muted small">Mastery: three Got-its in a row on every clip = 100%.</p>
    </section>
    <section class="group">
      <h3>Shaky clips (${s.shakyList.length})</h3>
      ${s.shakyList.length ? `<div class="shaky-list">${s.shakyList.map((c) => `
        <button class="shaky-item" data-play="${esc(c.id)}" style="--topic:${esc(c.topic_color)}"><span class="sw"></span><span>${esc(c.title)}</span><svg><use href="#i-play"/></svg></button>`).join('')}</div>`
      : '<p class="muted">Nothing shaky right now.</p>'}
    </section>`;
}

$('#statsBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-play]');
  if (!b) return;
  const id = b.dataset.play;
  sheetReturnPlay = false;
  closeSheet('stats');
  if (!S.started) startSession({ autoplay: false });
  playNow(id);
});

// ---------------------------------------------------------------- library sheet
async function renderLibrary() {
  const total = S.clips.reduce((a, c) => a + (c.size || 0), 0);
  const topics = new Set(S.clips.map((c) => c.topic)).size;
  $('#libSummary').textContent = S.clips.length
    ? `${S.clips.length} clips in ${topics} topic${topics === 1 ? '' : 's'} · ${fmtMB(total)}`
    : 'No clips stored yet.';
  $('#examDate').value = examDate();
  syncTimerSeg();
  $('#appVersion').textContent = `Clip Scroller ${APP_VERSION}`;
  const info = await storageInfo();
  $('#libStorage').textContent = [
    info.usage != null ? `Storage used by all modules: ${fmtMB(info.usage)}${info.quota ? ` of ${fmtMB(info.quota)}` : ''}` : null,
    info.persisted ? 'Storage is persistent (won’t be cleared automatically).' : 'Storage not marked persistent yet: installing the app usually fixes this.',
  ].filter(Boolean).join(' · ');
  renderSiteOffer();
}

function renderSiteOffer() {
  const m = S.siteManifest;
  const missing = m ? m.clips.filter((c) => { const o = S.allMeta.get(c.id); return !o || !o.hasVideo || (c.size && o.size !== c.size) || (o.file && o.file !== c.file); }) : [];
  const row = $('#libSiteRow');
  row.hidden = !missing.length;
  if (missing.length) {
    const mb = missing.reduce((a, c) => a + (c.size || 0), 0);
    $('button', row).textContent = `Download ${missing.length} new or updated clip${missing.length === 1 ? '' : 's'} from this site${mb ? ` (${fmtMB(mb)})` : ''}`;
  }
  $('#siteOffer').hidden = !missing.length;
  // "No clips yet" only when the site has nothing to offer for this module either.
  $('#emptyModuleNote').hidden = missing.length > 0 || !$('#emptyModuleNote').textContent;
  if (missing.length) {
    const mb = missing.reduce((a, c) => a + (c.size || 0), 0);
    $('#siteOffer button').textContent = `Download ${missing.length} clip${missing.length === 1 ? '' : 's'}${mb ? ` (${fmtMB(mb)})` : ''}`;
  }
  // Clips already stored: point out new ones on the start screen too, not only in Library.
  const upd = $('#siteUpdate');
  upd.hidden = !missing.length || !S.clips.length;
  if (!upd.hidden) {
    const fresh = missing.filter((c) => !S.allMeta.get(c.id)).length;
    const n = missing.length;
    $('p', upd).textContent = fresh === n ? `${n} new clip${n === 1 ? '' : 's'} on the site.` : `${n} new or updated clip${n === 1 ? '' : 's'} on the site.`;
    const mb = missing.reduce((a, c) => a + (c.size || 0), 0);
    $('button', upd).textContent = `Download${mb ? ` (${fmtMB(mb)})` : ''}`;
  }
}

if (!('webkitdirectory' in document.createElement('input')) || /Android|iPhone|iPad/i.test(navigator.userAgent)) {
  $('#folderBtn').hidden = true; // mobile browsers can't pick folders
}

function importUI(state) {
  for (const el of $$('[data-import-status]')) {
    el.hidden = !state;
    if (!state) continue;
    $('.bar > div', el).style.width = `${Math.round((state.pct || 0) * 100)}%`;
    $('p', el).textContent = state.text;
  }
}

async function runImport(task) {
  if (S.importing) return;
  S.importing = true;
  importUI({ pct: 0, text: 'Reading…' });
  try {
    const r = await task((p) => importUI({ pct: p.total ? p.done / p.total : 0, text: p.name ? `Saving ${p.done + 1} of ${p.total}: ${p.name}` : 'Finishing…' }));
    await loadLibrary();
    const parts = [];
    if (r.added) parts.push(`${r.added} new`);
    if (r.updated) parts.push(`${r.updated} updated`);
    if (r.unchanged) parts.push(`${r.unchanged} already stored`);
    let text = parts.length ? `Done: ${parts.join(', ')}.` : 'Nothing imported.';
    if (r.warning) text += `\n${r.warning}`;
    if (r.errors.length) text += `\n${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}: ${r.errors.slice(0, 3).join('; ')}`;
    importUI({ pct: 1, text });
    toast(text.split('\n')[0], { ms: 4000 });
    S.history.length = S.idx + 1;
    refreshWelcome();
    if (openSheetId() === 'library') renderLibrary();
    updateChrome();
  } catch (err) {
    importUI({ pct: 0, text: `Import failed: ${err.message}` });
  } finally {
    S.importing = false;
  }
}

for (const input of $$('input[data-import]')) {
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    if (files.length) runImport((onP) => importFiles(files, S.allMeta, onP));
  });
}

function runSiteImport() {
  if (!S.siteManifest) return;
  runImport((onP) => importFromSite(S.siteManifest, S.allMeta, onP, CLIPS_BASE));
}

$('#examDate').addEventListener('change', (e) => {
  S.settings.examDate = e.target.value;
  saveSettings();
  refreshWelcome();
  updateChrome();
});

function syncTimerSeg() {
  for (const seg of $$('[data-timer-seg]')) {
    for (const b of $$('button', seg)) b.classList.toggle('on', Number(b.dataset.min) === S.settings.timerMin);
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-timer-seg] button');
  if (!b) return;
  S.settings.timerMin = Number(b.dataset.min);
  saveSettings();
  syncTimerSeg();
  if (S.session) {
    S.session.limit = S.settings.timerMin * 60;
    S.session.elapsed = 0;
  }
  updateTimerPill();
});

// Export / import progress
$('#btnExport').addEventListener('click', () => {
  const data = {
    app: 'clip-scroller',
    version: 1,
    module: MODULE_ID,
    exportedAt: new Date().toISOString(),
    progress: S.progress,
    settings: S.settings,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `clip-scroller-${MODULE_ID}-progress-${dayKey(Date.now())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`${S.module.short || 'Progress'} progress exported`);
});

$('#progressFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'clip-scroller' || !data.progress || typeof data.progress.cards !== 'object') throw new Error('not a Clip Scroller progress file');
    if (data.module && data.module !== MODULE_ID) {
      const other = S.modules.find((m) => m.id === data.module);
      throw new Error(`this backup is for ${other ? other.name : data.module}. Switch to that module first.`);
    }
    const n = Object.keys(data.progress.cards).length;
    if (!(await confirmDialog(`Replace your ${S.module.name || 'current'} progress with this backup from ${data.exportedAt?.slice(0, 10) || 'an unknown date'} (${n} clips)?`, 'Replace'))) return;
    S.progress = migrateProgress(data.progress);
    if (data.settings) {
      S.settings = { ...DEFAULT_SETTINGS, ...data.settings, filters: { ...DEFAULT_SETTINGS.filters, ...(data.settings.filters || {}) } };
      if (!Array.isArray(S.settings.hiddenTopics)) S.settings.hiddenTopics = [];
      saveSettings();
    }
    // A backup from before a renumbering still uses the old ids.
    const batches = renameBatches(S.siteManifest);
    applyProgressRenames(S.progress, batches);
    applySettingsRenames(S.settings, batches);
    saveSettings();
    saveProgress();
    S.history.length = S.idx + 1;
    updateChrome();
    refreshWelcome();
    toast('Progress restored');
  } catch (err) {
    toast(`Could not import: ${err.message}`);
  }
});

$('#btnResetProgress').addEventListener('click', async () => {
  if (!(await confirmDialog(`Reset all ${S.module.name || ''} progress? Ratings, streak and schedule for this module are cleared. Clips stay.`.replace('  ', ' '), 'Reset'))) return;
  const applied = S.progress.appliedRenames;
  S.progress = createProgress();
  if (applied) S.progress.appliedRenames = applied; // renames already applied must not run again on new ratings
  saveProgress();
  S.history = []; S.idx = -1;
  updateChrome();
  toast('Progress reset');
  if (S.started) nextClip();
});

$('#btnDeleteClips').addEventListener('click', async () => {
  if (!(await confirmDialog(`Delete all ${S.module.name || ''} clips from this device? Other modules aren't touched, and your progress is kept, so re-downloading picks up where you left off.`.replace('  ', ' '), 'Delete'))) return;
  video.pause();
  video.removeAttribute('src');
  video.load();
  await clearAll();
  await loadLibrary();
  S.history = []; S.idx = -1;
  closeSheet();
  stopSession();
  refreshWelcome();
  toast('Clips deleted');
});

// ---------------------------------------------------------------- confirm + toast
function confirmDialog(text, okLabel = 'OK') {
  return new Promise((resolve) => {
    const prev = openSheetId();
    const sheet = $('#sheet-confirm');
    $('#confirmText').textContent = text;
    const ok = $('#confirmOk');
    ok.textContent = okLabel;
    // Show on top of the current sheet without closing it.
    sheet.hidden = false;
    sheet.style.zIndex = '25';
    const done = (v) => {
      sheet.hidden = true;
      sheet.removeEventListener('click', onClick, true);
      resolve(v);
    };
    const onClick = (e) => {
      if (e.target.closest('#confirmOk')) { e.stopPropagation(); done(true); }
      else if (e.target.closest('[data-close]')) { e.stopPropagation(); done(false); }
    };
    sheet.addEventListener('click', onClick, true);
    void prev;
  });
}

let toastTimer = null;
function toast(text, { action, onAction, ms = 2500 } = {}) {
  const t = $('#toast');
  $('.toast-text', t).textContent = text;
  const b = $('.toast-btn', t);
  b.hidden = !action;
  b.textContent = action || '';
  b.onclick = action ? () => { t.hidden = true; onAction(); } : null;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------------------------------------------------------- session + timer
function startSession({ autoplay = true } = {}) {
  $('#welcome').hidden = true;
  S.started = true;
  S.session = { elapsed: 0, limit: S.settings.timerMin * 60, got: 0, shaky: 0 };
  updateTimerPill();
  updateChrome();
  if (!autoplay) return;
  if (S.idx >= 0 && current()) { showClip(0); } else nextClip();
}

function stopSession() {
  S.started = false;
  video.pause();
  S.session = null;
  updateTimerPill();
  refreshWelcome();
  $('#welcome').hidden = false;
}

$('#btnStart').addEventListener('click', () => {
  // Unlock audio playback inside the tap, before any await.
  video.muted = false;
  startSession();
});

setInterval(() => {
  const s = S.session;
  if (!s || !S.started || document.hidden || !$('#breakScreen').hidden) return;
  s.elapsed++;
  updateTimerPill();
  if (s.limit && s.elapsed >= s.limit) showBreak();
}, 1000);

function updateTimerPill() {
  const pill = $('#timerPill');
  const s = S.session;
  pill.hidden = !(s && s.limit);
  if (!s || !s.limit) return;
  const left = Math.max(0, s.limit - s.elapsed);
  $('span', pill).textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

function showBreak() {
  video.pause();
  const s = S.session;
  const mins = Math.round(s.elapsed / 60);
  $('#breakSummary').textContent = `${mins} minutes done: ${s.got} Got it, ${s.shaky} Shaky.`;
  $('#breakScreen').hidden = false;
}
$('#btnBreakMore').addEventListener('click', () => {
  $('#breakScreen').hidden = true;
  S.session.limit = S.session.elapsed + 10 * 60;
  updateTimerPill();
  play();
});
$('#btnBreakDone').addEventListener('click', () => {
  $('#breakScreen').hidden = true;
  stopSession();
});

// ---------------------------------------------------------------- welcome
function refreshWelcome() {
  const has = S.clips.length > 0;
  $('#welcomeNoClips').hidden = has;
  $('#welcomeReady').hidden = !has;
  const d = daysUntil(examDate());
  $('#examLine').textContent = d == null ? '' : d > 0 ? `Exam in ${d} day${d === 1 ? '' : 's'}` : d === 0 ? 'Exam day. Good luck!' : '';
  if (has) {
    const pool = eligible();
    const due = countDue(pool, S.progress, schedOpts());
    const unseen = pool.filter((c) => { const k = peekCard(S.progress, c.id); return !k.views && !k.reps; }).length;
    $('#readyLine').textContent = `${pool.length} clip${pool.length === 1 ? '' : 's'}${activeMode() !== 'mix' ? ` (${activeMode()})` : ''}${coreOn() ? ' · core only' : ''} · ${due} due · ${unseen} unseen${S.settings.cram ? ' · cram on' : ''}`;
    $('#btnStart').lastChild.textContent = S.history.length ? 'Resume' : 'Start';
  }
  syncTimerSeg();
  syncModeSeg();
  renderTopicPickers();
  renderSiteOffer();
}

// ---------------------------------------------------------------- service worker
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline shell unavailable */ });
  });
  let reloaded = false;
  const hadController = !!navigator.serviceWorker.controller; // false on first install
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    reloaded = true;
    toast('App updated', { action: 'Reload', onAction: () => location.reload(), ms: 8000 });
  });
}

// ---------------------------------------------------------------- boot
(async function boot() {
  updateSpeed();
  syncTimerSeg();
  try {
    await loadLibrary();
  } catch (err) {
    toast(`Storage unavailable: ${err.message}`, { ms: 8000 });
  }
  refreshWelcome();
  updateChrome();
  S.modules = await loadModules();
  const mod = S.modules.find((m) => m.id === MODULE_ID);
  if (!mod) { switchModule(S.modules[0].id); return; }
  S.module = mod;
  renderModule();
  S.siteManifest = await fetchSiteManifest(CLIPS_BASE);
  if (S.siteManifest) await applySiteRenames();
  refreshWelcome();
  updateChrome();
})();

// Expose for debugging in the console.
window.__clipScroller = { S, getCard };
