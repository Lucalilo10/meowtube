// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const IS_PC = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {},
    ...opts,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error((data && data.error) || res.statusText);
  return data;
}

function fmtViews(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}

function fmtDuration(sec) {
  if (!sec) return '';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function timeAgo(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 10) return 'just now';
  if (diff < 3600) {
    const m = Math.floor(diff / 60);
    return `${m} min${m === 1 ? '' : 's'} ago`;
  }
  if (diff < 86400) {
    const h = Math.floor(diff / 3600);
    return `${h} hour${h === 1 ? '' : 's'} ago`;
  }
  if (diff < 2592000) {
    const d = Math.floor(diff / 86400);
    return `${d} day${d === 1 ? '' : 's'} ago`;
  }
  return new Date(iso).toLocaleDateString();
}

// "0:00 Intro" style chapter parsing from descriptions
function parseChapters(desc) {
  if (!desc) return [];
  return desc
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(.+)$/);
      if (!m) return null;
      const h = +m[1], mm = +m[2], ss = +(m[3] || 0);
      const time = h * 3600 + mm * 60 + ss;
      return {
        time,
        label: h ? `${h}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`,
        title: m[4],
      };
    })
    .filter(Boolean)
    .filter((c, i, a) => i === 0 || c.time > a[i - 1].time);
}

// ---------- sorting ----------
const SORTS = {
  newest: (a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt),
  views: (a, b) => (b.views || 0) - (a.views || 0),
  az: (a, b) => (a.title || '').localeCompare(b.title || ''),
};
let currentSort = localStorage.getItem('meowtube-sort') || 'newest';

