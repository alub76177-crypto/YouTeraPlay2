const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db/pool");
const { createAuthToken, verifyAuthToken } = require("../utils/auth");
const { logLine, clientIp } = require("../utils/helpers");
const { rateLimit } = require("../middleware/security");

const router = express.Router();

const scryptAsync = (pw, salt, len) =>
  new Promise((resolve, reject) => crypto.scrypt(pw, salt, len, (e, k) => (e ? reject(e) : resolve(k))));

async function verifyPassword(password, stored) {
  const [salt, key] = String(stored || "").split(":");
  if (!salt || !key) return false;
  const derived = await scryptAsync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// Per-account brute-force limit: ek email par 15 min mein max 8 attempts
const loginAccountLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 8,
  keyFn: (req) => String(req.body?.email || "").trim().toLowerCase().slice(0, 254) || clientIp(req),
  message: "Bahut zyada login attempts is account par. Thodi der baad try karein."
});

// Forgot password token spam protection: 15 min mein max 6 tokens per IP
const forgotTokenLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 6,
  keyFn: (req) => clientIp(req),
  message: "Too many reset token requests. Please wait a few minutes."
});

// Direct web signup disabled — accounts only via Telegram Bot
router.post("/api/auth/signup", (req, res) => {
  return res.status(403).json({
    ok: false,
    error: "Sign up is only available via our Telegram Bot."
  });
});

// Generate 32-character random token valid for 15 minutes
router.post("/api/auth/forgot-token", forgotTokenLimiter, async (req, res) => {
  try {
    const token = crypto.randomBytes(16).toString("hex"); // exact 32 chars
    const ip = String(clientIp(req) || "").slice(0, 120);

    const inserted = await pool.query(
      `INSERT INTO password_reset_tokens (token, created_ip, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '15 minutes')
       RETURNING token, expires_at`,
      [token, ip]
    );

    const row = inserted.rows[0];
    logLine(`AUTH FORGOT TOKEN created ip=${ip}`);
    return res.json({
      ok: true,
      token: row.token,
      expires_at: row.expires_at,
      expires_in_seconds: 900
    });
  } catch (e) {
    logLine(`AUTH FORGOT TOKEN error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Could not generate reset token. Please try again." });
  }
});

router.post("/api/auth/login", loginAccountLimiter, async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!email || !password || password.length > 200) {
    return res.status(400).json({ ok: false, error: "Invalid login credentials" });
  }

  try {
    const found = await pool.query(
      "SELECT id, username, email, password_hash, premium_plan, premium_until FROM users WHERE email = $1",
      [email]
    );
    if (!found.rows.length) {
      return res.status(401).json({ ok: false, error: "Invalid login credentials" });
    }

    const row = found.rows[0];
    if (!(await verifyPassword(password, row.password_hash))) {
      return res.status(401).json({ ok: false, error: "Invalid login credentials" });
    }

    const isPrem = row.premium_until && new Date(row.premium_until).getTime() > Date.now();
    const user = {
      id: row.id,
      username: row.username,
      email: row.email,
      premium_plan: isPrem ? row.premium_plan : null,
      premium_until: isPrem ? row.premium_until : null
    };
    const token = createAuthToken(user);

    logLine(`AUTH LOGIN: id=${user.id}`);
    return res.json({ ok: true, token, user });
  } catch (e) {
    logLine(`AUTH LOGIN error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Server error during login" });
  }
});

router.get("/api/auth/me", async (req, res) => {
  const auth = req.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const decoded = verifyAuthToken(token);
  if (!decoded) {
    return res.status(401).json({ ok: false, error: "Not logged in" });
  }
  try {
    const r = await pool.query(
      "SELECT id, username, email, premium_plan, premium_until FROM users WHERE id = $1",
      [decoded.id]
    );
    if (!r.rows.length) {
      return res.status(401).json({ ok: false, error: "Not logged in" });
    }
    const row = r.rows[0];
    const isPrem = row.premium_until && new Date(row.premium_until).getTime() > Date.now();
    return res.json({
      ok: true,
      user: {
        id: row.id,
        username: row.username,
        email: row.email,
        premium_plan: isPrem ? row.premium_plan : null,
        premium_until: isPrem ? row.premium_until : null
      }
    });
  } catch (e) {
    return res.status(401).json({ ok: false, error: "Not logged in" });
  }
});

module.exports = router;
