// lib/downloader.js
// Downloads from YouTube (video / playlist) and Spotify (track / playlist / album).
//   - YouTube  -> yt-dlp  (video MP4, or MP3 when quality === 'mp3')
//   - Spotify  -> spotdl  (always MP3; it finds each song on YouTube)
//
// Options (startDownload(url, opts)):
//   quality       '720' | 'best' | 'mp3'
//   addToLibrary  true (default) -> file goes in the Meowtube library
//                 false          -> file is only saved to `dest` (or the Downloads folder)
//   dest          folder path. With addToLibrary=true it gets an extra copy.
//   category      category for the library videos (only when addToLibrary=true)

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const storage = require('./storage');
const media = require('./media');

const LIB = storage.LIBRARY_DIR;
const DEFAULT_SAVE_DIR = path.join(os.homedir(), 'Downloads');
const jobs = new Map();
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
const OUTPUT_EXT = new Set(['mp4', 'mkv', 'webm', 'mp3']);

const uid = () => crypto.randomBytes(6).toString('hex');
const isCancelled = (job) => job.status === 'cancelled';
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------- process helpers

function killTree(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32') {
      // yt-dlp.exe / spotdl.exe can be launchers, so kill the whole tree
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      child.kill('SIGKILL');
    }
  } catch {}
}

// Runs a command. Resolves { code, stdout, stderr } (stderr = last ~1.5KB).
// Rejects only if the command can't be started.
function runProc(cmd, args, { job, onLine, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, env: ENV, cwd });
    if (job) job._child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let pending = '';

    child.stdout.on('data', (d) => {
      stdout += d;
      if (onLine) {
        pending += d;
        const parts = pending.split(/\r\n|\n|\r/);
        pending = parts.pop();
        parts.forEach(onLine);
      }
    });
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-1500);
    });
    child.on('error', (e) => {
      reject(e.code === 'ENOENT' ? new Error(`"${cmd}" was not found. Is it installed and in PATH?`) : e);
    });
    child.on('close', (code) => {
      if (job && job._child === child) job._child = null;
      if (onLine && pending) onLine(pending);
      resolve({ code, stdout, stderr });
    });
  });
}

function errText(text, fallback) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).reverse();
  const hit = lines.find((l) => /error|failed|not found/i.test(l)) || lines[0];
  return (hit || fallback).slice(0, 400);
}

//  [download]  42.3% of  35.20MiB at  2.40MiB/s ETA 00:05
function parseProgress(line) {
  const m = line.match(/(\d+(?:\.\d+)?)%\s+of\s+([\d.]+\s*\w+)/);
  return m ? { percent: parseFloat(m[1]), size: m[2] } : null;
}

// ---------------------------------------------------------------- link detection

function detect(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'open.spotify.com') return 'spotify';
  if (host === 'youtube.com' && u.pathname === '/playlist') return 'youtube-playlist';
  return 'youtube-video'; // youtube.com, youtu.be, or any other site yt-dlp can handle
}

// ---------------------------------------------------------------- tool availability

let spotdlCmd = null;
async function resolveSpotdl() {
  if (spotdlCmd) return spotdlCmd;
  const tries = [
    { cmd: 'spotdl', pre: [] },
    { cmd: 'python', pre: ['-m', 'spotdl'] },
    { cmd: 'py', pre: ['-m', 'spotdl'] },
  ];
  for (const t of tries) {
    try {
      const r = await runProc(t.cmd, [...t.pre, '--version']);
      if (r.code === 0) return (spotdlCmd = t);
    } catch {}
  }
  throw new Error('spotdl not found. Install it with:  pip install spotdl   then run:  spotdl --download-ffmpeg');
}

async function hasYtDlp() {
  try { return (await runProc('yt-dlp', ['--version'])).code === 0; } catch { return false; }
}
async function hasSpotdl() {
  try { await resolveSpotdl(); return true; } catch { return false; }
}

// ---------------------------------------------------------------- building the item list
// An "item" = one file to download:
// { source, url, title, channel, duration, thumb, [songUrl] }

