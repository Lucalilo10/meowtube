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

function openModal(id) { $('#' + id).classList.remove('hidden'); }
function closeModal(id) { $('#' + id).classList.add('hidden'); }

// ---------- state ----------
let playlists = [];
let channelPresets = [];
let editingId = null;
let playlistTarget = null;
let allVideos = [];
let selectMode = false;
const selected = new Set();

async function refreshPlaylists() { playlists = await api('/playlists'); return playlists; }
async function refreshVideos() { allVideos = await api('/videos'); return allVideos; }
async function refreshPresets() { channelPresets = await api('/channel-presets'); return channelPresets; }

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
  try {
    if (page === '' || page === 'home') await renderHome();
    else if (page === 'watch') await renderWatch(rest[0]);
    else if (page === 'search') await renderSearch(rest[0] || '');
    else if (page === 'subscriptions') await renderSubscriptions();
    else if (page === 'history') await renderHistory();
    else if (page === 'playlists') await renderPlaylists();
    else if (page === 'playlist') await renderPlaylist(rest[0]);
    else if (page === 'channel') await renderChannel(rest[0]);
    else await renderHome();
  } catch (e) {
    content.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
  setActiveSidebar(page);
  setLoading(false);
  updateSelToolbar();
}

function setActiveSidebar(page) {
  const map = { home: 'home', subscriptions: 'subscriptions', history: 'history', playlists: 'playlists' };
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
};

const DEFAULT_LOGO_SVG = `<svg viewBox="0 0 24 24" width="30" height="30">
  <defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#20d3dc"/><stop offset="1" stop-color="#0097a9"/></linearGradient></defs>
  <rect width="24" height="24" rx="6" fill="url(#lg)"/>
  <path d="M4.5 13.5C4.5 8 7 5.5 12 5.5s7.5 2.5 7.5 8c0 3-1.8 5-4.5 5h-6c-2.7 0-4.5-2-4.5-5z" fill="#eafdfd"/>
  <path d="M5 14a7.5 7.5 0 0 1 14 0c-1.2-2.5-3.5-4-7-4s-5.8 1.5-7 4z" fill="#27d6df"/>
  <circle cx="9.6" cy="11.2" r="1.05" fill="#0b6f78"/>
  <circle cx="14.4" cy="11.2" r="1.05" fill="#0b6f78"/>
  <path d="M10.4 13.6c1.05.8 2.15.8 3.2 0" stroke="#0b6f78" stroke-width=".9" fill="none" stroke-linecap="round"/>
</svg>`;

