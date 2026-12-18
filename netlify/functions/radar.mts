/**
 * Hot Bottle Dog — Private Launch Radar API
 *
 * Served at: https://hotbottledog.com/api/radar/*
 * Auth: Server-side password gate (RADAR_PASSWORD env var) + HMAC-SHA256 HttpOnly cookie.
 * Storage: Private Netlify Blobs store (eu-central-1, strong consistency).
 * Live feeds: Bluesky (ATProto), Discord server counts (DISCORD_BOT_TOKEN),
 *             BallouT Supabase aggregate RPC, plus optional itch.io & Umami keys.
 */

import type { Config, Context } from "@netlify/functions";
import { getStore } from "@netlify/blobs";

const COOKIE_NAME = "hbd_radar_session";
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 days
const BLOB_STORE_NAME = "hbd-launch-radar";
const BLOB_REGION = "eu-central-1" as const;

const DISCORD_GUILD_ID = "1558263884216012830";
const SUPA_URL = "https://qhfobudsffvvbbpszcrh.supabase.co";
const SUPA_PUBLISHABLE = "sb_publishable_4IR6w6_8JJH9JJOocq3phw_V8Cf7LDa";
const ITCH_PLAYTEST_ID = 5648880;
const UMAMI_WEBSITE_ID = "acb7026a-c62b-4ec4-bf53-b3998851b6d3";

interface TrackedPost {
  id: string;
  platform: string;
  channel: string;
  title: string;
  url: string;
  utm: string;
  date: string;
  likes: number;
  replies: number;
  shares: number;
  clicks: number;
  notes: string;
}

interface RadarSettings {
  handles: string[];
}

const DEFAULT_SETTINGS: RadarSettings = {
  handles: ["hotbottledog.com"],
};

const DEFAULT_POSTS: TrackedPost[] = [
  {
    id: "seed-blind-gamers",
    platform: "discord",
    channel: "Blind Gamers Discord",
    title: "Wave 1 Playtest Drop — Eyes-Closed Voiced Accessibility Mode (v0.2.2)",
    url: "https://hotbottledog.itch.io/ballout-playtest",
    utm: "blind_gamers",
    date: "2026-12-17",
    likes: 0,
    replies: 0,
    shares: 0,
    clicks: 0,
    notes: "Wave 1 rolling. Ask specifically: Where did the audio descriptions or Description Mode lose you?",
  },
  {
    id: "seed-itch-playtest",
    platform: "itch",
    channel: "hotbottledog.itch.io/ballout-playtest",
    title: "BallouT Playtest v0.2.2 Live (HTML5 Web, Windows, Linux / Steam Deck)",
    url: "https://hotbottledog.itch.io/ballout-playtest",
    utm: "itch_main",
    date: "2026-12-18",
    likes: 0,
    replies: 0,
    shares: 0,
    clicks: 0,
    notes: "Password: ballin. Update Clicks / Plays periodically from itch.io Analytics (or add ITCH_API_KEY in Netlify).",
  },
];

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      ...extraHeaders,
    },
  });
}

function getEnv(name: string): string | undefined {
  return Netlify.env.get(name);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

async function verifyPassword(candidate: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Bytes(candidate), sha256Bytes(expected)]);
  return timingSafeEqualBytes(a, b);
}

async function getSigningSecret(): Promise<string> {
  const explicit = getEnv("RADAR_SESSION_SECRET");
  if (explicit && explicit.length >= 16) return explicit;
  const pwd = getEnv("RADAR_PASSWORD") || "";
  const derived = await sha256Bytes("hbd-radar-session-v1:" + pwd);
  return base64UrlEncode(derived);
}

async function signPayload(payload: string): Promise<string> {
  const secret = await getSigningSecret();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return base64UrlEncode(new Uint8Array(sig));
}

async function createSessionToken(): Promise<string> {
  const exp = Date.now() + SESSION_TTL_SEC * 1000;
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(12)));
  const payload = `${exp}.${nonce}`;
  const sig = await signPayload(payload);
  return `${payload}.${sig}`;
}

async function verifySessionToken(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;
  const expectedSig = await signPayload(`${expStr}.${nonce}`);
  const enc = new TextEncoder();
  return timingSafeEqualBytes(enc.encode(sig), enc.encode(expectedSig));
}

