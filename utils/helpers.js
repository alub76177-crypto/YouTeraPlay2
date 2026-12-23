const crypto = require("crypto");
const net = require("net");
const {
  CF_WORKER_PROXY,
  SIGN_SECRET,
  ALLOWED_DOMAINS,
  ALLOWED_HOSTS,
  PUBLIC_BASE,
  PORT,
  STREAM_ACCESS_TTL,
  TRUST_PROXY_HEADERS
} = require("../config/env");

function logLine(msg) {
  const t = new Date().toTimeString().split(" ")[0];
  console.log(`[${t}] ${msg}`);
}

function signWorkerUrl(rawUrl, expTs) {
  if (!rawUrl) return "";
  if (!CF_WORKER_PROXY) return rawUrl;
  const sig = crypto
    .createHmac("sha256", SIGN_SECRET)
    .update(`${rawUrl}|${expTs}`)
    .digest("hex");
  return `${CF_WORKER_PROXY}${encodeURIComponent(rawUrl)}&exp=${expTs}&sig=${sig}`;
}

function surlOf(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const segs = u.pathname.split("/").filter(Boolean);
    const idx = segs.indexOf("s");
    if (idx !== -1 && idx + 1 < segs.length) return segs[idx + 1].trim();
    // ?surl=abc aur /s/1abc ek hi video hai
    const q = u.searchParams.get("surl");
    return q ? `1${q.trim()}` : null;
  } catch {
    return null;
  }
}

function validShareUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_DOMAINS.some((d) => host === d || host.endsWith("." + d));
  } catch {
    return false;
  }
}

function normalizeToken(token) {
  const t = (token || "").trim();
  return t.endsWith(".m3u8") ? t.slice(0, -5) : t;
}

function extractThumbnail(fileObj) {
  if (!fileObj || typeof fileObj !== "object") return "";
  if (fileObj.thumbs && typeof fileObj.thumbs === "object") {
    for (const k of ["url3", "url2", "url1", "icon"]) {
      const u = fileObj.thumbs[k];
      if (typeof u === "string" && u.startsWith("http")) return u;
    }
  }
  for (const k of ["thumb", "thumbnail", "pic"]) {
    const u = fileObj[k];
    if (typeof u === "string" && u.startsWith("http")) return u;
  }
  return "";
}

function isPrivateAddr(a) {
  a = String(a || "").replace(/^::ffff:/, "");
  return (
    a === "::1" || a === "127.0.0.1" || /^10\./.test(a) || /^192\.168\./.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) || /^f[cd]/i.test(a) || /^fe80/i.test(a)
  );
}

// Cloudflare (orange cloud) ke IP ranges: https://www.cloudflare.com/ips
const CLOUDFLARE_RANGES = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18",
  "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17",
  "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32",
  "2a06:98c0::/29", "2c0f:f248::/32"
];
const cloudflareList = new net.BlockList();
for (const range of CLOUDFLARE_RANGES) {
  const [addr, bits] = range.split("/");
  cloudflareList.addSubnet(addr, Number(bits), addr.includes(":") ? "ipv6" : "ipv4");
}

function isCloudflareAddr(a) {
  const family = net.isIP(a);
  return family !== 0 && cloudflareList.check(a, family === 6 ? "ipv6" : "ipv4");
}

const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

function isPlausibleIp(v) {
  const s = String(v || "").trim();
  if (!s || s.length > 45) return false;
  if (IPV4_RE.test(s)) return s.split(".").every((o) => Number(o) >= 0 && Number(o) <= 255);
  return s.includes(":") && IPV6_RE.test(s);
}

// Real client IP.
// - TRUST_PROXY_HEADERS=true: SIRF Cloudflare (orange cloud) IP ya local/private
//   connection (tunnel/nginx) se aaye requests par cf-connecting-ip maana jaata hai. x-forwarded-for par
//   bharosa NahI karte (client-set header hai, spoof ho sakta tha — quota bypass ka
//   pura raasta yahi tha).
// - TRUST_PROXY_HEADERS=false (direct public exposure): socket address hi sach hai.
function clientIp(req) {
  const remote = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  if (TRUST_PROXY_HEADERS && (isPrivateAddr(remote) || isCloudflareAddr(remote))) {
    const cf = String(req.get("cf-connecting-ip") || "").trim();
    if (cf && isPlausibleIp(cf)) return cf;
  }
  return remote || "unknown";
}

function hostAllowed(h) {
  const name = String(h || "").toLowerCase().replace(/:\d+$/, "");
  if (!name) return false;
  if (name === "localhost" || name === "127.0.0.1" || name === "[::1]") return true;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(name)) return true;
  if (name.endsWith(".trycloudflare.com")) return true;
  return ALLOWED_HOSTS.includes(name);
}

