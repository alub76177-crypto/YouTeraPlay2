# Security Policy — YouTeraPlay2

## Supported version

| Version | Status |
|---|---|
| YouTeraPlay2 (v2.x) | Supported |
| YouTeraPlay (v1.x) | End-of-life — security fixes nahi milenge |

## Reporting a Vulnerability

Kisi bhi security issue ko **public issue** mein post na karein. Report karein:

- Telegram: https://t.me/YouTeraPlay

Response target: 72 hours. Valid reports ko credit diya jayega (agar aap chahein).

## Security Model Summary

1. **Stream access** — `/fast_stream` sirf HMAC-signed URL par serve karta hai (`exp` + `k`). Signature `SIGN_SECRET` ke bina forge nahi ho sakta; comparison `crypto.timingSafeEqual`.
2. **HD gating** — Free users ko sirf 480/360 ke signed URLs issue hote hain. HD (1080/720) sirf All-Access premium par. Raw tokens API responses mein nahi jaate.
3. **Quota** — Guest 10 plays / 6h (IP), user 35 plays / 6h. Reserve/commit atomic hai (`ON CONFLICT` guard) — TOCTOU race se unlimited plays possible nahi.
4. **IP resolution** — `cf-connecting-ip` sirf tab jab connection local/private ho (tunnel). `x-forwarded-for` ignore.
5. **Auth** — scrypt password hashing, HMAC bearer tokens (30d), timing-safe verification, per-IP + per-account login rate limits.
6. **Transport** — Full CSP, HSTS, nosniff, frame-ancestors 'self', host-header allowlist.

## Out of scope

- TeraBox upstream ke apne security issues
- Cloudflare Worker ka code (is repo ka hissa nahi)
- User device compromise / phishing outside the app
