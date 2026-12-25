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
// Environment for child tools. Windows exposes PATH as "Path" in process.env, so a
// plain spread would leave two keys ("Path" + our "PATH") and the child could end up
// with a PATH without ffmpeg. Normalise everything to a single "PATH".
const CHILD_ENV = {};
for (const [k, v] of Object.entries(process.env)) {
  if (k.toLowerCase() !== 'path') CHILD_ENV[k] = v;
}
const ENV = {
  ...CHILD_ENV,
  PATH: process.env.PATH || process.env.Path || '',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1',
};
const OUTPUT_EXT = new Set(['mp4', 'mkv', 'webm', 'mp3']);

const uid = () => crypto.randomBytes(6).toString('hex');
const isCancelled = (job) => job.status === 'cancelled';
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripAnsi = (s) => String(s || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// ---------------------------------------------------------------- tool lookup
// The app is often started from a shortcut / Electron window, which may not see
// every folder in the user PATH (WinGet links, pip "Scripts", ...). So besides
// PATH we also look in the usual install locations, and allow overrides with
// MEOWTUBE_YTDLP / MEOWTUBE_SPOTDL / MEOWTUBE_JS_RUNTIME.

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

// Expands '*' wildcards in a path ("C:\Users\x\AppData\Roaming\Python\Python*\Scripts").
function expandPath(pattern) {
  if (!pattern || !pattern.includes('*')) return [pattern];
  const root = path.parse(pattern).root;
  const segs = pattern.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let cur = [root];
  for (const seg of segs) {
    const next = [];
    for (const base of cur) {
      if (seg.includes('*')) {
        const re = new RegExp('^' + seg.split('*').map(escapeRegExp).join('.*') + '$', process.platform === 'win32' ? 'i' : '');
        try {
          for (const name of fs.readdirSync(base)) if (re.test(name)) next.push(path.join(base, name));
        } catch {}
      } else {
        next.push(path.join(base, seg));
      }
    }
    cur = next;
  }
  return cur;
}

function toolSearchDirs() {
  const dirs = [];
  if (process.platform === 'win32') {
    const home = os.homedir();
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const fixed = [
      path.join(local, 'Microsoft', 'WinGet', 'Links'),
      path.join(local, 'Programs', 'yt-dlp'),
      path.join(roaming, 'Python', 'Scripts'),
      path.join(home, 'scoop', 'shims'),
      path.join(process.env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin'),
      path.join(home, '.spotdl'),
      path.join(home, '.deno', 'bin'),
    ];
    const wild = [
      path.join(roaming, 'Python', 'Python*', 'Scripts'),
      path.join(local, 'Programs', 'Python', 'Python*', 'Scripts'),
      path.join(local, 'Programs', 'Python', 'Python*'),
      path.join(pf, 'Python*', 'Scripts'),
      path.join(pf, 'Python*'),
      path.join(pf86, 'Python*', 'Scripts'),
      path.join(pf86, 'Python*'),
      path.join(local, 'Programs', 'nodejs'),
    ];
    dirs.push(...fixed, ...wild.flatMap(expandPath));
  }
  dirs.push(...String(ENV.PATH || process.env.PATH || '').split(path.delimiter).filter(Boolean));
  return [...new Set(dirs)];
}

function findTool(names) {
  const list = Array.isArray(names) ? names : [names];
  for (const dir of toolSearchDirs()) {
    for (const n of list) {
      const p = path.join(dir, n);
      if (isFile(p)) return p;
    }
  }
  return null;
}

let ytDlpCmd = null;
async function resolveYtDlp() {
  if (ytDlpCmd) return ytDlpCmd;
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const tries = [];
  const override = String(process.env.MEOWTUBE_YTDLP || '').trim();
  if (override) tries.push(override);
  const hit = findTool(exe);
  if (hit) tries.push(hit);
  tries.push('yt-dlp');
  for (const cmd of [...new Set(tries)]) {
    try {
      if ((await runProc(cmd, ['--version'])).code === 0) return (ytDlpCmd = cmd);
    } catch {}
  }
  throw new Error('yt-dlp was not found. Install it with:  winget install yt-dlp   (then restart Meowtube)');
}

let spotdlCmd = null;
async function resolveSpotdl() {
  if (spotdlCmd) return spotdlCmd;
  const exe = process.platform === 'win32' ? 'spotdl.exe' : 'spotdl';
  const py = process.platform === 'win32' ? ['python.exe'] : ['python3', 'python'];
  const tries = [];
  const override = String(process.env.MEOWTUBE_SPOTDL || '').trim();
  if (override) tries.push({ cmd: override, pre: [] });
  const hit = findTool(exe);
  if (hit) tries.push({ cmd: hit, pre: [] });
  tries.push({ cmd: 'spotdl', pre: [] });
  const pyHit = findTool(py);
  if (pyHit) tries.push({ cmd: pyHit, pre: ['-m', 'spotdl'] });
  tries.push({ cmd: 'python', pre: ['-m', 'spotdl'] });
  tries.push({ cmd: 'py', pre: ['-m', 'spotdl'] });
  const seen = new Set();
  for (const t of tries) {
    const key = t.cmd + ' ' + t.pre.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const r = await runProc(t.cmd, [...t.pre, '--version']);
      if (r.code === 0) return (spotdlCmd = t);
    } catch {}
  }
  throw new Error('spotdl not found. Install it with:  pip install spotdl   then run:  spotdl --download-ffmpeg');
}

// Python interpreter that has the spotdl package installed (used by spotify_meta.py).
let spotdlPython; // undefined = not checked yet, null = none found, { cmd, pre } = found
async function resolveSpotdlPython() {
  if (spotdlPython !== undefined) return spotdlPython;
  const tries = [];
  try {
    const sp = await resolveSpotdl();
    if (sp && !/spotdl(\.exe)?$/i.test(path.basename(sp.cmd))) tries.push({ cmd: sp.cmd, pre: [] });
  } catch {}
  const names = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  const hit = findTool(names);
  if (hit) tries.push({ cmd: hit, pre: [] });
  tries.push({ cmd: 'python', pre: [] }, { cmd: 'py', pre: ['-3'] });
  const seen = new Set();
  for (const t of tries) {
    const key = t.cmd + ' ' + t.pre.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const r = await runProc(t.cmd, [...t.pre, '-c', 'import spotdl']);
      if (r.code === 0) return (spotdlPython = t);
    } catch {}
  }
  return (spotdlPython = null);
}

