const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db/pool");
const { createAuthToken, verifyAuthToken } = require("../utils/auth");
const { logLine, clientIp } = require("../utils/helpers");
const { rateLimit } = require("../middleware/security");

const router = express.Router();

const scryptAsync = (pw, salt, len) =>
  new Promise((resolve, reject) => crypto.scrypt(pw, salt, len, (e, k) => (e ? reject(e) : resolve(k))));

// async scrypt: server ka event loop block nahi hota
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = (await scryptAsync(password, salt, 64)).toString("hex");
  return `${salt}:${hash}`;
}

async function verifyPassword(password, stored) {
  const [salt, key] = String(stored || "").split(":");
  if (!salt || !key) return false;
  const derived = await scryptAsync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// Per-account brute-force limit: ek email par 15 min mein max 8 attempts
// (IP limit ke saath-saath — attacker IP ghuma kar bhi ek account par nahi try kar sakta)
const loginAccountLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 8,
  keyFn: (req) => String(req.body?.email || "").trim().toLowerCase().slice(0, 254) || clientIp(req),
  message: "Bahut zyada login attempts is account par. Thodi der baad try karein."
});

router.post("/api/auth/signup", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const confirmPassword = String(req.body?.confirm_password || "");

  if (username.length > 50 || email.length > 254 || password.length > 200) {
    return res.status(400).json({ ok: false, error: "Input too long" });
  }
  if (username.length < 2) {
    return res.status(400).json({ ok: false, error: "Username must be at least 2 characters" });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: "Please enter a valid email address" });
  }
  if (password.length < 6) {
    return res.status(400).json({ ok: false, error: "Password must be at least 6 characters" });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ ok: false, error: "Passwords do not match" });
  }

  try {
    const pwHash = await hashPassword(password);
    // Race-safe: check-then-insert ki jagah single atomic statement.
    // Parallel signups ab 500 nahi, clean 409 dega.
    const inserted = await pool.query(
      `INSERT INTO users (username, email, password_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, username, email`,
      [username, email, pwHash]
    );
    if (inserted.rowCount === 0) {
      return res.status(409).json({ ok: false, error: "Email already registered. Please login." });
    }
    const user = inserted.rows[0];
    const token = createAuthToken(user);

    logLine(`AUTH SIGNUP: id=${user.id}`);
    return res.json({ ok: true, token, user });
  } catch (e) {
    logLine(`AUTH SIGNUP error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Server error during signup" });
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
    // DB fail par token data echo NahI karte (pehle purana user object leak hota tha)
    return res.status(401).json({ ok: false, error: "Not logged in" });
  }
});

module.exports = router;