function sortVideos(list) {
  if (currentSort === 'random') {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  return [...list].sort(SORTS[currentSort] || SORTS.newest);
}

function sortSelectHTML(extra) {
  const opts = [['newest', 'Newest'], ['views', 'Most viewed'], ['az', 'A–Z'], ['random', 'Random']];
  return `<select id="sortSelect" class="sort-select" data-extra="${esc(extra || '')}">
    ${opts.map(([v, l]) => `<option value="${v}" ${v === currentSort ? 'selected' : ''}>${l}</option>`).join('')}
  </select>`;
}

function bindSortSelect() {
  $$('#sortSelect').forEach((sel) =>
    sel.addEventListener('change', () => {
      currentSort = sel.value;
      localStorage.setItem('meowtube-sort', currentSort);
      route();
    })
  );
}

function thumbFallback(id) {
  let n = 0;
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  const hues = [210, 340, 140, 20, 260, 90, 180, 300];
  const hue = hues[n % hues.length];
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},50%,25%)"/><stop offset="1" stop-color="hsl(${hue},55%,12%)"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><path d="M268 132l104 48-104 48z" fill="rgba(255,255,255,.85)"/></svg>`
  )}`;
}

function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  t.classList.remove('show');
  void t.offsetWidth;
  t.classList.add('show');
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove('show'), ms);
}

function openModal(id) {
  const m = $('#' + id);
  m.classList.remove('hidden', 'closing');
  void m.offsetWidth;
}
function closeModal(id) {
  const m = $('#' + id);
  if (m.classList.contains('hidden')) return;
  m.classList.add('closing');
  setTimeout(() => m.classList.add('hidden'), 160);
}

// ---------- state ----------
let playlists = [];
let channelPresets = [];
let categories = [];
let editingId = null;
let playlistTarget = null;
let allVideos = [];
let selectMode = false;
const selected = new Set();
let watchedMap = new Map();

// ---------- FYP (home feed) category visibility ----------
const FYP_KEY = 'meowtube-fyp-hidden';
function getFypHidden() {
  try { return new Set(JSON.parse(localStorage.getItem(FYP_KEY) || '[]')); } catch { return new Set(); }
}
function isOnFyp(cat) { return !getFypHidden().has(cat); }
function toggleFyp(cat) {
  const hidden = getFypHidden();
  if (hidden.has(cat)) hidden.delete(cat); else hidden.add(cat);
  localStorage.setItem(FYP_KEY, JSON.stringify([...hidden]));
  return !hidden.has(cat); // true = now shown on FYP
}
const FYP_ON_ICON = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 5C7 5 2.7 8.1 1 12.5 2.7 16.9 7 20 12 20s9.3-3.1 11-7.5C21.3 8.1 17 5 12 5zm0 12.5a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>';
const FYP_OFF_ICON = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 7a5 5 0 0 1 5 5c0 .65-.13 1.26-.36 1.83l2.92 2.92A11.8 11.8 0 0 0 23 12.5C21.3 8.1 17 5 12 5c-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46A11.8 11.8 0 0 0 1 12.5C2.7 16.9 7 20 12 20c1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27zM7.53 9.8l1.55 1.55A2.8 2.8 0 0 0 9 12a3 3 0 0 0 3 3c.22 0 .44-.03.65-.08l1.55 1.55A5 5 0 0 1 7 12c0-.76.18-1.48.53-2.2zm4.31-.78l3.15 3.15.02-.17a3 3 0 0 0-3-3l-.17.02z"/></svg>';

// ---------- hide / show "Watched videos" section on FYP ----------
const HIDE_WATCHED_KEY = 'meowtube-hide-watched';
function getHideWatched() { return localStorage.getItem(HIDE_WATCHED_KEY) === '1'; }
function setHideWatched(v) { localStorage.setItem(HIDE_WATCHED_KEY, v ? '1' : '0'); }

async function refreshWatchedMap() {
  watchedMap = new Map((await api('/history')).filter((h) => h.completed).map((h) => [h.videoId, true]));
}

async function refreshPlaylists() { playlists = await api('/playlists'); return playlists; }
async function refreshVideos() { allVideos = await api('/videos'); return allVideos; }
async function refreshPresets() { channelPresets = await api('/channel-presets'); return channelPresets; }
async function refreshCategories() { categories = await api('/categories'); return categories; }

// ---------- routing ----------
function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  return raw.split('/').map((s) => decodeURIComponent(s));
}

function setLoading(on) {
  const l = $('#loader');
  l.classList.toggle('active', on);
  if (!on) {
    l.classList.add('done');
    setTimeout(() => l.classList.remove('done'), 350);
  }
}

async function route() {
  const [page, ...rest] = parseRoute();
      if (page === 'watch') closeMini(); else { openMiniFromPlayer(); if (!player || player.paused) sendPresence(null); }
  const content = $('#content');
  setLoading(true);
  content.classList.add('page-leave');
  try {
    await refreshWatchedMap();
    if (page === '' || page === 'home') await renderHome();
    else if (page === 'watch') await renderWatch(rest[0], rest[1]);
    else if (page === 'bookmarks') await renderBookmarksPage();
    else if (page === 'search') await renderSearch(rest[0] || '');
    else if (page === 'subscriptions') await renderSubscriptions();
    else if (page === 'history') await renderHistory();
    else if (page === 'playlists') await renderPlaylists();
    else if (page === 'playlist') await renderPlaylist(rest[0]);
    else if (page === 'channel') await renderChannel(rest[0]);
    else if (page === 'category') await renderCategory(rest[0]);
    else if (page === 'stats') await (rest[0] === 'advanced' ? renderAdvancedStats() : renderStats());
    else await renderHome();
  } catch (e) {
    content.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
  content.scrollTop = 0;
  content.classList.remove('page-leave');
  content.classList.remove('page-anim');
  void content.offsetWidth;
  content.classList.add('page-anim');
  setActiveSidebar(page);
  updateSidebarCounts();
  setLoading(false);
  updateSelToolbar();
}

function setActiveSidebar(page) {
  const map = { home: 'home', subscriptions: 'subscriptions', history: 'history', playlists: 'playlists', bookmarks: 'bookmarks', stats: 'stats' };
  const active = map[page];
  $$('#sidebarLinks a').forEach((a) => a.classList.toggle('active', a.dataset.page === active));
}

// ---------- icons ----------
const IC = {
  save: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M17 3H7a2 2 0 0 0-2 2v16l7-4 7 4V5a2 2 0 0 0-2-2z"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>',
  more: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm-2 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>',
  playlist: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M4 6h16v2H4zm0 5h16v2H4zm0 5h9v2H4zm13 3v-4h-2v4h-4v2h4v4h2v-4h4v-2z"/></svg>',
  category: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M6 19h4V5H6zm8-14v14h4V5z"/></svg>',
  volume: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm14.5-1.7-1.4 1.4 2.1 2.3-2.1 2.3 1.4 1.4 2.1-2.3 2.1 2.3 1.4-1.4-2.1-2.3 2.1-2.3-1.4-1.4-2.1 2.3z"/></svg>',
  fullscreen: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>',
  filter: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z"/></svg>',
  yt: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2 26 26 0 0 0 2 12a26 26 0 0 0 .4 4.8 2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8A26 26 0 0 0 22 12a26 26 0 0 0-.4-4.8zM10 15V9l5 3z"/></svg>',
  sp: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.5 14.3a.8.8 0 0 1-1.1.3c-3-1.8-6.7-2.2-11-1.2a.8.8 0 1 1-.4-1.5c4.7-1.1 8.9-.6 12.2 1.4.4.2.5.7.3 1zm1.2-2.7a1 1 0 0 1-1.3.3c-3.4-2.1-8.5-2.7-12.5-1.5a1 1 0 1 1-.6-1.9c4.6-1.4 10.2-.7 14 1.7.5.3.6.9.4 1.4zm.1-2.8C14 8.4 7.6 8.2 4.2 9.2a1.2 1.2 0 1 1-.7-2.3c3.9-1.2 11-1 15.3 1.6a1.2 1.2 0 1 1-1.2 2z"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M17 3H7a2 2 0 0 0-2 2v16l7-3 7 3V5a2 2 0 0 0-2-2z"/></svg>',
};

const thumbEl = (id) =>
  `<img src="/api/thumb/${id}" loading="lazy" class="lazy-img" onload="this.classList.add('loaded')" onerror="this.onerror=null;this.classList.add('loaded');this.src='${thumbFallback(id)}'" alt=""/>`;

// ---------- select mode ----------
function setSelectMode(on) {
  selectMode = on;
  document.body.classList.toggle('select-mode', on);
  $('#selectBtn').classList.toggle('active', on);
  $('#selToolbar').classList.toggle('hidden', !on);
  selected.clear();
  $$('.video-card.selected', $('#content')).forEach((c) => c.classList.remove('selected'));
  updateSelToolbar();
}

function updateSelToolbar() {
  $('#selCount').textContent = `${selected.size} selected`;
  $('#selAll').textContent = selected.size === $$('.video-card[data-id]', $('#content')).length ? 'Deselect all' : 'Select all';
  $('#selEdit').disabled = selected.size === 0;
  $('#selDelete').disabled = selected.size === 0;
  $('#selWatched').disabled = selected.size === 0;
  $('#selUnwatched').disabled = selected.size === 0;
}

function toggleSelect(card) {
  const id = card.dataset.id;
  if (!id) return;
  if (selected.has(id)) { selected.delete(id); card.classList.remove('selected'); }
  else { selected.add(id); card.classList.add('selected'); }
  updateSelToolbar();
}

function bindSelectToolbar() {
  $('#selectBtn').addEventListener('click', () => setSelectMode(!selectMode));
  $('#selDone').addEventListener('click', () => setSelectMode(false));

  $('#selAll').addEventListener('click', () => {
    const cards = $$('.video-card[data-id]', $('#content'));
    const allSelected = cards.every((c) => selected.has(c.dataset.id));
    if (allSelected) { cards.forEach((c) => { selected.delete(c.dataset.id); c.classList.remove('selected'); }); }
    else { cards.forEach((c) => { selected.add(c.dataset.id); c.classList.add('selected'); }); }
    updateSelToolbar();
  });

  $('#selEdit').addEventListener('click', () => {
    $('#bulkCount').textContent = selected.size;
    $('#bulkForm').reset();
    openModal('bulkModal');
  });

  $('#selWatched').addEventListener('click', async () => {
    if (!selected.size) return;
    if (!confirm(`Mark ${selected.size} selected video${selected.size > 1 ? 's' : ''} as watched?`)) return;
    try {
      const ids = [...selected];
      const r = await api('/videos/bulk/watched', { method: 'POST', body: JSON.stringify({ ids }) });
      toast(`Marked ${r.updated} video${r.updated !== 1 ? 's' : ''} as watched`);
      setSelectMode(false);
      route();
    } catch (e) { toast('Watched failed: ' + e.message); }
  });

  $('#selUnwatched').addEventListener('click', async () => {
    if (!selected.size) return;
    if (!confirm(`Mark ${selected.size} selected video${selected.size > 1 ? 's' : ''} as not watched?`)) return;
    try {
      const ids = [...selected];
      const r = await api('/videos/bulk/unwatched', { method: 'POST', body: JSON.stringify({ ids }) });
      toast(`Marked ${r.updated} video${r.updated !== 1 ? 's' : ''} as not watched`);
      setSelectMode(false);
      route();
    } catch (e) { toast('Unwatched failed: ' + e.message); }
  });

  $('#selDelete').addEventListener('click', async () => {
    if (!selected.size) return;
    if (!confirm(`Delete ${selected.size} selected video${selected.size > 1 ? 's' : ''}?`)) return;
    const ids = [...selected];
    for (const id of ids) {
      try { await api('/videos/' + id, { method: 'DELETE' }); } catch {}
    }
    toast(`Deleted ${ids.length} video${ids.length > 1 ? 's' : ''}`);
    await refreshVideos();
    setSelectMode(false);
    route();
  });
}

function bindBulkForm() {
  $('#bulkForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selected.size) return;
    const fields = {};
    const title = $('#bulkTitle').value.trim();
    const channel = $('#bulkChannel').value.trim();
    const category = $('#bulkCategory').value;
    const tags = $('#bulkTags').value.trim();
    const desc = $('#bulkDesc').value.trim();
    if (title) fields.title = title;
    if (channel) fields.channel = channel;
    if (category && category !== '__new') fields.category = category;
    if (tags) fields.tags = tags;
    if (desc) fields.description = desc;
    if (!Object.keys(fields).length) return toast('Fill at least one field');
    await api('/videos/bulk', { method: 'PUT', body: JSON.stringify({ ids: [...selected], fields }) });
    toast(`Updated ${selected.size} videos`);
    closeModal('bulkModal');
    await refreshVideos();
    setSelectMode(false);
    route();
  });
}

// ---------- video card ----------
function cardHTML(v, opts = {}) {
  const selCls = selected.has(v.id) ? ' selected' : '';
  const pct = opts.progress > 0 && opts.progress < 1 ? Math.round(opts.progress * 100) : null;
  const watched = watchedMap.has(v.id);
  const srcBadge = v.source === 'youtube' ? `<span class="src-badge">${IC.yt} YouTube</span>`
    : v.source === 'spotify' ? `<span class="src-badge">${IC.sp} Spotify</span>` : '';
  return `
  <div class="video-card${selCls}" data-id="${v.id}" style="animation-delay:${Math.min((opts.i || 0) * 40, 400)}ms">
    <a class="card-link" href="#/watch/${v.id}">
      <div class="thumb-wrap${srcBadge ? ' has-src' : ''}">
        ${thumbEl(v.id)}
        ${srcBadge}
        <span class="dur">${fmtDuration(v.duration)}</span>
        <span class="select-check">${IC.check}</span>
        ${watched ? `<span class="watched-badge">${IC.check}<span>Watched</span></span>` : ''}
        ${pct != null ? `<div class="thumb-progress"><div style="width:${pct}%"></div></div>` : ''}
      </div>
      <div class="card-meta">
        <div class="av">${esc((v.channel || '?')[0].toUpperCase())}</div>
        <div class="card-info">
          <div class="card-title">${esc(v.title)}</div>
          <div class="muted">${esc(v.channel)}</div>
          <div class="muted">${fmtViews(v.views)} views · ${timeAgo(v.uploadedAt)}</div>
        </div>
      </div>
    </a>
    <div class="card-menu">
      <button class="more icon-btn" title="More">${IC.more}</button>
      <div class="menu-drop">
        <button data-action="playlist" data-id="${v.id}">${IC.save}<span>Save to playlist</span></button>
        <button data-action="edit" data-id="${v.id}">${IC.edit}<span>Edit info</span></button>
        ${IS_PC ? `<button data-action="reveal" data-id="${v.id}">${IC.category}<span>Show in folder</span></button>` : ''}
        <button data-action="delete" data-id="${v.id}" class="danger">${IC.trash}<span>Delete</span></button>
      </div>
    </div>
  </div>`;
}

function gridHTML(videos) {
  if (!videos.length) return `<div class="empty">No videos yet. Upload one or download from YouTube.</div>`;
  return `<div class="video-grid">${videos.map((v, i) => cardHTML(v, { i })).join('')}</div>`;
}

// ---------- home ----------
function heroCardHTML(h) {
  const v = h.video;
  const dur = h.duration || v.duration || 1;
  const pct = Math.min(100, Math.max(2, (h.position / dur) * 100));
  return `<a class="hero-main" href="#/watch/${v.id}" style="--i:0">
    <img class="hero-img" src="/api/thumb/${v.id}" alt="">
    <div class="hero-shade"></div>
    <span class="hero-badge"><span class="pulse"></span> Continue watching</span>
    <span class="dur hero-dur">${fmtDuration(dur)}</span>
    <div class="hero-info">
      <h1>${esc(v.title)}</h1>
      <div class="hero-meta"><span class="av">${esc((v.channel || '?')[0].toUpperCase())}</span> ${esc(v.channel || 'Unknown')} <em>·</em> ${fmtViews(v.views)} views <em>·</em> ${timeAgo(v.uploadedAt)}</div>
      <div class="hero-progress"><div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div><span>${fmtDuration(h.position)} / ${fmtDuration(dur)}</span></div>
      <div class="hero-actions"><span class="btn-resume">${IC.play} Resume</span></div>
    </div>
  </a>`;
}

function sideCardHTML(h, i) {
  const v = h.video;
  const dur = h.duration || v.duration || 1;
  const pct = Math.min(100, Math.max(2, (h.position / dur) * 100));
  return `<a class="side-card" href="#/watch/${v.id}" style="--i:${i + 1}">
    <div class="sc-thumb"><img src="/api/thumb/${v.id}" loading="lazy" alt=""><span class="sc-dur">${fmtDuration(dur)}</span><div class="sc-progress"><i style="width:${pct.toFixed(1)}%"></i></div></div>
    <div class="sc-info">
      <div class="sc-title">${esc(v.title)}</div>
      <div class="sc-meta">${esc(v.channel || 'Unknown')}</div>
      <div class="sc-resume">${IC.play} Resume · ${fmtDuration(h.position)}</div>
    </div>
  </a>`;
}

async function renderHome() {
  const videos = sortVideos(await refreshVideos());
  const channels = await api('/channels');
  const subs = channels.filter((c) => c.subscribed).map((c) => c.name);
  const notLive = (v) => (v.category || '').trim().toLowerCase() !== 'live streams';
  const fypHidden = getFypHidden();
  const onFyp = (v) => notLive(v) && !fypHidden.has(v.category || '');
  const homeVideos = videos.filter(onFyp);

  await refreshCategories();
  const rows = [];
  let i = 0;

  // continue watching → hero (big card + up to 3 small ones)
  const history = await api('/history');
  const inProgress = history
    .filter((h) => h.video && !getHistoryHidden().has(h.videoId) && onFyp(h.video) && !h.completed && h.duration > 10 && h.position > 5 && h.position < h.duration - 5)
    .slice(0, 4);
  if (inProgress.length) {
    rows.push(`<section class="hero">
      ${heroCardHTML(inProgress[0])}
      ${inProgress.length > 1 ? `<div class="hero-side">${inProgress.slice(1).map((h, k) => sideCardHTML(h, k)).join('')}</div>` : ''}
    </section>`);
  }

  // category pills
  rows.push(`<div class="row-head"><h2>Browse category <span class="cnt">${homeVideos.length} in library</span></h2>${sortSelectHTML()}</div>`);
  rows.push(`<div class="cat-chips">${orderedCategories()
    .filter(notLive)
    .map((c) => `<a class="cat-chip" href="#/category/${encodeURIComponent(c)}">${esc(c)}</a>`)
    .join('')}</div>`);

  // Split videos into watched and unwatched
  const unwatchedVideos = homeVideos.filter((v) => !watchedMap.has(v.id));
  const watchedVideos = homeVideos.filter((v) => watchedMap.has(v.id));

  // Latest unwatched videos
  if (unwatchedVideos.length) {
    rows.push(`<h2 class="latest-h">Latest videos</h2>` + gridHTML(unwatchedVideos));
  }

  // Watched videos section at the end
  if (watchedVideos.length) {
    const hideWatched = getHideWatched();
    rows.push(`<div class="shelf watched-shelf"><h2>Watched videos <span class="muted">· ${watchedVideos.length}</span><button class="chip fyp-toggle" id="toggleWatchedBtn">${hideWatched ? FYP_OFF_ICON + ' Show' : FYP_ON_ICON + ' Hide'}</button></h2>${hideWatched ? '' : `<div class="video-grid">${watchedVideos.map((v, idx) => cardHTML(v, { i: i + idx })).join('')}</div>`}</div>`);
  }

  // If no videos at all
  if (!unwatchedVideos.length && !watchedVideos.length) {
    rows.push(`<div class="empty">No videos yet. Upload one or download from YouTube.</div>`);
  }

  $('#content').innerHTML = rows.join('');
  bindSortSelect();
  const tw = $('#toggleWatchedBtn');
  if (tw) tw.addEventListener('click', () => {
    setHideWatched(!getHideWatched());
    renderHome();
  });
}

// ---------- watch page (recommendations) ----------
let player = null;

function recommendFor(video, all) {
  const others = all.filter((v) => v.id !== video.id && !watchedMap.has(v.id));
  return [
    ...others.filter((v) => v.channel === video.channel),
    ...others.filter((v) => v.channel !== video.channel),
  ].slice(0, 14);
}

async function renderWatch(id, startAt) {
  watchId = id;
  unhideHistory(id);
  const video = await api('/videos/' + id);
  const all = await refreshVideos();
  const history = await api('/history');
  const recs = recommendFor(video, all);
  const historyEntry = history.find((h) => h.videoId === id) || null;

  $('#content').innerHTML = `
  <div class="watch-layout">
    <div class="watch-main">
      <div class="player-wrap" id="playerWrap">
        <video id="player" playsinline preload="metadata" src="/api/stream/${id}"></video>
        <div class="p-controls" id="pControls">
          <div class="seek-zone" id="seekZone">
            <div class="seek-preview hidden" id="seekPreview"><img id="seekPreviewImg" alt=""/><span id="seekPreviewTime" class="dur"></span></div>
            <input type="range" id="seekBar" min="0" max="1000" value="0" step="1" />
          </div>
          <div class="p-row">
            <button class="p-btn" id="playBtn" title="Play / Pause (k)">${IC.play}</button>
            <button class="p-btn" id="muteBtn" title="Mute (m)">${IC.volume}</button>
            <input type="range" id="volBar" class="vol-bar" min="0" max="100" value="100" />
            <span id="timeLabel" class="p-time">0:00 / 0:00</span>
            <button class="p-btn" id="loopBtn" title="Loop (o)">${IC.loop}</button>
            <button class="p-btn p-speed" id="speedBtn" title="Playback speed">1x</button>
            <button class="p-btn p-speed" id="abBtn" title="A-B repeat (x)">A-B</button>
            <button class="p-btn" id="theaterBtn" title="Theater mode (t)">${IC.theater}</button>
            <button class="p-btn" id="fsBtn" title="Fullscreen (f)">${IC.fullscreen}</button>
          </div>
        </div>
      </div>
      <div class="watch-info">
        <h1>${esc(video.title)}</h1>
        <div class="watch-meta-row">
          <div class="stat-line muted">${fmtViews(video.views)} views · ${timeAgo(video.uploadedAt)}${video.source === 'youtube' ? ` · downloaded from YouTube` : ''}</div>
          <div class="watch-actions" role="toolbar" aria-label="Video actions">
            <div class="like-group">
              <button class="like-btn" data-like="like" title="Like">${ICLike(video.likes)}</button>
              <button class="like-btn" data-like="dislike" title="Dislike">${ICDislike(video.dislikes)}</button>
            </div>
            <span class="act-sep"></span>
            <button class="act-btn primary-act" id="saveBtn" title="Save to playlist">${IC2.save}<span>Save</span></button>
            <button class="act-btn" id="editVideoBtn" title="Edit title, channel, category…">${IC2.edit}<span>Edit</span></button>
            <button class="act-btn" id="bookmarkBtn" title="Bookmark this moment (b)">${IC2.bookmark}<span>Bookmark</span></button>
            <button class="act-btn" id="markWatchedBtn" title="Mark this video as 100% watched">${IC2.watched}<span>Watched</span></button>
            ${IS_PC ? `<button class="act-btn icon-only" id="revealBtn" title="Show in folder">${IC2.folder}</button>` : ''}
            <span class="act-spacer"></span>
            <button class="act-btn icon-only danger" id="deleteBtn" title="Delete video">${IC2.trash}</button>
          </div>
        </div>
        <div class="channel-row">
          <div class="av big">${esc((video.channel || '?')[0].toUpperCase())}</div>
          <div class="channel-name">${esc(video.channel)}<div class="muted small">${video.source === 'youtube' ? 'Imported' : 'Uploaded'}</div></div>
          <button class="sub-btn" id="subBtn" data-name="${esc(video.channel)}"></button>
        </div>
        <div class="description">${esc(video.description) || '<span class="muted">No description</span>'}</div>
        <div class="chapters-sec hidden" id="chaptersSec">
          <h3 class="sec-title">Chapters</h3>
          <div id="chapterList" class="chapter-list"></div>
        </div>
        <div class="bookmarks-sec">
          <h3 class="sec-title">Bookmarks <span id="bookmarkCount" class="muted">0</span></h3>
          <div id="bookmarkList" class="bookmark-list"></div>
        </div>
        <div class="comments-sec">
          <h3 class="sec-title">Comments <span id="commentCount" class="muted">0</span></h3>
          <div class="comment-form">
            <input id="cAuthor" placeholder="Your name" maxlength="60" />
            <textarea id="cText" placeholder="Write a comment…" rows="2"></textarea>
            <button class="chip" id="cSubmit">Comment</button>
          </div>
          <div id="commentList" class="comment-list"></div>
        </div>
      </div>
    </div>
    <aside class="watch-side">
      <div class="queue-panel">
        <div class="queue-head"><span><b>Recommended</b> <span class="muted">${recs.length} videos</span></span></div>
        <div class="rec-list" id="recList">
          ${recs.length ? recs.map((v) => `
            <a class="rec-item" href="#/watch/${v.id}">
              <div class="rec-thumb">${thumbEl(v.id)}<span class="dur">${fmtDuration(v.duration)}</span></div>
              <div class="rec-info">
                <div class="rec-title">${esc(v.title)}</div>
                <div class="muted small">${esc(v.channel)}</div>
                <div class="muted small">${fmtViews(v.views)} views · ${timeAgo(v.uploadedAt)}</div>
              </div>
            </a>`).join('') : '<div class="muted small">No unwatched videos left</div>'}
        </div>
      </div>
    </aside>
  </div>`;

  setupPlayer(video, historyEntry);
    bindWatchExtras();
  bindVideoBookmarks(id);
  renderVideoBookmarks(id);
  if (startAt != null && startAt !== '' && !isNaN(+startAt)) {
    const go = () => { try { player.currentTime = +startAt; player.play().catch(() => {}); } catch {} };
    if (player.readyState >= 1) go(); else player.addEventListener('loadedmetadata', go, { once: true });
  }
  renderChapters(video);
  renderComments(video.id);

  $$('.like-btn', $('#content')).forEach((b) =>
    b.addEventListener('click', async () => {
      const kind = b.dataset.like;
      const v = await api('/videos/' + id + '/like', { method: 'POST', body: JSON.stringify({ kind }) });
      $('.like-btn[data-like="like"]', $('#content')).innerHTML = ICLike(v.likes);
      $('.like-btn[data-like="dislike"]', $('#content')).innerHTML = ICDislike(v.dislikes);
    })
  );

  $('#saveBtn').addEventListener('click', () => openPlaylistModal(video));
  $('#editVideoBtn').addEventListener('click', () => openEditModal(video));
  $('#deleteBtn').addEventListener('click', () => deleteVideo(video));
    $('#revealBtn')?.addEventListener('click', () => revealVideo(video.id));
  const watchedBtn = $('#markWatchedBtn');
  if (historyEntry && historyEntry.completed) watchedBtn.classList.add('on');
  watchedBtn.addEventListener('click', async () => {
    await api('/videos/' + video.id + '/markwatched', { method: 'POST' });
    watchedBtn.classList.add('on');
    toast('Marked as 100% watched');
  });

  const channels = await api('/channels');
  const ch = channels.find((c) => c.name === video.channel);
  updateSubBtn(ch);
  $('#subBtn').addEventListener('click', async () => {
    const c = await api('/channels/' + encodeURIComponent(video.channel) + '/subscribe', { method: 'POST' });
    updateSubBtn(c);
  });

  api('/videos/' + id + '/views', { method: 'POST' }).catch(() => {});
}

// clean outline icon set used on the watch action dock (and like buttons)
const SI = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const IC2 = {
  like: SI('<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>'),
  dislike: SI('<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 4.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>'),
  save: SI('<path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/>'),
  edit: SI('<path d="M17 3a2.85 2.85 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>'),
  bookmark: SI('<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>'),
  watched: SI('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'),
  folder: SI('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
  trash: SI('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>'),
};

function ICLike(n) {
  return `${IC2.like}<span>${fmtViews(n)}</span>`;
}
function ICDislike(n) {
  return `${IC2.dislike}<span>${fmtViews(n)}</span>`;
}

function updateSubBtn(ch) {
  const btn = $('#subBtn');
  if (!btn) return;
  const subbed = ch && ch.subscribed;
  btn.textContent = subbed ? 'Subscribed' : 'Subscribe';
  btn.classList.toggle('subbed', !!subbed);
}

function setupPlayer(video, historyEntry) {
  player = $('#player');
  const wrap = $('#playerWrap');
  const controls = $('#pControls');
  const playBtn = $('#playBtn');
  const muteBtn = $('#muteBtn');
  const volBar = $('#volBar');
  const seekBar = $('#seekBar');
  const timeLabel = $('#timeLabel');
  const speedBtn = $('#speedBtn');
  const fsBtn = $('#fsBtn');
  const seekZone = $('#seekZone');
  const preview = $('#seekPreview');
  const previewImg = $('#seekPreviewImg');
  const previewTime = $('#seekPreviewTime');
  const sprite = video.sprite;

  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  let speedIdx = Math.max(0, SPEEDS.indexOf(parseFloat(localStorage.getItem('meowtube-speed') || '1')));
  player.playbackRate = SPEEDS[speedIdx];

  const savePos = (p) =>
    api('/history', { method: 'POST', body: JSON.stringify({ videoId: video.id, position: p, duration: player.duration || video.duration }) }).catch(() => {});

  // YouTube-style red fill for the watched portion of the seek bar
  const paintSeek = () => {
    const pct = player.duration ? Math.min(100, (player.currentTime / player.duration) * 100) : 0;
    seekBar.style.background = `linear-gradient(to right, var(--red) ${pct}%, rgba(255,255,255,.25) ${pct}%)`;
  };
  player.addEventListener('timeupdate', () => {
    const p = player.currentTime;
    if (Math.floor(p) % 5 === 0) savePos(p);
    if (player.duration) {
      seekBar.value = Math.round((p / player.duration) * 1000);
      updateTime();
      paintSeek();
    }
  });
  player.addEventListener('pause', () => savePos(player.currentTime));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && player && !player.paused) savePos(player.currentTime);
  });
  player.addEventListener('ended', () => {
    savePos(player.duration || player.currentTime);
    playBtn.innerHTML = IC.play;
  });
  player.addEventListener('play', () => { playBtn.innerHTML = IC.pause; controls.classList.remove('hide'); });
  player.addEventListener('pause', () => { playBtn.innerHTML = IC.play; });
  ['play', 'pause', 'seeked'].forEach((e) => player.addEventListener(e, () => sendPresence(video.id)));
  player.addEventListener('ended', () => sendPresence(null));
  player.addEventListener('loadedmetadata', () => { updateTime(); paintSeek(); volBar.value = (player.volume || 1) * 100; });

  function updateTime() {
    timeLabel.textContent = `${fmtDuration(player.currentTime)} / ${fmtDuration(player.duration)}`;
  }

  // play / pause
  playBtn.addEventListener('click', () => (player.paused ? player.play() : player.pause()));

  // seek
  seekBar.addEventListener('input', () => {
    if (player.duration) {
      player.currentTime = (seekBar.value / 1000) * player.duration;
      paintSeek();
    }
  });
  seekBar.addEventListener('change', () => savePos(player.currentTime));

  // volume
  volBar.addEventListener('input', () => {
    player.volume = volBar.value / 100;
    player.muted = player.volume === 0;
    muteBtn.innerHTML = player.muted ? IC.mute : IC.volume;
  });
  muteBtn.addEventListener('click', () => {
    player.muted = !player.muted;
    muteBtn.innerHTML = player.muted ? IC.mute : IC.volume;
  });

  // speed
  speedBtn.addEventListener('click', () => {
    { const cur = SPEEDS.indexOf(player.playbackRate); if (cur >= 0) speedIdx = cur; }
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    const s = SPEEDS[speedIdx];
    player.playbackRate = s;
    speedBtn.textContent = (s % 1 === 0 ? s : s.toFixed(2)) + 'x';
    localStorage.setItem('meowtube-speed', String(s));
    toast(`Speed ${s}x`);
  });

  // fullscreen
  fsBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else wrap.requestFullscreen && wrap.requestFullscreen().catch(() => {});
  });
  wrap.addEventListener('fullscreenchange', () => {});

  // auto-hide controls while playing
  let hideT = null;
  const poke = () => {
    controls.classList.remove('hide');
    clearTimeout(hideT);
    if (!player.paused) hideT = setTimeout(() => controls.classList.add('hide'), 2400);
  };
  wrap.addEventListener('mousemove', poke);
  wrap.addEventListener('mouseenter', poke);
  wrap.addEventListener('mouseleave', () => controls.classList.add('hide'));

  // seek preview thumbnails
  let previewTimer = null;
  const movePreview = (e) => {
    const rect = seekZone.getBoundingClientRect();
    let ratio = (e.clientX - rect.left) / rect.width;
    ratio = Math.max(0, Math.min(1, ratio));
    const dur = player.duration || video.duration || 0;
    const t = ratio * dur;
    const pct = ratio * 100;
    seekBar.value = Math.round(ratio * 1000);
    const leftPct = Math.min(Math.max(pct, 12), 88);
    preview.style.left = leftPct + '%';
    previewTime.textContent = fmtDuration(t);
    if (sprite && dur > 0) {
      const frame = Math.min(Math.floor(t / sprite.interval), sprite.count - 1);
      const col = frame % sprite.cols;
      const row = Math.floor(frame / sprite.cols);
      previewImg.style.width = sprite.frameW + 'px';
      previewImg.style.height = sprite.frameH + 'px';
      previewImg.style.backgroundImage = `url('/api/sprite/${video.id}')`;
      previewImg.style.backgroundSize = `${sprite.cols * sprite.frameW}px ${sprite.rows * sprite.frameH}px`;
      previewImg.style.backgroundPosition = `-${col * sprite.frameW}px -${row * sprite.frameH}px`;
      preview.classList.remove('hidden');
    } else {
      previewImg.style.backgroundImage = 'none';
      preview.classList.remove('hidden');
    }
  };
  seekZone.addEventListener('pointermove', (e) => {
    clearTimeout(previewTimer);
    movePreview(e);
  });
  seekZone.addEventListener('pointerenter', (e) => movePreview(e));
  seekZone.addEventListener('pointerleave', () => {
    previewTimer = setTimeout(() => preview.classList.add('hidden'), 300);
  });
  seekZone.addEventListener('pointerdown', () => {
    clearTimeout(hideT);
    preview.classList.add('hidden');
  });

  // Resume where the viewer left off — must wait for metadata so currentTime can be set.
  if (historyEntry && historyEntry.position > 5 && !historyEntry.completed && (historyEntry.duration || 1) > 5 && historyEntry.position < (historyEntry.duration || 1) - 5) {
    const resumeTo = historyEntry.position;
    const apply = () => {
      try {
        player.currentTime = resumeTo;
        paintSeek();
        toast(`Resumed from ${fmtDuration(resumeTo)}`);
      } catch {}
    };
    if (player.readyState >= 1) apply();
    else player.addEventListener('loadedmetadata', apply, { once: true });
  }

  paintSeek();
}

// ---------- chapters ----------
function renderChapters(video) {
  const chapters = parseChapters(video.description);
  const sec = $('#chaptersSec');
  if (!chapters.length) return;
  sec.classList.remove('hidden');
  $('#chapterList').innerHTML = chapters
    .map((c) => `<button class="chapter-row" data-t="${c.time}"><span class="chapter-time">${c.label}</span><span class="chapter-title">${esc(c.title)}</span></button>`)
    .join('');
  $$('.chapter-row', sec).forEach((b) =>
    b.addEventListener('click', () => {
      if (!player) return;
      player.currentTime = +b.dataset.t;
      player.play();
    })
  );
}

// ---------- comments ----------
async function renderComments(videoId) {
  const list = await api(`/videos/${videoId}/comments`);
  const box = $('#commentList');
  const count = $('#commentCount');
  count.textContent = list.length;
  box.innerHTML = list.length
    ? list.map((c) => `
      <div class="comment-row">
        <div class="av small">${esc((c.author || '?')[0].toUpperCase())}</div>
        <div class="comment-body">
          <div class="comment-meta"><b>${esc(c.author)}</b> <span class="muted small">${timeAgo(c.createdAt)}</span></div>
          <div class="comment-text">${esc(c.text)}</div>
          <div class="comment-actions">
            <button class="c-like" data-id="${c.id}">${ICLike(c.likes)}</button>
            <button class="c-del" data-id="${c.id}">${IC.trash} <span>Delete</span></button>
          </div>
        </div>
      </div>`).join('')
    : '<div class="muted small">No comments yet — be the first!</div>';

  $$('.c-like', box).forEach((b) =>
    b.addEventListener('click', async () => {
      const r = await api(`/videos/${videoId}/comments/${b.dataset.id}/like`, { method: 'POST' });
      b.innerHTML = ICLike(r.likes);
    })
  );
  $$('.c-del', box).forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Delete this comment?')) return;
      await api(`/videos/${videoId}/comments/${b.dataset.id}`, { method: 'DELETE' });
      renderComments(videoId);
    })
  );

  const submit = $('#cSubmit');
  submit.onclick = async () => {
    const text = $('#cText').value.trim();
    const author = $('#cAuthor').value.trim() || 'Anonymous';
    if (!text) return toast('Write a comment first');
    try {
      await api(`/videos/${videoId}/comments`, { method: 'POST', body: JSON.stringify({ author, text }) });
      $('#cText').value = '';
      toast('Comment posted');
      renderComments(videoId);
    } catch (e) {
      toast(e.message);
    }
  };
}

// ---------- search ----------
async function renderSearch(q) {
  $('#searchInput').value = q;
  const results = sortVideos(await api('/videos?q=' + encodeURIComponent(q)));
  $('#content').innerHTML = `
    <div class="page-title-row">
      <h2 class="page-title">Search results for "${esc(q)}"</h2>
      ${sortSelectHTML()}
    </div>
    ${gridHTML(results)}`;
  bindSortSelect();
}

// ---------- subscriptions ----------
async function renderSubscriptions() {
  const channels = await api('/channels');
  const videos = await refreshVideos();
  const subs = channels.filter((c) => c.subscribed);
  const fresh = await api('/subs/new').catch(() => ({ total: 0, channels: [] }));
  const newMap = new Map(fresh.channels.map((c) => [c.name, c.count]));
  if (!subs.length) {
    $('#content').innerHTML = `<div class="empty">Subscribe to channels to see their uploads here.<br/>Open any video and click <b>Subscribe</b>.</div>`;
    return;
  }
  const banner = fresh.total
    ? `<div class="sub-new-banner">${fresh.total} new video${fresh.total > 1 ? 's' : ''} since your last visit</div>`
    : '';
  const rows = subs.map((c) => {
    const cv = videos.filter((v) => v.channel === c.name);
    const n = newMap.get(c.name) || 0;
    return `<div class="shelf">
      <h2><span class="av">${esc(c.name[0].toUpperCase())}</span> ${esc(c.name)} <span class="muted">· ${c.videoCount} videos</span>${n ? `<span class="new-chip">${n} new</span>` : ''}</h2>
      <div class="video-grid">${cv.map((v, i) => cardHTML(v, { i })).join('')}</div>
    </div>`;
  });
  $('#content').innerHTML = banner + rows.join('');
  api('/subs/seen', { method: 'POST' }).then(updateSubBadge).catch(() => {});
}

async function updateSubBadge() {
  try {
    const { total } = await api('/subs/new');
    const b = $('#subBadge');
    b.textContent = total;
    b.classList.toggle('hidden', total === 0);
  } catch {}
}

// ---------- history ----------
const HISTORY_HIDDEN_KEY = 'meowtube-history-hidden';
function getHistoryHidden() { return new Set(lsGet(HISTORY_HIDDEN_KEY, [])); }
function unhideHistory(id) {
  const set = getHistoryHidden();
  if (set.delete(id)) lsSet(HISTORY_HIDDEN_KEY, [...set]);
}

async function renderHistory() {
  const raw = await api('/history');
  const hidden = getHistoryHidden();
  let history = raw.filter((h) => h.video && !hidden.has(h.videoId));
  if (!history.length) {
    $('#content').innerHTML = `<div class="empty">Nothing watched yet.</div>`;
    return;
  }
  const itemHTML = (h) => `
    <a class="history-item" href="#/watch/${h.videoId}">
      <div class="h-thumb">${thumbEl(h.videoId)}<span class="dur">${fmtDuration(h.duration)}</span></div>
      <div class="h-info">
        <div class="card-title">${esc(h.video.title)}</div>
        <div class="muted">${esc(h.video.channel)}</div>
        <div class="muted small">${h.completed ? 'Watched' : `Watched ${Math.round((h.position / (h.duration || 1)) * 100)}%`} · ${timeAgo(h.watchedAt)}</div>
      </div>
      <button class="icon-btn h-del" data-id="${h.videoId}" title="Remove from history">✕</button>
    </a>`;
  $('#content').innerHTML = `
    <div class="page-title-row"><h2 class="page-title">History</h2>
      <input id="historySearch" class="inline-search" type="search" placeholder="Search history" autocomplete="off" />
      <button class="chip" id="clearHistoryBtn">Clear history</button></div>
    <div class="history-list" id="historyList"></div>`;
  const list = $('#historyList');
  const search = $('#historySearch');
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const rows = q
      ? history.filter((h) => `${h.video.title || ''} ${h.video.channel || ''} ${h.video.tags || ''}`.toLowerCase().includes(q))
      : history;
    list.innerHTML = rows.length ? rows.map(itemHTML).join('') : `<div class="empty">No matches for “${esc(q)}”</div>`;
  };
  draw();
  search.addEventListener('input', draw);
  list.addEventListener('click', async (e) => {
    const del = e.target.closest('.h-del');
    if (!del) return;
    e.preventDefault();
    e.stopPropagation();
    const id = del.dataset.id;
    try {
      await api('/history/' + encodeURIComponent(id), { method: 'DELETE' });
    } catch {
      // server has no per-item delete route yet → hide it locally instead
      const set = getHistoryHidden();
      set.add(id);
      lsSet(HISTORY_HIDDEN_KEY, [...set]);
    }
    history = history.filter((h) => h.videoId !== id);
    toast('Removed from history');
    if (!history.length) renderHistory(); else draw();
  });
  $('#clearHistoryBtn').addEventListener('click', async () => {
    await api('/history', { method: 'DELETE' });
    lsSet(HISTORY_HIDDEN_KEY, []);
    renderHistory();
  });
}

// ---------- playlists ----------
async function renderPlaylists() {
  await refreshPlaylists();
  await refreshVideos();
  $('#content').innerHTML = `
    <div class="page-title-row">
      <h2 class="page-title">Playlists</h2>
      <button class="primary small" id="newPlaylistBtn">New playlist</button>
    </div>
    <div class="video-grid">
      ${playlists.map((p, i) => `
        <a class="video-card playlist-card" href="#/playlist/${p.id}" style="animation-delay:${Math.min(i * 40, 400)}ms">
          <div class="thumb-wrap">
            ${p.items[0] ? thumbEl(p.items[0]) : `<div class="no-thumb"></div>`}
            <span class="dur">${p.items.length} video${p.items.length === 1 ? '' : 's'}</span>
          </div>
          <div class="card-meta"><div class="card-info">
            <div class="card-title">${esc(p.name)}</div>
            <div class="muted">${p.items.length} videos</div>
          </div></div>
        </a>`).join('')}
    </div>`;
  $('#newPlaylistBtn').addEventListener('click', async () => {
    const name = prompt('Playlist name:');
    if (!name) return;
    await api('/playlists', { method: 'POST', body: JSON.stringify({ name }) });
    renderPlaylists();
  });
}

async function renderPlaylist(id) {
  const p = await api('/playlists/' + id);
  if (!p) return renderHome();
  $('#content').innerHTML = `
    <div class="page-title-row">
      <div>
        <h2 class="page-title">${esc(p.name)}</h2>
        <div class="muted">${p.items.length} videos</div>
      </div>
      <div class="actions-right">
        ${p.items.length ? `<button class="primary small" id="playAllBtn">Play</button>` : ''}
        <button class="chip" id="deletePlaylistBtn">Delete playlist</button>
      </div>
    </div>
    <div class="video-grid">${p.videos.map((v, i) => cardHTML(v, { i })).join('')}</div>`;

  $('#playAllBtn')?.addEventListener('click', () => {
    location.hash = '#/watch/' + p.items[0];
  });
  $('#deletePlaylistBtn').addEventListener('click', async () => {
    if (!confirm(`Delete playlist "${p.name}"?`)) return;
    await api('/playlists/' + id, { method: 'DELETE' });
    location.hash = '#/playlists';
  });
}

// ---------- channel ----------
async function renderChannel(name) {
  const videos = await api('/channels/' + encodeURIComponent(name) + '/videos');
  const channels = await api('/channels');
  const ch = channels.find((c) => c.name === name) || { name, subscribed: false };
  $('#content').innerHTML = `
    <div class="channel-banner">
      <div class="av huge">${esc(name[0].toUpperCase())}</div>
      <div><h1>${esc(name)}</h1>
      <div class="muted">${ch.videoCount} videos</div></div>
      <button class="sub-btn ${ch.subscribed ? 'subbed' : ''}" id="chSubBtn">${ch.subscribed ? 'Subscribed' : 'Subscribe'}</button>
    </div>
    ${gridHTML(videos)}`;
  $('#chSubBtn').addEventListener('click', async () => {
    await api('/channels/' + encodeURIComponent(name) + '/subscribe', { method: 'POST' });
    renderChannel(name);
  });
}

// ---------- category ----------
async function renderCategory(name) {
  const videos = sortVideos(await api('/videos?category=' + encodeURIComponent(name)));
  $('#content').innerHTML = `
    <div class="page-title-row">
      <h2 class="page-title">${esc(name)}</h2>
      <span class="muted">${videos.length} video${videos.length === 1 ? '' : 's'}</span>
      <button class="chip fyp-toggle" data-fyp-cat="${esc(name)}">${isOnFyp(name) ? FYP_ON_ICON + ' On FYP' : FYP_OFF_ICON + ' Hidden from FYP'}</button>
      <button class="chip danger" data-del-cat="${esc(name)}">${IC.trash} Delete category</button>
      ${sortSelectHTML()}
    </div>
    ${gridHTML(videos)}`;
  bindSortSelect();
}

// ---------- stats ----------
async function renderStats() {
  const videos = await refreshVideos();
  const history = await api('/history');
  const watchSec = history.filter((h) => h.completed).reduce((s, h) => s + (h.duration || 0), 0);
  const totalViews = videos.reduce((s, v) => s + (v.views || 0), 0);
  const totalLikes = videos.reduce((s, v) => s + (v.likes || 0), 0);
  const totalDislikes = videos.reduce((s, v) => s + (v.dislikes || 0), 0);

  const byChannel = new Map();
  for (const v of videos) {
    const c = byChannel.get(v.channel) || { name: v.channel, views: 0, videos: 0 };
    c.views += v.views || 0;
    c.videos += 1;
    byChannel.set(v.channel, c);
  }
  const topChannels = [...byChannel.values()].sort((a, b) => b.views - a.views).slice(0, 5);

  const byCat = new Map();
  for (const v of videos) byCat.set(v.category || 'Uncategorized', (byCat.get(v.category || 'Uncategorized') || 0) + 1);
  const topCats = [...byCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

  const hrs = Math.floor(watchSec / 3600);
  const mins = Math.floor((watchSec % 3600) / 60);
  const watchLabel = watchSec ? `${hrs}h ${mins}m` : '0m';
  const maxCat = Math.max(1, ...topCats.map(([, n]) => n));
  const maxCh = Math.max(1, ...topChannels.map((c) => c.views));

  const cards = `
    <div class="stat-cards">
      <div class="stat-card"><b>${videos.length}</b><span>Videos</span></div>
      <div class="stat-card"><b>${fmtViews(totalViews)}</b><span>Total views</span></div>
      <div class="stat-card"><b>${watchLabel}</b><span>Watch time</span></div>
      <div class="stat-card"><b>${fmtViews(totalLikes)}</b><span>Likes</span></div>
      <div class="stat-card"><b>${fmtViews(totalDislikes)}</b><span>Dislikes</span></div>
    </div>`;

  const channelRows = topChannels.length
    ? topChannels.map((c) => `
      <div class="stat-bar-row">
        <a class="stat-name" href="#/channel/${encodeURIComponent(c.name)}">${esc(c.name)}</a>
        <div class="stat-track"><div style="width:${Math.round((c.views / maxCh) * 100)}%"></div></div>
        <span class="muted small">${fmtViews(c.views)}</span>
      </div>`).join('')
    : '<div class="muted small">No videos yet</div>';

  const catRows = topCats.length
    ? topCats.map(([name, n]) => `
      <div class="stat-bar-row">
        <a class="stat-name" href="#/category/${encodeURIComponent(name)}">${esc(name)}</a>
        <div class="stat-track cat"><div style="width:${Math.round((n / maxCat) * 100)}%"></div></div>
        <span class="muted small">${n}</span>
      </div>`).join('')
    : '<div class="muted small">No categories yet</div>';

    $('#content').innerHTML = `
    <div class="page-title-row">
      <h2 class="page-title">Stats</h2>
      <a class="primary small" href="#/stats/advanced">Advanced stats →</a>
    </div>
    ${cards}
    <div class="stat-grid">
      <div class="stat-panel"><h3>Top channels</h3>${channelRows}</div>
      <div class="stat-panel"><h3>Top categories</h3>${catRows}</div>
    </div>`;
}
// ---------- advanced stats ----------
function fmtBytes(b) {
  b = Number(b) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i ? b.toFixed(1) : b) + ' ' + u[i];
}
function fmtHM(sec) {
  sec = Math.round(sec || 0);
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function statPanel(title, rows, { cls = '', fmt = (v) => v } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="stat-panel"><h3>${esc(title)}</h3>${rows.length
    ? rows.map((r) => `
      <div class="stat-bar-row">
        ${r.href ? `<a class="stat-name" href="${r.href}" title="${esc(r.label)}">${esc(r.label)}</a>` : `<span class="stat-name" title="${esc(r.label)}">${esc(r.label)}</span>`}
        <div class="stat-track ${cls}"><div style="width:${Math.round((r.value / max) * 100)}%"></div></div>
        <span class="muted small">${esc(String(fmt(r.value)))}</span>
      </div>`).join('')
    : '<div class="muted small">No data yet</div>'}</div>`;
}