async function youtubeSingle(job) {
  const r = await runProc('yt-dlp', ['--no-playlist', '-J', '--skip-download', '--no-warnings', job.url], { job });
  if (r.code !== 0) throw new Error(errText(r.stderr, 'yt-dlp could not read this link'));
  let info;
  try { info = JSON.parse(r.stdout); } catch { throw new Error('Could not parse yt-dlp output'); }
  return {
    listTitle: null,
    items: [{
      source: 'youtube',
      url: job.url,
      title: info.title || 'Untitled',
      channel: info.channel || info.uploader || 'Unknown',
      duration: info.duration || 0,
      thumb: info.thumbnail || null,
    }],
  };
}

async function youtubePlaylist(job) {
  const r = await runProc('yt-dlp', ['--flat-playlist', '-J', '--no-warnings', job.url], { job });
  if (r.code !== 0) throw new Error(errText(r.stderr, 'yt-dlp could not read this playlist'));
  let data;
  try { data = JSON.parse(r.stdout); } catch { throw new Error('Could not parse yt-dlp output'); }
  const entries = (data.entries || []).filter(
    (e) => e && e.id && !/^\[(private|deleted) video\]$/i.test(e.title || '')
  );
  if (!entries.length) throw new Error('Playlist is empty or private');
  return {
    listTitle: data.title || 'YouTube playlist',
    items: entries.map((e) => ({
      source: 'youtube',
      url: /^https?:\/\//.test(e.url || '') ? e.url : `https://www.youtube.com/watch?v=${e.id}`,
      title: e.title || e.id,
      channel: e.channel || e.uploader || data.channel || data.uploader || 'Unknown',
      duration: e.duration || 0,
      thumb: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
    })),
  };
}

