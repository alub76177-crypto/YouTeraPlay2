const crypto = require("crypto");
const { pool } = require("../db/pool");
const { SIGN_SECRET } = require("../config/env");
const { clientIp } = require("../utils/helpers");

// Client ko asli surl ki jagah public_id ("yt_...") milta hai. Yahan wapas asli surl banta hai.
async function lookupVideo(id) {
  const { rows } = await pool.query(
    "SELECT surl, share_url, public_id, is_blocked FROM thumbnails WHERE surl = $1 OR public_id = $1 LIMIT 1",
    [String(id || "")]
  );
  return rows[0] || null;
}

function sharePassword(url, explicit) {
  if (explicit) return explicit;
  try {
    const u = new URL(url);
    const q = u.searchParams.get("pwd");
    if (q) return q;
    const m = u.hash.match(/pwd=([^&\s]+)/);
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

const hashPwd = (pwd) =>
  pwd ? crypto.createHmac("sha256", SIGN_SECRET).update(`pwd|${pwd}`).digest("hex") : "";

function stripPassword(url) {
  const u = new URL(url);
  u.searchParams.delete("pwd");
  u.hash = "";
  return u.href;
}

// Same link ko ek waqt me sirf ek request resolve karti hai (single server)
const locks = new Map();
async function lock(key) {
  while (locks.has(key)) await locks.get(key);
  let done;
  locks.set(key, new Promise((r) => (done = r)));
  return () => {
    locks.delete(key);
    done();
  };
}

// Ek IP ka ek video par 6 ghante me ek hi view
const VIEW_MS = 6 * 3600 * 1000;
const seen = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, t] of seen) if (t <= now) seen.delete(k);
}, 600000).unref();

function viewIncrement(req, surl) {
  const key = `${clientIp(req)}|${surl}`;
  if ((seen.get(key) || 0) > Date.now()) return 0;
  seen.set(key, Date.now() + VIEW_MS);
  return 1;
}

module.exports = { lookupVideo, sharePassword, hashPwd, stripPassword, lock, viewIncrement };
