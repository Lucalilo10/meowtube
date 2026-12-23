# Meowtube

A self-hosted, offline-first video library that runs on your own PC. Browse, play, download and organise your videos from a local web UI or the bundled Electron desktop window — no accounts, no cloud, everything stays in local folders.

## Features

- **Local library** — upload or drag & drop video files; thumbnails, preview sprites and metadata are generated locally.
- **Downloader** — YouTube videos, playlists and MP3 via `yt-dlp`; Spotify tracks / playlists / albums (MP3) via `spotdl` (see `lib/downloader.js`).
- **Player** — custom HTML5 player with resume-from-last-position, speed control, seek-bar preview, mini player and keyboard hotkeys.
- **Organisation** — playlists, categories (drag & drop), series, channel pages, channel presets, bookmarks, subscriptions, comments, tags and search.
- **History & stats** — watch history plus basic and advanced statistics pages.
- **Customisation** — themes, fonts, backgrounds, avatar/logo, accent colours, UI density and more.
- **LAN access** — the server listens on `0.0.0.0` and advertises itself via Bonjour/mDNS (`meowtube.local`), so phones on the same network can use the mobile layout.
- **Discord Rich Presence** — shows the video you are watching as your Discord activity (optional; needs the Discord desktop app).
- **Desktop app** — Electron shell (`main.js`) that starts the local server and opens a window.

## Project layout

```
main.js            Electron entry point
server.js          Express server + REST API
lib/
  storage.js       JSON file storage (data/)
  media.js         ffmpeg metadata / thumbnails / sprites
  downloader.js    yt-dlp based downloads
  presence.js      Discord Rich Presence (optional)
public/            Single-page web UI (HTML/CSS/JS)
data/              Runtime data: videos.json, history.json, settings.json, ... (not tracked)
library/           Your video files + generated thumbnails (not tracked)
```

## Requirements

- [Node.js](https://nodejs.org/) 20 or newer (tested on 22/24)
- [ffmpeg](https://ffmpeg.org/) on `PATH` (thumbnails, sprites, media probing)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on `PATH` (YouTube / playlist downloads)
- [spotdl](https://github.com/spotDL/spotify-downloader) on `PATH` (`pip install spotdl`) — only for Spotify links (MP3 output)
- [Discord desktop app](https://discord.com/download) — only for Rich Presence

## Run

```bash
npm install

# Web UI on http://localhost:3000  (npm start sets PORT=3000 and enables --watch)
npm start

# Desktop window (Electron) on http://localhost:3000
npm run app

# Or run the server directly (defaults to port 8080 unless PORT is set)
node server.js
```

`data/` and `library/` are created automatically on first run.

### Optional: Discord Rich Presence

Presence uses the Discord application ID hard-coded in `lib/presence.js`. To use your own application, replace `CLIENT_ID` there (optionally upload a Rich Presence art asset named `logo`). It only works while the Discord **desktop** app is running, and needs *Settings → Activity Privacy → "Share your detected activities with others"* to be enabled. Diagnostics: `GET /api/presence/status` and `data/presence.log`.

### Build a standalone executable (optional)

```bash
npm run build      # requires the @yao-pkg/pkg dev dependency
```

## Notes

- `data/` and `library/` are git-ignored on purpose: they hold your personal watch history/settings and your media files.
- This project is meant for personal, local use. Respect copyright and the terms of any site you download from.
