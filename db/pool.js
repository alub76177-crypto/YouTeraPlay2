const { Pool } = require("pg");
const { DATABASE_URL } = require("../config/env");

const pool = new Pool({ connectionString: DATABASE_URL });

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS coins INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS checkin_day INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS last_checkin_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS premium_plan TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS premium_until TIMESTAMPTZ DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS telegram_id BIGINT UNIQUE;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS thumbnails (
      id SERIAL PRIMARY KEY,
      surl TEXT UNIQUE NOT NULL,
      share_url TEXT NOT NULL,
      title TEXT NOT NULL,
      thumbnail_url TEXT DEFAULT '',
      size_mb NUMERIC(10, 2) DEFAULT 0,
      duration_s INTEGER DEFAULT 0,
      views INTEGER DEFAULT 1,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS videos (
      id SERIAL PRIMARY KEY,
      surl TEXT UNIQUE NOT NULL,
      token TEXT UNIQUE NOT NULL,
      url_1080 TEXT DEFAULT '',
      url_720 TEXT DEFAULT '',
      url_480 TEXT DEFAULT '',
      url_360 TEXT DEFAULT '',
      dlink TEXT DEFAULT '',
      default_quality TEXT NOT NULL,
      playlist_text TEXT NOT NULL,
      playlists_map JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    );
  `);

  await pool.query(`ALTER TABLE videos ADD COLUMN IF NOT EXISTS dlink TEXT DEFAULT '';`);
  await pool.query(`ALTER TABLE videos ADD COLUMN IF NOT EXISTS playlists_map JSONB DEFAULT '{}'::jsonb;`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS bookmarks (
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      surl TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, surl)
    );
    CREATE INDEX IF NOT EXISTS idx_bookmarks_user_created ON bookmarks (user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS watch_history (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      surl TEXT NOT NULL,
      watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, surl)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_watch_history_user_time ON watch_history (user_id, watched_at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_videos_surl_exp ON videos (surl, expires_at);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_videos_token ON videos (token);`);

  await pool.query(`ALTER TABLE thumbnails ADD COLUMN IF NOT EXISTS last_viewed_at TIMESTAMPTZ;`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ad_sessions (
      nonce TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      user_id INTEGER,
      purpose TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      postback_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      pass_used_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_ad_sessions_owner ON ad_sessions (owner, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ad_sessions_user_purpose ON ad_sessions (user_id, purpose, completed_at);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      token TEXT PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      email TEXT,
      created_ip TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ DEFAULT NULL,
      used_by_tg_id BIGINT DEFAULT NULL
    );
    ALTER TABLE password_reset_tokens
      ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      ADD COLUMN IF NOT EXISTS email TEXT;
    CREATE INDEX IF NOT EXISTS idx_pwd_reset_expires ON password_reset_tokens (expires_at);
    CREATE INDEX IF NOT EXISTS idx_pwd_reset_user ON password_reset_tokens (user_id);
    DELETE FROM password_reset_tokens WHERE user_id IS NULL;
  `);
}

module.exports = { pool, initDb };
