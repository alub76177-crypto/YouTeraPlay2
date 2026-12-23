const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db/pool");
const { createAuthToken, verifyAuthToken, getBearerUser, TOKEN_TTL_SECONDS } = require("../utils/auth");
const { logLine, clientIp } = require("../utils/helpers");
const { rateLimit } = require("../middleware/security");

const router = express.Router();
const GMAIL_REGEX = /^[a-z0-9._%+-]+@gmail\.com$/;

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

// Forgot password rate limits (IP + per-email)
const forgotIpLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 8,
  keyFn: (req) => clientIp(req),
  message: "Too many reset token requests. Please wait a few minutes."
});

const forgotEmailLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 4,
  keyFn: (req) => String(req.body?.email || "").trim().toLowerCase().slice(0, 254) || clientIp(req),
  message: "Too many reset requests for this Gmail. Please try again later."
});

// Direct web signup disabled — accounts only via Telegram Bot
router.post("/api/auth/signup", (req, res) => {
  return res.status(403).json({
    ok: false,
    error: "Sign up is only available via our Telegram Bot."
  });
});

// Verify Gmail exists in DB, then generate a 32-char token valid for 15 minutes
router.post("/api/auth/forgot-token", forgotIpLimiter, forgotEmailLimiter, async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();

  if (!email || email.length > 254 || !GMAIL_REGEX.test(email)) {
    return res.status(400).json({
      ok: false,
      error: "Invalid Gmail address. Please enter a valid @gmail.com address."
    });
  }

  let client;
  try {
    const found = await pool.query(
      "SELECT id, email, telegram_id FROM users WHERE email = $1",
      [email]
    );

    // Account ho ya na ho, jawab ek jaisa (Gmail check na ho sake)
    const user = found.rows[0];
    if (!user || !user.telegram_id) {
      return res.json({
        ok: true,
        token: crypto.randomBytes(16).toString("hex"),
        email,
        expires_at: new Date(Date.now() + 900000),
        expires_in_seconds: 900
      });
    }

    const ip = String(clientIp(req) || "").slice(0, 120);
    const token = crypto.randomBytes(16).toString("hex"); // exact 32 chars

    client = await pool.connect();
    await client.query("BEGIN");

    const inserted = await client.query(
      `INSERT INTO password_reset_tokens (token, user_id, email, created_ip, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '15 minutes')
       RETURNING token, expires_at`,
      [token, user.id, user.email, ip]
    );

    await client.query("COMMIT");

    const row = inserted.rows[0];
    logLine(`AUTH FORGOT TOKEN created user_id=${user.id} ip=${ip}`);
    return res.json({
      ok: true,
      token: row.token,
      email: user.email,
      expires_at: row.expires_at,
      expires_in_seconds: 900
    });
  } catch (e) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    logLine(`AUTH FORGOT TOKEN error: ${e.message}`);
    return res.status(500).json({
      ok: false,
      error: "Could not generate reset token. Please try again."
    });
  } finally {
    if (client) client.release();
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
    const sid = crypto.randomBytes(24).toString("hex");
    await pool.query(
      "INSERT INTO user_sessions (sid, user_id, expires_at) VALUES ($1, $2, NOW() + ($3 || ' seconds')::INTERVAL)",
      [sid, user.id, String(TOKEN_TTL_SECONDS)]
    );
    const token = createAuthToken(user, sid);

    logLine(`AUTH LOGIN: id=${user.id}`);
    return res.json({ ok: true, token, user });
  } catch (e) {
    logLine(`AUTH LOGIN error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Server error during login" });
  }
});

// Logout: isi device ka token server par cancel
router.post("/api/auth/logout", async (req, res) => {
  const user = getBearerUser(req);
  try {
    if (user) {
      await pool.query("DELETE FROM user_sessions WHERE sid = $1 AND user_id = $2", [user.sid, user.id]);
      logLine(`AUTH LOGOUT: id=${user.id}`);
    }
    return res.json({ ok: true });
  } catch (e) {
    logLine(`AUTH LOGOUT error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Server error during logout" });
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