const crypto = require("crypto");
const { pool } = require("../db/pool");
const { logLine } = require("../utils/helpers");

const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const SITE_URL = (process.env.PUBLIC_BASE || "http://localhost:8000").trim();
const API_BASE = token ? `https://api.telegram.org/bot${token}` : "";

const scryptAsync = (pw, salt, len) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(pw, salt, len, (e, k) => (e ? reject(e) : resolve(k)))
  );

// Exact same hashing as routes/authRoutes.js
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = (await scryptAsync(password, salt, 64)).toString("hex");
  return `${salt}:${hash}`;
}

async function tgCall(method, payload = {}, timeoutMs = 15000) {
  const res = await fetch(`${API_BASE}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });
  return res.json();
}

function sendMessage(chatId, text) {
  return tgCall("sendMessage", { chat_id: chatId, text }).catch((err) => {
    logLine(`TG sendMessage error: ${err.message}`);
  });
}

function deleteMessage(chatId, messageId) {
  return tgCall("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => {});
}

const userSteps = new Map();

async function handleMessage(msg) {
  if (!msg || !msg.chat || !msg.from) return;

  const chatId = msg.chat.id;
  const tgId = msg.from.id;
  const text = String(msg.text || "").trim();
  if (!text) return;

  try {
    // /start command
    if (text === "/start" || text.startsWith("/start ")) {
      const existing = await pool.query(
        "SELECT id FROM users WHERE telegram_id = $1",
        [tgId]
      );
      if (existing.rows.length > 0) {
        return sendMessage(
          chatId,
          `Aapka account pehle se bana hua hai! Now you can log in:\n${SITE_URL}`
        );
      }

      userSteps.set(chatId, { step: "username", tgId });
      return sendMessage(
        chatId,
        "Welcome to YouTeraPlay!\n\nAccount banane ke liye sabse pehle apna Username type karke bhejein:"
      );
    }

    if (text.startsWith("/")) return;

    const state = userSteps.get(chatId);
    if (!state) return;

    // Step 1: Username
    if (state.step === "username") {
      if (text.length < 2 || text.length > 50) {
        return sendMessage(
          chatId,
          "Username 2 se 50 characters ke beech hona chahiye. Dobara bhejein:"
        );
      }
      state.username = text;
      state.step = "email";
      return sendMessage(chatId, "Great! Ab apna Gmail address bhejein:");
    }

    // Step 2: Gmail check
    if (state.step === "email") {
      const email = text.toLowerCase();
      if (!email.endsWith("@gmail.com") || email.length > 254) {
        return sendMessage(chatId, "Please ek valid @gmail.com address bhejein:");
      }

      const check = await pool.query(
        "SELECT id FROM users WHERE email = $1",
        [email]
      );
      if (check.rows.length > 0) {
        return sendMessage(
          chatId,
          "Gmail is already in use, try different gmail:"
        );
      }

      state.email = email;
      state.step = "password";
      return sendMessage(
        chatId,
        "Ab apna Password bhejein (kam se kam 8 characters):"
      );
    }

    // Step 3: Password hash & save
    if (state.step === "password") {
      // Security: chat se plain password message turant delete karein
      deleteMessage(chatId, msg.message_id);

      if (text.length < 8 || text.length > 200) {
        return sendMessage(
          chatId,
          "Password kam se kam 8 characters ka hona chahiye. Dobara bhejein:"
        );
      }

      const pwHash = await hashPassword(text);

      const inserted = await pool.query(
        `INSERT INTO users (username, email, password_hash, telegram_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [state.username, state.email, pwHash, state.tgId]
      );

      userSteps.delete(chatId);

      if (inserted.rowCount === 0) {
        return sendMessage(
          chatId,
          `Yeh Gmail ya Telegram account pehle se registered hai. Log in:\n${SITE_URL}`
        );
      }

      logLine(`TG BOT SIGNUP: id=${inserted.rows[0].id} tgId=${state.tgId}`);
      return sendMessage(
        chatId,
        `Account created! Now you can log in:\n${SITE_URL}`
      );
    }
  } catch (err) {
    logLine(`TG BOT error: ${err.message}`);
    userSteps.delete(chatId);
    return sendMessage(
      chatId,
      "Kuch gadbad ho gayi. Please /start karke dobara try karein."
    );
  }
}

async function startPolling() {
  try {
    await pool.query(
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_id BIGINT UNIQUE;"
    );
  } catch (err) {
    logLine(`TG BOT DB column check error: ${err.message}`);
  }

  // Agar purana webhook set ho toh clear karein
  await tgCall("deleteWebhook", { drop_pending_updates: false }).catch(() => {});

  let offset = 0;
  logLine("TG Auth Bot started (native fetch polling)");

  while (true) {
    try {
      const data = await tgCall(
        "getUpdates",
        { offset, timeout: 25, allowed_updates: ["message"] },
        35000
      );

      if (data && data.ok && Array.isArray(data.result)) {
        for (const update of data.result) {
          offset = update.update_id + 1;
          if (update.message) {
            await handleMessage(update.message);
          }
        }
      } else if (data && !data.ok) {
        logLine(`TG polling API error: ${data.description || "unknown"}`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    } catch (err) {
      if (err.name !== "TimeoutError") {
        logLine(`TG polling error: ${err.message}`);
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

if (!token) {
  logLine("TG BOT skipped: TELEGRAM_BOT_TOKEN not set in .env");
} else {
  startPolling();
}
