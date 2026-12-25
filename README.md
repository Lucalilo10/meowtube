# Meowtube

A self-hosted, offline-first video library that runs on your own PC. Browse, play, download and organise your videos from a local web UI or the bundled Electron desktop window — no accounts, no cloud, everything stays in local folders.

## Features

- **Local library** — upload or drag & drop video files; thumbnails, preview sprites and metadata are generated locally.
- **Downloader** — YouTube videos (720p / best / MP3), playlists and Spotify tracks / playlists / albums (MP3) via `yt-dlp` + `spotdl`; live progress with per-step status, cancel, add-to-library (with optional category and extra copy to a folder) or save-to-folder-only (see `lib/downloader.js`).
- **Player** — custom HTML5 player with resume-from-last-position, speed control, A-B repeat, seek-bar thumbnails, theater mode, mini player and keyboard hotkeys. Under the video: outline-icon action dock (like/dislike, Save to playlist, Edit, Bookmark moment, Watched, Show in folder, Delete), channel row with Subscribe, description, chapters, bookmarks and comments; *Up next* list with autoplay on the side.
- **Organisation** — playlists, categories (drag & drop), series, channel pages, channel presets, bookmarks, subscriptions, comments, tags and search.
- **History & stats** — watch history plus basic and advanced statistics pages.
- **Modern UI** — glass top bar, collapsible sidebar with coloured categories and a library-storage card, a big *Continue watching* hero on the home page, hover-play video cards with source badges (YouTube / Spotify) and watch-progress bars, and page-level layouts for History, Playlists, Subscriptions, Stats, Bookmarks and Watch.
- **Customisation (Settings)** — the Avatar opens a card-style Settings dialog: Appearance (Light/Dark, accent colour swatches + custom picker, font, card size, *Disable animations*), Branding (profile picture, logo, background), Channel presets, Tools (Discord Rich Presence on/off, Library checker, keyboard shortcuts) and Data (export backup). Theme, accent, font, card size and animations are stored per browser in `localStorage`; Discord presence and images are stored on the server in `data/settings.json`.
- **LAN access / phone button** — the server listens on `0.0.0.0` and advertises itself via Bonjour/mDNS (`meowtube.local`), so phones on the same network can use the mobile layout. The **phone button** in the top bar (also in the mobile drawer) shows the exact links to open on your phone, one per network adapter with Wi-Fi/Ethernet first, plus a **Copy** button for each (and the mDNS URL).
- **Discord Rich Presence** — shows the video you are watching as your Discord activity (optional; needs the Discord desktop app; toggle it in Settings → Tools).
- **Desktop app** — Electron shell (`main.js`) that starts the local server and opens a window.

## Project layout

```
Setup.bat          One-click setup for Windows (runs setup.ps1)
setup.ps1          Installs Node.js, npm packages, ffmpeg, yt-dlp, Python, spotdl, Deno
main.js            Electron entry point
server.js          Express server + REST API
lib/
  storage.js       JSON file storage (data/)
  media.js         ffmpeg metadata / thumbnails / sprites
  downloader.js    YouTube (yt-dlp) + Spotify (spotdl) downloads
  spotify_meta.py  Fast Spotify track-list reader used by the downloader (via spotdl)
  presence.js      Discord Rich Presence (optional)
public/            Single-page web UI (HTML/CSS/JS)
  index.html       App shell: top bar, sidebar, modals (incl. Settings + phone link)
  theme.css        Current design system (loaded after styles.css, before mobile.css)
  styles.css       Base/layout styles (older layer, kept for all existing components)
  app.js           Frontend logic (router, views, player, downloads, settings)
  mobile.css/.js   Phone-only layout: slide-in drawer, search overlay
data/              Runtime data: videos.json, history.json, settings.json, ... (not tracked)
library/           Your video files + generated thumbnails (not tracked)
```

## Requirements

