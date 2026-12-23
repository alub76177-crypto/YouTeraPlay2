const { pool } = require("../db/pool");
const { getBearerUser } = require("../utils/auth");

async function sessionGuard(req, res, next) {
  const user = getBearerUser(req);
  if (!user) return next();
  try {
    const { rows } = await pool.query(
      `SELECT FLOOR(EXTRACT(EPOCH FROM u.password_changed_at))::BIGINT AS changed
       FROM users u JOIN user_sessions s ON s.user_id = u.id
       WHERE u.id = $1 AND s.sid = $2 AND s.expires_at > NOW()`,
      [user.id, String(user.sid || "")]
    );
    if (!rows.length || Number(user.iat || 0) < Number(rows[0].changed || 0)) {
      delete req.headers.authorization;
    }
    next();
  } catch (e) {
    next(e);
  }
}

module.exports = { sessionGuard };