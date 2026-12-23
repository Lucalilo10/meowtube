const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const LIBRARY_DIR = path.join(ROOT, 'library');

for (const dir of [DATA_DIR, LIBRARY_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function storeFile(name) {
  return path.join(DATA_DIR, name + '.json');
}

function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(storeFile(name), 'utf8'));
  } catch {
    return fallback;
  }
}

function save(name, data) {
  const file = storeFile(name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function uid() {
  return crypto.randomBytes(8).toString('hex');
}

const DEFAULT_CATEGORIES = [
  'Movies', 'Youtube Video', 'Anime',
];

const DB = {
  videos: load('videos', {}),
  playlists: load('playlists', []),
  history: load('history', []),
  subs: load('subs', []),
  settings: load('settings', {}),
  channelPresets: load('channelPresets', []),
  categories: load('categories', DEFAULT_CATEGORIES),
  series: load('series', []),
  comments: load('comments', {}),
};

function persist() {
  save('videos', DB.videos);
  save('playlists', DB.playlists);
  save('history', DB.history);
  save('subs', DB.subs);
  save('settings', DB.settings);
  save('channelPresets', DB.channelPresets);
  save('categories', DB.categories);
  save('series', DB.series);
  save('comments', DB.comments);
}

function nowISO() {
  return new Date().toISOString();
}

// ---- videos ----
function listVideos() {
  return Object.values(DB.videos).sort(
    (a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt)
  );
}

function getVideo(id) {
  return DB.videos[id] || null;
}
// Videos with the same title (case-insensitive) and exact same byte size.
function findBySizeAndTitle(title, size) {
  const t = String(title || '').trim().toLowerCase();
  return Object.values(DB.videos).filter(
    (v) => v.size === size && String(v.title || '').trim().toLowerCase() === t
  );
}
function addVideo(meta) {
  const id = uid();
  DB.videos[id] = { id, views: 0, likes: 0, dislikes: 0, uploadedAt: nowISO(), category: '', ...meta };
  persist();
  return DB.videos[id];
}

function touchViews(id) {
  const v = DB.videos[id];
  if (v) {
    v.views += 1;
    persist();
  }
  return v;
}

function likeVideo(id, kind) {
  const v = DB.videos[id];
  if (!v) return null;
  if (kind === 'like') {
    v.likes += 1;
  } else if (kind === 'dislike') {
    v.dislikes += 1;
  }
  persist();
  return v;
}

function deleteVideo(id) {
  const v = DB.videos[id];
  if (!v) return null;
  delete DB.videos[id];
  DB.history = DB.history.filter((h) => h.videoId !== id);
  for (const p of DB.playlists) {
    p.items = p.items.filter((i) => i !== id);
  }
  delete DB.comments[id];
  persist();
  return v;
}

function updateVideo(id, fields) {
  const v = DB.videos[id];
  if (!v) return null;
  for (const key of ['title', 'description', 'channel', 'category', 'series']) {
    if (fields[key] !== undefined) v[key] = String(fields[key]).trim();
  }
  if (fields.tags !== undefined) {
    v.tags = String(fields.tags)
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  }
  persist();
  return v;
}

function setVideoThumbnail(id, thumbnail) {
  const v = DB.videos[id];
  if (!v) return null;
  v.thumbnail = thumbnail || null;
  persist();
  return v;
}

function bulkUpdateVideos(ids, fields) {
  const out = [];
  for (const id of ids) {
    const v = updateVideo(id, fields);
    if (v) out.push(v);
  }
  return out;
}

// ---- categories ----
function listCategories() {
  return DB.categories;
}

function addCategory(name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  if (!DB.categories.includes(clean)) DB.categories.push(clean);
  persist();
  return DB.categories;
}

function removeCategory(name) {
  const clean = String(name || '').trim();
  DB.categories = DB.categories.filter((c) => c !== clean);
  for (const v of Object.values(DB.videos)) {
    if (v.category === clean) v.category = '';
  }
  persist();
  return DB.categories;
}

function markWatched(id) {
  const v = DB.videos[id];
  if (!v) return null;
  const dur = v.duration || 0;
  const entry = {
    videoId: id,
    position: dur,
    duration: dur,
    completed: true,
    watchedAt: nowISO(),
  };
  const idx = DB.history.findIndex((h) => h.videoId === id);
  if (idx === -1) DB.history.push(entry);
  else DB.history[idx] = entry;
  persist();
  return entry;
}

// ---- channel presets ----
function listChannelPresets() {
  return DB.channelPresets;
}

function addChannelPreset({ name, description = '', tags = '' }) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  DB.channelPresets = DB.channelPresets.filter((p) => p.name.toLowerCase() !== clean.toLowerCase());
  DB.channelPresets.push({
    name: clean,
    description: String(description || '').trim(),
    tags: String(tags || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .join(', '),
  });
  persist();
  return DB.channelPresets;
}

function removeChannelPreset(name) {
  DB.channelPresets = DB.channelPresets.filter((p) => p.name.toLowerCase() !== String(name || '').toLowerCase());
  persist();
  return DB.channelPresets;
}

// ---- categories ----
function listCategories() {
  return DB.categories;
}

function addCategory(name) {
  const clean = String(name || '').trim();
  if (!clean) return DB.categories;
  if (!DB.categories.some((c) => c.toLowerCase() === clean.toLowerCase())) DB.categories.push(clean);
  persist();
  return DB.categories;
}

function removeCategory(name) {
  const needle = String(name || '').toLowerCase();
  DB.categories = DB.categories.filter((c) => c.toLowerCase() !== needle);
  for (const v of Object.values(DB.videos)) {
    if (String(v.category || '').toLowerCase() === needle) v.category = '';
  }
  persist();
  return DB.categories;
}

function listSeries() {
  return DB.series;
}

function addSeries(name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  if (!DB.series.some((s) => s.toLowerCase() === clean.toLowerCase())) DB.series.push(clean);
  persist();
  return DB.series;
}

function removeSeries(name) {
  const needle = String(name || '').trim();
  if (!needle) return DB.series;
  DB.series = DB.series.filter((s) => s.toLowerCase() !== needle.toLowerCase());
  for (const v of Object.values(DB.videos)) {
    if (String(v.series || '').toLowerCase() === needle.toLowerCase()) v.series = '';
  }
  persist();
  return DB.series;
}

function searchVideos(q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return listVideos();
  return listVideos().filter((v) => {
    const hay = [v.title, v.description, v.channel, v.series || '', (v.tags || []).join(' ')]
      .join(' ')
      .toLowerCase();
    return needle
      .split(/\s+/)
      .every((part) => hay.includes(part));
  });
}

// ---- playlists ----
function listPlaylists() {
  return DB.playlists.map((p) => ({
    ...p,
    items: p.items.filter((id) => !!DB.videos[id]),
  }));
}

function getPlaylist(id) {
  return listPlaylists().find((p) => p.id === id) || null;
}

function createPlaylist(name) {
  const p = { id: uid(), name, createdAt: nowISO(), items: [] };
  DB.playlists.push(p);
  persist();
  return p;
}

function addToPlaylist(playlistId, videoId) {
  const p = DB.playlists.find((x) => x.id === playlistId);
  if (!p || !DB.videos[videoId]) return null;
  if (!p.items.includes(videoId)) p.items.push(videoId);
  persist();
  return getPlaylist(playlistId);
}

function removeFromPlaylist(playlistId, videoId) {
  const p = DB.playlists.find((x) => x.id === playlistId);
  if (!p) return null;
  p.items = p.items.filter((i) => i !== videoId);
  persist();
  return getPlaylist(playlistId);
}

function deletePlaylist(id) {
  const idx = DB.playlists.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  DB.playlists.splice(idx, 1);
  persist();
  return { ok: true };
}

// ---- history ----
function getHistory() {
  return DB.history
    .filter((h) => !!DB.videos[h.videoId])
    .map((h) => ({ ...h, video: DB.videos[h.videoId] }))
    .sort((a, b) => new Date(b.watchedAt) - new Date(a.watchedAt));
}

function getHistoryEntry(videoId) {
  return DB.history.find((h) => h.videoId === videoId) || null;
}

function recordWatch(videoId, position, duration) {
  const v = DB.videos[videoId];
  if (!v) return null;
  const dur = Math.max(0, duration > 0 ? duration : v.duration || 0);
  const pos = dur > 0 ? Math.max(0, Math.min(position || 0, dur - 0.5)) : 0;
  const entry = {
    videoId,
    position: pos,
    duration: dur,
    completed: dur > 0 && pos / dur > 0.92,
    watchedAt: nowISO(),
  };
  const idx = DB.history.findIndex((h) => h.videoId === videoId);
  if (idx === -1) DB.history.push(entry);
  else DB.history[idx] = entry;
  persist();
  return entry;
}

function clearHistory() {
  DB.history = [];
  persist();
}

function markWatched(videoId) {
  const v = DB.videos[videoId];
  if (!v) return null;
  const dur = Math.max(0, v.duration || 0);
  const entry = {
    videoId,
    position: Math.max(dur, 0.1),
    duration: dur,
    completed: true,
    watchedAt: nowISO(),
  };
  const idx = DB.history.findIndex((h) => h.videoId === videoId);
  if (idx === -1) DB.history.push(entry);
  else DB.history[idx] = entry;
  persist();
  return entry;
}

function bulkMarkWatched(ids) {
  const out = [];
  for (const id of ids) {
    const e = markWatched(id);
    if (e) out.push(e);
  }
  return out;
}

function bulkMarkUnwatched(ids) {
  const before = DB.history.length;
  DB.history = DB.history.filter((h) => !ids.includes(h.videoId));
  persist();
  return before - DB.history.length;
}

// ---- channels / subscriptions ----
function listChannels() {
  const byName = new Map();
  for (const v of Object.values(DB.videos)) {
    const name = v.channel || 'Unknown';
    if (!byName.has(name)) {
      byName.set(name, { name, videoCount: 0 });
    }
    byName.get(name).videoCount += 1;
  }
  return [...byName.values()].map((c) => ({
    ...c,
    subscribed: DB.subs.includes(c.name),
  }));
}

function getChannel(name) {
  return listChannels().find((c) => c.name === name) || null;
}

function toggleSub(name) {
  const idx = DB.subs.indexOf(name);
  if (idx === -1) DB.subs.push(name);
  else DB.subs.splice(idx, 1);
  persist();
  return listChannels().find((c) => c.name === name) || { name, subscribed: DB.subs.includes(name) };
}

// ---- comments ----
function listComments(videoId) {
  return (DB.comments[videoId] || [])
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function addComment(videoId, author, text) {
  if (!DB.videos[videoId]) return null;
  if (!DB.comments[videoId]) DB.comments[videoId] = [];
  const c = {
    id: uid(),
    author: String(author || 'Anonymous').trim().slice(0, 60) || 'Anonymous',
    text: String(text || '').trim().slice(0, 2000),
    likes: 0,
    createdAt: nowISO(),
  };
  if (!c.text) return null;
  DB.comments[videoId].push(c);
  persist();
  return c;
}

function likeComment(videoId, commentId) {
  const c = (DB.comments[videoId] || []).find((x) => x.id === commentId);
  if (!c) return null;
  c.likes += 1;
  persist();
  return c;
}

function deleteComment(videoId, commentId) {
  const list = DB.comments[videoId] || [];
  const idx = list.findIndex((x) => x.id === commentId);
  if (idx === -1) return null;
  list.splice(idx, 1);
  if (!list.length) delete DB.comments[videoId];
  persist();
  return { ok: true };
}

// ---- new-video badges for subscriptions ----
function subNewCounts() {
  const seen = new Date(DB.settings.subsLastSeen || 0).getTime();
  const byName = new Map(DB.subs.map((n) => [n, { name: n, count: 0 }]));
  for (const v of Object.values(DB.videos)) {
    const ch = byName.get(v.channel);
    if (ch && new Date(v.uploadedAt).getTime() > seen) ch.count += 1;
  }
  const channels = [...byName.values()].filter((c) => c.count > 0);
  return {
    total: channels.reduce((s, c) => s + c.count, 0),
    channels,
  };
}

function markSubsSeen() {
  DB.settings.subsLastSeen = nowISO();
  persist();
  return DB.settings.subsLastSeen;
}

// ---- full backup ----
function dumpAll() {
  return {
    videos: DB.videos,
    playlists: DB.playlists,
    history: DB.history,
    subs: DB.subs,
    settings: DB.settings,
    channelPresets: DB.channelPresets,
    categories: DB.categories,
    series: DB.series,
    comments: DB.comments,
    exportedAt: nowISO(),
  };
}

module.exports = {
  LIBRARY_DIR,
  DATA_DIR,
  ROOT,
  listVideos,
  getVideo,
  findBySizeAndTitle,
  addVideo,
  touchViews,
  likeVideo,
  deleteVideo,
  searchVideos,
  listPlaylists,
  getPlaylist,
  createPlaylist,
  addToPlaylist,
  removeFromPlaylist,
  deletePlaylist,
  getHistory,
  getHistoryEntry,
  recordWatch,
  clearHistory,
  listChannels,
  getChannel,
  toggleSub,
  updateVideo,
  setVideoThumbnail,
  bulkUpdateVideos,
  listCategories,
  addCategory,
  removeCategory,
  listSeries,
  addSeries,
  removeSeries,
  markWatched,
  listChannelPresets,
  addChannelPreset,
  removeChannelPreset,
  listComments,
  addComment,
  likeComment,
  deleteComment,
  subNewCounts,
  markSubsSeen,
  dumpAll,
  bulkMarkWatched,
  bulkMarkUnwatched,
  getSettings: () => ({ ...DB.settings }),
  setSetting: (key, value) => {
    DB.settings[key] = value;
    persist();
    return DB.settings;
  },
};