- [Node.js](https://nodejs.org/) 20 or newer (tested on 22/24)
- [ffmpeg](https://ffmpeg.org/) on `PATH` (thumbnails, sprites, media probing)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on `PATH` (YouTube / playlist downloads) — keep it up to date (`winget upgrade yt-dlp` / `pip install -U yt-dlp`), older builds fail on YouTube
- [spotdl](https://github.com/spotDL/spotify-downloader) on `PATH` (`pip install spotdl`) — only for Spotify links (MP3 output)
- [Deno](https://deno.com/) — yt-dlp needs a JavaScript runtime for some YouTube videos. Easiest: run `spotdl --download-deno` once (puts `deno.exe` in `%USERPROFILE%\.spotdl`), or install Deno system-wide
- [Discord desktop app](https://discord.com/download) — only for Rich Presence

## Quick setup (Windows, one click)

Double-click **`Setup.bat`** in the repo folder. It checks and installs everything the app needs:

| Step | What it does |
| --- | --- |
| Node.js | installs Node.js LTS with winget if `node` is missing or older than 20 |
| npm packages | runs `npm install` (express, multer, discord-rpc, electron, ...) |
| ffmpeg | installs `yt-dlp.FFmpeg` if `ffmpeg` / `ffprobe` are missing |
| yt-dlp | installs it, or updates it when the version is older than Nov 2026 |
| Python | installs Python 3.12 when missing (needed by spotdl) |
| spotdl | `pip install --user --upgrade spotdl yt-dlp yt-dlp-ejs` when spotdl is missing |
| Deno | downloads `deno.exe` to `%USERPROFILE%\.spotdl` via `spotdl --download-deno` |

It relies on `winget` (App Installer on Windows 10/11), so it is best run as your normal user; Windows may ask for a UAC prompt. The window stays open at the end and prints how to start Meowtube. Every step prints `[OK]` or a `[!!]` warning with what to do if something could not be installed — fix that and run `Setup.bat` again; it only installs what is still missing.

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

### Open Meowtube on your phone

1. Connect the phone to the **same Wi-Fi** as the PC running Meowtube.
2. Click the **phone icon** in the top bar (on a phone-width screen it is in the ☰ drawer) → the "Open on your phone" dialog lists every LAN address, for example `http://192.168.1.7:3000/` (`Wi-Fi`) with a **Copy** button.
3. Open that link in the phone's browser. The UI switches to the mobile layout automatically.

The first time, Windows may ask to allow **Node.js / Electron** through the firewall — allow it on **Private networks**. If the phone still cannot connect, check that the router does not block device-to-device traffic and that the PC's network profile is Private. The list comes from `GET /api/lan` (`{ port, addresses: [{ name, address, url }], urls, mdns }`); virtual adapters (VPN, Tailscale, Hyper-V, WSL, Docker, ...) are listed after the real Wi-Fi/Ethernet ones. You can also bookmark `http://meowtube.local:<port>/` on networks where mDNS works.

## Settings

Click the **avatar (MT)** in the top bar to open the Settings dialog. It is split into cards:

| Card | Options |
| --- | --- |
| **Appearance** | Theme (Light / Dark), accent colour (5 swatches + custom colour picker), font, card size slider + Reset, *Disable animations* toggle |
| **Branding** | Profile picture (upload / remove), Logo / icon (upload / default), Background image (upload / remove) |
| **Channel presets** | Channel name, default tags, default description — used by the upload dialog; remove presets |
| **Tools** | *Discord Rich Presence* on/off, Library checker (Files / Folder), Keyboard shortcuts viewer |
| **Data** | Export backup (`.json` of all `data/` stores) |

Where things are saved:

- **Per browser (`localStorage`)**: theme, font, accent colour, card size, animations off, hidden categories (FYP), column order, the download form preferences, etc.
- **On the server (`data/settings.json`)**: avatar / logo / background file names, `discordRpc` (true/false), `subsLastSeen`.
- The Discord toggle posts to `POST /api/settings/pref` with `{ "key": "discordRpc", "value": false }`; while it is off, `/api/presence` ignores updates and clears the current activity.
- Accent colour also updates the soft/tint CSS variables (`--accent-soft`, `--red-2`) so highlights stay consistent everywhere.

## Downloading

Open the download dialog (⬇ button — in the mobile layout it lives in the drawer), paste a link and pick the options:

| Link | Tool | Output |
| --- | --- | --- |
| `youtube.com` / `youtu.be` video | `yt-dlp` | MP4 (720p or best) or MP3 |
| `youtube.com/playlist` | `yt-dlp` | one MP4/MP3 per video |
| `open.spotify.com` track / playlist / album | `spotdl` (finds the audio on YouTube) | MP3 with tags + cover |

**Options**

- *Add to Meowtube library* — the file goes to `library/` and gets a thumbnail, preview sprite and metadata. Uncheck it to save only to the folder below.
- *Category* — optional category for the new library item.
- *Save folder* — with library mode it is an optional extra copy; without library mode it is where the file is saved (defaults to your `Downloads` folder). Use **Browse…** (Windows) or type a full path.

A download goes through *Starting → Reading link info → Downloading (with %) → Finishing → Done*. Spotify links spend a while in *Reading Spotify info…* and *finding on YouTube…* because `spotdl` resolves the track first. **✕** cancels the job and removes partial files. Clicking **Download** again after a failure starts a fresh job.

The server looks for `yt-dlp`, `spotdl` and `ffmpeg`/`ffprobe` in `PATH` **and** in the usual install folders (WinGet links, `%APPDATA%\Python\Python*\Scripts`, `%LOCALAPPDATA%\Programs\Python\...`, Scoop, Chocolatey, `~/.spotdl`), so a shortcut/Electron launch that misses some user-PATH entries still works. You can force specific paths with the environment variables `MEOWTUBE_YTDLP`, `MEOWTUBE_SPOTDL` and `MEOWTUBE_JS_RUNTIME` (`deno` or `node`).

### Download troubleshooting

If a download fails, the dialog shows the error and the status endpoint (`GET /api/download/:id`) returns the same `error` plus a `stage`. The most common causes:

1. **YouTube "bot check" / "needs a JavaScript runtime" / `YT-DLP download error`** — `yt-dlp` is outdated, or no JavaScript runtime is available.
   ```powershell
   winget upgrade yt-dlp          # or: python -m pip install -U --user yt-dlp yt-dlp-ejs
   spotdl --download-deno         # installs deno.exe into %USERPROFILE%\.spotdl once
   ```
   Then restart Meowtube. (Deno is the runtime yt-dlp/spotdl use by default; the app passes `--js-runtimes deno` and falls back to `node` if Deno is missing.)
2. **`yt-dlp was not found` / `spotdl not found`** — install them (`winget install yt-dlp`, `pip install spotdl`) or set `MEOWTUBE_YTDLP` / `MEOWTUBE_SPOTDL` to the full `.exe` path.
3. **"ffmpeg is not installed"** — install ffmpeg and make sure it is on the machine `PATH`; merging audio+video and MP3 conversion need it.
4. **Spotify link fails while the same song works on YouTube** — `spotdl` picks a YouTube match itself; a failed attempt is retried once automatically. If it still fails, try updating `spotdl` (`pip install -U spotdl`) and `yt-dlp`, then retry.

### Optional: Discord Rich Presence

Presence uses the Discord application ID hard-coded in `lib/presence.js`. To use your own application, replace `CLIENT_ID` there (optionally upload a Rich Presence art asset named `logo`). It only works while the Discord **desktop** app is running, and needs *Settings → Activity Privacy → "Share your detected activities with others"* to be enabled.

The connection is self-healing: the app detects a dead Discord pipe, reconnects and re-sends the activity within ~15 s while something is playing, rate-limits updates (one every 4 s, Discord allows 5 per 20 s) and clears the activity on pause/exit. If the activity is missing, check `GET /api/presence/status` (`state: "ready"`, `shownInDiscord`) or the log file `data/presence.log` — the most recent error (for example "could not reach Discord" when the desktop app is closed) is recorded there.

You can switch presence off completely in **Settings → Tools → Discord Rich Presence** (saved as `discordRpc` in `data/settings.json`).

### Build a standalone executable (optional)

```bash
npm run build      # requires the @yao-pkg/pkg dev dependency
```

## Related projects

- [**MeowLify**](https://github.com/Lucalilo10/MeowLify) — a Spotify-inspired local music player for your PC, the music sibling of Meowtube.
  **MeowLify was made with vibe coding, not by a human** writing the code by hand: it was built by prompting an AI coding assistant in natural language and iterating on the result.

## Notes

- `data/` and `library/` are git-ignored on purpose: they hold your personal watch history/settings and your media files.
- This project is meant for personal, local use. Respect copyright and the terms of any site you download from.