// Reads the track list from Spotify (via spotdl) without downloading audio yet.
async function spotifyList(job) {
  const sp = await resolveSpotdl();
  const tmp = path.join(os.tmpdir(), `meowtube_${job.id}.spotdl`);
  try {
    const r = await runProc(sp.cmd, [...sp.pre, 'save', job.url, '--save-file', tmp], { job, cwd: os.tmpdir() });
    if (!fs.existsSync(tmp)) {
      const tail = r.stdout.split(/\r?\n/).slice(-6).join('\n');
      throw new Error(errText(r.stderr + '\n' + tail, 'spotdl could not read this Spotify link'));
    }
    const songs = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    if (!Array.isArray(songs) || !songs.length) throw new Error('No songs found at this Spotify link');
    return {
      listTitle: songs.length > 1 ? songs[0].list_name || 'Spotify playlist' : null,
      items: songs.map((s) => ({
        source: 'spotify',
        url: s.url,
        songUrl: s.url,
        title: s.name || 'Untitled',
        channel: s.artist || (s.artists || []).join(', ') || 'Spotify',
        duration: s.duration || 0,
        thumb: s.cover_url || null,
      })),
    };
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

// ---------------------------------------------------------------- file names / folders

// Readable file name (used when saving outside the library).
function safeFileBase(title, fallback) {
  const s = String(title || '')
    .replace(/[<>:"/\\|?*\x00-\x1f{}%]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/, '');
  return s || fallback;
}

// Picks a name that no existing file in `dir` (and no other item of this job) is using.
function pickBase(dir, wanted, used) {
  const clash = (b) => {
    if (used.has(b.toLowerCase())) return true;
    const prefix = b.toLowerCase() + '.';
    return fs.readdirSync(dir).some((f) => f.toLowerCase().startsWith(prefix));
  };
  let name = wanted;
  let n = 1;
  while (clash(name)) name = `${wanted} (${++n})`;
  used.add(name.toLowerCase());
  return name;
}

// In library mode with a chosen folder: also keep a readable copy there.
async function copyToFolder(job, item) {
  if (!job.copyDir) return;
  try {
    const ext = path.extname(item.file);
    const base = safeFileBase(item.title, path.parse(item.file).name);
    let target = path.join(job.copyDir, base + ext);
    for (let n = 2; fs.existsSync(target); n++) target = path.join(job.copyDir, `${base} (${n})${ext}`);
    await fs.promises.copyFile(item.file, target);
  } catch (e) {
    job.warning = `Could not copy to the chosen folder: ${e.message}`;
  }
}

// ---------------------------------------------------------------- downloading one item

function setProgress(job, index, fraction) {
  const f = Math.max(0, Math.min(1, fraction));
  job.percent = Math.min(99, ((index + f) / job.total) * 100);
}

// Output files are named <base>.<ext>, so find it by exact match.
function findOutput(dir, base) {
  const prefix = base + '.';
  const name = fs.readdirSync(dir).find(
    (f) => f.startsWith(prefix) && OUTPUT_EXT.has(f.slice(prefix.length).toLowerCase())
  );
  if (!name) throw new Error('Downloaded file not found');
  return path.join(dir, name);
}

async function downloadYoutube(job, item, index, quality) {
  const out = path.join(item.dir, item.base).replace(/%/g, '%%');
  const args = ['--no-playlist', '--newline', '--progress', '-o', out + '.%(ext)s'];
  if (quality === 'mp3') {
    args.push(
      '-x', '--audio-format', 'mp3', '--audio-quality', '0',
      '--embed-metadata', '--convert-thumbnails', 'jpg', '--embed-thumbnail'
    );
  } else {
    args.push(
      '-f',
      quality === 'best'
        ? 'bv*+ba/b'
        : 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[ext=mp4]/b',
      '--merge-output-format', 'mp4'
    );
  }
  args.push(item.url);

  const r = await runProc('yt-dlp', args, {
    job,
    onLine: (line) => {
      const p = line.startsWith('[download]') && parseProgress(line);
      if (p) setProgress(job, index, p.percent / 100);
    },
  });
  if (isCancelled(job)) return null;
  if (r.code !== 0) throw new Error(errText(r.stderr, 'yt-dlp failed'));
  return findOutput(item.dir, item.base);
}

async function downloadSpotify(job, item, index) {
  const sp = await resolveSpotdl();
  const out = path.join(item.dir, item.base) + '.{output-ext}';
  const r = await runProc(
    sp.cmd,
    [...sp.pre, 'download', item.songUrl, '--output', out, '--format', 'mp3', '--simple-tui'],
    { job, cwd: os.tmpdir() }
  );
  if (isCancelled(job)) return null;
  try {
    return findOutput(item.dir, item.base);
  } catch {
    const tail = r.stdout.split(/\r?\n/).slice(-6).join('\n');
    throw new Error(errText(r.stderr + '\n' + tail, `spotdl could not download "${item.title}"`));
  }
}

// ---------------------------------------------------------------- adding to the library
// Same steps as POST /api/download/:id/finalize in server.js.

async function fetchThumb(url, dest) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const r = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!r.ok) return null;
    fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
    return path.basename(dest);
  } catch {
    return null;
  }
}

async function registerItem(job, item) {
  const file = item.file;
  const base = path.parse(file).name;
  const isAudio = path.extname(file).toLowerCase() === '.mp3';
  const info = await media.probe(file);

  let thumb = null;
  if (item.thumb) thumb = await fetchThumb(item.thumb, path.join(LIB, base + '.thumb.jpg'));
  if (!thumb) thumb = await media.makeThumbnail(file, info?.duration);
  const sprite = isAudio ? null : await media.makeSprite(file, info?.duration || item.duration);

  storage.addVideo({
    title: item.title,
    description: '',
    channel: item.channel || 'Downloaded',
    category: job.category || '',
    tags: [],
    source: item.source,
    sourceUrl: item.url,
    fileName: path.basename(file),
    size: fs.statSync(file).size,
    duration: info?.duration || item.duration || 0,
    width: info?.width || 0,
    height: info?.height || 0,
    thumbnail: thumb || null,
    sprite,
  });
}

// ---------------------------------------------------------------- the job

async function runJob(job, opts) {
  job.kind = detect(job.url);
  if (!job.kind) throw new Error('Enter a valid URL');

  // check the chosen folder first, so a bad path fails fast
  if (job.saveDir) {
    if (!path.isAbsolute(job.saveDir)) throw new Error('Use a full folder path, for example D:\\Videos');
    job.saveDir = path.normalize(job.saveDir);
    if (job.copyDir) job.copyDir = job.saveDir;
    try {
      fs.mkdirSync(job.saveDir, { recursive: true });
      fs.accessSync(job.saveDir, fs.constants.W_OK);
    } catch (e) {
      throw new Error(`Cannot use the folder "${job.saveDir}": ${e.message}`);
    }
  }

  const list =
    job.kind === 'spotify' ? await spotifyList(job)
    : job.kind === 'youtube-playlist' ? await youtubePlaylist(job)
    : await youtubeSingle(job);
  if (isCancelled(job)) return;

  const items = list.items;
  const outDir = job.toLibrary ? LIB : job.saveDir;
  const used = new Set();
  items.forEach((it, i) => {
    it.dir = outDir;
    it.base = job.toLibrary
      ? `${it.source === 'spotify' ? 'sp' : 'yt'}_${job.id}_${i}`
      : pickBase(outDir, safeFileBase(it.title, `${it.source}_${job.id}_${i}`), used);
  });
  job.items = items;
  job.total = items.length;
  job.listTitle = list.listTitle;
  job.status = 'downloading';
  job.info = { title: list.listTitle || items[0].title, channel: items[0].channel, duration: 0, thumb: items[0].thumb };

  let held = null; // first successful item: used for the finalize step / job info
  for (let i = 0; i < items.length; i++) {
    if (isCancelled(job)) return;
    const item = items[i];
    job.current = i + 1;
    setProgress(job, i, 0);
    try {
      const file = item.source === 'spotify'
        ? await downloadSpotify(job, item, i)
        : await downloadYoutube(job, item, i, opts.quality);
      if (isCancelled(job) || !file) return;
      item.file = file;
      if (!held) held = item;

      if (job.toLibrary) {
        await copyToFolder(job, item);
        if (item !== held) {
          // the first item is registered later by server.js (finalize)
          await registerItem(job, item);
          item.registered = true;
        }
      } else {
        item.keep = true; // stays in the chosen folder, not added to Meowtube
      }
    } catch (e) {
      if (isCancelled(job)) return;
      job.failed += 1;
      job.error = e.message;
    }
  }
  if (isCancelled(job)) return;

  if (!held) {
    job.status = 'error';
    job.error = job.error || 'Nothing was downloaded';
    return;
  }
  job.saved = items.filter((it) => it.file).length;
  // finalize (server.js) reads job.info + job.file, so describe the first item
  job.info = { title: held.title, channel: held.channel, duration: held.duration || 0, thumb: held.thumb };
  job.file = held.file;
  job.fileName = path.basename(held.file);
  if (!job.failed) job.error = null;
  job.percent = 100;
  job.status = 'done';
}

function startDownload(url, opts = {}) {
  const id = uid();
  const toLibrary = opts.addToLibrary !== false;
  const rawDest = String(opts.dest || '').trim().replace(/^"+|"+$/g, '');
  const saveDir = rawDest || (toLibrary ? null : DEFAULT_SAVE_DIR);
  const wantedCat = String(opts.category || '').trim();
  const category = toLibrary && storage.listCategories().includes(wantedCat) ? wantedCat : '';

  const job = {
    id, url,
    status: 'starting', percent: 0, info: null, error: null,
    kind: null, listTitle: null, total: 0, current: 0, failed: 0, items: [],
    toLibrary, saveDir, copyDir: toLibrary ? saveDir : null, category, saved: 0, warning: null,
  };
  jobs.set(id, job);
  runJob(job, opts).catch((e) => {
    if (isCancelled(job)) return;
    job.status = 'error';
    job.error = e.message;
  });
  return id;
}

function getJob(id) {
  const j = jobs.get(id);
  if (!j) return null;
  return {
    id: j.id,
    url: j.url,
    status: j.status,
    percent: Math.round(j.percent),
    info: j.info,
    file: j.file || null,
    fileName: j.fileName || null,
    error: j.error,
    // extras for playlists + destination options
    kind: j.kind,
    listTitle: j.listTitle,
    current: j.current,
    total: j.total,
    failed: j.failed,
    toLibrary: j.toLibrary,
    saveDir: j.saveDir,
    category: j.category,
    saved: j.saved,
    warning: j.warning,
  };
}

function cleanupPartials(j) {
  for (const item of j.items) {
    if (item.registered || item.keep || !item.dir) continue; // finished files are kept
    try {
      const re = new RegExp(`^${escapeRegExp(item.base)}(\\.|$)`);
      for (const f of fs.readdirSync(item.dir)) {
        if (re.test(f)) {
          try { fs.unlinkSync(path.join(item.dir, f)); } catch {}
        }
      }
    } catch {}
  }
}

function cancelDownload(id) {
  const j = jobs.get(id);
  if (!j) return false;
  if (j.status === 'done' || j.status === 'error' || j.status === 'cancelled') return true;
  j.status = 'cancelled';
  killTree(j._child);
  cleanupPartials(j);
  setTimeout(() => cleanupPartials(j), 1500); // retry once the killed process released its files
  return true;
}

module.exports = { startDownload, getJob, cancelDownload, detect, hasYtDlp, hasSpotdl };