const { pool } = require("../db/pool");
const { getBearerUser } = require("../utils/auth");
const { clientIp } = require("../utils/helpers");
const crypto = require("crypto");

const GUEST_LIMIT = 10;
const USER_LIMIT = 35;
const WINDOW_SECONDS = 6 * 3600;

let tableReady = false;

async function ensureQuotaTable() {
  if (tableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS play_quotas (
      quota_key TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'guest',
      used_count INT NOT NULL DEFAULT 0,
      window_started_at TIMESTAMPTZ,
      last_surl TEXT DEFAULT ''
    )
  `);
  await pool.query(`ALTER TABLE play_quotas ALTER COLUMN window_started_at DROP NOT NULL`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_play_quotas_window ON play_quotas (window_started_at)`).catch(() => {});
  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS all_access_until TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS starter_until TIMESTAMPTZ
  `).catch(() => {});
  tableReady = true;
}

async function getUserEntitlementsById(userId) {
  if (!userId) {
    return { tier: "free", unlimitedPlays: false, adFree: false, hdUnlocked: false, downloadsUnlocked: false };
  }
  await ensureQuotaTable();
  const { rows } = await pool.query(
    "SELECT premium_plan, premium_until, all_access_until, starter_until FROM users WHERE id = $1",
    [userId]
  );
  if (!rows.length) {
    return { tier: "free", unlimitedPlays: false, adFree: false, hdUnlocked: false, downloadsUnlocked: false };
  }
  const r = rows[0];
  const now = Date.now();
  const allAccessMs = r.all_access_until ? new Date(r.all_access_until).getTime() : 0;
  const starterMs = r.starter_until ? new Date(r.starter_until).getTime() : 0;
  const legacyMs = r.premium_until ? new Date(r.premium_until).getTime() : 0;

  if (allAccessMs > now || (legacyMs > now && r.premium_plan !== "Starter Pass" && !starterMs)) {
    return {
      tier: "all_access",
      premiumPlan: r.premium_plan || "All-Access Pro",
      premiumUntil: new Date(allAccessMs || legacyMs).toISOString(),
      unlimitedPlays: true,
      adFree: true,
      hdUnlocked: true,
      downloadsUnlocked: true
    };
  }
  if (starterMs > now || (legacyMs > now && r.premium_plan === "Starter Pass")) {
    return {
      tier: "starter",
      premiumPlan: "Starter Pass (24h)",
      premiumUntil: new Date(starterMs || legacyMs).toISOString(),
      unlimitedPlays: true,
      adFree: true,
      hdUnlocked: false,
      downloadsUnlocked: false
    };
  }
  return { tier: "free", unlimitedPlays: false, adFree: false, hdUnlocked: false, downloadsUnlocked: false };
}

function normalizeIp(raw) {
  let ip = String(raw || "").trim();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return ip || "unknown";
}

function parseCookieDid(req) {
  const raw = req.get("cookie") || "";
  const m = raw.match(/(?:^|;\s*)ytp_did=([^;]+)/);
  return m ? decodeURIComponent(m[1]).trim().slice(0, 64) : "";
}

// Identity = ek hi PRIMARY key. Guest -> IP hash, logged-in -> user id.
// Purane dev/fp side-keys hata diye gaye: IP rotation VPN se phir bhi possible
// hai (har IP-based quota system ki fundamental limit hai), par device-header
// rotation se ab koi extra bucket nahi milta — enforcement sirf primary par hai.
// keys[0] ad-owner binding mein bhi waise hi use hota hai (ads untouched).
function getIdentity(req) {
  const user = getBearerUser(req);
  if (user) {
    return {
      role: "user",
      keys: [`user:${user.id}`],
      limit: USER_LIMIT,
      userId: user.id
    };
  }

  const ip = normalizeIp(clientIp(req)); // header sirf trusted proxy (tunnel) se maane jaate hain
  const ipHash = crypto.createHash("sha256").update(`ip:${ip}`).digest("hex").slice(0, 24);

  return {
    role: "guest",
    keys: [`guest_ip:${ipHash}`],
    limit: GUEST_LIMIT,
    userId: null,
    deviceId: String(req.get("x-device-id") || parseCookieDid(req) || "").trim().slice(0, 64)
  };
}

function premiumState(ent) {
  return {
    role: "premium",
    used: 0,
    limit: 999999,
    remaining: 999999,
    exceeded: false,
    reset_in_seconds: 0,
    charged: false,
    ...ent
  };
}

function stateFor(id, ent, used, resetSec) {
  return {
    role: id.role,
    used,
    limit: id.limit,
    remaining: Math.max(0, id.limit - used),
    exceeded: used >= id.limit,
    reset_in_seconds: resetSec,
    charged: false,
    ...ent
  };
}

async function getQuotaState(req) {
  await ensureQuotaTable();
  const id = getIdentity(req);
  const ent = await getUserEntitlementsById(id.userId);
  if (ent.unlimitedPlays) return premiumState(ent);

  const key = id.keys[0];
  const { rows } = await pool.query(
    `SELECT used_count,
            CASE WHEN window_started_at IS NULL THEN NULL
                 ELSE EXTRACT(EPOCH FROM (NOW() - window_started_at))::INT
            END AS elapsed_s
     FROM play_quotas WHERE quota_key = $1`,
    [key]
  );

  if (!rows.length) return stateFor(id, ent, 0, 0);

  const row = rows[0];
  const elapsed = row.elapsed_s === null ? 0 : Math.max(0, row.elapsed_s || 0);

  // Window khatam -> row turant reset (used_count 0, window NULL)
  if (row.elapsed_s !== null && elapsed >= WINDOW_SECONDS) {
    await pool.query(
      "UPDATE play_quotas SET used_count = 0, window_started_at = NULL, last_surl = '' WHERE quota_key = $1",
      [key]
    );
    return stateFor(id, ent, 0, 0);
  }

  const used = Math.max(0, row.used_count || 0);
  if (used === 0) return stateFor(id, ent, 0, 0);
  const resetSec = row.elapsed_s === null ? WINDOW_SECONDS : Math.max(0, WINDOW_SECONDS - elapsed);
  return stateFor(id, ent, used, resetSec);
}

/**
 * ATOMIC quota reserve — /create mein resolve se PEHLE call hota hai.
 *
 * Pehle ka flow (check -> resolve -> record) race-prone tha: parallel requests
 * sab quota-check pass kar leti aur unlimited plays ho jaate the. Ab increment
 * ek hi guarded INSERT..ON CONFLICT statement mein hota hai:
 *   - window active + used >= limit  -> row update NAHI hoti (exceeded)
 *   - warna atomically +1 aur naya window start (pehli play par)
 * Return: { ok, state } — ok=false ka matlab "pehle hi exceeded tha, charge nahi hua".
 * state.charged = true ka matlab is call ne quota consume kiya (resolve fail hone
 * par caller ko releasePlay() se wapas dena chahiye).
 */
async function reservePlay(req, surl = "") {
  await ensureQuotaTable();
  const id = getIdentity(req);
  const ent = await getUserEntitlementsById(id.userId);
  if (ent.unlimitedPlays) return { ok: true, state: premiumState(ent) };

  const cleanSurl = String(surl || "").trim().slice(0, 120);
  const key = id.keys[0];

  // Same-video replay dedupe (window ke andar last_surl match -> no charge).
  // Ye plain read hai; race mein sirf ek extra count ho sakta hai (fail-closed direction).
  if (cleanSurl) {
    const prev = await pool.query(
      `SELECT used_count, last_surl,
              CASE WHEN window_started_at IS NULL THEN NULL
                   ELSE EXTRACT(EPOCH FROM (NOW() - window_started_at))::INT
              END AS elapsed_s
       FROM play_quotas WHERE quota_key = $1`,
      [key]
    );
    const p = prev.rows[0];
    if (
      p &&
      p.last_surl === cleanSurl &&
      (p.used_count || 0) > 0 &&
      (p.elapsed_s === null || Math.max(0, p.elapsed_s || 0) < WINDOW_SECONDS)
    ) {
      return {
        ok: true,
        state: stateFor(id, ent, Math.max(0, p.used_count || 0), Math.max(0, WINDOW_SECONDS - (p.elapsed_s || 0)))
      };
    }
  }

  const { rows } = await pool.query(
    `INSERT INTO play_quotas (quota_key, role, used_count, window_started_at, last_surl)
     VALUES ($1, $2, 1, NOW(), $3)
     ON CONFLICT (quota_key) DO UPDATE SET
       used_count = CASE
         WHEN play_quotas.window_started_at IS NULL
           OR play_quotas.window_started_at < NOW() - ($5 || ' seconds')::INTERVAL
         THEN 1
         ELSE play_quotas.used_count + 1
       END,
       window_started_at = CASE
         WHEN play_quotas.window_started_at IS NULL
           OR play_quotas.window_started_at < NOW() - ($5 || ' seconds')::INTERVAL
         THEN NOW()
         ELSE play_quotas.window_started_at
       END,
       last_surl = $3
     WHERE play_quotas.window_started_at IS NULL
        OR play_quotas.window_started_at < NOW() - ($5 || ' seconds')::INTERVAL
        OR play_quotas.used_count < $4
     RETURNING used_count, EXTRACT(EPOCH FROM (NOW() - window_started_at))::INT AS elapsed_s`,
    [key, id.role, cleanSurl, id.limit, String(WINDOW_SECONDS)]
  );

  if (!rows.length) {
    // Guard fail -> pehle hi limit cross thi. Current state wapas do (no charge).
    const cur = await getQuotaState(req);
    return { ok: false, state: { ...cur, charged: false } };
  }

  const used = Math.max(0, rows[0].used_count || 0);
  const elapsed = Math.max(0, rows[0].elapsed_s || 0);
  const resetSec = Math.max(0, WINDOW_SECONDS - elapsed) || WINDOW_SECONDS;
  return {
    ok: true,
    state: {
      role: id.role,
      used,
      limit: id.limit,
      remaining: Math.max(0, id.limit - used),
      exceeded: used >= id.limit,
      reset_in_seconds: resetSec,
      charged: true,
      ...ent
    }
  };
}

/**
 * Resolve fail hone par reservation wapas. Sirf wahi row jiska last_surl is
 * surl se match karta hai (concurrent flows safe rehte hain).
 */
async function releasePlay(req, surl = "") {
  const cleanSurl = String(surl || "").trim().slice(0, 120);
  if (!cleanSurl) return;
  await ensureQuotaTable();
  const id = getIdentity(req);
  await pool.query(
    `UPDATE play_quotas
     SET used_count = GREATEST(used_count - 1, 0), last_surl = ''
     WHERE quota_key = $1 AND last_surl = $2 AND used_count > 0`,
    [id.keys[0], cleanSurl]
  ).catch(() => {});
}

// /api/quota/record ab bhi idempotent hai: same-surl replay dedupe ho jaata hai.
const recordSuccessfulPlay = reservePlay;

// Purane dev/fp keys + dead windows wali rows ka cleanup (DB bloat fix)
async function cleanupPlayQuotas() {
  await pool.query(
    `DELETE FROM play_quotas
     WHERE window_started_at IS NULL
        OR window_started_at < NOW() - ($1 || ' seconds')::INTERVAL`,
    [String(WINDOW_SECONDS * 2)]
  );
}

// Lists (public/bookmarks/history) ke liye: HD allowed? limit khatam?
async function getListAccess(req) {
  const st = await getQuotaState(req);
  return { hd: Boolean(st.hdUnlocked), locked: Boolean(st.exceeded) };
}

module.exports = {
  getQuotaState,
  reservePlay,
  releasePlay,
  recordSuccessfulPlay,
  cleanupPlayQuotas,
  getUserEntitlementsById,
  getBearerUser,
  decodeBearerUser: getBearerUser,
  getIdentity,
  getListAccess
};
