const express = require('express');
const multer = require('multer');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile } = require('node:child_process');

const storage = require('./lib/storage');
const media = require('./lib/media');
const dl = require('./lib/downloader');
const presence = require('./lib/presence');

const app = express();
const PORT = process.env.PORT || (process.pkg ? 0 : 8080);

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.post('/api/presence', (req, res) => {
  const { id, position, paused } = req.body || {};
  const v = id && storage.getVideo(id);
  if (!v || storage.getSettings().discordRpc === false) { presence.clear(); return res.json({ ok: true }); }
  presence.setWatching({
    title: v.title, channel: v.channel,
    position, duration: v.duration, paused: !!paused,
  });
  res.json({ ok: true });
});
// Takes a snapshot of the Discord Rich Presence state + last error (see data/presence.log)
app.get('/api/presence/status', (req, res) => res.json(presence.getStatus()));

// temp staging dir for uploads, then moved into library
const STAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'localtube-'));
const upload = multer({
  storage: multer.diskStorage({
    destination: STAGE,
    filename: (req, file, cb) =>
      cb(null, crypto.randomBytes(8).toString('hex') + path.extname(file.originalname)),
  }),
  limits: { fileSize: 20 * 1024 * 1024 * 1024 },
});

const safeName = (s) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();

const VIDEO_EXT = new Set([
  '.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi', '.ogv', '.ts', '.flv', '.3gp', '.wmv', '.mpg', '.mpeg',
]);
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo',
  '.ogv': 'video/ogg', '.ts': 'video/mp2t', '.flv': 'video/x-flv',
  '.3gp': 'video/3gpp', '.wmv': 'video/x-ms-wmv', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg',
};
const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] || 'video/mp4';

// ---------- videos ----------
app.get('/api/videos', (req, res) => {
  const { q, channel, category } = req.query;
  let list = q ? storage.searchVideos(q) : storage.listVideos();
  if (channel) list = list.filter((v) => v.channel === channel);
  if (category) list = list.filter((v) => v.category === category);
  res.json(list);
});

app.get('/api/videos/:id', (req, res) => {
  const v = storage.getVideo(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  res.json(v);
});

app.delete('/api/videos/:id', (req, res) => {
  const v = storage.deleteVideo(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  const base = path.join(storage.LIBRARY_DIR, v.fileName);
  const dir = path.dirname(base);
  try { fs.unlinkSync(base + '.thumb.jpg'); } catch {}
  try { fs.unlinkSync(base + '.sprite.jpg'); } catch {}
  try {
    const baseName = path.basename(base);
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(baseName + '.custom')) {
        try { fs.unlinkSync(path.join(dir, f)); } catch {}
      }
    }
  } catch {}
  try { fs.unlinkSync(base); } catch {}
  res.json({ ok: true });
});

app.put('/api/videos/bulk', (req, res) => {
  const { ids, fields } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No video ids' });
  const out = storage.bulkUpdateVideos(ids, fields || {});
  res.json({ updated: out.length });
});

app.post('/api/videos/bulk/watched', (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No video ids' });
  const out = storage.bulkMarkWatched(ids);
  res.json({ updated: out.length });
});

app.post('/api/videos/bulk/unwatched', (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No video ids' });
  const updated = storage.bulkMarkUnwatched(ids);
  res.json({ updated });
});

