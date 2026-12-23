const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited with code ${code}: ${stderr.slice(0, 400)}`));
    });
  });
}

async function hasFfmpeg() {
  try {
    await run('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
}

// Returns { duration, width, height } or null.
async function probe(file) {
  try {
    const { stdout } = await run('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'format=duration:stream=width,height',
      '-of', 'json',
      file,
    ]);
    const info = JSON.parse(stdout);
    const s = (info.streams || [])[0] || {};
    return {
      duration: parseFloat(info.format?.duration) || 0,
      width: s.width || 0,
      height: s.height || 0,
    };
  } catch {
    return null;
  }
}

// Extracts a preview frame to a JPEG next to the video.
async function makeThumbnail(videoFile, duration) {
  const thumbsPath = videoFile + '.thumb.jpg';
  const t = (duration || 10) * 0.12;
  try {
    await run('ffmpeg', [
      '-y', '-ss', String(t), '-i', videoFile,
      '-frames:v', '1', '-q:v', '4', '-vf', 'scale=640:-2',
      thumbsPath,
    ]);
    return path.basename(thumbsPath);
  } catch {
    return null;
  }
}

const SPRITE_FRAME_W = 320;
const SPRITE_COLS = 5;
const SPRITE_MAX = 60; // ~1 minute of frames per 5s interval

// Generates a tiled preview-sprite sheet for the seek bar.
// Returns { sprite, interval, cols, rows, frameW, frameH, count } or null.
async function makeSprite(videoFile, duration) {
  const dur = duration || 0;
  if (dur <= 0 || dur > 7200) return null; // skip >2h videos to avoid long full decodes
  const interval = Math.max(1, Math.ceil(dur / SPRITE_MAX));
  const count = Math.min(SPRITE_MAX, Math.ceil(dur / interval));
  const cols = SPRITE_COLS;
  const rows = Math.ceil(count / cols);
  const spritePath = videoFile + '.sprite.jpg';
  try {
    await run('ffmpeg', [
      '-y', '-i', videoFile,
      '-vf', `fps=1/${interval},scale=${SPRITE_FRAME_W}:-2,tile=${cols}x${rows}`,
      '-frames:v', '1', '-q:v', '5',
      spritePath,
    ]);
    const info = await probe(spritePath);
    if (!info || !info.width || !info.height) return null;
    const frameH = Math.round(info.height / rows);
    return {
      sprite: path.basename(spritePath),
      interval,
      cols,
      rows,
      frameW: SPRITE_FRAME_W,
      frameH,
      count,
    };
  } catch {
    try { fs.unlinkSync(spritePath); } catch {}
    return null;
  }
}

module.exports = { hasFfmpeg, probe, makeThumbnail, makeSprite };