// Client ke headers se URL banate hain, par sirf allowed hosts ke (host-header poisoning se bachav)
function baseUrlOf(req) {
  if (PUBLIC_BASE) return PUBLIC_BASE;
  let host = "";
  for (const c of [req.get("x-forwarded-host"), req.get("host")]) {
    const h = String(c || "").split(",")[0].trim().toLowerCase();
    if (hostAllowed(h)) { host = h; break; }
  }
  if (!host) host = `localhost:${PORT}`;
  let proto = String(req.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  if (proto !== "http" && proto !== "https") proto = req.protocol || "http";
  if (host.replace(/:\d+$/, "").endsWith(".trycloudflare.com")) proto = "https";
  return `${proto}://${host}`;
}

// DB mein purane tunnel URL save ho sakte hain; hamesha current base par badal do
function rebase(u, base) {
  if (!u) return "";
  try {
    const x = new URL(u);
    if (x.pathname === "/fast_stream") return `${base}${x.pathname}${x.search}`;
  } catch (_) {}
  return u;
}

// ---------------- Signed stream access links ----------------
// /fast_stream ab sirf SIGN_SECRET se signed URL par chalta hai. DB mein stored
// raw token akela kaafi NahI hai — leaked token bina valid signature ke 403 dega.
// Signature payload: `${token}|${exp}` (token = .m3u8 ke bina).

function streamAccessSig(token, expTs) {
  return crypto
    .createHmac("sha256", SIGN_SECRET)
    .update(`${token}|${expTs}`)
    .digest("hex");
}

function buildStreamUrl(base, token, expTs) {
  if (!token || !base) return "";
  const exp = expTs || Math.floor(Date.now() / 1000) + STREAM_ACCESS_TTL;
  return `${base}/fast_stream?token=${encodeURIComponent(token)}.m3u8&exp=${exp}&k=${streamAccessSig(token, exp)}`;
}

function verifyStreamAccess(rawToken, expParam, kParam) {
  const exp = Number(expParam);
  const now = Math.floor(Date.now() / 1000);
  if (!rawToken || !Number.isInteger(exp) || exp <= 0) return false;
  if (exp < now - 60) return false; // 60s clock-skew allowance
  if (exp > now + STREAM_ACCESS_TTL) return false; // future-dated signature mana hai
  const k = String(kParam || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(k)) return false;
  const expected = streamAccessSig(rawToken, exp);
  const a = Buffer.from(k, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// DB mein stored purane `/fast_stream?token=X.m3u8` URL se raw token nikaalo
function tokenFromFastStreamUrl(u) {
  const s = String(u || "");
  const m = s.match(/[?&]token=([^&]+)/);
  if (!m) return "";
  try {
    return normalizeToken(decodeURIComponent(m[1]));
  } catch {
    return normalizeToken(m[1]);
  }
}

// Public/bookmarks/history lists ke liye safe play info.
// access = { hd: premium HD unlocked?, locked: guest/user ki limit khatam (ad chahiye)? }
// Har URL yahan FRESH signature ke saath banta hai (STREAM_ACCESS_TTL valid).
function listPlayInfo(r, base, access) {
  const hd = Boolean(access && access.hd);
  const locked = Boolean(access && access.locked);
  const quality = r.default_quality || "M3U8_AUTO_480";
  const empty = { cached_12h: false, play_url: "", quality, qualities: {} };
  if (!r.active_token || locked) return empty;

  const q = {};
  for (const n of ["1080", "720", "480", "360"]) {
    const tok = tokenFromFastStreamUrl(r[`url_${n}`]);
    if (tok && (hd || n === "480" || n === "360")) q[n] = buildStreamUrl(base, tok);
    else q[n] = "";
  }
  let playToken = r.active_token;
  let outQuality = quality;
  const defIsHd = quality === "M3U8_AUTO_1080" || quality === "M3U8_AUTO_720";
  if (defIsHd && !hd) {
    const sd = q["480"] ? "480" : q["360"] ? "360" : "";
    if (!sd) return empty;
    playToken = tokenFromFastStreamUrl(r[`url_${sd}`]);
    outQuality = `M3U8_AUTO_${sd}`;
  }
  if (!playToken) return empty;
  // Stream link sirf /create deta hai, taaki har play limit me count ho
  return { cached_12h: true, play_url: "", quality: outQuality, qualities: {} };
}

function isFullPlaylist(text) {
  if (!text || !text.startsWith("#EXTM3U")) return false;
  let dur = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("#EXTINF:")) {
      const val = parseFloat(line.slice(8).split(",")[0].trim());
      if (!Number.isNaN(val)) dur += val;
    }
  }
  return dur > 2;
}

function playlistMeta(text) {
  const lines = text.split(/\r?\n/);
  const segs = lines.filter((l) => l.trim() && !l.startsWith("#")).length;
  let dur = 0;
  for (const line of lines) {
    if (line.startsWith("#EXTINF:")) {
      const val = parseFloat(line.slice(8).split(",")[0].trim());
      if (!Number.isNaN(val)) dur += val;
    }
  }
  return { segments: segs, duration: Math.round(dur) };
}

module.exports = {
  logLine,
  signWorkerUrl,
  surlOf,
  validShareUrl,
  normalizeToken,
  extractThumbnail,
  baseUrlOf,
  clientIp,
  rebase,
  streamAccessSig,
  buildStreamUrl,
  verifyStreamAccess,
  tokenFromFastStreamUrl,
  listPlayInfo,
  isFullPlaylist,
  playlistMeta
};