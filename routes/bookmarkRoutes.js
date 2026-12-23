const express = require("express");
const { pool } = require("../db/pool");
const { logLine, baseUrlOf, listPlayInfo } = require("../utils/helpers");
const { getBearerUser } = require("../utils/auth");
const { getListAccess } = require("../services/quotaService");
const { lookupVideo } = require("../services/videoAccess");

const router = express.Router();

function getUserFromRequest(req) {
  return getBearerUser(req); // utils/auth — timing-safe, single source of truth
}

router.get("/api/bookmarks/ids", async (req, res) => {
  try {
    const user = getUserFromRequest(req);
    if (!user) return res.json({ ok: true, loggedIn: false, surls: [] });
    const { rows } = await pool.query(
      `SELECT t.public_id AS surl FROM bookmarks b JOIN thumbnails t ON t.surl = b.surl
       WHERE b.user_id = $1 ORDER BY b.created_at DESC`,
      [user.id]
    );
    return res.json({ ok: true, loggedIn: true, surls: rows.map((r) => r.surl) });
  } catch (e) {
    logLine(`BOOKMARKS IDS error: ${e.message}`);
    return res.status(500).json({ ok: false, surls: [] });
  }
});

router.get("/api/bookmarks", async (req, res) => {
  try {
    const user = getUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ ok: false, code: "LOGIN_REQUIRED", error: "Login to view your bookmarks" });
    }

    const base = baseUrlOf(req);
    const access = await getListAccess(req);
    const { rows } = await pool.query(`
      SELECT b.surl, b.created_at AS bookmarked_at,
             t.public_id, t.title, t.thumbnail_url, t.size_mb,
             t.duration_s, t.views, t.created_at,
             v.token AS active_token, v.default_quality,
             v.url_1080, v.url_720, v.url_480, v.url_360,
             EXTRACT(EPOCH FROM (v.expires_at - NOW()))::INT AS rem_seconds
      FROM bookmarks b
      JOIN thumbnails t ON t.surl = b.surl
      LEFT JOIN videos v ON b.surl = v.surl AND v.expires_at > NOW()
      WHERE b.user_id = $1 AND NOT t.is_blocked
      ORDER BY b.created_at DESC
      LIMIT 200
    `, [user.id]);

    const videos = rows.map((r) => {
      const hasActive = Boolean(r.active_token);
      return {
        surl: r.public_id,
        title: r.title,
        thumbnail_url: r.thumbnail_url || "",
        size_mb: Number(r.size_mb || 0),
        duration_s: r.duration_s || 0,
        views: r.views || 1,
        bookmarked_at: r.bookmarked_at,
        created_at: r.created_at || null,
        ...listPlayInfo(r, base, access),
        expires_in_seconds: Math.max(0, r.rem_seconds || 0)
      };
    });

    return res.json({ ok: true, count: videos.length, videos });
  } catch (e) {
    logLine(`BOOKMARKS GET error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Unable to load bookmarks" });
  }
});

router.post("/api/bookmarks/toggle", async (req, res) => {
  try {
    const user = getUserFromRequest(req);
    if (!user) {
      return res.status(401).json({ ok: false, code: "LOGIN_REQUIRED", error: "Login required" });
    }

    let surl = String(req.body?.surl || "").trim();
    if (!surl && req.body?.url) {
      const m = String(req.body.url).match(/\/s\/([A-Za-z0-9_-]+)/);
      if (m) surl = m[1];
    }
    if (!surl) return res.status(400).json({ ok: false, error: "surl required" });
    const video = await lookupVideo(surl);
    if (video) surl = video.surl;

    const del = await pool.query(
      "DELETE FROM bookmarks WHERE user_id = $1 AND surl = $2 RETURNING surl",
      [user.id, surl]
    );
    if (del.rowCount > 0) {
      return res.json({ ok: true, bookmarked: false, surl: (video && video.public_id) || surl });
    }

    const ins = await pool.query(`
      INSERT INTO bookmarks (user_id, surl, created_at)
      SELECT $1, $2, NOW()
      WHERE EXISTS (SELECT 1 FROM thumbnails WHERE surl = $2)
      ON CONFLICT (user_id, surl) DO NOTHING
      RETURNING surl
    `, [user.id, surl]);

    return res.json({ ok: true, bookmarked: ins.rowCount > 0, surl: (video && video.public_id) || surl });
  } catch (e) {
    logLine(`BOOKMARKS TOGGLE error: ${e.message}`);
    return res.status(500).json({ ok: false, error: "Unable to update bookmark" });
  }
});

module.exports = router;
