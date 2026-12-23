// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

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
  const content = $('#content');
  setLoading(true);
  content.classList.add('page-leave');
  try {
    await refreshWatchedMap();
    if (page === '' || page === 'home') await renderHome();
    else if (page === 'watch') await renderWatch(rest[0]);
    else if (page === 'search') await renderSearch(rest[0] || '');
    else if (page === 'subscriptions') await renderSubscriptions();
    else if (page === 'history') await renderHistory();
    else if (page === 'playlists') await renderPlaylists();
    else if (page === 'playlist') await renderPlaylist(rest[0]);
    else if (page === 'channel') await renderChannel(rest[0]);
    else if (page === 'category') await renderCategory(rest[0]);
    else if (page === 'stats') await renderStats();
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
  setLoading(false);
  updateSelToolbar();
}

function setActiveSidebar(page) {
  const map = { home: 'home', subscriptions: 'subscriptions', history: 'history', playlists: 'playlists', stats: 'stats' };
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
  return `
  <div class="video-card${selCls}" data-id="${v.id}" style="animation-delay:${Math.min((opts.i || 0) * 40, 400)}ms">
    <a class="card-link" href="#/watch/${v.id}">
      <div class="thumb-wrap">
        ${thumbEl(v.id)}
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
async function renderHome() {
  const videos = sortVideos(await refreshVideos());
  const channels = await api('/channels');
  const subs = channels.filter((c) => c.subscribed).map((c) => c.name);
  const notLive = (v) => (v.category || '').trim().toLowerCase() !== 'live streams';
  const homeVideos = videos.filter(notLive);

  await refreshCategories();
  const chips = `<div class="cat-chips">${categories
    .filter(notLive)
    .map((c) => `<a class="cat-chip" href="#/category/${encodeURIComponent(c)}">${esc(c)}</a>`)
    .join('')}${sortSelectHTML()}</div>`;

  const rows = [chips];
  let i = 0;

  // continue watching
  const history = await api('/history');
  const inProgress = history
    .filter((h) => h.video && notLive(h.video) && !h.completed && h.duration > 10 && h.position > 5 && h.position < h.duration - 5)
    .slice(0, 8);
  if (inProgress.length) {
    rows.push(`<div class="shelf"><h2>Continue watching</h2><div class="video-grid">${inProgress
      .map((h) => cardHTML(h.video, { i: i++, progress: h.position / (h.duration || 1) }))
      .join('')}</div></div>`);
  }

  // Split videos into watched and unwatched
  const unwatchedVideos = homeVideos.filter((v) => !watchedMap.has(v.id));
  const watchedVideos = homeVideos.filter((v) => watchedMap.has(v.id));

  // Show subscription channels with unwatched videos only (or all if no unwatched)
  for (const name of subs) {
    const cv = homeVideos.filter((v) => v.channel === name).slice(0, 8);
    if (cv.length) {
      const unwatchedFromChannel = cv.filter((v) => !watchedMap.has(v.id));
      // Only show subscription shelf if there are unwatched videos from this channel
      if (unwatchedFromChannel.length > 0) {
        rows.push(`<div class="shelf"><h2>From ${esc(name)}</h2><div class="video-grid">${unwatchedFromChannel.map((v) => cardHTML(v, { i: i++ })).join('')}</div></div>`);
      }
    }
  }

  // Latest unwatched videos
  if (unwatchedVideos.length) {
    rows.push(`<h2 class="latest-h">Latest</h2>` + gridHTML(unwatchedVideos));
  }

  // Watched videos section at the end
  if (watchedVideos.length) {
    rows.push(`<div class="shelf watched-shelf"><h2>Watched videos</h2><div class="video-grid">${watchedVideos.map((v, idx) => cardHTML(v, { i: i + idx })).join('')}</div></div>`);
  }

  // If no videos at all
  if (!unwatchedVideos.length && !watchedVideos.length) {
    rows.push(`<div class="empty">No videos yet. Upload one or download from YouTube.</div>`);
  }

  $('#content').innerHTML = rows.join('');
  bindSortSelect();
}

// ---------- watch page (recommendations) ----------
let player = null;

function recommendFor(video, all) {
  const others = all.filter((v) => v.id !== video.id);
  const ranked = [
    ...others.filter((v) => v.channel === video.channel),
    ...others.filter((v) => v.channel !== video.channel),
  ].slice(0, 14);
  return ranked;
}

async function renderWatch(id) {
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
            <button class="p-btn p-speed" id="speedBtn" title="Playback speed">1x</button>
            <button class="p-btn" id="fsBtn" title="Fullscreen (f)">${IC.fullscreen}</button>
          </div>
        </div>
      </div>
      <div class="watch-info">
        <h1>${esc(video.title)}</h1>
        <div class="watch-meta-row">
          <div class="stat-line muted">${fmtViews(video.views)} views · ${timeAgo(video.uploadedAt)}${video.source === 'youtube' ? ` · downloaded from YouTube` : ''}</div>
          <div class="watch-actions">
            <div class="like-group">
              <button class="like-btn" data-like="like" title="Like">${ICLike(video.likes)}</button>
              <button class="like-btn" data-like="dislike" title="Dislike">${ICDislike(video.dislikes)}</button>
            </div>
            <button class="chip" id="saveBtn">${IC.save} Save</button>
            <button class="chip" id="editVideoBtn">${IC.edit} Edit</button>
            <button class="chip" id="markWatchedBtn" title="Mark this video as 100% watched">${IC.check} Watched</button>
            <button class="chip" id="deleteBtn">${IC.trash} Delete</button>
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
            </a>`).join('') : '<div class="muted small">No other videos yet</div>'}
        </div>
      </div>
    </aside>
  </div>`;

  setupPlayer(video, historyEntry);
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
  $('#markWatchedBtn').addEventListener('click', async () => {
    await api('/videos/' + video.id + '/markwatched', { method: 'POST' });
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

function ICLike(n) {
  return `<svg viewBox="0 0 24 24"><path fill="currentColor" d="M1 21h4V9H1zM23 10c0-1.1-.9-2-2-2h-6.3l.9-4.5c.1-.5-.1-1.1-.5-1.4-.4-.5-1-.7-1.5-.5L6 7.2V21h12l4-9z"/></svg><span>${fmtViews(n)}</span>`;
}
function ICDislike(n) {
  return `<svg viewBox="0 0 24 24"><path fill="currentColor" d="M23 3H19V15h4zM17 21L6 21v-13l1-1c1-1 2-1 3-1h2c4 0 5 2 6 7v1c0 1-.5 2-1.5 2H13l1 4c.2 1.3 0 2-1 2.5z"/></svg><span>${fmtViews(n)}</span>`;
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
async function renderHistory() {
  const history = await api('/history');
  if (!history.length) {
    $('#content').innerHTML = `<div class="empty">Nothing watched yet.</div>`;
    return;
  }
  $('#content').innerHTML = `
    <div class="page-title-row"><h2 class="page-title">History</h2>
    <button class="chip" id="clearHistoryBtn">Clear history</button></div>
    <div class="history-list">
      ${history.map((h) => `
        <a class="history-item" href="#/watch/${h.videoId}">
          <div class="h-thumb">${thumbEl(h.videoId)}<span class="dur">${fmtDuration(h.duration)}</span></div>
          <div class="h-info">
            <div class="card-title">${esc(h.video.title)}</div>
            <div class="muted">${esc(h.video.channel)}</div>
            <div class="muted small">${h.completed ? 'Watched' : `Watched ${Math.round((h.position / (h.duration || 1)) * 100)}%`} · ${timeAgo(h.watchedAt)}</div>
          </div>
        </a>`).join('')}
    </div>`;
  $('#clearHistoryBtn').addEventListener('click', async () => {
    await api('/history', { method: 'DELETE' });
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
    <h2 class="page-title">Stats</h2>
    ${cards}
    <div class="stat-grid">
      <div class="stat-panel"><h3>Top channels</h3>${channelRows}</div>
      <div class="stat-panel"><h3>Top categories</h3>${catRows}</div>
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
function bindModals() {
  $('#uploadBtn').addEventListener('click', async () => {
    await refreshCategories();
    populateAllCategorySelects();
    openModal('uploadModal');
  });
  $('#downloadBtn').addEventListener('click', () => openModal('downloadModal'));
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
        await new Promise((resolve, reject) => {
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
        uploaded++;
        bar.style.width = '0%';
      }
      toast(`Uploaded ${uploaded} video${uploaded > 1 ? 's' : ''}`);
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
  let pollId = null;
  let cancelled = false;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#downloadUrl').value.trim();
    const quality = $('input[name="quality"]:checked').value;
    try {
      const { id } = await api('/download', { method: 'POST', body: JSON.stringify({ url, quality }) });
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
      $('#downloadBar').style.width = (job.percent || 0) + '%';
      $('#downloadPct').textContent = job.status === 'downloading' ? `${Math.round(job.percent)}% — this can take a while for long videos` : job.status;
      if (job.status === 'done') {
        $('#downloadTitle').textContent = job.info?.title || 'Download complete';
        toast('Download complete, importing…');
        try {
          const video = await api('/download/' + id + '/finalize', { method: 'POST' });
          toast('Added "' + video.title + '" to your library');
          resetDownload();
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
    $('#downloadPct').textContent = '';
    form.classList.remove('hidden');
    form.reset();
    pollId = null;
    cancelled = false;
  }
}

// ---------- settings / theme / appearance ----------
let currentTheme = localStorage.getItem('meowlytube-theme') || 'dark';

const FONTS = [
  { name: 'Default', stack: "'Segoe UI', Roboto, Helvetica, Arial, sans-serif" },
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
function renderSidebarPlaylists() {
  const box = $('#playlistLinks');
  box.innerHTML = `<div class="side-title">Playlists</div>` + (playlists.length ? playlists
    .map((p) => `<a href="#/playlist/${p.id}"><span class="side-ico">${IC.playlist}</span><span>${esc(p.name)}</span></a>`)
    .join('') : '<div class="muted small side-empty">No playlists yet</div>');
}

function renderSidebarCategories() {
  const box = $('#categoryLinks');
  box.innerHTML = categories.length
    ? `<div class="side-title">Categories</div>` + categories
        .map((c) => `<a href="#/category/${encodeURIComponent(c)}"><span class="side-ico">${IC.category}</span><span>${esc(c)}</span></a>`)
        .join('')
    : '';
}

// ---------- global delegation ----------
function bindGlobal() {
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
    const k = e.key.toLowerCase();

    // --- player shortcuts (YouTube-style) ---
    if (player) {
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
      else if (k === ',') { if (player.paused) player.currentTime -= 1 / 30; }
      else if (k === '.') { if (player.paused) player.currentTime += 1 / 30; }
      else if (k === 'n') {
        const next = $('.rec-item');
        if (next) location.hash = next.getAttribute('href');
      }
    }
  });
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
  bindEditForm();
  bindBulkForm();
  bindPlaylistModal();
  bindSelectToolbar();
  bindGlobal();
  bindHotkeys();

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

  setInterval(() => { refreshVideos().catch(() => {}); updateSubBadge().catch(() => {}); }, 30000);
}

init();