// Newer yt-dlp needs a JavaScript runtime to solve YouTube's "n" challenge.
// Deno is the officially supported one (yt-dlp recommends it; spotdl bundles it in
// ~/.spotdl/deno.exe via `spotdl --download-deno`). Node works as a fallback.
let jsRuntime; // undefined = not checked yet, null = none found, string = name
function resolveJsRuntime() {
  if (jsRuntime !== undefined) return jsRuntime;
  const override = String(process.env.MEOWTUBE_JS_RUNTIME || '').trim();
  const want = override || 'auto';
  const win = process.platform === 'win32';
  const denoHit = want === 'auto' || want === 'deno' ? findTool(win ? 'deno.exe' : 'deno') : null;
  const nodeHit = want === 'auto' || want === 'node' ? findTool(win ? 'node.exe' : 'node') : null;
  const pick = denoHit ? { name: 'deno', path: denoHit }
    : nodeHit ? { name: 'node', path: nodeHit } : null;
  if (pick) {
    // make sure the child processes (yt-dlp / spotdl -> yt-dlp module) can find it too
    const dir = path.dirname(pick.path);
    const has = String(ENV.PATH || '').split(path.delimiter).some((d) => d.toLowerCase() === dir.toLowerCase());
    if (!has) ENV.PATH = dir + path.delimiter + (ENV.PATH || '');
    return (jsRuntime = pick.name);
  }
  return (jsRuntime = null);
}

