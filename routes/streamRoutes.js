const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db/pool");
const { cookieHeader, PLAYLIST_TTL, CACHE_TTL, SIGN_SECRET } = require("../config/env");
const {
  logLine,
  surlOf,
  validShareUrl,
  normalizeToken,
  extractThumbnail,
  baseUrlOf,
  signWorkerUrl,
  buildStreamUrl,
  tokenFromFastStreamUrl,
  verifyStreamAccess
} = require("../utils/helpers");
const { decodeBearerUser, safeEqual } = require("../utils/auth");
const { resolveShare, resolveDlink } = require("../services/terabox");
const { reservePlay, releasePlay, getUserEntitlementsById } = require("../services/quotaService");
const ads = require("../services/adService");
const { fetchAllPlaylists } = require("../services/streamResolver");
const { lookupVideo, sharePassword, hashPwd, stripPassword, lock, viewIncrement } = require("../services/videoAccess");

const router = express.Router();

// Publish token: video browser me sach me chalne ke baad hi /api/played se public hota hai.
// Sirf /create hi ye token bana sakta hai, isliye koi bhi random surl public nahi kar sakta.
const publishSig = (surl, exp) =>
  crypto.createHmac("sha256", SIGN_SECRET).update(`publish|${surl}|${exp}`).digest("hex");

