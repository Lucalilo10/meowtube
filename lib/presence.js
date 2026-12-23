'use strict';

// Discord Rich Presence ("Activity") for Meowtube.
//
// Important behaviour:
//  - Discord must be running as the DESKTOP app (not just the browser site) on this PC.
//  - @xhayper/discord-rpc has no automatic reconnect, so this module owns reconnecting.
//  - While something is being watched we keep a light timer alive that reconnects and/or
//    re-sends the activity, so starting Discord after Meowtube (or restarting Discord,
//    waking the PC from sleep, ...) does not leave the activity missing.
//  - Updates are coalesced and rate limited (Discord allows 5 activity updates / 20 s).
//  - Every attempt / failure is written to data/presence.log so problems are visible even
//    when the app runs without a console window (Electron / launcher).

const { Client } = require('@xhayper/discord-rpc');
const fs = require('node:fs');
const path = require('node:path');

const CLIENT_ID = '1571932378933239839'; // Discord application (Meowtube)
const ASSET_KEY = 'logo';                // Rich Presence art asset key (optional)

const UPDATE_GAP_MS = Number(process.env.MEOWTUBE_RPC_GAP) || 4000;      // min gap between SET_ACTIVITY
const KEEPALIVE_MS = Number(process.env.MEOWTUBE_RPC_KEEPALIVE) || 15000; // watch-dog while watching
const CONNECT_TIMEOUT_MS = 10000;
const SEND_TIMEOUT_MS = 10000;

let client = null;
let ready = false;
let connecting = null;

let desired = null;       // activity the player wants shown, or null
let sentKey = null;       // key of the activity Discord currently has from us
let lastSentAt = 0;
let missingAsset = false;
let pumpTimer = null;
let pumpDue = 0;
let pumping = false;
let keepAliveTimer = null;

const status = {
  state: 'idle',          // idle | connecting | ready | disconnected
  lastError: null,
  lastSentAt: 0,
  connectedAt: 0,
  sent: null,             // { title, channel, paused } currently shown in Discord
};

// ---------- logging ----------

let logFile = null;
let logFileChecked = false;
const logSeen = new Map();

function resolveLogFile() {
  if (logFileChecked) return logFile;
  logFileChecked = true;
  const base = process.pkg ? path.dirname(process.execPath) : path.join(__dirname, '..');
  try {
    const dir = path.join(base, 'data');
    fs.mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, 'presence.log');
  } catch {
    logFile = null;
  }
  return logFile;
}

function writeLine(line) {
  try { console.log(line); } catch {}
  try {
    const file = resolveLogFile();
    if (!file) return;
    try {
      if (fs.statSync(file).size > 128 * 1024) fs.truncateSync(file, 0);
    } catch {}
    fs.appendFileSync(file, line + '\r\n');
  } catch {}
}

// Logs a message; an identical message for the same key is suppressed for `everyMs`.
function log(msg, key = 'general', everyMs = 60000) {
  const now = Date.now();
  const prev = logSeen.get(key);
  if (everyMs > 0 && prev && prev.msg === msg && now - prev.at < everyMs) return;
  logSeen.set(key, { msg, at: now });
  writeLine(`[${new Date().toISOString()}] [presence] ${msg}`);
}

function errText(e) {
  if (!e) return 'unknown error';
  const msg = e.message || String(e);
  return e.code !== undefined && !msg ? `${msg} (code ${e.code})` : (e.code !== undefined ? `${msg} (code ${e.code})` : msg);
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error('request timed out')), ms); }),
  ]).finally(() => clearTimeout(t));
}

// ---------- connection ----------

// The library does NOT reliably emit "disconnected" when Discord closes the pipe
// (its transport close() bails out early when the socket is already dead and leaves the
// heartbeat interval running), so health is checked directly and connections are torn
// down manually.
function isAlive() {
  if (!ready || !client || !client.user) return false;
  try { return client.isConnected === true && !!(client.transport && client.transport.isOpen); } catch { return false; }
}

function hardClose(c) {
  if (!c) return;
  try {
    const t = c.transport;
    if (t) {
      if (t.heartbeatTimer) { clearInterval(t.heartbeatTimer); t.heartbeatTimer = undefined; }
      if (t.timeoutTimer) { clearTimeout(t.timeoutTimer); t.timeoutTimer = undefined; }
      t.heartbeatUUID = undefined;
      const sock = t.socket;
      t.socket = undefined;
      t.isConnected = false;
      t.workingBuffer = Buffer.alloc(0);
      if (sock) {
        try { sock.removeAllListeners('close'); sock.removeAllListeners('data'); sock.removeAllListeners('readable'); } catch {}
        try { sock.on('error', () => {}); } catch {}
        try { sock.destroy(); } catch {}
      }
    }
  } catch {}
  try { Promise.resolve(c.destroy()).catch(() => {}); } catch {}
}