async function renderAdvancedStats() {
  const videos = await refreshVideos();
  const history = await api('/history');
  const watched = videos.filter((v) => watchedMap.has(v.id));
  const unwatched = videos.filter((v) => !watchedMap.has(v.id));
  const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);

  const totalDur = sum(videos, (v) => v.duration);
  const totalSize = sum(videos, (v) => v.size);
  const avgDur = videos.length ? totalDur / videos.length : 0;
  const completion = videos.length ? Math.round((watched.length / videos.length) * 100) : 0;
  const watchSec = sum(history, (h) => (h.completed ? h.duration : h.position));
  const backlogSec = sum(unwatched, (v) => v.duration);
  const ytCount = videos.filter((v) => v.source === 'youtube').length;

  const cards = `
    <div class="stat-cards">
      <div class="stat-card"><b>${fmtBytes(totalSize)}</b><span>Library size</span></div>
      <div class="stat-card"><b>${fmtHM(totalDur)}</b><span>Total length</span></div>
      <div class="stat-card"><b>${fmtHM(avgDur)}</b><span>Average video</span></div>
      <div class="stat-card"><b>${completion}%</b><span>Watched (${watched.length}/${videos.length})</span></div>
      <div class="stat-card"><b>${fmtHM(watchSec)}</b><span>Time spent watching</span></div>
      <div class="stat-card"><b>${fmtHM(backlogSec)}</b><span>Unwatched backlog</span></div>
      <div class="stat-card"><b>${ytCount} / ${videos.length - ytCount}</b><span>YouTube / Uploaded</span></div>
    </div>`;

  // last 14 days of activity
  const dayKey = (d) => new Date(d).toLocaleDateString('en-CA');
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(dayKey(Date.now() - i * 86400000));
  const perDay = new Map(days.map((d) => [d, 0]));
  for (const h of history) { const k = dayKey(h.watchedAt); if (perDay.has(k)) perDay.set(k, perDay.get(k) + 1); }
  const activity = days.map((d) => ({ label: d.slice(5), value: perDay.get(d) }));

  // uploads per month (last 12)
  const months = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  const perMonth = new Map(months.map((m) => [m, 0]));
  for (const v of videos) {
    const d = new Date(v.uploadedAt);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (perMonth.has(k)) perMonth.set(k, perMonth.get(k) + 1);
  }
  const uploads = months.map((m) => ({ label: m, value: perMonth.get(m) }));

  // length buckets
  const buckets = [['Under 5 min', 0, 300], ['5 – 20 min', 300, 1200], ['20 – 60 min', 1200, 3600], ['Over 1 hour', 3600, Infinity]];
  const lengthRows = buckets.map(([label, lo, hi]) => ({ label, value: videos.filter((v) => (v.duration || 0) >= lo && (v.duration || 0) < hi).length }));

  // resolution
  const resOf = (h) => (!h ? 'Unknown' : h >= 2160 ? '4K' : h >= 1440 ? '1440p' : h >= 1080 ? '1080p' : h >= 720 ? '720p' : h >= 480 ? '480p' : 'SD');
  const resMap = new Map();
  for (const v of videos) resMap.set(resOf(v.height), (resMap.get(resOf(v.height)) || 0) + 1);
  const resRows = [...resMap.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);

  // watch time by channel
  const chMap = new Map();
  for (const h of history) {
    if (!h.video) continue;
    chMap.set(h.video.channel, (chMap.get(h.video.channel) || 0) + (h.completed ? h.duration : h.position || 0));
  }
  const chRows = [...chMap.entries()]
    .map(([label, value]) => ({ label, value, href: '#/channel/' + encodeURIComponent(label) }))
    .sort((a, b) => b.value - a.value).slice(0, 8);

  // category completion
  const catMap = new Map();
  for (const v of videos) {
    const k = v.category || 'Uncategorized';
    const c = catMap.get(k) || { n: 0, w: 0 };
    c.n++; if (watchedMap.has(v.id)) c.w++;
    catMap.set(k, c);
  }
  const catRows = [...catMap.entries()]
    .map(([name, c]) => ({ label: `${name} (${c.w}/${c.n})`, value: Math.round((c.w / c.n) * 100), href: '#/category/' + encodeURIComponent(name) }))
    .sort((a, b) => b.value - a.value);

  const topBy = (key) => [...videos].sort((a, b) => (b[key] || 0) - (a[key] || 0)).slice(0, 5)
    .filter((v) => (v[key] || 0) > 0)
    .map((v) => ({ label: v.title, value: v[key] || 0, href: '#/watch/' + v.id }));
  const longest = [...videos].sort((a, b) => (b.duration || 0) - (a.duration || 0)).slice(0, 5)
    .map((v) => ({ label: v.title, value: v.duration || 0, href: '#/watch/' + v.id }));
  const biggest = [...videos].sort((a, b) => (b.size || 0) - (a.size || 0)).slice(0, 5)
    .map((v) => ({ label: v.title, value: v.size || 0, href: '#/watch/' + v.id }));

      // ----- extra data -----
  await refreshPlaylists();
  const channelsList = await api('/channels');
  const subsCount = channelsList.filter((c) => c.subscribed).length;

  const tod = { 'Morning (5–12)': 0, 'Afternoon (12–17)': 0, 'Evening (17–22)': 0, 'Night (22–5)': 0 };
  const wd = [0, 0, 0, 0, 0, 0, 0];
  const activeDays = new Set();
  for (const h of history) {
    const d = new Date(h.watchedAt);
    if (isNaN(d)) continue;
    const hr = d.getHours();
    if (hr >= 5 && hr < 12) tod['Morning (5–12)']++;
    else if (hr >= 12 && hr < 17) tod['Afternoon (12–17)']++;
    else if (hr >= 17 && hr < 22) tod['Evening (17–22)']++;
    else tod['Night (22–5)']++;
    wd[d.getDay()]++;
    activeDays.add(dayKey(d));
  }
  const todRows = Object.entries(tod).map(([label, value]) => ({ label, value }));
  const wdNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const wdRows = wdNames.map((label, i) => ({ label, value: wd[i] }));

  const tagMap = new Map();
  for (const v of videos) for (const t of (v.tags || [])) tagMap.set(t, (tagMap.get(t) || 0) + 1);
  const tagRows = [...tagMap.entries()].map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value).slice(0, 8);

  const chCount = new Map(), chSize = new Map();
  for (const v of videos) {
    chCount.set(v.channel, (chCount.get(v.channel) || 0) + 1);
    chSize.set(v.channel, (chSize.get(v.channel) || 0) + (v.size || 0));
  }
  const chCountRows = [...chCount.entries()]
    .map(([label, value]) => ({ label, value, href: '#/channel/' + encodeURIComponent(label) }))
    .sort((a, b) => b.value - a.value).slice(0, 8);
  const chSizeRows = [...chSize.entries()]
    .map(([label, value]) => ({ label, value, href: '#/channel/' + encodeURIComponent(label) }))
    .sort((a, b) => b.value - a.value).slice(0, 8);

  const catLen = new Map();
  for (const v of videos) {
    const k = v.category || 'Uncategorized';
    const c = catLen.get(k) || { n: 0, s: 0 };
    c.n++; c.s += v.duration || 0;
    catLen.set(k, c);
  }
  const catLenRows = [...catLen.entries()]
    .map(([label, c]) => ({ label, value: c.s / c.n, href: '#/category/' + encodeURIComponent(label) }))
    .sort((a, b) => b.value - a.value).slice(0, 8);

  const oldestUnwatched = [...unwatched]
    .sort((a, b) => new Date(a.uploadedAt) - new Date(b.uploadedAt)).slice(0, 5)
    .map((v) => ({ label: v.title, value: Math.floor((Date.now() - new Date(v.uploadedAt)) / 86400000), href: '#/watch/' + v.id }));

  const bms = getBookmarks();
  const bmTotal = Object.values(bms).reduce((s, l) => s + l.length, 0);
  const titleOf = new Map(videos.map((v) => [v.id, v.title]));
  const bmRows = Object.entries(bms).filter(([id]) => titleOf.has(id))
    .map(([id, l]) => ({ label: titleOf.get(id), value: l.length, href: '#/watch/' + id }))
    .sort((a, b) => b.value - a.value).slice(0, 5);

  const plRows = [...playlists].map((p) => ({ label: p.name, value: p.items.length, href: '#/playlist/' + p.id }))
    .sort((a, b) => b.value - a.value).slice(0, 5);

  const inProg = history.filter((h) => !h.completed && h.position > 5).length;

  const extraCards = `
    <div class="stat-cards">
      <div class="stat-card"><b>${inProg}</b><span>In progress</span></div>
      <div class="stat-card"><b>${activeDays.size}</b><span>Active days</span></div>
      <div class="stat-card"><b>${subsCount}</b><span>Subscribed channels</span></div>
      <div class="stat-card"><b>${playlists.length}</b><span>Playlists</span></div>
      <div class="stat-card"><b>${bmTotal}</b><span>Bookmarks</span></div>
      <div class="stat-card"><b>${chCount.size}</b><span>Channels</span></div>
    </div>`;
    $('#content').innerHTML = `
    <div class="page-title-row">
      <h2 class="page-title">Advanced stats</h2>
      <a class="chip" href="#/stats">← Back to Stats</a>
    </div>
    ${cards}
    ${extraCards}
    <div class="stat-grid">
      ${statPanel('Videos watched · last 14 days', activity, { cls: 'cat' })}
      ${statPanel('Uploads per month', uploads)}
      ${statPanel('Watching by time of day', todRows, { cls: 'cat' })}
      ${statPanel('Watching by weekday', wdRows)}
      ${statPanel('Time watched by channel', chRows, { fmt: fmtHM })}
      ${statPanel('Videos per channel', chCountRows, { cls: 'cat' })}
      ${statPanel('Storage per channel', chSizeRows, { fmt: fmtBytes })}
      ${statPanel('Category completion', catRows, { cls: 'cat', fmt: (v) => v + '%' })}
      ${statPanel('Average length per category', catLenRows, { fmt: fmtHM })}
      ${statPanel('Video length', lengthRows, { cls: 'cat' })}
      ${statPanel('Resolution', resRows)}
      ${statPanel('Top tags', tagRows, { cls: 'cat' })}
      ${statPanel('Most viewed', topBy('views'), { fmt: fmtViews })}
      ${statPanel('Most liked', topBy('likes'), { cls: 'cat', fmt: fmtViews })}
      ${statPanel('Longest videos', longest, { fmt: fmtDuration })}
      ${statPanel('Biggest files', biggest, { cls: 'cat', fmt: fmtBytes })}
      ${statPanel('Oldest unwatched (days old)', oldestUnwatched, { cls: 'cat', fmt: (v) => v + 'd' })}
      ${statPanel('Most bookmarked videos', bmRows)}
      ${statPanel('Biggest playlists', plRows, { cls: 'cat' })}
    </div>`;
}