function publishToken(surl) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${surl}.${exp}.${publishSig(surl, exp)}`;
}

async function handleCreateInner(req, res, ctx) {
  const p = req.method === "POST" ? req.body || {} : req.query || {};
  let url = String(p.url || "").trim();
  const pwdParam = (p.pwd || "").trim();
  const nameFilter = (p.file || "").trim() || null;
  const fsId = (p.fs_id || "").trim() || null;
  const qPref = (p.q || "").trim() || null;
  const adPass = String(p.ad_pass || "").trim();

  if (!url || !validShareUrl(url)) {
    logLine(`[ERROR] Invalid URL rejected: ${url || "(empty)"}`);
    return res.status(400).json({ ok: false, error: "Invalid TeraBox share URL" });
  }
  let surl = surlOf(url);
  if (!surl || !/^[A-Za-z0-9_-]{4,120}$/.test(surl)) {
    return res.status(400).json({ ok: false, error: "Invalid share URL" });
  }
  if (qPref && !["1080", "720", "480", "360"].includes(qPref)) {
    return res.status(400).json({ ok: false, error: "Supported quality: 1080, 720, 480, 360" });
  }

  // public_id wala link -> asli share link; blocked video band
  const known = await lookupVideo(surl);
  if (known && known.is_blocked) {
    return res.status(451).json({ ok: false, code: "BLOCKED", error: "Ye video hata diya gaya hai." });
  }
  if (surl.startsWith("yt_")) {
    if (!known || !known.share_url) return res.status(404).json({ ok: false, error: "Video not found" });
    surl = known.surl;
    url = known.share_url;
  }
  ctx.surl = surl;

  const pwd = sharePassword(url, String(pwdParam || "").trim());
  const pwdHash = hashPwd(pwd);
  const isDefaultFile = !nameFilter && !fsId;
  const cacheKey = isDefaultFile ? surl : `${surl}#${hashPwd(`${fsId || ""}|${nameFilter || ""}`).slice(0, 16)}`;

  // ---- ATOMIC quota reserve (resolve se pehle) ----
  // Race-proof: parallel /create calls ab quota check pass karke unlimited
  // plays nahi le sakte — increment ek hi guarded statement mein hota hai.
  const rsv = await reservePlay(req, surl);
  if (!rsv.ok) {
    const quota = rsv.state;
    if (ads.config.enabled) {
      // Limit ke baad har video se pehle ek ad zaroori (ad_pass = 1 play)
      const passNonce = await ads.consumePass(req, adPass);
      if (!passNonce) {
        return res.status(402).json({
          ok: false,
          code: "AD_REQUIRED",
          role: quota.role,
          used: quota.used,
          limit: quota.limit,
          ad_min_seconds: ads.config.minSeconds,
          error: "Limit khatam. Video chalane ke liye ek ad dekhna hoga."
        });
      }
      ctx.passId = passNonce;
    } else {
      return res.status(429).json({
        ok: false,
        code: "QUOTA_EXCEEDED",
        role: quota.role,
        used: quota.used,
        limit: quota.limit,
        reset_in_seconds: quota.reset_in_seconds,
        error: quota.role === "guest"
          ? "Guest limit reached. Please login for more plays."
          : "Too many requests, please try again later."
      });
    }
  } else if (rsv.state.charged) {
    ctx.reserved = true; // resolve fail hua to wrapper releasePlay() karega
  }

  // Block hua video "1" hata kar/laga kar dusre link se bhi na chale
  const blockedAlias = await pool.query(
    "SELECT 1 FROM thumbnails WHERE is_blocked AND regexp_replace(surl, '^1', '') = $1 LIMIT 1",
    [surl.replace(/^1/, "")]
  );
  if (blockedAlias.rowCount) {
    return res.status(451).json({ ok: false, code: "BLOCKED", error: "Ye video hata diya gaya hai." });
  }

  const base = baseUrlOf(req);

  try {
    ctx.unlock = await lock(cacheKey);
    // 1. Check active cache in `videos` table (CACHE_TTL window)
    const existingRes = await pool.query(
      `
      SELECT v.*, COALESCE(v.file_name, t.title) AS title, COALESCE(v.size_mb, t.size_mb) AS size_mb,
             COALESCE(v.duration_s, t.duration_s) AS duration_s,
             COALESCE(v.thumb, t.thumbnail_url) AS thumbnail_url, t.public_id,
             EXTRACT(EPOCH FROM (v.expires_at - NOW()))::INT AS rem_seconds
      FROM videos v
      LEFT JOIN thumbnails t ON t.surl = split_part(v.surl, '#', 1)
      WHERE v.surl = $1 AND v.expires_at > NOW()
      `,
      [cacheKey]
    );

    const cached = existingRes.rows[0];
    if (cached && cached.pwd_hash && !pwdHash) {
      return res.status(403).json({ ok: false, code: "PASSWORD_REQUIRED", error: "Is link ka password chahiye (link ke saath ?pwd=... lagayein)." });
    }
    // Password alag ho to cache nahi, TeraBox se dobara verify hoga
    if (cached && (!cached.pwd_hash || cached.pwd_hash === pwdHash)) {
      const existing = cached;
      await pool.query(
        `UPDATE thumbnails SET views = views + $2, last_viewed_at = NOW() WHERE surl = $1`,
        [surl, viewIncrement(req, surl)]
      );

      const rem = Math.max(0, existing.rem_seconds || 0);
      const downloadExpTs = Math.floor(Date.now() / 1000) + Math.max(60, rem);

      const _uCached = decodeBearerUser(req);
      const _entCached = await getUserEntitlementsById(_uCached && _uCached.id);
      const allowHd = Boolean(_entCached.hdUnlocked);

      // Har quality ka RAW token DB-stored URL se nikaalo, phir FRESH signed
      // URL banao (tunnel base badalne par bhi URLs hamesha current hote hain).
      const qTok = {};
      for (const n of ["1080", "720", "480", "360"]) qTok[n] = tokenFromFastStreamUrl(existing[`url_${n}`]);

      const signedQualities = {
        "1080": allowHd && qTok["1080"] ? buildStreamUrl(base, qTok["1080"]) : "",
        "720": allowHd && qTok["720"] ? buildStreamUrl(base, qTok["720"]) : "",
        "480": qTok["480"] ? buildStreamUrl(base, qTok["480"]) : "",
        "360": qTok["360"] ? buildStreamUrl(base, qTok["360"]) : ""
      };

      // Play token: qPref (agar allowed hai) -> default -> SD fallback
      let playTok = "";
      let outQuality = "";
      const prefOk = qPref && (allowHd || qPref === "480" || qPref === "360") && qTok[qPref];
      if (prefOk) {
        playTok = qTok[qPref];
        outQuality = `M3U8_AUTO_${qPref}`;
      } else if (!allowHd && (existing.default_quality === "M3U8_AUTO_1080" || existing.default_quality === "M3U8_AUTO_720")) {
        playTok = qTok["480"] || qTok["360"] || "";
        outQuality = qTok["480"] ? "M3U8_AUTO_480" : "M3U8_AUTO_360";
      } else {
        playTok = existing.token || "";
        outQuality = existing.default_quality || "";
      }
      if (!playTok) {
        return res.status(403).json({ ok: false, code: "HD_ONLY", error: "Is video ka SD version available nahi hai." });
      }

      logLine(`[CACHED URL] surl=${surl} | file="${existing.title || surl}" | rem=${rem}s`);

      return res.json({
        ok: true,
        reused: true,
        publish_token: isDefaultFile && !existing.pwd_hash ? publishToken(surl) : "",
        tier: _entCached.tier,
        hd_unlocked: allowHd,
        downloads_unlocked: Boolean(_entCached.downloadsUnlocked),
        surl: existing.public_id || surl,
        play_url: buildStreamUrl(base, playTok),
        // NOTE: raw `token` field response se hata diya — purane version mein
        // HD token yahan leak ho raha tha aur /fast_stream bina auth ke tha.
        file: existing.title || surl,
        size_mb: Number(existing.size_mb || 0),
        quality: outQuality,
        qualities: signedQualities,
        dlink: _entCached.downloadsUnlocked ? (existing.dlink || "") : "",
        download_url: _entCached.downloadsUnlocked && existing.dlink ? signWorkerUrl(existing.dlink, downloadExpTs) : "",
        duration_s: existing.duration_s || 0,
        thumbnail_url: existing.thumbnail_url || "",
        expires_in_seconds: rem,
        resolve_seconds: 0.0
      });
    }

    // 2. Resolve fresh from TeraBox (All qualities + dlink)
    const cookie = cookieHeader();
    if (!cookie) {
      logLine(`[ERROR] TERABOX_COOKIE missing for surl=${surl}`);
      return res.status(400).json({ ok: false, error: "TERABOX_COOKIE missing" });
    }

    const t0 = Date.now();
    // Segment URLs worker par PLAYLIST_TTL tak valid rahenge (cache se lambe —
    // already-loaded playlist ka playback cache expire hone ke baad bhi na toote).
    const expTs = Math.floor(t0 / 1000) + PLAYLIST_TTL;

    const { data, err } = await resolveShare(url, cookie, nameFilter, fsId, pwd);
    if (!data) {
      logLine(`[ERROR] Resolve failed | surl=${surl} | reason=${err}`);
      return res.status(400).json({ ok: false, error: err });
    }

    const doms = [
      ...new Set([data.domain, "dm.terabox.app", "dm.1024tera.com"].filter(Boolean))
    ].sort((a, b) => (a.startsWith("dm.") ? 0 : 1) - (b.startsWith("dm.") ? 0 : 1));

    const [pl, rawDlink] = await Promise.all([
      fetchAllPlaylists(data, surl, cookie, expTs, null, doms),
      resolveDlink(data, surl, cookie)
    ]);

    if (!pl.ok) {
      logLine(`[ERROR] Playlist failed | surl=${surl} | file="${data.picked?.server_filename || ""}" | reason=${pl.err}`);
      return res.status(400).json({ ok: false, error: pl.err });
    }

    const fileName = String(data.picked.server_filename || "video");
    const sizeMb = Math.round((Number(data.picked.size || 0) / 1048576) * 100) / 100;
    const rawThumb = extractThumbnail(data.picked);

    const qTok = { "1080": "", "720": "", "480": "", "360": "" };
    const playlistsMap = {};

    for (const qNum of ["1080", "720", "480", "360"]) {
      if (pl.validMap[qNum]) {
        const item = pl.validMap[qNum];
        qTok[qNum] = item.token;
        playlistsMap[item.token] = item.text;
      }
    }

    const downloadUrl = rawDlink ? signWorkerUrl(rawDlink, expTs) : "";

    // Save to `thumbnails` table (sirf default file). Naya video pehle private rehta hai,
    // playback chalne par /api/played use public karta hai. Password wala link kabhi public nahi aur password DB me save nahi hota.
    let publicId = known ? known.public_id : "";
    if (isDefaultFile) {
      const saved = await pool.query(
        `
        INSERT INTO thumbnails (surl, share_url, title, thumbnail_url, size_mb, duration_s, views, is_public)
        VALUES ($1, $2, $3, $4, $5, $6, 1, FALSE)
        ON CONFLICT (surl) DO UPDATE SET
          views = thumbnails.views + $7,
          share_url = EXCLUDED.share_url,
          title = EXCLUDED.title,
          size_mb = EXCLUDED.size_mb,
          duration_s = EXCLUDED.duration_s,
          is_public = CASE WHEN $8 THEN FALSE ELSE thumbnails.is_public END,
          thumbnail_url = CASE
            WHEN EXCLUDED.thumbnail_url <> '' THEN EXCLUDED.thumbnail_url
            ELSE thumbnails.thumbnail_url
          END
        RETURNING public_id
        `,
        [surl, stripPassword(url), fileName, rawThumb, sizeMb, pl.duration,
         viewIncrement(req, surl), Boolean(pwd)]
      );
      publicId = saved.rows[0].public_id;
    }

    // Save to `videos` table (raw tokens + dlink + CACHE_TTL expiry)
    await pool.query(
      `
      INSERT INTO videos (
        surl, token, url_1080, url_720, url_480, url_360, dlink,
        default_quality, playlist_text, playlists_map, created_at, expires_at,
        pwd_hash, file_name, size_mb, duration_s, thumb
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, NOW(), NOW() + ($11 || ' seconds')::INTERVAL,
        $12, $13, $14, $15, $16)
      ON CONFLICT (surl) DO UPDATE SET
        token = EXCLUDED.token,
        url_1080 = EXCLUDED.url_1080,
        url_720 = EXCLUDED.url_720,
        url_480 = EXCLUDED.url_480,
        url_360 = EXCLUDED.url_360,
        dlink = EXCLUDED.dlink,
        default_quality = EXCLUDED.default_quality,
        playlist_text = EXCLUDED.playlist_text,
        -- purane users ke chal rahe links na tootein
        playlists_map = CASE WHEN videos.expires_at > NOW() - INTERVAL '1 day'
          THEN videos.playlists_map || EXCLUDED.playlists_map ELSE EXCLUDED.playlists_map END,
        pwd_hash = EXCLUDED.pwd_hash,
        file_name = EXCLUDED.file_name,
        size_mb = EXCLUDED.size_mb,
        duration_s = EXCLUDED.duration_s,
        thumb = EXCLUDED.thumb,
        created_at = NOW(),
        expires_at = EXCLUDED.expires_at
      `,
      [
        cacheKey,
        pl.defaultToken,
        qTok["1080"] ? `${base}/fast_stream?token=${qTok["1080"]}.m3u8` : "",
        qTok["720"] ? `${base}/fast_stream?token=${qTok["720"]}.m3u8` : "",
        qTok["480"] ? `${base}/fast_stream?token=${qTok["480"]}.m3u8` : "",
        qTok["360"] ? `${base}/fast_stream?token=${qTok["360"]}.m3u8` : "",
        rawDlink || "",
        pl.defaultQuality,
        pl.defaultText,
        JSON.stringify(playlistsMap),
        String(CACHE_TTL),
        pwdHash,
        fileName,
        sizeMb,
        pl.duration,
        rawThumb
      ]
    );

    const elapsed = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
    const foundQs = Object.keys(pl.validMap).join(",");
    logLine(`[NEW URL] surl=${surl} | file="${fileName}" | qualities=[${foundQs}] | dlink=${Boolean(rawDlink)} | time=${elapsed}s`);

    const _uFresh = decodeBearerUser(req);
    const _entFresh = await getUserEntitlementsById(_uFresh && _uFresh.id);
    const allowHd = Boolean(_entFresh.hdUnlocked);

    const signedQualities = {
      "1080": allowHd && qTok["1080"] ? buildStreamUrl(base, qTok["1080"]) : "",
      "720": allowHd && qTok["720"] ? buildStreamUrl(base, qTok["720"]) : "",
      "480": qTok["480"] ? buildStreamUrl(base, qTok["480"]) : "",
      "360": qTok["360"] ? buildStreamUrl(base, qTok["360"]) : ""
    };

    // Play token: qPref (allowed) -> default -> SD fallback for free users
    let playTok = "";
    let outQuality = "";
    const prefOkFresh = qPref && (allowHd || qPref === "480" || qPref === "360") && qTok[qPref];
    if (prefOkFresh) {
      playTok = qTok[qPref];
      outQuality = `M3U8_AUTO_${qPref}`;
    } else if (!allowHd && (pl.defaultQuality === "M3U8_AUTO_1080" || pl.defaultQuality === "M3U8_AUTO_720")) {
      playTok = qTok["480"] || qTok["360"] || "";
      outQuality = qTok["480"] ? "M3U8_AUTO_480" : "M3U8_AUTO_360";
    } else {
      playTok = pl.defaultToken || "";
      outQuality = pl.defaultQuality || "";
    }
    if (!playTok) {
      return res.status(403).json({ ok: false, code: "HD_ONLY", error: "Is video ka SD version available nahi hai." });
    }

    return res.json({
      ok: true,
      reused: false,
      publish_token: isDefaultFile && !pwd ? publishToken(surl) : "",
      tier: _entFresh.tier,
      hd_unlocked: allowHd,
      downloads_unlocked: Boolean(_entFresh.downloadsUnlocked),
      surl: publicId || surl,
      play_url: buildStreamUrl(base, playTok),
      // NOTE: raw `token` field response se hata diya (HD bypass fix)
      file: fileName,
      size_mb: sizeMb,
      quality: outQuality,
      qualities: signedQualities,
      dlink: _entFresh.downloadsUnlocked ? (rawDlink || "") : "",
      download_url: _entFresh.downloadsUnlocked ? downloadUrl : "",
      segments: pl.segments,
      duration_s: pl.duration,
      thumbnail_url: rawThumb,
      expires_in_seconds: CACHE_TTL,
      resolve_seconds: elapsed
    });
  } catch (e) {
    logLine(`[ERROR] CREATE exception | surl=${surl} | ${e.message}`);
    res.status(500).json({ ok: false, error: "Unable to resolve this link" });
  }
}

