# YouTeraPlay2

TeraBox share links ko direct HD/SD streaming experience mein badalne wali web app — Node.js + Express + PostgreSQL backend, vanilla JS frontend, Cloudflare Worker segment proxy.

Ye **YouTeraPlay ka hardened (v2) version** hai: security audit ke baad quality bypass, limit bypass aur coin farming ke sabhi known raaste band kiye gaye hain.

---

## Features

- TeraBox share link -> HLS stream (1080/720/480/360 auto-detected qualities)
- Signed, short-lived stream links (leak-proof playback)
- Guest + user quota system (atomic, race-proof)
- Coin economy: ad rewards, daily check-in, redeem premium passes
- Premium tiers: Starter Pass / All-Access (HD + downloads + unlimited plays)
- Watch history, bookmarks, trending list
- Custom mobile player (gestures, speed, quality switch, brightness/volume boost)
- DMCA / Privacy / Terms pages built-in

## Security Architecture (v2 changes)

| Area | Purana behavior | Naya behavior |
|---|---|---|
| `/fast_stream` | Koi bhi raw token se playlist khol sakta tha | Sirf `SIGN_SECRET`-signed URL (`exp` + `k` HMAC) par chalega, timing-safe verify |
| HD bypass | `/create` response mein best-quality `token` leak hota tha + `?q=1080` HD de deta tha | Raw token response se hataya; free users ko sirf 480/360 ke signed URLs milte hain |
| Leaked links | Token 12h tak, kisi bhi jagah se | Signed link sirf `STREAM_ACCESS_TTL` (default 3h) tak |
| Limit bypass | Quota check -> resolve -> record (race window) | Atomic guarded `INSERT .. ON CONFLICT` — parallel requests increment nahi kar sakte |
| IP spoofing | `x-forwarded-for` pehla value trust hota tha | Sirf `cf-connecting-ip`, wo bhi local/private tunnel connection se (XFF fallback hataya) |
| Device rotation | dev/fp keys se extra quota buckets bante the | Single primary key (IP/user) — rotation se naya bucket nahi milta |
| Token verify | 4 jagah copy-paste, non-timing-safe | `utils/auth.js` — ek jagah, `crypto.timingSafeEqual` |
| Signup race | Parallel signup par 500 | `ON CONFLICT DO NOTHING` -> clean 409 |
| Login brute-force | Sirf IP limit | IP + per-account (email) limit dono |
| `/api/auth/me` | DB fail par token ka user data echo hota tha | 401 |
| Playlists | Cache headers nahi the | `Cache-Control: no-store` (signed URLs proxy cache mein na jaayein) |
| DB bloat | `play_quotas` kabhi clean nahi hoti thi | Har 10 min purani rows auto-purge |
| Headers | CSP missing | Full CSP (script/style/img/media/connect/frame) |

Ads flow (ad-pass, coin reward, postback) **v1 jaisa hi hai** — is release mein touch nahi kiya gaya.

### Stream URL lifecycle

1. User `/create` call karta hai -> quota atomically reserve hota hai (premium/ads flow ke baad).
2. Video pehli baar aata hai -> TeraBox se resolve -> raw tokens DB mein (8h cache = `CACHE_TTL`).
3. Har response mein har quality ka **freshly signed URL** banta hai (3h = `STREAM_ACCESS_TTL`).
4. `/fast_stream` sirf valid signature par playlist text deta hai; segments worker-signed URLs se direct CDN/worker se aate hain.
5. Same video 8h ke andar kisi aur (dost/user) ne khola -> **wahi cached stream** milta hai, TeraBox dobara hit nahi hota.

## Setup

```bash
# 1. PostgreSQL DB banayein
createdb youteraplay

# 2. Deps install
npm install

# 3. Config
cp .env.example .env
# SIGN_SECRET generate karein:
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# TERABOX_COOKIE + DATABASE_URL edit karein

# 4. Run
npm start
```

Server start hone par tables auto-create ho jaati hain (`videos`, `thumbnails`, `users`, `play_quotas`, `ad_sessions`, etc.).

## Environment Variables

| Var | Default | Description |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `8080` | Bind address (tunnel ke piche localhost hi rakhein) |
| `DATABASE_URL` | — | PostgreSQL connection string (password set karein) |
| `SIGN_SECRET` | required | 32+ char random secret (auth tokens + stream sigs + worker sigs) |
| `CACHE_TTL` | `28800` (8h) | TeraBox resolve cache window |
| `STREAM_ACCESS_TTL` | `10800` (3h) | Signed play link validity |
| `PLAYLIST_TTL` | `43200` (12h, max 24h) | Worker-signed segment URL validity (`CACHE_TTL` se bada rakhein) |
| `TRUST_PROXY_HEADERS` | `true` | Cloudflare tunnel ke piche `true`; direct exposure par `false` |
| `PUBLIC_BASE` | — | Fixed public URL (optional, host-header auto-detect safe hai) |
| `CF_WORKER_PROXY` | worker URL | Segment proxy base (signing contract unchanged) |
| `TERABOX_COOKIE` | required | TeraBox account cookie |
| `ALLOWED_HOSTS` | — | Extra trusted hostnames (comma separated) |
| `CORS_ORIGINS` | — | Cross-origin API allowed origins |
| `ADS_*` | — | Ads/coin system config (`ads.js` untouched — details `.env.example` mein) |

## Deployment Notes (Cloudflare Tunnel)

```bash
cloudflared tunnel --url http://127.0.0.1:8080
```

- `TRUST_PROXY_HEADERS=true` rakhein — client IP `cf-connecting-ip` se aayega (sirf local tunnel connection par trusted).
- Fixed domain hai to `PUBLIC_BASE` set kar dena best hai (trycloudflare quick tunnels ka domain har run badalta hai).
- `ALLOWED_HOSTS` mein apna custom domain add karein agar `PUBLIC_BASE` use nahi kar rahe.

## Known Limitations (transparent notes)

- Guest quota IP-based hai — VPN/rotating IP se reset ho sakta hai (har IP-based system ki limit). Device-rotation se nahi.
- Signed HD link 3h window mein premium user se leak hua to us window tak chalega (capability-token tradeoff; window short rakha gaya hai).
- Email verification / password reset v2 mein nahi hai (SMTP setup baad mein add hoga).
- Single-server in-memory rate limiter — multi-instance deployment ke liye Redis-based limiter chahiye hoga.

## License

ISC