app.post('/api/videos/:id/views', (req, res) => {
  const v = storage.touchViews(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  res.json({ views: v.views });
});

app.post('/api/videos/:id/markwatched', (req, res) => {
  const entry = storage.markWatched(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Not found' });
  res.json(entry);
});

app.post('/api/videos/:id/like', (req, res) => {
  const v = storage.likeVideo(req.params.id, req.body.kind);
  if (!v) return res.status(404).json({ error: 'Not found' });
  res.json({ likes: v.likes, dislikes: v.dislikes });
});

// ---------- comments ----------
app.get('/api/videos/:id/comments', (req, res) => {
  res.json(storage.listComments(req.params.id));
});

app.post('/api/videos/:id/comments', (req, res) => {
  const c = storage.addComment(req.params.id, req.body.author, req.body.text);
  if (!c) return res.status(400).json({ error: 'Video not found or empty comment' });
  res.json(c);
});

app.post('/api/videos/:id/comments/:cid/like', (req, res) => {
  const c = storage.likeComment(req.params.id, req.params.cid);
  if (!c) return res.status(404).json({ error: 'Comment not found' });
  res.json({ likes: c.likes });
});

app.delete('/api/videos/:id/comments/:cid', (req, res) => {
  const r = storage.deleteComment(req.params.id, req.params.cid);
  if (!r) return res.status(404).json({ error: 'Comment not found' });
  res.json(r);
});

// ---------- subscription badges ----------
app.get('/api/subs/new', (req, res) => res.json(storage.subNewCounts()));

app.post('/api/subs/seen', (req, res) => {
  res.json({ lastSeen: storage.markSubsSeen() });
});

// ---------- backup ----------
app.get('/api/backup', (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="meowtube-backup.json"');
  res.setHeader('Content-Type', 'application/json');
  res.send(JSON.stringify(storage.dumpAll(), null, 2));
});

app.put('/api/videos/:id', (req, res) => {
  const v = storage.updateVideo(req.params.id, req.body || {});
  if (!v) return res.status(404).json({ error: 'Not found' });
  res.json(v);
});
// open the video's folder in Explorer with the file selected (this PC only)
const LOCAL_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

app.post('/api/videos/:id/reveal', (req, res) => {
  if (!LOCAL_IPS.has(req.socket.remoteAddress)) return res.status(403).json({ error: 'Works on the PC only' });
  if (process.platform !== 'win32') return res.status(400).json({ error: 'Windows only' });
  const v = storage.getVideo(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  const file = path.join(storage.LIBRARY_DIR, v.fileName);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'File missing' });

  // verbatim args: the folder path has spaces, and explorer needs the quotes after /select,
  const child = require('node:child_process').spawn('explorer.exe', [`/select,"${file}"`], {
    windowsVerbatimArguments: true,
  });
  child.on('error', (e) => console.error('reveal error:', e.message));
  res.json({ ok: true });
});
// streaming with Range support (express sendFile handles it)
app.get('/api/stream/:id', (req, res) => {
  const v = storage.getVideo(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  const file = path.join(storage.LIBRARY_DIR, v.fileName);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'File missing' });
  res.setHeader('Content-Type', mimeFor(v.fileName));
  res.sendFile(file, { acceptRanges: true, maxAge: 0 });
});

app.get('/api/thumb/:id', (req, res) => {
  const v = storage.getVideo(req.params.id);
  if (!v || !v.thumbnail) return res.status(404).end();
  const file = path.join(storage.LIBRARY_DIR, v.thumbnail);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file, { maxAge: 3600_000 });
});

app.get('/api/sprite/:id', (req, res) => {
  const v = storage.getVideo(req.params.id);
  if (!v || !v.sprite || !v.sprite.sprite) return res.status(404).end();
  const file = path.join(storage.LIBRARY_DIR, v.sprite.sprite);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file, { maxAge: 3600_000 });
});

app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    const isVideo =
      (req.file.mimetype || '').startsWith('video/') ||
      VIDEO_EXT.has(path.extname(req.file.originalname).toLowerCase());
    if (!isVideo) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Only video files are allowed' });
    }
        // ---- duplicate check: same title + same size + same duration (±1s) ----
    const dupTitle =
      safeName(req.body.title) ||
      path.basename(req.file.originalname, path.extname(req.file.originalname));
    const candidates = storage.findBySizeAndTitle(dupTitle, req.file.size);
    if (candidates.length) {
      const pinfo = await media.probe(req.file.path); // probe the staged file
      const dur = pinfo?.duration || 0;
      const dup = candidates.find((v) => Math.abs((v.duration || 0) - dur) <= 1);
      if (dup) {
        fs.unlinkSync(req.file.path); // discard the staged copy
        return res.json({ duplicate: true, title: dupTitle, existingId: dup.id });
      }
    }
    const ext = path.extname(req.file.filename);
    const base = crypto.randomBytes(8).toString('hex');
    const finalName = `${base}${ext}`;
    const category = safeName(req.body.category) || '';
    const targetDir = storage.ensureCategoryDir(category);
    const finalPath = path.join(targetDir, finalName);
    fs.copyFileSync(req.file.path, finalPath);
    fs.unlinkSync(req.file.path);

    const info = await media.probe(finalPath);
    const thumbBase = await media.makeThumbnail(finalPath, info?.duration);
    const spriteInfo = await media.makeSprite(finalPath, info?.duration);
    const relFolder = path.relative(storage.LIBRARY_DIR, targetDir);
    const thumbName = thumbBase ? path.join(relFolder, thumbBase) : null;
    if (spriteInfo && spriteInfo.sprite) spriteInfo.sprite = path.join(relFolder, spriteInfo.sprite);

    const meta = {
      title: safeName(req.body.title) || path.basename(req.file.originalname, ext),
      description: req.body.description || '',
      channel: safeName(req.body.channel) || 'Meowlek',
      category: category,
      tags: (req.body.tags || '')
        .split(',')
        .map((t) => safeName(t).toLowerCase())
        .filter(Boolean),
      source: 'upload',
      sourceUrl: '',
      fileName: finalName,
      size: fs.statSync(finalPath).size,
      duration: info?.duration || 0,
      width: info?.width || 0,
      height: info?.height || 0,
      thumbnail: thumbName || null,
      sprite: spriteInfo,
    };
    const video = storage.addVideo(meta);
    res.json(video);
  } catch (e) {
    console.error('upload error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ---------- phone / LAN access ----------
let activePort = Number(PORT) || 0;

// LAN IPv4 addresses the phone can use to reach this server. Virtual adapters
// (Hyper-V, WSL, Docker, VPNs, ...) are pushed to the end so Wi-Fi / Ethernet comes first.
function lanAddresses() {
  const virtual = /(virtual|vmware|vbox|virtualbox|hyper-?v|vethernet|wsl|docker|tailscale|zerotier|wireguard|bluetooth|loopback|warp|\btap\b|\btun\b|vpn)/i;
  const seen = new Set();
  const out = [];
  try {
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const n of list || []) {
        const v4 = n.family === 'IPv4' || n.family === 4;
        if (!v4 || n.internal || !n.address) continue;
        if (/^169\.254\./.test(n.address)) continue; // link-local, not routable from the phone
        if (seen.has(n.address)) continue;
        seen.add(n.address);
        out.push({ name, address: n.address, virtual: virtual.test(name) });
      }
    }
  } catch {}
  out.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  const port = activePort || Number(PORT) || 3000;
  return out.map((a) => ({
    name: a.name,
    address: a.address,
    url: `http://${a.address}:${port}/`,
  }));
}

