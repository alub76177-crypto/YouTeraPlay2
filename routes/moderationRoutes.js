const express = require("express");
const { pool } = require("../db/pool");
const { logLine, clientIp } = require("../utils/helpers");
const { safeEqual } = require("../utils/auth");
const { lookupVideo } = require("../services/videoAccess");

const router = express.Router();

router.post("/api/report", async (req, res) => {
  try {
    const video = await lookupVideo(req.body?.surl);
    if (!video) return res.status(404).json({ ok: false, error: "Video not found" });
    await pool.query(
      `INSERT INTO reports (surl, reason, ip) VALUES ($1, $2, $3)
       ON CONFLICT (surl, ip) DO NOTHING`,
      [video.surl, String(req.body?.reason || "").slice(0, 500), String(clientIp(req)).slice(0, 60)]
    );
    res.json({ ok: true });
  } catch (e) {
    logLine(`REPORT error: ${e.message}`);
    res.status(500).json({ ok: false, error: "Unable to save report" });
  }
});

// Admin: .env me ADMIN_KEY (kam se kam 24 characters) set karna zaroori hai
function adminOnly(req, res, next) {
  const key = String(process.env.ADMIN_KEY || "").trim();
  if (key.length < 24 || !safeEqual(req.get("x-admin-key"), key)) {
    return res.status(403).json({ ok: false, error: "Forbidden" });
  }
  next();
}

router.get("/api/admin/reports", adminOnly, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.surl, t.title, t.is_blocked, COUNT(*)::INT AS reports, MAX(r.reason) AS reason
     FROM reports r LEFT JOIN thumbnails t ON t.surl = r.surl
     GROUP BY r.surl, t.title, t.is_blocked ORDER BY reports DESC LIMIT 200`
  );
  res.json({ ok: true, reports: rows });
});

// body: { "surl": "...", "blocked": true }  (blocked:false = wapas chalu)
router.post("/api/admin/block", adminOnly, async (req, res) => {
  const id = String(req.body?.surl || "").trim();
  if (!id) return res.status(400).json({ ok: false, error: "surl required" });
  const blocked = req.body?.blocked !== false;
  const video = await lookupVideo(id);
  const surl = video ? video.surl : id;
  await pool.query(
    `INSERT INTO thumbnails (surl, share_url, title, is_blocked, is_public)
     VALUES ($1, '', 'blocked', $2, FALSE)
     ON CONFLICT (surl) DO UPDATE SET is_blocked = $2`,
    [surl, blocked]
  );
  if (blocked) await pool.query("DELETE FROM videos WHERE split_part(surl, '#', 1) = $1", [surl]);
  logLine(`ADMIN block=${blocked} surl=${surl}`);
  res.json({ ok: true, surl, blocked });
});

module.exports = router;
