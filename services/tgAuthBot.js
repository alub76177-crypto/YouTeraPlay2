const crypto = require("crypto");
const tgPkg = require("node-telegram-bot-api");
const TelegramBot = typeof tgPkg === "function" ? tgPkg : (tgPkg.default || tgPkg.TelegramBot);

const { pool } = require("../db/pool");
const { logLine } = require("../utils/helpers");

const token = process.env.TELEGRAM_BOT_TOKEN;
const SITE_URL = process.env.PUBLIC_BASE || "http://localhost:8000";

if (!token) {
  logLine("TG BOT skipped: TELEGRAM_BOT_TOKEN not set in .env");
  module.exports = null;
  return;
}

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

const bot = new TelegramBot(token, { polling: true });
const userSteps = new Map();

bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  const tgId = msg.from.id;

  try {
    const existing = await pool.query(
      "SELECT id FROM users WHERE telegram_id = $1",
      [tgId]
    );
    if (existing.rows.length > 0) {
      return bot.sendMessage(
        chatId,
        `Aapka account pehle se bana hua hai! Now you can log in:\n${SITE_URL}`
      );
    }

    userSteps.set(chatId, { step: "username", tgId });
    return bot.sendMessage(
      chatId,
      "Welcome to YouTeraPlay!\n\nAccount banane ke liye sabse pehle apna **Username** type karke bhejein:",
      { parse_mode: "Markdown" }
    );
  } catch (err) {
    logLine(`TG BOT /start error: ${err.message}`);
    return bot.sendMessage(chatId, "Server error. Thodi der baad /start try karein.");
  }
});

bot.on("message", async (msg) => {
  const chatId = msg.chat.id;
  const text = String(msg.text || "").trim();

  if (!text || text.startsWith("/")) return;

  const state = userSteps.get(chatId);
  if (!state) return;

  try {
    // Step 1: Username
    if (state.step === "username") {
      if (text.length < 2 || text.length > 50) {
        return bot.sendMessage(
          chatId,
          "Username 2 se 50 characters ke beech hona chahiye. Dobara bhejein:"
        );
      }
      state.username = text;
      state.step = "email";
      return bot.sendMessage(
        chatId,
        "Great! Ab apna **Gmail address** bhejein:",
        { parse_mode: "Markdown" }
      );
    }

    // Step 2: Gmail check
    if (state.step === "email") {
      const email = text.toLowerCase();
      if (!email.endsWith("@gmail.com") || email.length > 254) {
        return bot.sendMessage(
          chatId,
          "Please ek valid `@gmail.com` address bhejein:",
          { parse_mode: "Markdown" }
        );
      }

      const check = await pool.query(
        "SELECT id FROM users WHERE email = $1",
        [email]
      );
      if (check.rows.length > 0) {
        return bot.sendMessage(
          chatId,
          "Gmail is already in use, try different gmail:"
        );
      }

      state.email = email;
      state.step = "password";
      return bot.sendMessage(
        chatId,
        "Ab apna **Password** bhejein (kam se kam 8 characters):",
        { parse_mode: "Markdown" }
      );
    }

    // Step 3: Password hash & save
    if (state.step === "password") {
      // Security: chat se plain password message turant delete karein
      bot.deleteMessage(chatId, msg.message_id).catch(() => {});

      if (text.length < 8 || text.length > 200) {
        return bot.sendMessage(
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
        return bot.sendMessage(
          chatId,
          `Yeh Gmail ya Telegram account pehle se registered hai. Log in:\n${SITE_URL}`
        );
      }

      logLine(`TG BOT SIGNUP: id=${inserted.rows[0].id} tgId=${state.tgId}`);
      return bot.sendMessage(
        chatId,
        `Account created! Now you can log in:\n${SITE_URL}`
      );
    }
  } catch (err) {
    logLine(`TG BOT error: ${err.message}`);
    userSteps.delete(chatId);
    return bot.sendMessage(
      chatId,
      "Kuch gadbad ho gayi. Please /start karke dobara try karein."
    );
  }
});

logLine("TG Auth Bot started (polling)");
module.exports = bot;
