const { CORS_ORIGINS } = require("../config/env");
const { clientIp } = require("../utils/helpers");

// Content-Security-Policy: injected/external scripts aur unknown origins block.
// - cdn.jsdelivr.net: hls.js / dash.js player libraries
// - 'unsafe-inline' (script/style): existing pages inline <script>/<style> use karte hain;
//   external injection phir bhi blocked rehta hai (sirf self + jsdelivr allowed)
// - media/connect/img: TeraBox CDN + worker proxy ke dynamic https origins
// - frame-src https: ad network iframe ke liye
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self' https:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self' https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'"
].join("; ");

function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Strict-Transport-Security", "max-age=15552000");
  res.setHeader("Content-Security-Policy", CSP);
  next();
}

// Same-origin requests ko CORS ki zarurat nahi. Sirf .env ke CORS_ORIGINS wale sites allowed.
function corsMiddleware(req, res, next) {
  const origin = String(req.get("origin") || "").replace(/\/+$/, "");
  if (origin && CORS_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Device-Id, X-Browser-Fp");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();
  }
  next();
}

// Simple in-memory rate limiter (single server ke liye kaafi hai)
function rateLimit({ windowMs, max, message, keyFn }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, Math.max(windowMs, 30000));
  if (timer.unref) timer.unref();

  return (req, res, next) => {
    const key = keyFn ? keyFn(req) : clientIp(req);
    const now = Date.now();
    let e = hits.get(key);
    if (!e || e.reset <= now) {
      e = { count: 0, reset: now + windowMs };
      hits.set(key, e);
    }
    e.count += 1;
    if (e.count > max) {
      const retry = Math.max(1, Math.ceil((e.reset - now) / 1000));
      res.set("Retry-After", String(retry));
      return res.status(429).json({
        ok: false,
        code: "RATE_LIMITED",
        error: message || "Bahut zyada requests. Thoda ruk kar dobara try karein.",
        retry_after_seconds: retry
      });
    }
    next();
  };
}

module.exports = { securityHeaders, corsMiddleware, rateLimit };