const thumbEl = (id) =>
  `<img src="/api/thumb/${id}" loading="lazy" onerror="this.onerror=null;this.src='${thumbFallback(id)}'" alt=""/>`;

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
    const tags = $('#bulkTags').value.trim();
    const desc = $('#bulkDesc').value.trim();
    if (title) fields.title = title;
    if (channel) fields.channel = channel;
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
  return `
  <div class="video-card${selCls}" data-id="${v.id}" style="animation-delay:${Math.min((opts.i || 0) * 40, 400)}ms">
    <a class="card-link" href="#/watch/${v.id}">
      <div class="thumb-wrap">
        ${thumbEl(v.id)}
        <span class="dur">${fmtDuration(v.duration)}</span>
        <span class="select-check">${IC.check}</span>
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
  const videos = await refreshVideos();
  const channels = await api('/channels');
  const subs = channels.filter((c) => c.subscribed).map((c) => c.name);

  const rows = [];
  let i = 0;
  for (const name of subs) {
    const cv = videos.filter((v) => v.channel === name).slice(0, 8);
    if (cv.length) {
      rows.push(`<div class="shelf"><h2>From ${esc(name)}</h2><div class="video-grid">${cv.map((v) => cardHTML(v, { i: i++ })).join('')}</div></div>`);
    }
  }
  rows.push(`<h2 class="latest-h">Latest</h2>` + gridHTML(videos));
  $('#content').innerHTML = rows.join('');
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
      <video id="player" controls playsinline preload="metadata" src="/api/stream/${id}"></video>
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
            <button class="chip" id="deleteBtn">${IC.trash} Delete</button>
          </div>
        </div>
        <div class="channel-row">
          <div class="av big">${esc((video.channel || '?')[0].toUpperCase())}</div>
          <div class="channel-name">${esc(video.channel)}<div class="muted small">${video.source === 'youtube' ? 'Imported' : 'Uploaded'}</div></div>
          <button class="sub-btn" id="subBtn" data-name="${esc(video.channel)}"></button>
        </div>
        <div class="description">${esc(video.description) || '<span class="muted">No description</span>'}</div>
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
  player.addEventListener('timeupdate', () => {
    const p = player.currentTime;
    if (Math.floor(p) % 5 === 0) {
      api('/history', { method: 'POST', body: JSON.stringify({ videoId: video.id, position: p, duration: player.duration || video.duration }) }).catch(() => {});
    }
  });
  player.addEventListener('ended', () => {
    api('/history', { method: 'POST', body: JSON.stringify({ videoId: video.id, position: player.duration, duration: player.duration }) }).catch(() => {});
  });

  if (historyEntry && historyEntry.position > 5 && !historyEntry.completed && (historyEntry.duration || 1) > 5 && historyEntry.position < (historyEntry.duration || 1) - 5) {
    player.currentTime = historyEntry.position;
    toast(`Resumed from ${fmtDuration(historyEntry.position)}`);
  }
}

// ---------- search ----------
async function renderSearch(q) {
  $('#searchInput').value = q;
  const results = await api('/videos?q=' + encodeURIComponent(q));
  $('#content').innerHTML = `
    <h2 class="page-title">Search results for "${esc(q)}"</h2>
    ${gridHTML(results)}`;
}

// ---------- subscriptions ----------
async function renderSubscriptions() {
  const channels = await api('/channels');
  const videos = await refreshVideos();
  const subs = channels.filter((c) => c.subscribed);
  if (!subs.length) {
    $('#content').innerHTML = `<div class="empty">Subscribe to channels to see their uploads here.<br/>Open any video and click <b>Subscribe</b>.</div>`;
    return;
  }
  const rows = subs.map((c) => {
    const cv = videos.filter((v) => v.channel === c.name);
    return `<div class="shelf">
      <h2><span class="av">${esc(c.name[0].toUpperCase())}</span> ${esc(c.name)} <span class="muted">· ${c.videoCount} videos</span></h2>
      <div class="video-grid">${cv.map((v, i) => cardHTML(v, { i })).join('')}</div>
    </div>`;
  });
  $('#content').innerHTML = rows.join('');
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
  $('#editTags').value = (video.tags || []).join(', ');
  $('#editDesc').value = video.description || '';
  $('#editThumbPreview').src = '/api/thumb/' + video.id + '?t=' + Date.now();
  $('#editThumbPreview').classList.remove('hidden');
  openModal('editModal');
}

function bindEditForm() {
  $('#editForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingId) return;
    await api('/videos/' + editingId, {
      method: 'PUT',
      body: JSON.stringify({
        title: $('#editTitle').value.trim() || 'Untitled',
        channel: $('#editChannel').value.trim() || 'Unknown',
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
  $('#uploadBtn').addEventListener('click', () => openModal('uploadModal'));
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
        const fd = new FormData();
        fd.append('file', f);
        fd.append('title', title);
        fd.append('channel', $('#uploadChannel').value);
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
  icon.innerHTML = name ? `<img src="/api/media/${name}" alt="logo" />` : DEFAULT_LOGO_SVG;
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
      $$('.modal:not(.hidden)').forEach((m) => m.classList.add('hidden'));
      if (selectMode) setSelectMode(false);
    }
    if (e.target.matches('input, textarea, select')) return;
    if (e.code === 'Space' && player && !e.repeat) {
      e.preventDefault();
      player.paused ? player.play() : player.pause();
    }
  });
}

// ---------- init ----------
async function init() {
  applyTheme(currentTheme);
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
  renderSidebarPlaylists();
  populatePresetSelect();
  renderPresets();
  route();
  window.addEventListener('hashchange', route);

  setInterval(() => refreshVideos().catch(() => {}), 30000);
}

init();