// Wrapper: ad_pass refund + quota release (agar resolve fail ho gaya)
async function handleCreate(req, res) {
  const ctx = { passId: null, reserved: false, surl: "", unlock: null };
  try {
    await handleCreateInner(req, res, ctx);
  } catch (e) {
    logLine(`[ERROR] CREATE wrapper | ${e.message}`);
    if (!res.headersSent) res.status(500).json({ ok: false, error: "Unable to resolve this link" });
  } finally {
    if (ctx.unlock) ctx.unlock();
    if (res.statusCode >= 400) {
      if (ctx.reserved && ctx.surl) {
        await releasePlay(req, ctx.surl).catch(() => {});
      }
      if (ctx.passId) {
        await ads.refundPass(ctx.passId).catch(() => {});
      }
    }
  }
}

router.get("/create", handleCreate);
router.post("/create", handleCreate);

// Player ne video sach me chalaya -> ab Public page par dikhao
router.post("/api/played", async (req, res) => {
  const [surl, exp, sig] = String(req.body?.token || "").split(".");
  if (!surl || !(Number(exp) > Date.now() / 1000) || !safeEqual(sig, publishSig(surl, Number(exp)))) {
    return res.status(403).json({ ok: false, error: "Invalid token" });
  }
  try {
    await pool.query(
      "UPDATE thumbnails SET is_public = TRUE WHERE surl = $1 AND NOT is_blocked AND share_url <> ''",
      [surl]
    );
    res.json({ ok: true });
  } catch (e) {
    logLine(`[ERROR] PLAYED | surl=${surl} | ${e.message}`);
    res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Direct Download endpoint (/download?surl=...)
router.get("/download", async (req, res) => {
  let surl = String(req.query.surl || "").trim();
  if (!surl) return res.status(400).json({ ok: false, error: "Missing surl" });

  // Downloads sirf All-Access premium ke liye
  const _dlUser = decodeBearerUser(req);
  const _dlEnt = await getUserEntitlementsById(_dlUser && _dlUser.id);
  if (!_dlEnt.downloadsUnlocked) {
    return res.status(403).json({ ok: false, code: "PREMIUM_REQUIRED", error: "Download ke liye All-Access premium chahiye." });
  }

  try {
    const video = await lookupVideo(surl);
    if (video) surl = video.surl;
    const { rows } = await pool.query(
      `SELECT dlink, pwd_hash, EXTRACT(EPOCH FROM (expires_at - NOW()))::INT AS rem
       FROM videos WHERE surl = $1 AND expires_at > NOW()`,
      [surl]
    );
    if (!rows.length || !rows[0].dlink || (rows[0].pwd_hash && rows[0].pwd_hash !== hashPwd(String(req.query.pwd || "")))) {
      logLine(`[ERROR] Download link missing/expired | surl=${surl}`);
      return res.status(404).json({ ok: false, error: "Active download link not found. Resolve video first." });
    }
    logLine(`[DOWNLOAD] Served dlink | surl=${surl}`);
    const expTs = Math.floor(Date.now() / 1000) + Math.max(60, rows[0].rem || 3600);
    try { const u = decodeBearerUser(req); if (u && surl) { await pool.query("INSERT INTO watch_history (user_id, surl, watched_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id, surl) DO UPDATE SET watched_at = NOW()", [u.id, surl]); } } catch (_) {}
    return res.json({
      ok: true,
      surl: (video && video.public_id) || surl,
      dlink: rows[0].dlink,
      download_url: signWorkerUrl(rows[0].dlink, expTs)
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

// Serve M3U8 Playlist — SIRF signed access link par (/fast_stream)
// Ab yahan bina valid `exp` + `k` signature ke kuch nahi milta. Raw token
// yaad karke ya DB leak se token utha kar koi stream nahi khol sakta.
router.all("/fast_stream", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).end();
  }
  const rawToken = normalizeToken(req.query.token);
  if (!rawToken) {
    return res.status(403).json({ ok: false, error: "Missing token" });
  }
  if (!verifyStreamAccess(rawToken, req.query.exp, req.query.k)) {
    logLine(`[SECURITY] fast_stream denied (bad signature) | token=${rawToken.slice(0, 14)}... | ip=${req.ip || ""}`);
    return res.status(403).json({
      ok: false,
      error: "Invalid or expired stream link. Create a new link."
    });
  }

  try {
    const { rows } = await pool.query(
      `SELECT v.surl, v.token, v.url_1080, v.url_720, v.url_480, v.url_360,
              v.playlist_text, v.playlists_map, t.title
       FROM videos v
       LEFT JOIN thumbnails t ON t.surl = split_part(v.surl, '#', 1)
       WHERE v.expires_at > NOW() - INTERVAL '1 day' AND (v.token = $1 OR v.playlists_map ? $1)`,
      [rawToken]
    );

    if (!rows.length) {
      logLine(`[ERROR] Stream token invalid/expired | token=${rawToken.slice(0, 14)}...`);
      return res.status(403).json({
        ok: false,
        error: "Invalid or expired stream link. Create a new link."
      });
    }

    const row = rows[0];
    const text =
      (row.playlists_map && row.playlists_map[rawToken]) || row.playlist_text;

    let qLabel = "auto";
    for (const q of ["1080", "720", "480", "360"]) {
      if (row[`url_${q}`] && row[`url_${q}`].includes(rawToken)) {
        qLabel = `${q}p`;
        break;
      }
    }

    // Signed playlist kabhi cache nahi honi chahiye (proxy/CDN par bhi)
    res.set("Content-Type", "application/vnd.apple.mpegurl");
    res.set("Content-Length", String(Buffer.byteLength(text, "utf8")));
    res.set("Cache-Control", "no-store, private");
    if (req.method === "HEAD") return res.status(200).end();

    logLine(`[SERVED] surl=${row.surl} | q=${qLabel} | size=${Math.floor(text.length / 1024)}KB | file="${row.title || row.surl}"`);
    return res.send(text);
  } catch (e) {
    logLine(`[ERROR] fast_stream exception | ${e.message}`);
    return res.status(500).json({ ok: false, error: "Server error" });
  }
});

module.exports = router;
