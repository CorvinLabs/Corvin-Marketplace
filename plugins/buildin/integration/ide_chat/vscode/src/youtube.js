// CorvinTV's own YouTube channel, playable inline from the chat (CONCEPT-0147, agent-wait-time viewing). The one and only
// playlist this plugin ever reads - never an arbitrary URL the webview could supply, since the host fetches it with real
// network access and the webview never does (chat.html's CSP has no connect-src at all). The feed is YouTube's own public,
// key-less Atom/RSS endpoint - no Data API key, no quota, no new dependency for parsing (a stable, well-known XML shape).
"use strict";

const PLAYLIST_ID = "PLdME-sKe2fJQ";
const FEED_URL = `https://www.youtube.com/feeds/videos.xml?playlist_id=${PLAYLIST_ID}`;
const FETCH_TIMEOUT_MS = 15000;
const MAX_VIDEOS = 50; // the playlist itself decides the count; this just bounds a feed this parser was never meant to read

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s) {
  return String(s ?? "").replace(/&(amp|lt|gt|quot|apos|#x?[0-9a-fA-F]+);/g, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/**
 * Parses a YouTube playlist/channel Atom feed (``feeds/videos.xml``) into ``{id, title, published}`` rows, newest-first as
 * the feed itself orders them. Never throws on malformed input - an entry missing a video id is simply skipped, so a feed
 * shape change degrades to an empty (or shorter) list, never a crash of the chat's video tab.
 */
function parseYoutubeFeed(xml) {
  const text = String(xml ?? "");
  const out = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = entryRe.exec(text)) && out.length < MAX_VIDEOS) {
    const body = m[1];
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(body);
    if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id[1])) continue; // the one field playback depends on - skip the row without it
    const title = /<title>([^<]*)<\/title>/.exec(body);
    const published = /<published>([^<]*)<\/published>/.exec(body);
    out.push({
      id: id[1],
      title: title ? decodeEntities(title[1]).trim() : id[1],
      published: published ? published[1].trim() : null,
    });
  }
  return out;
}

/** Fetches and parses the channel's playlist. Never throws: callers get ``{ok, videos}`` or ``{ok: false, error}``. */
async function fetchPlaylist(fetchImpl = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(FEED_URL, { signal: ctrl.signal });
    if (!res.ok) return { ok: false, error: `YouTube answered ${res.status}` };
    const xml = await res.text();
    return { ok: true, videos: parseYoutubeFeed(xml) };
  } catch (e) {
    return { ok: false, error: e && e.name === "AbortError" ? "YouTube did not answer in time" : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { PLAYLIST_ID, FEED_URL, parseYoutubeFeed, fetchPlaylist };