// ---------- card menu actions ----------
async function handleMenuAction(item) {
  const action = item.dataset.action;
  const id = item.dataset.id;
  const video = allVideos.find((v) => v.id === id);
  if (!video) return;
  if (action === 'playlist') openPlaylistModal(video);
  else if (action === 'edit') openEditModal(video);
  else if (action === 'delete') await deleteVideo(video);
  else if (action === 'reveal') await revealVideo(id);
}
async function revealVideo(id) {
  try { await api('/videos/' + id + '/reveal', { method: 'POST' }); }
  catch (e) { toast(e.message); }
}
async function deleteVideo(video) {
  if (!confirm(`Delete "${video.title}"?`)) return;
  await api('/videos/' + video.id, { method: 'DELETE' });
  selected.delete(video.id);
  toast('Video deleted');
  await refreshVideos();
  if (parseRoute()[0] === 'watch') location.hash = '#/';
  else route();
}

// ---------- edit modal ----------
function openEditModal(video) {
  editingId = video.id;
  $('#editTitle').value = video.title;
  $('#editChannel').value = video.channel;
  $('#editCategory').value = video.category || '';
  $('#editTags').value = (video.tags || []).join(', ');
  $('#editDesc').value = video.description || '';
  $('#editThumbPreview').src = '/api/thumb/' + video.id + '?t=' + Date.now();
  $('#editThumbPreview').classList.remove('hidden');
  openModal('editModal');
}