async function hasYtDlp() {
  try { await resolveYtDlp(); return true; } catch { return false; }
}
async function hasSpotdl() {
  try { await resolveSpotdl(); return true; } catch { return false; }
}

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
  if (host === 'open.spotify.com' || host === 'spotify.link' || host === 'spoti.fi') return 'spotify';
  if (host === 'youtube.com' && u.pathname === '/playlist') return 'youtube-playlist';
  return 'youtube-video'; // youtube.com, youtu.be, or any other site yt-dlp can handle
}

// yt-dlp options shared by every call: enable the JS runtime for YouTube challenges
function ytDlpArgs() {
  const rt = resolveJsRuntime();
  return rt ? ['--js-runtimes', rt] : [];
}

// ---------------------------------------------------------------- building the item list
// An "item" = one file to download:
// { source, url, title, channel, duration, thumb, [songUrl] }

async function youtubeSingle(job) {
  const yt = await resolveYtDlp();
  job.stage = 'Reading video info…';
  const r = await runProc(yt, [...ytDlpArgs(), '--no-playlist', '-J', '--skip-download', '--no-warnings', job.url], { job });
  if (r.code !== 0) throw new Error(ytError(r.stderr, 'yt-dlp could not read this link'));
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
  const yt = await resolveYtDlp();
  job.stage = 'Reading playlist info…';
  const r = await runProc(yt, [...ytDlpArgs(), '--flat-playlist', '-J', '--no-warnings', job.url], { job });
  if (r.code !== 0) throw new Error(ytError(r.stderr, 'yt-dlp could not read this playlist'));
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

// Fast path: read the track list with spotdl's Spotify parser (spotify_meta.py).
// `spotdl save` re-fetches every track/artist on Spotify, which is very slow or
// fails on large playlists; the helper skips that step and returns in seconds.
async function spotifyMetaFast(job) {
  const py = await resolveSpotdlPython();
  if (!py) return null;
  const script = path.join(__dirname, 'spotify_meta.py');
  if (!isFile(script)) return null;
  job.stage = 'Reading Spotify info…';
  const r = await runProc(py.cmd, [...py.pre, script, job.url], { job, cwd: os.tmpdir() });
  if (isCancelled(job)) return null;
  const marker = '###MEOWSPOTIFY###';
  const at = (r.stdout || '').lastIndexOf(marker);
  if (at < 0) return null;
  let data;
  try { data = JSON.parse(r.stdout.slice(at + marker.length).trim()); } catch { return null; }
  if (data.error) throw new Error(data.error);
  if (!Array.isArray(data.items) || !data.items.length) throw new Error('No songs found at this Spotify link');
  return {
    listTitle: data.listTitle || null,
    items: data.items.map((s) => ({
      source: 'spotify',
      url: s.url,
      songUrl: s.url,
      title: s.title || 'Untitled',
      channel: s.channel || 'Spotify',
      duration: s.duration || 0,
      thumb: s.thumb || null,
    })),
  };
}

// Reads the track list from Spotify (via spotdl) without downloading audio yet.
async function spotifyList(job) {
  try {
    const fast = await spotifyMetaFast(job);
    if (fast) return fast;
  } catch (e) {
    if (/no songs|empty|private|invalid/i.test(e.message || '')) throw e;
    // fall through to the classic spotdl save path on unexpected helper errors
  }
  const sp = await resolveSpotdl();
  resolveJsRuntime();
  const tmp = path.join(os.tmpdir(), `meowtube_${job.id}.spotdl`);
  job.stage = 'Reading Spotify info…';
  try {
    // --lyrics with no providers disables spotdl's slow lyrics lookups for every track
    const r = await runProc(sp.cmd, [...sp.pre, 'save', job.url, '--save-file', tmp, '--lyrics'], { job, cwd: os.tmpdir() });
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

// Friendlier error text for yt-dlp / spotdl failures
function ytError(text, fallback) {
  const raw = String(text || '');
  if (/Sign in to confirm|not a bot|cookies/i.test(raw)) {
    return 'YouTube asked for a sign-in / bot check. Update yt-dlp (winget upgrade yt-dlp) or try again later.';
  }
  if (/Deno|JavaScript runtime|n challenge|js-runtimes/i.test(raw)) {
    return 'YouTube needs the Deno JavaScript runtime to decrypt this video. Run this once in a terminal:  spotdl --download-deno  (and update yt-dlp)';
  }
  return errText(raw, fallback);
}

async function downloadYoutube(job, item, index, quality) {
  const yt = await resolveYtDlp();
  const out = path.join(item.dir, item.base).replace(/%/g, '%%');
  const args = [...ytDlpArgs(), '--no-playlist', '--newline', '--progress', '-o', out + '.%(ext)s'];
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

  job.stage = null;
  const r = await runProc(yt, args, {
    job,
    onLine: (line) => {
      const t = line.trim();
      if (/^\[Merger\]|^\[ExtractAudio\]|^\[EmbedThumbnail\]|^\[ThumbnailsConvertor\]/.test(t)) {
        job.stage = 'Finishing (merging audio + video)…';
        setProgress(job, index, 0.97);
        return;
      }
      const p = t.startsWith('[download]') && parseProgress(t);
      if (p) { job.stage = null; setProgress(job, index, p.percent / 100); }
    },
  });
  if (isCancelled(job)) return null;
  if (r.code !== 0) throw new Error(ytError(r.stderr, 'yt-dlp failed'));
  try {
    return findOutput(item.dir, item.base);
  } catch {
    throw new Error(ytError(r.stderr, 'yt-dlp finished but no file was created'));
  }
}

// Reads spotdl's progress lines ("Artist - Title: Downloading", "1/1 complete", ...)
function trackSpotdlStage(job, index, line, state) {
  const m = line.match(/^(.+?):\s+(Searching for song|Getting audio meta|Downloading|Embedding metadata|Done|.*(?:Error|error).*)$/);
  if (m) {
    const title = m[1].trim();
    const step = m[2];
    state.title = title;
    if (step === 'Searching for song') { job.stage = `${title}: finding on YouTube…`; setProgress(job, index, 0.05); }
    else if (step === 'Getting audio meta') { job.stage = `${title}: reading audio info…`; setProgress(job, index, 0.12); }
    else if (step === 'Downloading') { job.stage = `${title}: downloading audio…`; setProgress(job, index, 0.35); }
    else if (step === 'Embedding metadata') { job.stage = `${title}: embedding tags and cover…`; setProgress(job, index, 0.9); }
    else if (step === 'Done') { job.stage = `${title}: done`; setProgress(job, index, 1); }
    return;
  }
  const c = line.match(/(\d+)\/(\d+)\s+complete/);
  if (c) { job.stage = `${state.title || 'Track'}: finishing…`; setProgress(job, index, 0.97); }
}

async function downloadSpotify(job, item, index) {
  const sp = await resolveSpotdl();
  resolveJsRuntime();
  const out = path.join(item.dir, item.base) + '.{output-ext}';
  // --lyrics (no providers) disables lyrics lookups; the library doesn't use them
  const baseArgs = [...sp.pre, 'download', item.songUrl, '--output', out, '--format', 'mp3', '--simple-tui', '--lyrics'];
  const rt = resolveJsRuntime();
  const rtArgs = rt ? ['--yt-dlp-args', `--js-runtimes ${rt}`] : [];

  const runOnce = async (extra) => {
    let text = '';
    const r = await runProc(sp.cmd, [...baseArgs, ...extra], {
      job,
      cwd: os.tmpdir(),
      onLine: (line) => {
        const t = stripAnsi(line).replace(/\s+$/, '');
        if (!t.trim()) return;
        text = (text + '\n' + t).slice(-4000);
        trackSpotdlStage(job, index, t.trim(), state);
      },
    });
    return { ...r, text };
  };

  const state = { title: item.title || 'Track' };
  job.stage = `${state.title}: starting spotdl…`;
  let r = await runOnce(rtArgs);
  if (isCancelled(job)) return null;
  try { return findOutput(item.dir, item.base); } catch {}

  // older spotdl releases do not know --yt-dlp-args → run again without it
  if (rtArgs.length && /unrecognized arguments|--yt-dlp-args/i.test(r.text + r.stderr + r.stdout)) {
    r = await runOnce([]);
    if (isCancelled(job)) return null;
    try { return findOutput(item.dir, item.base); } catch {}
  }

  // one quiet retry: YouTube/bot-check hiccups are often transient
  const firstErr = ytError(r.stderr + '\n' + r.stdout, '');
  if (!/not found/i.test(firstErr)) {
    job.stage = `${state.title}: retrying…`;
    await new Promise((res) => setTimeout(res, 1500));
    if (isCancelled(job)) return null;
    r = await runOnce(rtArgs);
    if (isCancelled(job)) return null;
    try { return findOutput(item.dir, item.base); } catch {}
  }

  const tail = r.text.split(/\r?\n/).slice(-8).join('\n');
  throw new Error(ytError(r.stderr + '\n' + tail, `spotdl could not download "${item.title}"`));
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
  const fileDir = path.dirname(file);
  const relDir = path.relative(LIB, fileDir);

  let thumb = null;
  if (item.thumb) {
    const tPath = path.join(fileDir, base + '.thumb.jpg');
    thumb = await fetchThumb(item.thumb, tPath);
    if (thumb) thumb = path.relative(LIB, path.join(fileDir, thumb));
  }
  if (!thumb) {
    const t = await media.makeThumbnail(file, info?.duration);
    if (t) thumb = path.relative(LIB, path.join(fileDir, t));
  }
  const sprite = isAudio ? null : await media.makeSprite(file, info?.duration || item.duration);
  if (sprite && sprite.sprite) sprite.sprite = path.relative(LIB, path.join(fileDir, sprite.sprite));

  storage.addVideo({
    title: item.title,
    description: '',
    channel: item.channel || 'Downloaded',
    category: job.category || '',
    tags: [],
    source: item.source,
    sourceUrl: item.url,
    fileName: path.relative(LIB, file),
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
  let baseDir = LIB;
  if (job.toLibrary) {
    const folder = storage.folderForCategory ? storage.folderForCategory(job.category) : '';
    if (folder) {
      baseDir = path.join(LIB, folder);
      try { fs.mkdirSync(baseDir, { recursive: true }); } catch {}
    }
  }
  const outDir = job.toLibrary ? baseDir : job.saveDir;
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
      cleanupPartials(job); // remove .part / temp leftovers of the failed item
    }
  }
  if (isCancelled(job)) return;
  job.stage = null;

  if (!held) {
    cleanupPartials(job);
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
  else {
    const msg = `${job.failed} of ${job.total} item${job.total > 1 ? 's' : ''} could not be downloaded`;
    job.warning = job.warning ? `${job.warning}; ${msg}` : msg;
  }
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
    status: 'starting', stage: 'Starting…', percent: 0, info: null, error: null,
    kind: null, listTitle: null, total: 0, current: 0, failed: 0, items: [],
    toLibrary, saveDir, copyDir: toLibrary ? saveDir : null, category, saved: 0, warning: null,
  };
  jobs.set(id, job);
  runJob(job, opts).catch((e) => {
    if (isCancelled(job)) return;
    job.stage = null;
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
    stage: j.stage || null,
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
      const finished = item.file ? path.basename(item.file).toLowerCase() : null;
      for (const f of fs.readdirSync(item.dir)) {
        if (!re.test(f)) continue;
        // keep the final file of a finished item (it gets registered by finalize), drop everything else
        if (finished && f.toLowerCase() === finished) continue;
        if (finished && /\.(thumb|sprite)\.jpg$/i.test(f)) continue;
        try { fs.unlinkSync(path.join(item.dir, f)); } catch {}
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