function onDisconnected(c, reason) {
  if (client !== c) return; // event from an old client we already replaced
  const wasReady = ready;
  client = null;
  ready = false;
  sentKey = null;
  status.state = 'disconnected';
  if (wasReady) {
    status.sent = null;
    log(`Discord connection closed${reason ? ` (${reason})` : ''}`, 'disconnected', 5000);
  }
  hardClose(c);
  if (desired) armKeepAlive();
}

function dropConnection(reason) {
  const c = client;
  if (!c) { ready = false; sentKey = null; return; }
  onDisconnected(c, reason);
}

function connect() {
  if (isAlive()) return Promise.resolve(true);
  if (connecting) return connecting;

  const c = new Client({ clientId: CLIENT_ID });
  client = c;
  status.state = 'connecting';
  c.on('disconnected', () => onDisconnected(c));

  connecting = (async () => {
    let timer;
    try {
      await Promise.race([
        c.login(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out waiting for Discord')), CONNECT_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      clearTimeout(timer);
      if (client === c) { client = null; ready = false; }
      status.state = 'disconnected';
      status.lastError = 'connect: ' + errText(e);
      log(`could not reach Discord: ${errText(e)} - is the Discord desktop app running?`, 'connect', 120000);
      hardClose(c);
      return false;
    }
    clearTimeout(timer);
    if (client !== c) { hardClose(c); return false; }
    if (!c.user) {
      client = null;
      ready = false;
      status.state = 'disconnected';
      status.lastError = 'handshake finished without a user';
      log('Discord answered the handshake without a user - check the application ID', 'connect', 120000);
      hardClose(c);
      return false;
    }
    ready = true;
    sentKey = null;
    status.state = 'ready';
    status.connectedAt = Date.now();
    status.lastError = null;
    // Watch the pipe ourselves — the library silently misses peer-side closes.
    try {
      const sock = c.transport && c.transport.socket;
      if (sock && typeof sock.once === 'function') {
        sock.once('close', () => onDisconnected(c, 'socket closed'));
        sock.once('error', () => onDisconnected(c, 'socket error'));
      }
    } catch {}
    log(`connected to Discord as ${c.user.username || c.user.id}`, 'connected', 0);
    return true;
  })().finally(() => { connecting = null; });

  return connecting;
}

// ---------- activity ----------

function buildActivity(a) {
  const now = Date.now();
  const pos = Math.max(0, a.position || 0);
  const dur = a.duration || 0;
  const act = {
    type: 3, // Watching (allowed over RPC: 0, 2, 3, 5)
    details: String(a.title).slice(0, 128),
    instance: false,
  };
  if (a.paused) {
    act.state = (a.channel ? `${a.channel} · Paused` : 'Paused').slice(0, 128);
  } else {
    if (a.channel) act.state = `by ${a.channel}`.slice(0, 128);
    if (dur > 0) {
      act.startTimestamp = new Date(now - Math.min(pos, dur) * 1000);
      act.endTimestamp = new Date(now + Math.max(0, dur - pos) * 1000);
    } else if (pos > 0) {
      act.startTimestamp = new Date(now - pos * 1000);
    }
  }
  if (!missingAsset) {
    act.largeImageKey = ASSET_KEY;
    act.largeImageText = 'Meowtube';
  }
  return act;
}

function activityKey(a) {
  if (!a) return 'none';
  return [
    a.title,
    a.channel || '',
    a.paused ? 'paused' : 'playing',
    Math.round(a.position || 0),
    Math.round(a.duration || 0),
    missingAsset ? 'noimg' : 'img',
  ].join('|');
}

function armKeepAlive() {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    if (!desired) { stopKeepAlive(); return; }
    if (pumping || connecting) return;
    if (ready && !isAlive()) dropConnection('connection is no longer alive');
    if (isAlive() && sentKey === activityKey(desired)) return; // in sync
    pump();
  }, KEEPALIVE_MS);
}

function stopKeepAlive() {
  if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
}

function schedulePump(delay = 0) {
  const wait = Math.max(0, delay);
  const due = Date.now() + wait;
  if (pumpTimer && pumpDue <= due) return;
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpDue = due;
  pumpTimer = setTimeout(() => { pumpTimer = null; pump(); }, wait);
}

function isConnectionError(e) {
  if (!e) return false;
  const code = e.code;
  return code === 0 || code === 1 || code === 2 || code === 3 || code === 4 || code === 5 || // custom transport codes
    /not connected|timed out|connection|closed|socket|EPIPE|ECONN/i.test(String(e.message || ''));
}

function looksLikeAssetError(e) {
  return /asset|image|large_image/i.test(String((e && e.message) || ''));
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      // Nothing should be shown → clear once, then go idle.
      if (!desired) {
        stopKeepAlive();
        if (ready && !isAlive()) dropConnection('connection is no longer alive');
        if (isAlive() && sentKey !== null) {
          try {
            await withTimeout(client.user.clearActivity(), SEND_TIMEOUT_MS);
            log('cleared activity', 'clear', 5000);
          } catch (e) {
            if (isConnectionError(e)) { dropConnection(errText(e)); return; }
            log(`clearActivity failed: ${errText(e)}`, 'clearfail', 120000);
          }
        }
        sentKey = null;
        status.sent = null;
        return;
      }

      // Rate limit: Discord allows 5 activity updates per 20 s.
      const wait = lastSentAt + UPDATE_GAP_MS - Date.now();
      if (lastSentAt && wait > 0) {
        schedulePump(wait);
        return;
      }

      // Connect if needed (and drop a silently dead connection first).
      if (ready && !isAlive()) dropConnection('connection is no longer alive');
      if (!isAlive()) {
        const ok = await connect();
        if (!ok) { armKeepAlive(); return; }
        sentKey = null;
      }

      const key = activityKey(desired);
      if (key === sentKey) { armKeepAlive(); return; } // already showing exactly this

      const snapshot = desired;
      const act = buildActivity(snapshot);
      lastSentAt = Date.now();
      try {
        await withTimeout(client.user.setActivity(act), SEND_TIMEOUT_MS);
        sentKey = key;
        status.state = 'ready';
        status.lastError = null;
        status.lastSentAt = lastSentAt;
        status.sent = { title: snapshot.title, channel: snapshot.channel || null, paused: snapshot.paused };
        log(`showing: ${act.details}${act.state ? ' - ' + act.state : ''}`, 'set', 0);
        armKeepAlive();
        return;
      } catch (e) {
        status.lastError = 'setActivity: ' + errText(e);
        log(`setActivity failed: ${errText(e)}`, 'seterr', 30000);
        if (looksLikeAssetError(e) && !missingAsset) {
          // The configured art asset key may be missing in the Developer Portal → retry without it.
          missingAsset = true;
          sentKey = null;
          log('retrying without the artwork asset', 'asset', 0);
          continue;
        }
        if (isConnectionError(e)) { dropConnection(errText(e)); return; }
        armKeepAlive(); // transient error: the keep-alive tick retries
        return;
      }
    }
  } catch (e) {
    status.lastError = 'pump: ' + errText(e);
    log(`unexpected error: ${errText(e)}`, 'pump', 30000);
    if (desired) armKeepAlive();
  } finally {
    pumping = false;
  }
}