function bindEditForm() {
  bindCategorySelect('editCategory', 'editNewCatRow', 'editNewCatName');

  $('#editForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingId) return;
    const cat = $('#editCategory').value;
    await api('/videos/' + editingId, {
      method: 'PUT',
      body: JSON.stringify({
        title: $('#editTitle').value.trim() || 'Untitled',
        channel: $('#editChannel').value.trim() || 'Unknown',
        category: cat === '__new' ? '' : cat,
        tags: $('#editTags').value,
        description: $('#editDesc').value,
      }),
    });
    toast('Saved');
    closeModal('editModal');
    editingId = null;
    await refreshVideos();
    route();
  });

  // thumbnail upload / reset
  $('#thumbUploadBtn').addEventListener('click', () => $('#thumbFile').click());
  $('#thumbFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !editingId) return;
    const fd = new FormData();
    fd.append('file', f);
    try {
      const r = await fetch('/api/videos/' + editingId + '/thumbnail', { method: 'POST', body: fd });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      $('#editThumbPreview').src = '/api/thumb/' + editingId + '?t=' + Date.now();
      toast('Thumbnail updated');
      await refreshVideos();
    } catch (err) {
      toast(err.message);
    }
  });
  $('#thumbResetBtn').addEventListener('click', async () => {
    if (!editingId) return;
    await api('/videos/' + editingId + '/thumbnail', { method: 'DELETE' });
    $('#editThumbPreview').src = '/api/thumb/' + editingId + '?t=' + Date.now();
    toast('Thumbnail reset to auto');
    await refreshVideos();
  });
}

// ---------- playlist modal ----------
function openPlaylistModal(video) {
  playlistTarget = video;
  renderPlaylistModal();
  openModal('playlistModal');
}

async function renderPlaylistModal() {
  await refreshPlaylists();
  const box = $('#playlistModalList');
  if (!playlistTarget) return;
  box.innerHTML = playlists.length
    ? playlists.map((p) => {
        const has = p.items.includes(playlistTarget.id);
        return `<button class="pl-row ${has ? 'added' : ''}" data-id="${p.id}">
          <span class="pl-name">${esc(p.name)}</span>
          <span class="pl-state">${has ? '✓ Remove' : 'Add'}</span>
        </button>`;
      }).join('')
    : '<div class="muted small">No playlists yet — create one below</div>';

  $$('.pl-row', box).forEach((btn) =>
    btn.addEventListener('click', async () => {
      const p = playlists.find((x) => x.id === btn.dataset.id);
      if (!p) return;
      const has = p.items.includes(playlistTarget.id);
      await api(`/playlists/${p.id}/items${has ? '/' + playlistTarget.id : ''}`, {
        method: has ? 'DELETE' : 'POST',
        body: has ? undefined : JSON.stringify({ videoId: playlistTarget.id }),
      });
      toast(has ? `Removed from "${p.name}"` : `Added to "${p.name}"`);
      renderPlaylistModal();
    })
  );
}

function bindPlaylistModal() {
  $('#createPlaylistBtn').addEventListener('click', async () => {
    const name = $('#newPlaylistInput').value.trim();
    if (!name) return toast('Enter a name');
    if (!playlistTarget) return;
    const p = await api('/playlists', { method: 'POST', body: JSON.stringify({ name }) });
    await api(`/playlists/${p.id}/items`, { method: 'POST', body: JSON.stringify({ videoId: playlistTarget.id }) });
    toast(`Created "${name}" and added video`);
    $('#newPlaylistInput').value = '';
    renderPlaylistModal();
  });
  $('#newPlaylistInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#createPlaylistBtn').click(); }
  });
}

// ---------- modals ----------
// ---------- "open on your phone": shows the LAN address the phone can use ----------
function copyText(text) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  };
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true, () => fallback());
  }
  return Promise.resolve(fallback());
}

async function openPhoneModal() {
  const box = $('#phoneLinks');
  box.innerHTML = '<div class="muted small">Looking up your network address…</div>';
  openModal('phoneModal');
  try {
    const data = await api('/lan');
    const list = data.addresses || [];
    if (!list.length) {
      box.innerHTML = '<div class="muted small">No Wi-Fi or Ethernet connection found. Connect this PC to the same network as your phone and try again.</div>';
      return;
    }
    box.innerHTML = list.map((a) => `
      <div class="lan-row">
        <div class="lan-info">
          <code class="lan-url">${esc(a.url)}</code>
          <span class="muted small">${esc(a.name)}</span>
        </div>
        <button type="button" class="chip lan-copy" data-copy="${esc(a.url)}">Copy</button>
      </div>`).join('') +
      (data.mdns ? `<div class="muted small">Also try (on networks where mDNS works): <code>${esc(data.mdns)}</code></div>` : '');
  } catch (e) {
    box.innerHTML = `<div class="muted small">${esc(e.message)}</div>`;
  }
}

function bindModals() {
  $('#uploadBtn').addEventListener('click', async () => {
    await refreshCategories();
    populateAllCategorySelects();
    openModal('uploadModal');
  });
  $('#downloadBtn').addEventListener('click', () => openModal('downloadModal'));
  $('#lanBtn').addEventListener('click', openPhoneModal);
  $('#phoneLinks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    copyText(b.dataset.copy).then((ok) => toast(ok ? 'Link copied' : 'Copy failed - select the link and copy it manually'));
  });
  $('#avatar').addEventListener('click', async () => {
    await refreshPresets();
    renderPresets();
    populatePresetSelect();
    openModal('settingsModal');
  });
  $$('.modal').forEach((m) => {
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden');
    });
  });
}

// ---------- upload (multi, drag & drop, presets) ----------
function populatePresetSelect() {
  const sel = $('#uploadPreset');
  sel.innerHTML = `<option value="">— Choose a channel preset —</option>` +
    channelPresets.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
}

// ---------- categories ----------
function populateCategorySelect(selId) {
  const sel = $('#' + selId);
  const current = sel.value;
  sel.innerHTML = `<option value="">— Category —</option>` +
    categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('') +
    `<option value="__new">＋ New category…</option>`;
  if (current && categories.includes(current)) sel.value = current;
}

function populateAllCategorySelects() {
  ['uploadCategory', 'editCategory', 'bulkCategory'].forEach((id) => {
    const el = $('#' + id);
    if (el) populateCategorySelect(id);
  });
}

function bindCategorySelect(selId, rowId, inputId) {
  const sel = $('#' + selId);
  const row = $('#' + rowId);
  const input = $('#' + inputId);

  sel.addEventListener('change', () => {
    const isNew = sel.value === '__new';
    row.classList.toggle('hidden', !isNew);
    if (isNew) input.focus();
  });

  row.querySelector('[data-addcat]')?.addEventListener('click', async () => {
    const name = input.value.trim();
    if (!name) return toast('Enter a category name');
    await api('/categories', { method: 'POST', body: JSON.stringify({ name }) });
    await refreshCategories();
    populateAllCategorySelects();
    renderSidebarCategories();
    $('#' + selId).value = name;
    row.classList.add('hidden');
    input.value = '';
    toast(`Category "${name}" added`);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); row.querySelector('[data-addcat]')?.click(); }
  });
}

function bindUpload() {
  const form = $('#uploadForm');
  const input = $('#uploadFile');
  const drop = $('#dropZone');

  const setFiles = (files) => {
    const dt = new DataTransfer();
    [...files].forEach((f) => dt.items.add(f));
    input.files = dt.files;
    const arr = [...dt.files];
    $('#uploadFileName').textContent = arr.length ? `${arr.length} file${arr.length > 1 ? 's' : ''} selected` : '';
    $('#fileTitles').innerHTML = arr.length
      ? arr
          .map(
            (f, i) => `
        <div class="ft-row">
          <span class="ft-name" title="${esc(f.name)}">${esc(f.name)}</span>
          <input class="ft-title" data-i="${i}" value="${esc(f.name.replace(/\.[^.]+$/, ''))}" placeholder="Title for this video" />
        </div>`
          )
          .join('')
      : '';
  };

  drop.addEventListener('click', () => input.click());
  input.addEventListener('change', (e) => setFiles(e.target.files));

  ['dragenter', 'dragover'].forEach((ev) =>
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('dragging'); })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('dragging'); })
  );
  drop.addEventListener('drop', (e) => {
    if (e.dataTransfer.files.length) setFiles(e.dataTransfer.files);
  });

  // preset picker
  $('#uploadPreset').addEventListener('change', (e) => {
    const preset = channelPresets.find((p) => p.name === e.target.value);
    if (!preset) return;
    $('#uploadChannel').value = preset.name;
    if (!$('#uploadTags').value.trim() && preset.tags) $('#uploadTags').value = preset.tags;
    if (!$('#uploadDesc').value.trim() && preset.description) $('#uploadDesc').value = preset.description;
  });

  bindCategorySelect('uploadCategory', 'uploadNewCatRow', 'uploadNewCatName');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = input.files;
    if (!files.length) return toast('Choose files first');

    const barWrap = $('#uploadProgress');
    const bar = $('div', barWrap);
    const btn = $('#uploadSubmit');
    btn.disabled = true;
    barWrap.classList.remove('hidden');
    let uploaded = 0;
    const skipped = [];

    try {
      const titleInputs = $$('.ft-title', $('#fileTitles'));
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const title = (titleInputs[i] ? titleInputs[i].value : '').trim() || f.name.replace(/\.[^.]+$/, '');
        const cat = $('#uploadCategory').value;
        const fd = new FormData();
        fd.append('file', f);
        fd.append('title', title);
        fd.append('channel', $('#uploadChannel').value);
        fd.append('category', cat === '__new' ? '' : cat);
        fd.append('tags', $('#uploadTags').value);
        fd.append('description', $('#uploadDesc').value);

        $('#uploadFileName').textContent = `Uploading ${i + 1}/${files.length}… ${f.name}`;
        const result = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', '/api/upload');
          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable) bar.style.width = (ev.loaded / ev.total) * 100 + '%';
          };
          xhr.onload = () => {
            const data = JSON.parse(xhr.responseText);
            xhr.status === 200 ? resolve(data) : reject(new Error(data.error || 'Upload failed'));
          };
          xhr.onerror = () => reject(new Error('Network error'));
          xhr.send(fd);
        });
        if (result && result.duplicate) skipped.push(result.title || title);
        else uploaded++;
        bar.style.width = '0%';
      }

      if (skipped.length && !uploaded) toast(`Skipped ${skipped.length} duplicate${skipped.length > 1 ? 's' : ''}, nothing new to upload`, 4000);
      else if (skipped.length) toast(`Uploaded ${uploaded}, skipped ${skipped.length} duplicate${skipped.length > 1 ? 's' : ''}`, 4000);
      else toast(`Uploaded ${uploaded} video${uploaded > 1 ? 's' : ''}`);

      closeModal('uploadModal');
      form.reset();
      $('#fileTitles').innerHTML = '';
      $('#uploadFileName').textContent = '';
      await refreshVideos();
      route();
    } catch (err) {
      toast(err.message);
    } finally {
      bar.style.width = '0%';
      barWrap.classList.add('hidden');
      btn.disabled = false;
    }
  });
}