app.get('/api/lan', (req, res) => {
  const addresses = lanAddresses();
  const port = activePort || Number(PORT) || 3000;
  res.json({
    port,
    addresses,
    urls: addresses.map((a) => a.url),
    mdns: `http://meowtube.local:${port}/`,
  });
});

// ---------- downloads (yt-dlp) ----------
app.get('/api/capabilities', async (req, res) => {
  res.json({ ytdlp: await dl.hasYtDlp(), ffmpeg: await media.hasFfmpeg() });
});
const PICK_FOLDER_PS = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form',
  '$owner.TopMost = $true',
  '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$dlg.Description = 'Choose a download folder'",
  '$dlg.ShowNewFolderButton = $true',
  "if ($dlg.ShowDialog($owner) -eq 'OK') { Write-Output $dlg.SelectedPath }",
].join('; ');

app.post('/api/pick-folder', (req, res) => {
  if (process.platform !== 'win32') {
    return res.status(400).json({ error: 'The folder picker works on Windows only. Type the path instead.' });
  }
  execFile(
    'powershell',
    ['-NoProfile', '-STA', '-Command', PICK_FOLDER_PS],
    { windowsHide: true, timeout: 120000 },
    (err, stdout) => {
      if (err) return res.status(500).json({ error: 'Could not open the folder picker' });
      res.json({ path: String(stdout).replace(/^\uFEFF/, '').trim() });
    }
  );
});

app.post('/api/download', (req, res) => {
  const url = (req.body.url || '').trim();
  if (!/^https?:\/\/.+/.test(url)) return res.status(400).json({ error: 'Enter a valid URL' });
  const id = dl.startDownload(url, {
    quality: req.body.quality,
    addToLibrary: req.body.addToLibrary !== false,
    category: req.body.category,
    dest: req.body.dest,
  });
  res.json({ id, status: dl.getJob(id).status });
});