function buildCookieHeader(req: Request, value: string, maxAge: number): string {
  const isHttps = req.url.startsWith("https://");
  const attrs = [
    `${COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

function getRadarStore() {
  return getStore({
    name: BLOB_STORE_NAME,
    region: BLOB_REGION,
    consistency: "strong",
  });
}

async function loadPosts(): Promise<TrackedPost[]> {
  const store = getRadarStore();
  const data = (await store.get("posts", { type: "json", consistency: "strong" })) as TrackedPost[] | null;
  if (!Array.isArray(data)) {
    return DEFAULT_POSTS.slice();
  }
  return data;
}

async function savePosts(posts: TrackedPost[]): Promise<void> {
  const store = getRadarStore();
  await store.setJSON("posts", posts);
}

async function loadSettings(): Promise<RadarSettings> {
  const store = getRadarStore();
  const data = (await store.get("settings", { type: "json", consistency: "strong" })) as RadarSettings | null;
  if (!data || !Array.isArray(data.handles) || !data.handles.length) {
    return { handles: DEFAULT_SETTINGS.handles.slice() };
  }
  return {
    handles: data.handles.map((h) => String(h).trim().replace(/^@/, "")).filter(Boolean),
  };
}

async function saveSettings(settings: RadarSettings): Promise<void> {
  const store = getRadarStore();
  await store.setJSON("settings", settings);
}

function sanitizePost(raw: Record<string, unknown>, existingId?: string): TrackedPost {
  const today = new Date().toISOString().slice(0, 10);
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  };
  return {
    id: existingId || String(raw.id || `post-${Date.now()}-${Math.floor(Math.random() * 10000)}`),
    platform: String(raw.platform || "reddit").slice(0, 32),
    channel: String(raw.channel || "").trim().slice(0, 140),
    title: String(raw.title || "").trim().slice(0, 500),
    url: String(raw.url || "").trim().slice(0, 500),
    utm: String(raw.utm || "").trim().slice(0, 80),
    date: String(raw.date || today).slice(0, 10),
    likes: num(raw.likes),
    replies: num(raw.replies),
    shares: num(raw.shares),
    clicks: num(raw.clicks),
    notes: String(raw.notes || "").trim().slice(0, 1000),
  };
}

function bskyUriToUrl(uri: string): string {
  const parts = String(uri || "").replace("at://", "").split("/");
  return `https://bsky.app/profile/${encodeURIComponent(parts[0] || "")}/post/${encodeURIComponent(parts[parts.length - 1] || "")}`;
}

async function fetchBluesky(handles: string[]) {
  const profiles: Array<{ handle: string; displayName: string; followersCount: number; postsCount: number }> = [];
  const posts: Array<{
    id: string;
    handle: string;
    isRepost: boolean;
    text: string;
    url: string;
    date: string;
    ts: number;
    likes: number;
    reposts: number;
    replies: number;
    quotes: number;
  }> = [];

  await Promise.all(
    handles.map(async (handle) => {
      try {
        const [profRes, feedRes] = await Promise.all([
          fetch(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`),
          fetch(
            `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=25&filter=posts_no_replies`,
          ),
        ]);
        if (profRes.ok) {
          const prof = (await profRes.json()) as Record<string, unknown>;
          profiles.push({
            handle: String(prof.handle || handle),
            displayName: String(prof.displayName || handle),
            followersCount: Number(prof.followersCount || 0),
            postsCount: Number(prof.postsCount || 0),
          });
        }
        if (feedRes.ok) {
          const feed = (await feedRes.json()) as { feed?: Array<Record<string, unknown>> };
          for (const item of feed.feed || []) {
            const post = (item.post || {}) as Record<string, unknown>;
            const author = (post.author || {}) as Record<string, unknown>;
            const record = (post.record || {}) as Record<string, unknown>;
            const reason = item.reason as Record<string, unknown> | undefined;
            const isRepost = Boolean(reason && reason.$type === "app.bsky.feed.defs#reasonRepost");
            const when = String(
              isRepost
                ? reason?.indexedAt || record.createdAt || post.indexedAt || ""
                : record.createdAt || post.indexedAt || "",
            );
            const parsedDate = when ? new Date(when) : null;
            const isoDate = parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.toISOString().slice(0, 10) : "";
            posts.push({
              id: `bsky-${String(post.uri || Math.random())}`,
              handle: String(author.handle || handle),
              isRepost,
              text: String(record.text || ""),
              url: bskyUriToUrl(String(post.uri || "")),
              date: isoDate,
              ts: parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.getTime() : 0,
              likes: Number(post.likeCount || 0),
              reposts: Number(post.repostCount || 0),
              replies: Number(post.replyCount || 0),
              quotes: Number(post.quoteCount || 0),
            });
          }
        }
      } catch (err) {
        console.warn("Bluesky fetch error for", handle, err);
      }
    }),
  );

  return { ok: profiles.length > 0 || posts.length > 0, profiles, posts };
}

async function fetchDiscordGuild() {
  const token = getEnv("DISCORD_BOT_TOKEN");
  if (!token) return { configured: false };
  try {
    const res = await fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}?with_counts=true`, {
      headers: { Authorization: `Bot ${token}` },
    });
    if (!res.ok) return { configured: true, ok: false, status: res.status };
    const data = (await res.json()) as Record<string, unknown>;
    return {
      configured: true,
      ok: true,
      name: String(data.name || "Hot Bottle Dog Discord"),
      members: Number(data.approximate_member_count || 0),
      online: Number(data.approximate_presence_count || 0),
    };
  } catch (err) {
    console.warn("Discord guild fetch failed:", err);
    return { configured: true, ok: false };
  }
}

async function fetchBalloutSupabase() {
  const key = getEnv("SUPABASE_SERVICE_ROLE_KEY") || SUPA_PUBLISHABLE;
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/rpc/get_ballout_radar_summary`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ days_back: 30 }),
    });
    if (res.ok) {
      const data = await res.json();
      return { ok: true, setupNeeded: false, data };
    }
    if (res.status === 404 || res.status === 400) {
      return { ok: false, setupNeeded: true };
    }
    return { ok: false, setupNeeded: false, status: res.status };
  } catch (err) {
    console.warn("Supabase RPC fetch failed:", err);
    return { ok: false, setupNeeded: false };
  }
}

async function fetchItchStats() {
  const apiKey = getEnv("ITCH_API_KEY");
  if (!apiKey) return { configured: false };
  try {
    const res = await fetch(`https://itch.io/api/1/${encodeURIComponent(apiKey)}/my-games`);
    if (!res.ok) return { configured: true, ok: false, status: res.status };
    const body = (await res.json()) as { games?: Array<Record<string, unknown>> };
    const games = body.games || [];
    const playtest =
      games.find((g) => Number(g.id) === ITCH_PLAYTEST_ID) ||
      games.find((g) => String(g.url || "").includes("ballout")) ||
      games[0];
    if (!playtest) return { configured: true, ok: true, found: false };
    return {
      configured: true,
      ok: true,
      found: true,
      title: String(playtest.title || "BallouT Playtest"),
      url: String(playtest.url || "https://hotbottledog.itch.io/ballout-playtest"),
      views: Number(playtest.views_count || 0),
      downloads: Number(playtest.downloads_count || 0),
      purchases: Number(playtest.purchases_count || 0),
    };
  } catch (err) {
    console.warn("itch.io fetch failed:", err);
    return { configured: true, ok: false };
  }
}

async function fetchUmamiStats() {
  const apiKey = getEnv("UMAMI_API_KEY");
  if (!apiKey) return { configured: false };
  try {
    const endAt = Date.now();
    const startAt = endAt - 30 * 24 * 60 * 60 * 1000;
    const res = await fetch(
      `https://api.umami.is/v1/websites/${UMAMI_WEBSITE_ID}/stats?startAt=${startAt}&endAt=${endAt}`,
      { headers: { "x-umami-api-key": apiKey, Accept: "application/json" } },
    );
    if (!res.ok) return { configured: true, ok: false, status: res.status };
    const stats = (await res.json()) as Record<string, { value?: number } | number>;
    const pick = (k: string) => {
      const v = stats[k];
      if (typeof v === "number") return v;
      if (v && typeof v === "object" && typeof v.value === "number") return v.value;
      return 0;
    };
    return {
      configured: true,
      ok: true,
      pageviews: pick("pageviews"),
      visitors: pick("visitors"),
      visits: pick("visits"),
    };
  } catch (err) {
    console.warn("Umami fetch failed:", err);
    return { configured: true, ok: false };
  }
}

export default async (req: Request, context: Context): Promise<Response> => {
  const url = new URL(req.url);
  const subPath = url.pathname.replace(/^\/api\/radar\/?/, "").replace(/\/+$/, "");

  // 1. Auth check endpoint
  if (subPath === "me" && req.method === "GET") {
    const token = context.cookies.get(COOKIE_NAME);
    const authenticated = await verifySessionToken(token);
    return jsonResponse({
      authenticated,
      passwordConfigured: Boolean(getEnv("RADAR_PASSWORD")),
    });
  }

  // 2. Login
  if (subPath === "login" && req.method === "POST") {
    const expected = getEnv("RADAR_PASSWORD");
    if (!expected) {
      return jsonResponse({ error: "RADAR_PASSWORD is not configured on Netlify yet." }, 503);
    }
    let body: { password?: string } = {};
    try {
      body = (await req.json()) as { password?: string };
    } catch {
      return jsonResponse({ error: "Invalid JSON body." }, 400);
    }
    const candidate = String(body.password || "");
    const ok = await verifyPassword(candidate, expected);
    if (!ok) {
      await new Promise((r) => setTimeout(r, 300));
      return jsonResponse({ error: "Incorrect password." }, 401);
    }
    const sessionToken = await createSessionToken();
    return jsonResponse(
      { ok: true },
      200,
      { "Set-Cookie": buildCookieHeader(req, sessionToken, SESSION_TTL_SEC) },
    );
  }

  // 3. Logout
  if (subPath === "logout" && req.method === "POST") {
    return jsonResponse(
      { ok: true },
      200,
      { "Set-Cookie": buildCookieHeader(req, "", 0) },
    );
  }

  // Everything below requires a valid signed session cookie
  const sessionToken = context.cookies.get(COOKIE_NAME);
  if (!(await verifySessionToken(sessionToken))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  // 4. Dashboard data (Bluesky + Discord + Supabase + itch + Umami + Blobs posts/settings)
  if (subPath === "dashboard" && req.method === "GET") {
    const [posts, settings] = await Promise.all([loadPosts(), loadSettings()]);
    const [bluesky, discord, supabase, itch, umami] = await Promise.all([
      fetchBluesky(settings.handles),
      fetchDiscordGuild(),
      fetchBalloutSupabase(),
      fetchItchStats(),
      fetchUmamiStats(),
    ]);
    return jsonResponse({
      generatedAt: new Date().toISOString(),
      settings,
      posts,
      bluesky,
      discord,
      supabase,
      itch,
      umami,
    });
  }

  // 5. Tracked posts CRUD
  if (subPath === "posts" && req.method === "POST") {
    const body = (await req.json()) as Record<string, unknown>;
    const post = sanitizePost(body);
    if (!post.channel || !post.title) {
      return jsonResponse({ error: "Community/channel and title are required." }, 400);
    }
    const posts = await loadPosts();
    posts.unshift(post);
    await savePosts(posts);
    return jsonResponse({ ok: true, post, posts }, 201);
  }

  if (subPath === "posts" && req.method === "PUT") {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "");
    if (!id) return jsonResponse({ error: "Missing post id." }, 400);
    const posts = await loadPosts();
    const idx = posts.findIndex((p) => p.id === id);
    if (idx === -1) return jsonResponse({ error: "Post not found." }, 404);
    const prev = posts[idx];
    posts[idx] = sanitizePost({ ...prev, ...body }, prev.id);
    await savePosts(posts);
    return jsonResponse({ ok: true, post: posts[idx], posts });
  }

  if (subPath === "posts" && req.method === "DELETE") {
    const id = url.searchParams.get("id") || "";
    if (!id) return jsonResponse({ error: "Missing post id." }, 400);
    const posts = await loadPosts();
    const next = posts.filter((p) => p.id !== id);
    await savePosts(next);
    return jsonResponse({ ok: true, posts: next });
  }

  // 6. Bulk import (merge by id)
  if (subPath === "import" && req.method === "POST") {
    const body = (await req.json()) as { posts?: Array<Record<string, unknown>>; handles?: string[] };
    const existing = await loadPosts();
    const byId = new Map<string, TrackedPost>();
    for (const p of existing) byId.set(p.id, p);
    if (Array.isArray(body.posts)) {
      for (const raw of body.posts) {
        const clean = sanitizePost(raw);
        if (clean.channel && clean.title) byId.set(clean.id, clean);
      }
    }
    const merged = Array.from(byId.values());
    await savePosts(merged);

    let settings = await loadSettings();
    if (Array.isArray(body.handles) && body.handles.length) {
      const cleanHandles = body.handles.map((h) => String(h).trim().replace(/^@/, "")).filter(Boolean);
      if (cleanHandles.length) {
        settings = { handles: cleanHandles };
        await saveSettings(settings);
      }
    }
    return jsonResponse({ ok: true, posts: merged, settings });
  }

  // 7. Save settings (Bluesky handles)
  if (subPath === "settings" && req.method === "POST") {
    const body = (await req.json()) as { handles?: string[] };
    const rawHandles = Array.isArray(body.handles) ? body.handles : [];
    const cleanHandles = rawHandles.map((h) => String(h).trim().replace(/^@/, "")).filter(Boolean);
    const settings: RadarSettings = {
      handles: cleanHandles.length ? cleanHandles : DEFAULT_SETTINGS.handles.slice(),
    };
    await saveSettings(settings);
    return jsonResponse({ ok: true, settings });
  }

  return jsonResponse({ error: "Not found" }, 404);
};

export const config: Config = {
  path: "/api/radar/*",
};