// ---------- download with polling + cancel ----------
function bindDownload() {
  const form = $('#downloadForm');
  const addLib = $('#dlAddLib');
  const catSel = $('#dlCategory');
  const destIn = $('#dlDest');
  const hint = $('#dlHint');
  const PREFS_KEY = 'meowtube-dl-prefs';
  let pollId = null;
  let cancelled = false;

  const fillCats = () => {
    const saved = lsGet(PREFS_KEY, {}).category;
    catSel.innerHTML =
      '<option value="">— No category —</option>' +
      categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    if (saved && categories.includes(saved)) catSel.value = saved;
  };

  const syncUi = () => {
    const on = addLib.checked;
    const hasDest = !!destIn.value.trim();
    catSel.classList.toggle('hidden', !on);
    destIn.placeholder = on ? 'Also copy to a folder (optional)' : 'Save folder (empty = your Downloads folder)';
    hint.textContent = on
      ? 'Saved in your Meowtube library' + (hasDest ? ' + a copy in that folder.' : '.')
      : 'Saved only to the folder. It will NOT be added to Meowtube.';
  };

  const applyPrefs = () => {
    const p = lsGet(PREFS_KEY, {});
    addLib.checked = p.addLib !== false;
    destIn.value = p.dest || '';
    fillCats();
    syncUi();
  };
  applyPrefs();

  // refresh the category list every time the modal is opened
  $('#downloadBtn').addEventListener('click', async () => {
    try { await refreshCategories(); } catch {}
    fillCats();
    syncUi();
  });
  addLib.addEventListener('change', syncUi);
  destIn.addEventListener('input', syncUi);

  $('#dlBrowse').addEventListener('click', async () => {
    const b = $('#dlBrowse');
    b.disabled = true;
    try {
      const r = await api('/pick-folder', { method: 'POST' });
      if (r.path) { destIn.value = r.path; syncUi(); }
    } catch (err) {
      toast(err.message);
    } finally {
      b.disabled = false;
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#downloadUrl').value.trim();
    const quality = $('input[name="quality"]:checked').value;
    const addToLibrary = addLib.checked;
    const dest = destIn.value.trim();
    const category = addToLibrary ? catSel.value : '';
    lsSet(PREFS_KEY, { addLib: addToLibrary, dest, category: catSel.value });
    try {
      const { id } = await api('/download', {
        method: 'POST',
        body: JSON.stringify({ url, quality, addToLibrary, category, dest }),
      });
      $('#downloadTitle').textContent = 'Downloading…';
      $('#downloadStatus').classList.remove('hidden');
      form.classList.add('hidden');
      cancelled = false;
      pollId = id;
      pollJob(id);
    } catch (err) {
      toast(err.message);
    }
  });

  $('#downloadCancel').addEventListener('click', async () => {
    if (pollId && !cancelled) {
      cancelled = true;
      await api('/download/' + pollId, { method: 'DELETE' }).catch(() => {});
      toast('Download cancelled');
      resetDownload();
    } else {
      resetDownload();
    }
  });

  async function pollJob(id) {
    while (!cancelled) {
      let job;
      try {
        job = await api('/download/' + id);
      } catch {
        toast('Download connection lost');
        resetDownload();
        return;
      }
      const part = job.total > 1 ? `Item ${job.current}/${job.total} · ` : '';
      const pct = job.percent || 0;
      const working = job.status === 'starting' || job.status === 'downloading';
      $('#downloadBar').style.width = pct + '%';
      $('#downloadBar').classList.toggle('indeterminate', working && pct <= 0);
      if (working) {
        const stage = job.stage ? job.stage : (job.status === 'starting' ? 'Starting…' : 'This can take a while for long videos');
        $('#downloadPct').textContent = pct > 0 ? `${part}${Math.round(pct)}% · ${job.stage || 'Downloading…'}` : `${part}${stage}`;
      } else {
        $('#downloadPct').textContent = job.status;
      }
      if (job.status === 'done') {
        $('#downloadTitle').textContent = job.info?.title || 'Download complete';
        if (job.warning) toast(job.warning, 5000);

        // saved to a folder only: nothing to import
        if (job.toLibrary === false) {
          toast(`Saved ${job.saved || 1} file${job.saved > 1 ? 's' : ''} to ${job.saveDir}`, 5000);
          resetDownload();
          closeModal('downloadModal');
          return;
        }

        toast('Download complete, importing…');
        try {
          const video = await api('/download/' + id + '/finalize', { method: 'POST' });
          toast('Added "' + video.title + '" to your library');
          resetDownload();
          closeModal('downloadModal');
          await refreshVideos();
          location.hash = '#/watch/' + video.id;
        } catch (err) {
          toast(err.message);
          resetDownload();
        }
        return;
      } else if (job.status === 'error') {
        toast('Download failed: ' + (job.error || 'unknown error'));
        $('#downloadTitle').textContent = 'Failed';
        $('#downloadPct').textContent = job.error || '';
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  function resetDownload() {
    $('#downloadStatus').classList.add('hidden');
    $('#downloadBar').style.width = '0%';
    $('#downloadBar').classList.remove('indeterminate');
    $('#downloadPct').textContent = '';
    form.classList.remove('hidden');
    form.reset();
    applyPrefs(); // form.reset() clears the options, so restore the saved ones
    pollId = null;
    cancelled = false;
  }
}
// ---------- settings / theme / appearance ----------
let currentTheme = localStorage.getItem('meowlytube-theme') || 'dark';

const FONTS = [
  { name: 'Default', stack: "'Inter', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" },
  { name: 'Roboto', stack: "'Roboto', sans-serif" },
  { name: 'Open Sans', stack: "'Open Sans', sans-serif" },
  { name: 'Montserrat', stack: "'Montserrat', sans-serif" },
  { name: 'Lato', stack: "'Lato', sans-serif" },
  { name: 'Nunito', stack: "'Nunito', sans-serif" },
  { name: 'Poppins', stack: "'Poppins', sans-serif" },
  { name: 'Raleway', stack: "'Raleway', sans-serif" },
  { name: 'Caveat', stack: "'Caveat', cursive" },
  { name: 'Comic Neue', stack: "'Comic Neue', cursive" },
  { name: 'Roboto Mono', stack: "'Roboto Mono', monospace" },
];
let currentFont = localStorage.getItem('meowlytube-font') || 'Default';

function applyFont(name) {
  currentFont = FONTS.some((f) => f.name === name) ? name : 'Default';
  const font = FONTS.find((f) => f.name === currentFont);
  document.body.style.fontFamily = font.stack;
  const sel = $('#fontSelect');
  if (sel) sel.value = currentFont;
  localStorage.setItem('meowlytube-font', currentFont);
}

function applyTheme(theme) {
  currentTheme = theme;
  document.body.classList.toggle('light', theme === 'light');
  $('#themeIconSun').classList.toggle('hidden', theme === 'light');
  $('#themeIconMoon').classList.toggle('hidden', theme !== 'light');
  $$('#themeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.theme === theme));
  localStorage.setItem('meowlytube-theme', theme);
}

function applyAvatar(name) {
  const el = $('#avatar');
  el.classList.toggle('has-img', !!name);
  el.style.background = name ? `url('/api/media/${name}') center / cover no-repeat` : '';
  el.textContent = name ? '' : 'MT';
}

function applyLogo(name) {
  const icon = $('#logoIcon');
  icon.innerHTML = name ? `<img src="/api/media/${name}" alt="logo" />` : `<img src="/api/media/mikuicon.jpe" alt="logo" />`;
  $('#logoRemoveBtn').disabled = !name;
}

function applyBackground(name) {
  document.body.classList.toggle('has-bg', !!name);
  document.body.style.backgroundImage = name ? `url('/api/media/${name}')` : '';
}

async function loadAppearance() {
  try {
    const s = await api('/settings');
    applyAvatar(s.avatar);
    applyBackground(s.background);
    applyLogo(s.logo);
  } catch {}
}

function bindSettings() {
  $('#themeBtn').addEventListener('click', () => applyTheme(currentTheme === 'light' ? 'dark' : 'light'));
  $$('#themeSeg button').forEach((b) => b.addEventListener('click', () => applyTheme(b.dataset.theme)));

  const fontSel = $('#fontSelect');
  fontSel.innerHTML = FONTS.map((f) => `<option value="${esc(f.name)}">${esc(f.name)}</option>`).join('');
  fontSel.value = currentFont;
  fontSel.addEventListener('change', (e) => {
    applyFont(e.target.value);
    toast('Font applied');
  });

  const uploadImg = async (file, endpoint, apply) => {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await fetch('/api/settings/' + endpoint, { method: 'POST', body: fd });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      apply(data[endpoint]);
      toast('Updated');
    } catch (err) {
      toast(err.message);
    }
  };

  const bindImg = (btnSel, fileSel, endpoint, apply) => {
    $(btnSel).addEventListener('click', () => $(fileSel).click());
    $(fileSel).addEventListener('change', (e) => {
      if (e.target.files[0]) uploadImg(e.target.files[0], endpoint, apply);
      e.target.value = '';
    });
  };

  bindImg('#avatarUploadBtn', '#avatarFile', 'avatar', (n) => applyAvatar(n));
  bindImg('#bgUploadBtn', '#bgFile', 'background', (n) => applyBackground(n));
  bindImg('#logoUploadBtn', '#logoFile', 'logo', (n) => applyLogo(n));

  $('#avatarRemoveBtn').addEventListener('click', async () => {
    await api('/settings/avatar', { method: 'DELETE' });
    applyAvatar(null);
    toast('Avatar removed');
  });
  $('#bgRemoveBtn').addEventListener('click', async () => {
    await api('/settings/background', { method: 'DELETE' });
    applyBackground(null);
    toast('Background removed');
  });
  $('#logoRemoveBtn').addEventListener('click', async () => {
    await api('/settings/logo', { method: 'DELETE' });
    applyLogo(null);
    toast('Logo reset to Miku');
  });

  // backup / export
  $('#backupBtn').addEventListener('click', async () => {
    try {
      const r = await fetch('/api/backup');
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `meowtube-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast('Backup downloaded');
    } catch (e) {
      toast(e.message);
    }
  });

  // channel presets
  $('#addPresetBtn').addEventListener('click', async () => {
    const name = $('#presetName').value.trim();
    if (!name) return toast('Enter a channel name');
    await api('/channel-presets', {
      method: 'POST',
      body: JSON.stringify({ name, tags: $('#presetTags').value, description: $('#presetDesc').value }),
    });
    $('#presetName').value = '';
    $('#presetTags').value = '';
    $('#presetDesc').value = '';
    await refreshPresets();
    renderPresets();
    populatePresetSelect();
    toast(`Preset "${name}" saved`);
  });
  $('#presetName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#addPresetBtn').click(); }
  });
}

function renderPresets() {
  const box = $('#presetList');
  box.innerHTML = channelPresets.length
    ? channelPresets.map((p) => `
      <div class="preset-row">
        <div class="preset-info">
          <div class="preset-name">${esc(p.name)}</div>
          <div class="muted small">${esc(p.tags || 'no default tags')}</div>
        </div>
        <button class="chip danger small" data-name="${esc(p.name)}">Remove</button>
      </div>`).join('')
    : '<div class="muted small">No presets yet</div>';
  $$('.preset-row [data-name]', box).forEach((btn) =>
    btn.addEventListener('click', async () => {
      await api('/channel-presets/' + encodeURIComponent(btn.dataset.name), { method: 'DELETE' });
      await refreshPresets();
      renderPresets();
      populatePresetSelect();
      toast('Preset removed');
    })
  );
}

// ---------- sidebar playlists ----------
const countBadge = (n) => (n > 0 ? `<span class="side-count" title="${n} unwatched">${n > 99 ? '99+' : n}</span>` : '');

function renderSidebarPlaylists() {
  const box = $('#playlistLinks');
  const exists = allVideos.length ? new Set(allVideos.map((v) => v.id)) : null;
  box.innerHTML = `<div class="side-title">Playlists</div>` + (playlists.length ? playlists
    .map((p) => {
      const n = p.items.filter((id) => (!exists || exists.has(id)) && !watchedMap.has(id)).length;
      return `<a href="#/playlist/${p.id}"><span class="side-ico">${IC.playlist}</span><span>${esc(p.name)}</span>${countBadge(n)}</a>`;
    })
    .join('') : '<div class="muted small side-empty">No playlists yet</div>');
}

function renderSidebarCategories() {
  const box = $('#categoryLinks');
  const unwatched = {};
  for (const v of allVideos) {
    if (!watchedMap.has(v.id)) unwatched[v.category || ''] = (unwatched[v.category || ''] || 0) + 1;
  }
  box.innerHTML = categories.length
    ? `<div class="side-title">Categories</div>` + orderedCategories()
        .map((c) => `<div class="cat-row" draggable="true" data-cat="${esc(c)}" title="Drag to reorder"><a draggable="false" href="#/category/${encodeURIComponent(c)}"><span class="side-ico">${IC.category}</span><span>${esc(c)}</span>${countBadge(unwatched[c] || 0)}</a><button class="fyp-btn ${isOnFyp(c) ? 'on' : 'off'}" data-fyp-cat="${esc(c)}" title="${isOnFyp(c) ? 'Shown on FYP — click to hide' : 'Hidden from FYP — click to show'}">${isOnFyp(c) ? FYP_ON_ICON : FYP_OFF_ICON}</button><button class="cat-del-btn" data-del-cat="${esc(c)}" title="Delete category">${IC.trash}</button></div>`)        .join('')
    : '';
}

// ---------- global delegation ----------
async function deleteCategory(name) {
  if (!confirm(`Delete category "${name}"?\nThe videos will NOT be deleted, they just become uncategorized.`)) return;
  try {
    const vids = await refreshVideos();
    const affected = vids.filter((v) => v.category === name);
    await api('/categories/' + encodeURIComponent(name), { method: 'DELETE' });
    await Promise.all(affected.map((v) => api('/videos/' + v.id, {
      method: 'PUT',
      body: JSON.stringify({
        title: v.title, channel: v.channel, category: '',
        tags: (v.tags || []).join(', '), description: v.description || '',
      }),
    })));
  } catch (e) { return toast('Delete failed: ' + e.message); }

  lsSet(CAT_ORDER_KEY, lsGet(CAT_ORDER_KEY, []).filter((c) => c !== name));
  const hidden = getFypHidden();
  if (hidden.delete(name)) localStorage.setItem(FYP_KEY, JSON.stringify([...hidden]));

  await refreshCategories();
  await refreshVideos();
  populateAllCategorySelects();
  renderSidebarCategories();
  toast(`Category "${name}" deleted`);
  const [page, cur] = parseRoute();
  if (page === 'category' && cur === name) location.hash = '#/';
  else route();
}
function bindGlobal() {
  document.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del-cat]');
    if (del) {
      e.preventDefault();
      e.stopPropagation();
      deleteCategory(del.dataset.delCat);
      return;
    }
    const btn = e.target.closest('[data-fyp-cat]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const cat = btn.dataset.fypCat;
    const on = toggleFyp(cat);
    renderSidebarCategories();
    if (btn.classList.contains('fyp-toggle')) {
      btn.innerHTML = on ? FYP_ON_ICON + ' On FYP' : FYP_OFF_ICON + ' Hidden from FYP';
    }
    toast(on ? `"${cat}" will show on FYP` : `"${cat}" hidden from FYP`);
  });
  const content = $('#content');

  content.addEventListener('click', (e) => {
    // three-dots menu
    const more = e.target.closest('.more');
    if (more) {
      e.preventDefault();
      const drop = more.nextElementSibling;
      $$('.menu-drop.open', content).forEach((m) => m !== drop && m.classList.remove('open'));
      drop.classList.toggle('open');
      return;
    }
    const item = e.target.closest('.menu-drop button[data-action]');
    if (item) {
      e.preventDefault();
      e.stopPropagation();
      item.closest('.menu-drop').classList.remove('open');
      handleMenuAction(item);
      return;
    }
    // select mode: clicking a card toggles selection instead of navigating
    if (selectMode) {
      const card = e.target.closest('.video-card[data-id]');
      if (card) {
        e.preventDefault();
        toggleSelect(card);
        return;
      }
    }
  });

  // close dropdowns only when clicking outside the whole card-menu
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.card-menu')) $$('.menu-drop.open', content).forEach((m) => m.classList.remove('open'));
  });
}

function bindHotkeys() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
      $$('.modal:not(.hidden)').forEach((m) => m.classList.add('hidden'));
      if (selectMode) setSelectMode(false);
    }
    const t = e.target;
    if (t && t.matches && t.matches('input, textarea, select')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();

    // --- global shortcuts ---
    if (e.key === '?') { e.preventDefault(); toggleShortcuts(); return; }
    if (e.key === '/') { e.preventDefault(); $('#searchInput').focus(); return; }
    if (k === 'r' && !e.repeat && !e.shiftKey) { playRandomVideo(); return; }

    // --- player shortcuts (YouTube-style) — only while a player is on screen ---
      if (player && player.isConnected && !player.closest('#miniPlayer')) {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        player.paused ? player.play() : player.pause();
        return;
      }
      if (k === 'k' && !e.repeat) {
        player.paused ? player.play() : player.pause();
        return;
      }
      if (k === 'j') { e.preventDefault(); player.currentTime -= 10; toast('−10 s'); }
      else if (k === 'l') { e.preventDefault(); player.currentTime += 10; toast('+10 s'); }
      else if (k === 'arrowleft') { e.preventDefault(); player.currentTime -= 5; toast('−5 s'); }
      else if (k === 'arrowright') { e.preventDefault(); player.currentTime += 5; toast('+5 s'); }
      else if (k === 'arrowup') { e.preventDefault(); player.volume = Math.min(1, player.volume + 0.05); toast(`Vol ${Math.round(player.volume * 100)}%`); }
      else if (k === 'arrowdown') { e.preventDefault(); player.volume = Math.max(0, player.volume - 0.05); toast(`Vol ${Math.round(player.volume * 100)}%`); }
      else if (k === 'm' && !e.repeat) {
        player.muted = !player.muted;
        toast(player.muted ? 'Muted' : 'Unmuted');
      }
      else if (k === 'f' && !e.repeat) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else ($('#playerWrap') || player).requestFullscreen && ($('#playerWrap') || player).requestFullscreen().catch(() => {});
      }
      else if (/^[0-9]$/.test(k)) {
        const pct = parseInt(k, 10) / 10;
        player.currentTime = (player.duration || 0) * pct;
        toast(`${pct * 100}%`);
      }
      else if (k === 'home') { e.preventDefault(); player.currentTime = 0; }
      else if (k === 'end') { e.preventDefault(); player.currentTime = Math.max(0, (player.duration || 0) - 0.1); }
      else if (k === ',') { if (player.paused) player.currentTime -= 1 / 30; }
      else if (k === '.') { if (player.paused) player.currentTime += 1 / 30; }
      else if (k === '<') stepSpeed(-1);
      else if (k === '>') stepSpeed(1);
      else if (k === 'o' && !e.repeat) toggleLoop();
      else if (k === 'i' && !e.repeat) togglePiP();
      else if (k === 'b' && !e.repeat) addBookmarkNow(false);
      else if (k === 'n') {
        const next = $('.rec-item');
        if (next) location.hash = next.getAttribute('href');
      }
    }
  });
}

// ====================================================================
//  Extras: random video, loop, speed steps, PiP, bookmarks, hover
//  preview, shortcuts cheat-sheet, sidebar counts, category drag order
// ====================================================================
IC.loop = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>';
IC.flag = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M14.4 6 14 4H5v17h2v-7h5.6l.4 2h7V6z"/></svg>';

let watchId = null;
let catDragging = false;

function lsGet(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch { return fallback; }
}
function lsSet(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} }
const fmtT = (sec) => fmtDuration(sec) || '0:00';

// ---------- category order (drag in sidebar) ----------
const CAT_ORDER_KEY = 'meowtube-cat-order';
function orderedCategories() {
  const order = lsGet(CAT_ORDER_KEY, []);
  const idx = (c) => { const i = order.indexOf(c); return i === -1 ? Infinity : i; };
  return categories
    .map((c, i) => [c, i])
    .sort((x, y) => (idx(x[0]) - idx(y[0])) || (x[1] - y[1]))
    .map((x) => x[0]);
}

function bindCategoryDrag() {
  const box = $('#categoryLinks');
  let dragEl = null;
  const clear = () => $$('.cat-row.drop-before, .cat-row.drop-after', box).forEach((r) => r.classList.remove('drop-before', 'drop-after'));
  const isAfter = (e, row) => { const r = row.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  box.addEventListener('dragstart', (e) => {
    const row = e.target.closest && e.target.closest('.cat-row');
    if (!row) return;
    dragEl = row;
    catDragging = true;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', row.dataset.cat); } catch {}
  });
  box.addEventListener('dragover', (e) => {
    if (!dragEl) return;
    const row = e.target.closest('.cat-row');
    if (!row || row === dragEl) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clear();
    row.classList.add(isAfter(e, row) ? 'drop-after' : 'drop-before');
  });
  box.addEventListener('drop', (e) => {
    if (!dragEl) return;
    const row = e.target.closest('.cat-row');
    if (!row || row === dragEl) return;
    e.preventDefault();
    row.parentNode.insertBefore(dragEl, isAfter(e, row) ? row.nextSibling : row);
    lsSet(CAT_ORDER_KEY, $$('.cat-row', box).map((x) => x.dataset.cat));
  });
  box.addEventListener('dragend', () => {
    clear();
    if (dragEl) dragEl.classList.remove('dragging');
    dragEl = null;
    catDragging = false;
    renderSidebarCategories();
  });
}

// ---------- unwatched counts in sidebar ----------
function updateSideStorage() {
  const el = $('#sideStorage');
  if (!el) return;
  const count = allVideos.length;
  if (!count) { el.classList.add('hidden'); return; }
  const total = allVideos.reduce((s, v) => s + (Number(v.size) || 0), 0);
  const pct = Math.min(100, Math.max(3, (total / (400 * 1024 ** 3)) * 100)); // bar = share of a 400 GB drive
  el.classList.remove('hidden');
  el.innerHTML = `<div class="row"><b>${count} video${count === 1 ? '' : 's'}</b><span>library</span></div>
    <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
    <div class="row"><span>${Math.round(pct)}% of 400 GB</span><span>${fmtBytes(total)}</span></div>`;
}

async function updateSidebarCounts() {
  if (catDragging) return;
  try { if (!allVideos.length) await refreshVideos(); } catch {}
  if (catDragging) return;
  renderSidebarCategories();
  renderSidebarPlaylists();
  updateSideStorage();
}

// ---------- random video ----------
async function playRandomVideo() {
  try {
    const vids = await refreshVideos();
    const hidden = getFypHidden();
    let pool = vids.filter((v) => (v.category || '').trim().toLowerCase() !== 'live streams' && !hidden.has(v.category || ''));
    const unwatched = pool.filter((v) => !watchedMap.has(v.id));
    if (unwatched.length) pool = unwatched;
    const current = player && player.isConnected ? watchId : null;
    if (pool.length > 1) pool = pool.filter((v) => v.id !== current);
    if (!pool.length) return toast('No videos to pick from');
    const v = pool[Math.floor(Math.random() * pool.length)];
    location.hash = '#/watch/' + v.id;
  } catch (e) { toast('Random failed: ' + e.message); }
}

// ---------- player helpers ----------
function toggleLoop() {
  if (!(player && player.isConnected)) return;
  player.loop = !player.loop;
  const b = $('#loopBtn');
  if (b) b.classList.toggle('on', player.loop);
  toast(player.loop ? 'Loop on' : 'Loop off');
}

function togglePiP() {
  if (!(player && player.isConnected)) return;
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  else if (document.pictureInPictureEnabled && player.requestPictureInPicture) player.requestPictureInPicture().catch(() => toast('Picture-in-picture unavailable'));
  else toast('Picture-in-picture unavailable');
}

const SPEED_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
function stepSpeed(dir) {
  if (!(player && player.isConnected)) return;
  let cur = 0;
  SPEED_STEPS.forEach((s, i) => { if (Math.abs(s - player.playbackRate) < Math.abs(SPEED_STEPS[cur] - player.playbackRate)) cur = i; });
  const next = Math.max(0, Math.min(SPEED_STEPS.length - 1, cur + dir));
  const s = SPEED_STEPS[next];
  player.playbackRate = s;
  localStorage.setItem('meowtube-speed', String(s));
  const b = $('#speedBtn');
  if (b) b.textContent = (s % 1 === 0 ? s : s.toFixed(2)) + 'x';
  toast(`Speed ${s}x`);
}

// ---------- bookmarks (stored in this browser) ----------
const BOOKMARKS_KEY = 'meowtube-bookmarks';
const getBookmarks = () => lsGet(BOOKMARKS_KEY, {});
function addBookmark(videoId, t, note = '') {
  const all = getBookmarks();
  const list = all[videoId] || (all[videoId] = []);
  const b = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: Math.floor(t), note, created: Date.now() };
  list.push(b);
  list.sort((x, y) => x.t - y.t);
  lsSet(BOOKMARKS_KEY, all);
  return b;
}
function updateBookmarkNote(videoId, bid, note) {
  const all = getBookmarks();
  const b = (all[videoId] || []).find((x) => x.id === bid);
  if (b) { b.note = note; lsSet(BOOKMARKS_KEY, all); }
}
function removeBookmark(videoId, bid) {
  const all = getBookmarks();
  all[videoId] = (all[videoId] || []).filter((x) => x.id !== bid);
  if (!all[videoId].length) delete all[videoId];
  lsSet(BOOKMARKS_KEY, all);
}

function addBookmarkNow(askNote) {
  if (!(player && player.isConnected && watchId)) return;
  let note = '';
  if (askNote) {
    const r = prompt('Note for this moment (optional):', '');
    if (r === null) return;
    note = r.trim();
  }
  const b = addBookmark(watchId, player.currentTime || 0, note);
  renderVideoBookmarks(watchId);
  toast(`Bookmarked at ${fmtT(b.t)}`);
}

function renderVideoBookmarks(videoId) {
  const box = $('#bookmarkList');
  if (!box) return;
  const list = getBookmarks()[videoId] || [];
  $('#bookmarkCount').textContent = list.length;
  box.innerHTML = list.length
    ? list.map((b) => `
      <div class="bookmark-row">
        <button class="bm-time" data-t="${b.t}" title="Jump to this moment">${fmtT(b.t)}</button>
        <input class="bm-note" data-bid="${b.id}" value="${esc(b.note)}" placeholder="Add a note…" maxlength="200" />
        <button class="icon-btn bm-del" data-bid="${b.id}" title="Delete bookmark">✕</button>
      </div>`).join('')
    : '<div class="muted small">No bookmarks yet — press <b>B</b> or use the Bookmark button while watching.</div>';
}

function bindVideoBookmarks(videoId) {
  const box = $('#bookmarkList');
  box.addEventListener('click', (e) => {
    const go = e.target.closest('.bm-time');
    if (go && player) {
      player.currentTime = +go.dataset.t;
      player.play().catch(() => {});
      const w = $('#playerWrap');
      if (w) w.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    const del = e.target.closest('.bm-del');
    if (del) { removeBookmark(videoId, del.dataset.bid); renderVideoBookmarks(videoId); }
  });
  box.addEventListener('change', (e) => {
    const n = e.target.closest('.bm-note');
    if (n) updateBookmarkNote(videoId, n.dataset.bid, n.value.trim());
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('bm-note')) e.target.blur();
  });
  $('#bookmarkBtn').addEventListener('click', () => addBookmarkNow(true));
  $('#loopBtn').addEventListener('click', toggleLoop);
}

async function renderBookmarksPage() {
  const vids = await refreshVideos();
  const byId = new Map(vids.map((v) => [v.id, v]));
  const rows = [];
  for (const [vid, list] of Object.entries(getBookmarks())) {
    const v = byId.get(vid);
    if (!v) continue;
    for (const b of list) rows.push({ v, b });
  }
  rows.sort((x, y) => y.b.created - x.b.created);
  if (!rows.length) {
    $('#content').innerHTML = `<div class="empty">No bookmarks yet. Press <b>B</b> while watching a video to save a moment.</div>`;
    return;
  }
  $('#content').innerHTML = `
    <div class="page-title-row"><h2 class="page-title">Bookmarks <span class="muted">· ${rows.length}</span></h2>
      <input id="bmFilter" class="inline-search" type="search" placeholder="Search bookmarks" autocomplete="off" /></div>
    <div class="history-list" id="bmPageList"></div>`;
  const list = $('#bmPageList');
  const draw = () => {
    const q = $('#bmFilter').value.trim().toLowerCase();
    const shown = q ? rows.filter(({ v, b }) => `${v.title} ${v.channel} ${b.note}`.toLowerCase().includes(q)) : rows;
    list.innerHTML = shown.length ? shown.map(({ v, b }) => `
      <a class="history-item" href="#/watch/${v.id}/${b.t}">
        <div class="h-thumb">${thumbEl(v.id)}<span class="dur">${fmtT(b.t)}</span></div>
        <div class="h-info">
          <div class="card-title">${esc(v.title)}</div>
          <div class="muted">${esc(v.channel)}</div>
          <div class="bm-page-note">${b.note ? esc(b.note) : '<span class="muted">No note</span>'}</div>
          <div class="muted small">at ${fmtT(b.t)} · saved ${timeAgo(new Date(b.created).toISOString())}</div>
        </div>
        <button class="icon-btn h-del" data-vid="${v.id}" data-bid="${b.id}" title="Delete bookmark">✕</button>
      </a>`).join('') : `<div class="empty">No matches for “${esc(q)}”</div>`;
  };
  draw();
  $('#bmFilter').addEventListener('input', draw);
  list.addEventListener('click', (e) => {
    const del = e.target.closest('.h-del');
    if (!del) return;
    e.preventDefault();
    e.stopPropagation();
    removeBookmark(del.dataset.vid, del.dataset.bid);
    const i = rows.findIndex((r) => r.b.id === del.dataset.bid);
    if (i >= 0) rows.splice(i, 1);
    if (!rows.length) renderBookmarksPage(); else draw();
  });
}

// ---------- hover preview on cards ----------
function bindHoverPreview() {
  if (window.matchMedia && window.matchMedia('(hover: none)').matches) return;
  const content = $('#content');
  let timer = null;
  let vid = null;
  const stop = () => {
    clearTimeout(timer);
    timer = null;
    if (vid) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
      vid.remove();
      vid = null;
    }
  };
  content.addEventListener('mouseover', (e) => {
    const wrap = e.target.closest('.video-card .thumb-wrap');
    if (!wrap || wrap.contains(e.relatedTarget)) return;
    const card = wrap.closest('.video-card');
    if (!card || card.classList.contains('playlist-card') || !card.dataset.id || document.body.classList.contains('select-mode')) return;
    stop();
    timer = setTimeout(() => {
      const v = document.createElement('video');
      v.className = 'hover-preview';
      v.muted = true;
      v.playsInline = true;
      v.preload = 'metadata';
      v.src = '/api/stream/' + card.dataset.id;
      let start = 0;
      v.addEventListener('loadedmetadata', () => {
        if (v.duration > 30) { start = Math.min(v.duration * 0.2, v.duration - 12); v.currentTime = start; }
        v.play().catch(() => {});
      }, { once: true });
      v.addEventListener('playing', () => v.classList.add('ready'), { once: true });
      v.addEventListener('timeupdate', () => { if (start && v.currentTime > start + 8) v.currentTime = start; });
      wrap.appendChild(v);
      vid = v;
    }, 600);
  });
  content.addEventListener('mouseout', (e) => {
    const wrap = e.target.closest('.video-card .thumb-wrap');
    if (!wrap || wrap.contains(e.relatedTarget)) return;
    stop();
  });
  content.addEventListener('click', stop, true);
  window.addEventListener('hashchange', stop);
}

// ---------- shortcuts cheat-sheet ----------
const SHORTCUTS = [
  ['Player', [
    [['Space', 'K'], 'Play / pause'],
    [['J'], 'Back 10 seconds'],
    [['L'], 'Forward 10 seconds'],
    [['←', '→'], 'Back / forward 5 seconds'],
    [['↑', '↓'], 'Volume up / down'],
    [['M'], 'Mute'],
    [['F'], 'Fullscreen'],
    [['0', '…', '9'], 'Jump to 0% … 90%'],
    [['Home', 'End'], 'Go to start / end'],
    [[',', '.'], 'Previous / next frame (paused)'],
    [['<', '>'], 'Slower / faster'],
    [['O'], 'Loop on / off'],
    [['I'], 'Picture-in-picture'],
    [['B'], 'Bookmark this moment'],
    [['N'], 'Next recommended video'],
  ]],
  ['Everywhere', [
    [['R'], 'Random video'],
    [['/'], 'Focus search'],
    [['?'], 'Show / hide this list'],
    [['Esc'], 'Close dialogs'],
  ]],
];

function toggleShortcuts() {
  const m = $('#shortcutsModal');
  if (!m.classList.contains('hidden')) return closeModal('shortcutsModal');
  $('#shortcutsBody').innerHTML = SHORTCUTS.map(([title, rows]) => `
    <div class="sc-section"><h4>${title}</h4>
      ${rows.map(([keys, desc]) => `<div class="sc-row"><span>${desc}</span><span>${keys.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span></div>`).join('')}
    </div>`).join('');
  openModal('shortcutsModal');
}
// ---------- resizable sidebar ----------
const SIDEBAR_W_KEY = 'meowtube-sidebar-w';
function bindSidebarResize() {
  const sidebar = $('#sidebar');
  const handle = document.createElement('div');
  handle.id = 'sidebarResizer';
  handle.title = 'Drag to resize · double-click to reset';
  sidebar.after(handle);

  const MIN = 180, MAX = 480, DEF = 240;
  const clamp = (w) => Math.max(MIN, Math.min(MAX, w));
  const saved = () => clamp(Number(localStorage.getItem(SIDEBAR_W_KEY)) || DEF);
  const sync = () => {
    const collapsed = sidebar.classList.contains('collapsed');
    sidebar.style.width = collapsed ? '' : saved() + 'px';
    handle.classList.toggle('hidden', collapsed);
  };
  sync();
  $('#menuBtn').addEventListener('click', () => setTimeout(sync, 0));

  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const left = sidebar.getBoundingClientRect().left;
    const move = (ev) => { sidebar.style.width = clamp(ev.clientX - left) + 'px'; };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
      localStorage.setItem(SIDEBAR_W_KEY, String(Math.round(clamp(sidebar.getBoundingClientRect().width))));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => {
    localStorage.setItem(SIDEBAR_W_KEY, String(DEF));
    sync();
  });
}
// ====================================================================
//  v11: grid size, accent color, theater, A-B repeat, mini player
// ====================================================================
IC.theater = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 6H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm0 10H5V8h14z"/></svg>';

// ---------- settings: card size + accent ----------
const GRID_KEY = 'meowtube-grid-min';
const ACCENT_KEY = 'meowtube-accent';
const DEFAULT_GRID = 260;
const DEFAULT_ACCENT = '#ff0033';
const applyGridSize = (px) => document.documentElement.style.setProperty('--card-min', px + 'px');
function applyAccent(c) {
  const root = document.documentElement;
  root.style.setProperty('--red', c);
  const m = /^#?([0-9a-f]{6})$/i.exec(String(c || ''));
  if (!m) return;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const mix = (v) => Math.min(255, v + 34);
  root.style.setProperty('--accent-soft', `rgba(${r},${g},${b},.14)`);
  root.style.setProperty('--red-2', `rgb(${mix(r)},${mix(g)},${mix(b)})`);
}

const NO_ANIM_KEY = 'meowtube-no-anim';
function applyNoAnim(on) {
  document.body.classList.toggle('no-anim', !!on);
  $('#animToggle')?.classList.toggle('on', !!on);
  localStorage.setItem(NO_ANIM_KEY, on ? '1' : '0');
}

function markAccentSwatch() {
  const cur = (document.querySelector('#accentColor')?.value || '').toLowerCase();
  $$('#accentSwatches .swatch').forEach((s) => s.classList.toggle('on', s.dataset.accent.toLowerCase() === cur));
}

function bindAppearanceExtras() {
  const grid = $('#gridSize');
  const acc = $('#accentColor');
  const gv = Number(localStorage.getItem(GRID_KEY)) || DEFAULT_GRID;
  const av = localStorage.getItem(ACCENT_KEY) || DEFAULT_ACCENT;
  grid.value = gv; acc.value = av;
  applyGridSize(gv); applyAccent(av); markAccentSwatch();
  applyNoAnim(localStorage.getItem(NO_ANIM_KEY) === '1');

  grid.addEventListener('input', () => {
    applyGridSize(grid.value);
    localStorage.setItem(GRID_KEY, grid.value);
  });
  acc.addEventListener('input', () => {
    applyAccent(acc.value);
    localStorage.setItem(ACCENT_KEY, acc.value);
    markAccentSwatch();
  });
  $$('#accentSwatches .swatch').forEach((s) => s.addEventListener('click', () => {
    acc.value = s.dataset.accent;
    applyAccent(acc.value);
    localStorage.setItem(ACCENT_KEY, acc.value);
    markAccentSwatch();
  }));
  $('#gridReset').addEventListener('click', () => {
    grid.value = DEFAULT_GRID; applyGridSize(DEFAULT_GRID);
    localStorage.setItem(GRID_KEY, String(DEFAULT_GRID));
  });
  const resetAccent = $('#accentReset');
  if (resetAccent) resetAccent.addEventListener('click', () => {
    acc.value = DEFAULT_ACCENT; applyAccent(DEFAULT_ACCENT);
    localStorage.setItem(ACCENT_KEY, DEFAULT_ACCENT);
    markAccentSwatch();
  });
  $('#animToggle')?.addEventListener('click', () => applyNoAnim(!document.body.classList.contains('no-anim')));

  // Discord Rich Presence on/off (stored on the server, data/settings.json → discordRpc)
  const rpcBtn = $('#rpcToggle');
  if (rpcBtn) {
    api('/settings').then((s) => rpcBtn.classList.toggle('on', s.discordRpc !== false)).catch(() => {});
    rpcBtn.addEventListener('click', async () => {
      const on = !rpcBtn.classList.contains('on');
      rpcBtn.classList.toggle('on', on);
      try {
        await api('/settings/pref', { method: 'POST', body: JSON.stringify({ key: 'discordRpc', value: on }) });
        if (!on) await api('/presence', { method: 'POST', body: JSON.stringify({ id: null }) }).catch(() => {});
        toast(on ? 'Discord Rich Presence enabled' : 'Discord Rich Presence disabled');
      } catch (e) {
        rpcBtn.classList.toggle('on', !on);
        toast('Could not save: ' + e.message);
      }
    });
  }
}

// ---------- theater mode ----------
const THEATER_KEY = 'meowtube-theater';
function toggleTheater() {
  const layout = $('.watch-layout');
  if (!layout) return;
  const on = !layout.classList.contains('theater');
  localStorage.setItem(THEATER_KEY, on ? '1' : '0');
  layout.classList.toggle('theater', on);
  const b = $('#theaterBtn');
  if (b) b.classList.toggle('on', on);
}

// ---------- A-B repeat ----------
let abA = null, abB = null;
const onWatchPage = () => !!(player && player.isConnected && !player.closest('#miniPlayer') && $('.watch-layout'));

function cycleAB() {
  if (!onWatchPage()) return;
  const b = $('#abBtn');
  if (abA == null) {
    abA = player.currentTime; abB = null;
    b.textContent = 'A→'; b.classList.add('on');
    toast(`A set at ${fmtT(abA)} — press again to set B`);
  } else if (abB == null) {
    if (player.currentTime <= abA + 0.5) return toast('Choose B after A');
    abB = player.currentTime;
    b.textContent = 'A-B';
    player.currentTime = abA;
    toast(`Looping ${fmtT(abA)} → ${fmtT(abB)}`);
  } else {
    abA = abB = null;
    b.textContent = 'A-B'; b.classList.remove('on');
    toast('A-B repeat off');
  }
}

function bindWatchExtras() {
  const layout = $('.watch-layout');
  if (!layout || !player) return;
  // theater
  const on = localStorage.getItem(THEATER_KEY) === '1';
  layout.classList.toggle('theater', on);
  const tBtn = $('#theaterBtn');
  if (tBtn) { tBtn.classList.toggle('on', on); tBtn.addEventListener('click', toggleTheater); }
  // A-B
  abA = abB = null;
  const abBtn = $('#abBtn');
  if (abBtn) abBtn.addEventListener('click', cycleAB);
  player.addEventListener('timeupdate', () => {
    if (abA != null && abB != null && player.currentTime >= abB) player.currentTime = abA;
  });
}

// ---------- mini player ----------
let miniEl = null, miniId = null;

function openMiniFromPlayer() {
  if (!(player && player.isConnected && watchId)) return;
  if (player.closest('#miniPlayer') || player.paused || player.ended) return;
  const v = player;
  const title = ($('.watch-info h1') || {}).textContent || '';
  closeMini();
  miniEl = document.createElement('div');
  miniEl.id = 'miniPlayer';
  miniEl.innerHTML = `<div class="mini-bar"><span class="mini-title"></span>
    <button class="icon-btn mini-open" title="Back to video">⤢</button>
    <button class="icon-btn mini-close" title="Close">✕</button></div>`;
  miniEl.querySelector('.mini-title').textContent = title;
  document.body.appendChild(miniEl);
  miniEl.insertBefore(v, miniEl.firstChild); // moving keeps it playing
  v.controls = true;
  miniId = watchId;
}

function closeMini() {
  if (!miniEl) return;
  const v = miniEl.querySelector('video');
  if (v) v.pause();
  miniEl.remove();
  miniEl = null;
  miniId = null;
}

function bindExtras() {
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && t.matches && t.matches('input, textarea, select')) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 't' && $('.watch-layout')) toggleTheater();
    else if (k === 'x' && onWatchPage()) cycleAB();
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('.mini-close')) closeMini();
    else if (e.target.closest('.mini-open') && miniEl) {
      const t = Math.floor(player ? player.currentTime : 0);
      location.hash = `#/watch/${miniId}/${t}`;
    }
  });
}
// ---------- library checker ----------
const VIDEO_RE = /\.(mp4|m4v|webm|mkv|mov|avi|ogv|ts|flv|3gp|wmv|mpg|mpeg)$/i;
const normName = (s) =>
  String(s || '').toLowerCase().replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function bindChecker() {
  const fileIn = $('#checkFiles');
  const dirIn = $('#checkDir');
  $('#checkFilesBtn').addEventListener('click', () => fileIn.click());
  $('#checkDirBtn').addEventListener('click', () => dirIn.click());

  const run = async (e) => {
    const files = [...e.target.files].filter((f) => (f.type || '').startsWith('video/') || VIDEO_RE.test(f.name));
    e.target.value = '';
    if (!files.length) return toast('No video files selected');

    const vids = await refreshVideos();
    const bySize = new Map();
    const byName = new Map();
    for (const v of vids) {
      if (!bySize.has(v.size)) bySize.set(v.size, []);
      bySize.get(v.size).push(v);
      const k = normName(v.title);
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(v);
    }

    const exists = [], maybe = [], missing = [];
    for (const f of files) {
      const n = normName(f.name);
      const sameSize = bySize.get(f.size) || [];
      if (sameSize.length) {
        const hit = sameSize.find((v) => normName(v.title) === n) || sameSize[0];
        exists.push({ f, v: hit });
        continue;
      }
      const sameName = n ? byName.get(n) : null;
      if (sameName && sameName.length) maybe.push({ f, v: sameName[0] });
      else missing.push({ f });
    }
    const byFile = (a, b) => a.f.name.localeCompare(b.f.name);
    [exists, maybe, missing].forEach((l) => l.sort(byFile));

    const row = (r, note) => `
      <div class="chk-row">
        <span class="chk-name">${esc(r.f.webkitRelativePath || r.f.name)}</span>
        <span class="chk-meta">${fmtBytes(r.f.size)}${note ? `<br>${note}` : ''}</span>
      </div>`;
    const link = (v) => `<a href="#/watch/${v.id}" data-chk-link>${esc(v.title)}</a>`;
    const section = (title, list, render, extra = '') => list.length
      ? `<div class="chk-sec"><h4><span>${title} (${list.length})</span>${extra}</h4>
           <div class="chk-list">${list.map(render).join('')}</div></div>`
      : '';

    $('#checkBody').innerHTML = `
      <div class="chk-summary">
        <span class="chk-pill">${files.length} checked</span>
        <span class="chk-pill ok">✓ ${exists.length} in library</span>
        ${maybe.length ? `<span class="chk-pill maybe">? ${maybe.length} maybe</span>` : ''}
        <span class="chk-pill miss">✕ ${missing.length} not in library</span>
      </div>
      ${section('Not in library', missing, (r) => row(r), missing.length ? '<button class="chip" id="chkCopy">Copy names</button>' : '')}
      ${section('Maybe in library (same name, different size)', maybe, (r) => row(r, link(r.v)))}
      ${section('Already in library', exists, (r) => row(r, link(r.v)))}`;

    const copy = $('#chkCopy');
    if (copy) copy.addEventListener('click', () => {
      navigator.clipboard.writeText(missing.map((r) => r.f.name).join('\n'))
        .then(() => toast('Copied'))
        .catch(() => toast('Copy failed'));
    });
    $('#checkBody').addEventListener('click', (ev) => {
      if (ev.target.closest('[data-chk-link]')) closeModal('checkModal');
    });

    closeModal('settingsModal');
    setTimeout(() => openModal('checkModal'), 170);
  };

  fileIn.addEventListener('change', run);
  dirIn.addEventListener('change', run);
}
function sendPresence(id) {
  fetch('/api/presence', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      position: player ? player.currentTime : 0,
      paused: player ? player.paused : true,
    }),
  }).catch(() => {});
}
// ---------- init ----------
async function init() {
  applyTheme(currentTheme);
  applyFont(currentFont);
  loadAppearance();
  bindModals();
  bindUpload();
  bindDownload();
  bindSettings();
  bindChecker();
  bindEditForm();
  bindBulkForm();
  bindPlaylistModal();
  bindSelectToolbar();
  bindGlobal();
  bindHotkeys();
  bindHoverPreview();
  bindCategoryDrag();
  bindSidebarResize();
  bindAppearanceExtras();
  bindExtras();
  $('#randomBtn').addEventListener('click', playRandomVideo);
  $('#shortcutsBtn').addEventListener('click', () => { closeModal('settingsModal'); setTimeout(toggleShortcuts, 170); });

  $('#searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#searchInput').value.trim();
    if (!q) return;
    const target = '#/search/' + encodeURIComponent(q);
    if (location.hash === target) route();
    else location.hash = target;
  });

  $('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('collapsed'));

  await refreshPlaylists();
  await refreshPresets();
  await refreshCategories();
  renderSidebarPlaylists();
  renderSidebarCategories();
  populatePresetSelect();
  populateAllCategorySelects();
  renderPresets();
  updateSubBadge();
  route();
  window.addEventListener('hashchange', route);

  setInterval(() => { refreshVideos().then(refreshWatchedMap).then(updateSidebarCounts).catch(() => {}); updateSubBadge().catch(() => {}); }, 30000);
}

init();