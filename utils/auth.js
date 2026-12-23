const crypto = require("crypto");
const { AUTH_SECRET } = require("../config/env");

/**
 * Shared bearer-token utilities (single source of truth).
 *
 * Pehle yahi logic authRoutes / rewardRoutes / historyRoutes / bookmarkRoutes /
 * quotaService — sab mein copy-paste tha. Ab ek hi jagah hai aur comparison
 * crypto.timingSafeEqual se hota hai (timing-attack safe).
 *
 * Token format: base64url(payload).base64url(HMAC-SHA256(payload))
 * Payload: { id, sid, username, email, iat, exp }  — exp epoch seconds (30 din)
 */

const TOKEN_TTL_SECONDS = 30 * 86400;

function createAuthToken(user, sid) {
  const payload = Buffer.from(
    JSON.stringify({
      id: user.id,
      sid,
      username: user.username,
      email: user.email,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS
    })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", AUTH_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function verifyAuthToken(token) {
  try {
    const [payload, sig] = String(token || "").split(".");
    if (!payload || !sig) return null;
    const expected = crypto.createHmac("sha256", AUTH_SECRET).update(payload).digest("base64url");
    if (!safeEqual(sig, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data || !data.id || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

function getBearerUser(req) {
  const auth = String(req.headers.authorization || "");
  if (!auth.startsWith("Bearer ")) return null;
  return verifyAuthToken(auth.slice(7).trim());
}

// Purane import names ke saath compatibility
const decodeBearerUser = getBearerUser;

module.exports = { createAuthToken, verifyAuthToken, getBearerUser, decodeBearerUser, safeEqual, TOKEN_TTL_SECONDS };