// ---------- public API ----------

async function setWatching({ title, channel, position = 0, duration = 0, paused } = {}) {
  if (!title) { clear(); return; }
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  desired = {
    title: String(title),
    channel: channel ? String(channel) : '',
    position: Math.max(0, num(position)),
    duration: Math.max(0, num(duration)),
    paused: !!paused,
  };
  status.state = status.state === 'idle' ? 'idle' : status.state;
  armKeepAlive();
  pump();
}

function clear() {
  desired = null;
  stopKeepAlive();
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
  pump();
}

// Called when the app is closing: clear the presence and close the pipe quickly.
async function shutdown() {
  desired = null;
  stopKeepAlive();
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
  const c = client;
  let alive = false;
  try { alive = !!(c && c.user && c.isConnected); } catch {}
  try {
    if (alive) await withTimeout(c.user.clearActivity(), 1200);
  } catch {}
  client = null;
  ready = false;
  sentKey = null;
  status.state = 'idle';
  status.sent = null;
  if (c) hardClose(c);
}

function getStatus() {
  return {
    state: status.state,
    ready,
    watching: desired ? { title: desired.title, channel: desired.channel || null, paused: desired.paused } : null,
    shownInDiscord: status.sent,
    connectedAt: status.connectedAt ? new Date(status.connectedAt).toISOString() : null,
    lastSentAt: status.lastSentAt ? new Date(status.lastSentAt).toISOString() : null,
    lastError: status.lastError,
    logFile: resolveLogFile(),
    updatedAt: new Date().toISOString(),
  };
}

module.exports = { setWatching, clear, shutdown, getStatus };
