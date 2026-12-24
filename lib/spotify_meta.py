# lib/spotify_meta.py
# Prints the track list for a Spotify link as JSON (prefixed with MARKER).
# Uses spotdl's own Spotify parser, but skips the slow per-track re-init that
# `spotdl save` does for every song (which can take minutes or fail on big playlists).
#
# Usage: python spotify_meta.py <spotify-url>

import json
import sys

MARKER = "###MEOWSPOTIFY###"


def emit(payload, code=0):
    try:
        print(MARKER + json.dumps(payload, ensure_ascii=False), flush=True)
    except UnicodeEncodeError:
        print(MARKER + json.dumps(payload, ensure_ascii=True), flush=True)
    return code


def main():
    if len(sys.argv) < 2 or not sys.argv[1].strip():
        return emit({"error": "Missing Spotify URL"}, 1)
    url = sys.argv[1].strip()
    try:
        from spotdl.utils.config import SPOTIFY_OPTIONS
        from spotdl.utils.spotify import SpotifyClient

        try:
            SpotifyClient.init(
                client_id=SPOTIFY_OPTIONS.get("client_id"),
                client_secret=SPOTIFY_OPTIONS.get("client_secret") or "",
                user_auth=False,
                no_cache=True,
            )
        except Exception:
            pass  # playlist links work without an initialized client

        from spotdl.utils.search import get_simple_songs

        songs = get_simple_songs([url])
    except Exception as e:
        return emit({"error": f"{type(e).__name__}: {e}"}, 1)

    items = []
    list_title = None
    for s in songs:
        name = getattr(s, "name", None) or "Untitled"
        artists = getattr(s, "artists", None) or []
        artist = getattr(s, "artist", None) or ", ".join(artists) or "Spotify"
        song_url = getattr(s, "url", None) or ""
        if not song_url:
            sid = getattr(s, "song_id", None)
            if sid:
                song_url = f"https://open.spotify.com/track/{sid}"
        if not list_title:
            list_title = getattr(s, "list_name", None)
        items.append({
            "title": name,
            "channel": artist,
            "duration": getattr(s, "duration", 0) or 0,
            "url": song_url,
            "thumb": getattr(s, "cover_url", None),
        })

    if not items:
        return emit({"error": "No songs found at this Spotify link"}, 1)
    return emit({
        "listTitle": list_title if len(items) > 1 else None,
        "items": items,
    })


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main())