app.get('/api/download/:id', (req, res) => {
  const job = dl.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

app.delete('/api/download/:id', (req, res) => {
  const ok = dl.cancelDownload(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Job not found' });
  res.json({ ok: true });
});

app.post('/api/download/:id/finalize', async (req, res) => {
  const job = dl.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Download not finished' });
  if (job.registered) return res.json({ ok: true });
    if (job.toLibrary === false) return res.json({ ok: true, skipped: true });

  const file = job.file;
  const base = path.parse(file).name;
  const info = await media.probe(file);
  const fileDir = path.dirname(file);
  const relDir = path.relative(storage.LIBRARY_DIR, fileDir);

  let thumbName = null;
  try {
    if (job.info && job.info.thumb) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const r = await fetch(job.info.thumb, { signal: ctrl.signal });
      clearTimeout(timer);
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        const p = path.join(fileDir, base + '.thumb.jpg');
        fs.writeFileSync(p, buf);
        thumbName = path.relative(storage.LIBRARY_DIR, p);
      }
    }
  } catch {}
  if (!thumbName) {
    const t = await media.makeThumbnail(file, info?.duration);
    if (t) thumbName = path.relative(storage.LIBRARY_DIR, path.join(fileDir, t));
  }
  const spriteInfo = await media.makeSprite(file, info?.duration || job.info?.duration);
  if (spriteInfo && spriteInfo.sprite) spriteInfo.sprite = path.relative(storage.LIBRARY_DIR, path.join(fileDir, spriteInfo.sprite));

  const meta = {
    title: job.info?.title || safeName(job.fileName),
    description: '',
    channel: job.info?.channel || 'Downloaded',
    category: safeName(job.category || ''),
    tags: [],
    source: job.kind === 'spotify' ? 'spotify' : 'youtube',
    sourceUrl: job.url,
    fileName: path.relative(storage.LIBRARY_DIR, file),
    size: fs.statSync(file).size,
    duration: info?.duration || job.info?.duration || 0,
    width: info?.width || 0,
    height: info?.height || 0,
    thumbnail: thumbName || null,
    sprite: spriteInfo,
  };
  const video = storage.addVideo(meta);
  job.registered = true;
  res.json(video);
});

// ---------- history ----------
app.get('/api/history', (req, res) => res.json(storage.getHistory()));

app.post('/api/history', (req, res) => {
  const { videoId, position, duration } = req.body;
  const entry = storage.recordWatch(videoId, position || 0, duration || 0);
  if (!entry) return res.status(404).json({ error: 'Video not found' });
  res.json(entry);
});

app.delete('/api/history', (req, res) => {
  storage.clearHistory();
  res.json({ ok: true });
});

// ---------- playlists ----------
app.get('/api/playlists', (req, res) => res.json(storage.listPlaylists()));

app.post('/api/playlists', (req, res) => {
  const name = safeName(req.body.name);
  if (!name) return res.status(400).json({ error: 'Name required' });
  res.json(storage.createPlaylist(name));
});

app.get('/api/playlists/:id', (req, res) => {
  const p = storage.getPlaylist(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  res.json({ ...p, videos: p.items.map((id) => storage.getVideo(id)).filter(Boolean) });
});

app.delete('/api/playlists/:id', (req, res) => {
  const r = storage.deletePlaylist(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  res.json(r);
});

app.post('/api/playlists/:id/items', (req, res) => {
  const p = storage.addToPlaylist(req.params.id, req.body.videoId);
  if (!p) return res.status(404).json({ error: 'Playlist or video not found' });
  res.json(p);
});

app.delete('/api/playlists/:id/items/:videoId', (req, res) => {
  const p = storage.removeFromPlaylist(req.params.id, req.params.videoId);
  if (!p) return res.status(404).json({ error: 'Playlist not found' });
  res.json(p);
});

// ---------- channels ----------
app.get('/api/channels', (req, res) => res.json(storage.listChannels()));

app.post('/api/channels/:name/subscribe', (req, res) => {
  const c = storage.toggleSub(decodeURIComponent(req.params.name));
  res.json(c);
});

app.get('/api/channels/:name/videos', (req, res) => {
  const list = storage.listVideos().filter((v) => v.channel === decodeURIComponent(req.params.name));
  res.json(list);
});

// ---------- settings / media ----------
const MEDIA_NAME = /^[A-Za-z0-9._-]+$/;

app.get('/api/settings', (req, res) => res.json(storage.getSettings()));

// simple on/off preferences saved in data/settings.json
const PREF_KEYS = ['discordRpc'];
app.post('/api/settings/pref', (req, res) => {
  const { key, value } = req.body || {};
  if (!PREF_KEYS.includes(key)) return res.status(400).json({ error: 'Unknown preference' });
  storage.setSetting(key, !!value);
  res.json({ ok: true, [key]: !!value });
});

function saveImage(key, file, prefix) {
  if (!file.mimetype || !file.mimetype.startsWith('image/')) {
    try { fs.unlinkSync(file.path); } catch {}
    const err = new Error('Only image files are allowed');
    err.status = 400;
    throw err;
  }
  const ext = path.extname(file.filename) || '.png';
  const name = `${prefix}_${crypto.randomBytes(4).toString('hex')}${ext}`;
  const finalPath = path.join(storage.DATA_DIR, name);
  fs.copyFileSync(file.path, finalPath);
  fs.unlinkSync(file.path);
  const old = storage.getSettings()[key];
  if (old && old !== name) {
    try { fs.unlinkSync(path.join(storage.DATA_DIR, old)); } catch {}
  }
  storage.setSetting(key, name);
  return name;
}

app.post('/api/settings/avatar', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    res.json({ avatar: saveImage('avatar', req.file, 'avatar') });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/api/settings/background', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    res.json({ background: saveImage('background', req.file, 'background') });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.delete('/api/settings/:key', (req, res) => {
  const key = req.params.key;
  if (!['avatar', 'background', 'logo'].includes(key)) return res.status(400).json({ error: 'Bad key' });
  const old = storage.getSettings()[key];
  if (old) {
    try { fs.unlinkSync(path.join(storage.DATA_DIR, old)); } catch {}
  }
  storage.setSetting(key, null);
  res.json(storage.getSettings());
});

app.post('/api/settings/logo', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    res.json({ logo: saveImage('logo', req.file, 'logo') });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.get('/api/media/:name', (req, res) => {
  if (!MEDIA_NAME.test(req.params.name)) return res.status(400).end();
  const file = path.join(storage.DATA_DIR, req.params.name);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file, { maxAge: 3600_000 });
});

// ---------- custom thumbnails ----------
app.post('/api/videos/:id/thumbnail', upload.single('file'), (req, res) => {
  try {
    const v = storage.getVideo(req.params.id);
    if (!v) return res.status(404).json({ error: 'Video not found' });
    if (!req.file) return res.status(400).json({ error: 'No file' });
    if (!req.file.mimetype || !req.file.mimetype.startsWith('image/')) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Only image files are allowed' });
    }
    const ext = path.extname(req.file.filename) || '.jpg';
    const videoPath = path.join(storage.LIBRARY_DIR, v.fileName);
    const dir = path.dirname(videoPath);
    const baseName = path.basename(v.fileName);
    const customBase = `${baseName}.custom${ext}`;
    const finalPath = path.join(dir, customBase);
    const name = path.relative(storage.LIBRARY_DIR, finalPath);
    fs.copyFileSync(req.file.path, finalPath);
    fs.unlinkSync(req.file.path);
    // remove previous custom thumbnail
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f !== path.basename(finalPath) && f.startsWith(baseName + '.custom')) {
          try { fs.unlinkSync(path.join(dir, f)); } catch {}
        }
      }
    } catch {}
    storage.setVideoThumbnail(v.id, name);
    res.json(storage.getVideo(v.id));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.delete('/api/videos/:id/thumbnail', (req, res) => {
  const v = storage.getVideo(req.params.id);
  if (!v) return res.status(404).json({ error: 'Video not found' });
  if (v.thumbnail && v.thumbnail.startsWith(v.fileName + '.custom')) {
    try { fs.unlinkSync(path.join(storage.LIBRARY_DIR, v.thumbnail)); } catch {}
  }
  const auto = v.fileName + '.thumb.jpg';
  const autoPath = path.join(storage.LIBRARY_DIR, auto);
  storage.setVideoThumbnail(v.id, fs.existsSync(autoPath) ? auto : null);
  res.json(storage.getVideo(v.id));
});

// ---------- channel presets ----------
app.get('/api/channel-presets', (req, res) => res.json(storage.listChannelPresets()));

app.post('/api/channel-presets', (req, res) => {
  const presets = storage.addChannelPreset({
    name: req.body.name,
    description: req.body.description,
    tags: req.body.tags,
  });
  if (!presets) return res.status(400).json({ error: 'Name required' });
  res.json(presets);
});

app.delete('/api/channel-presets/:name', (req, res) => {
  res.json(storage.removeChannelPreset(decodeURIComponent(req.params.name)));
});

// ---------- categories ----------
app.get('/api/categories', (req, res) => res.json(storage.listCategories()));

app.post('/api/categories', (req, res) => {
  const list = storage.addCategory(req.body.name);
  if (!list) return res.status(400).json({ error: 'Name required' });
  res.json(list);
});

app.delete('/api/categories/:name', (req, res) => {
  res.json(storage.removeCategory(decodeURIComponent(req.params.name)));
});

app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large' });
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: err.message });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  const addr = server.address().port;
  activePort = addr;
  console.log(`Meowtube running at http://localhost:${addr}`);

  const { Bonjour } = require('bonjour-service');
  new Bonjour().publish({ name: 'meowtube', type: 'http', port: addr, host: 'meowtube.local' });

  if (process.pkg) {
    require('node:child_process').exec(`start "" "http://localhost:${addr}"`);
  }
});