const crypto = require("crypto");
const { pool } = require("../db/pool");
const { logLine } = require("../utils/helpers");

const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const SITE_URL = (process.env.PUBLIC_BASE || "http://localhost:8000").trim();
const API_BASE = token ? `https://api.telegram.org/bot${token}` : "";

const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes
const GMAIL_REGEX = /^[a-z0-9._%+-]+@gmail\.com$/;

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

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getLoginMarkup() {
  // Telegram inline URL buttons reject localhost/127.0.0.1
  if (/^https?:\/\/(?!localhost\b|127\.0\.0\.1\b|0\.0\.0\.0\b)/i.test(SITE_URL)) {
    return {
      inline_keyboard: [[{ text: "🚀 Login to YouTeraPlay", url: SITE_URL }]]
    };
  }
  return undefined;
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

async function sendMessage(chatId, text, extra = {}) {
  try {
    const data = await tgCall("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...extra
    });
    if (data && !data.ok) {
      logLine(`TG sendMessage API error: ${data.description || "unknown"}`);
    }
  } catch (err) {
    logLine(`TG sendMessage error: ${err.message}`);
  }
}

function deleteMessage(chatId, messageId) {
  return tgCall("deleteMessage", {
    chat_id: chatId,
    message_id: messageId
  }).catch(() => {});
}

const userSteps = new Map();

function getActiveState(chatId) {
  const state = userSteps.get(chatId);
  if (!state) return null;
  if (Date.now() - state.updatedAt > SESSION_TTL_MS) {
    userSteps.delete(chatId);
    return null;
  }
  return state;
}

async function handleMessage(msg) {
  if (!msg || !msg.chat || !msg.from) return;

  const chatId = msg.chat.id;
  const tgId = msg.from.id;
  const rawText = typeof msg.text === "string" ? msg.text : "";
  const text = rawText.trim();

  // Agar signup ke beech sticker/photo bhej de
  if (!text) {
    if (getActiveState(chatId)) {
      return sendMessage(chatId, "⚠️ Please send a plain text message to continue.");
    }
    return;
  }

  try {
    // /cancel command
    if (text === "/cancel") {
      if (userSteps.delete(chatId)) {
        return sendMessage(
          chatId,
          "❌ <b>Signup Cancelled</b>\n\nNo worries — send /start anytime whenever you're ready to create your account."
        );
      }
      return sendMessage(
        chatId,
        "ℹ️ There is no active signup right now. Send /start to begin."
      );
    }

    // /start command
    if (text === "/start" || text.startsWith("/start ")) {
      const existing = await pool.query(
        "SELECT id, username, email FROM users WHERE telegram_id = $1",
        [tgId]
      );

      if (existing.rows.length > 0) {
        const user = existing.rows[0];
        userSteps.delete(chatId);
        const replyMarkup = getLoginMarkup();
        const linkLine = replyMarkup ? "" : `\n🔗 ${escapeHtml(SITE_URL)}`;

        return sendMessage(
          chatId,
          `👋 <b>Welcome back, ${escapeHtml(user.username)}!</b>\n\n` +
            `✅ Your YouTeraPlay account is already active.\n` +
            `📧 Gmail: <code>${escapeHtml(user.email)}</code>\n\n` +
            `Sign in on the website using your registered Gmail & password.${linkLine}`,
          replyMarkup ? { reply_markup: replyMarkup } : {}
        );
      }

      userSteps.set(chatId, { step: "username", tgId, updatedAt: Date.now() });
      return sendMessage(
        chatId,
        `🎬 <b>Welcome to YouTeraPlay!</b>\n` +
          `<i>Let's get your account set up in under 30 seconds.</i>\n\n` +
          `👤 <b>Step 1 of 3 — Choose a Username</b>\n` +
          `Send the username you'd like to use (2–50 characters).\n\n` +
          `<i>Send /cancel anytime to stop.</i>`
      );
    }

    if (text.startsWith("/")) {
      return sendMessage(
        chatId,
        "ℹ️ Use /start to create your account or /cancel to reset."
      );
    }

    const state = getActiveState(chatId);
    if (!state) {
      return sendMessage(
        chatId,
        "👋 Tap /start to create your <b>YouTeraPlay</b> account."
      );
    }

    state.updatedAt = Date.now();

    // Step 1: Username
    if (state.step === "username") {
      if (text.length < 2 || text.length > 50) {
        return sendMessage(
          chatId,
          `⚠️ <b>Invalid Username</b>\n\n` +
            `Your username must be between <b>2 and 50 characters</b>. Please try again:`
        );
      }

      state.username = text;
      state.step = "email";
      return sendMessage(
        chatId,
        `✨ Nice to meet you, <b>${escapeHtml(state.username)}</b>!\n\n` +
          `📧 <b>Step 2 of 3 — Enter Your Gmail</b>\n` +
          `Please send a valid <code>@gmail.com</code> address:`
      );
    }

    // Step 2: Gmail check
    if (state.step === "email") {
      const email = text.toLowerCase();
      if (!GMAIL_REGEX.test(email) || email.length > 254) {
        return sendMessage(
          chatId,
          `⚠️ <b>Invalid Gmail Address</b>\n\n` +
            `Please enter a valid address ending with <code>@gmail.com</code> (e.g. <code>yourname@gmail.com</code>):`
        );
      }

      const check = await pool.query(
        "SELECT id FROM users WHERE email = $1",
        [email]
      );
      if (check.rows.length > 0) {
        return sendMessage(
          chatId,
          `🚫 <b>Gmail Already Registered</b>\n\n` +
            `<code>${escapeHtml(email)}</code> is already in use.\n` +
            `Please send a different Gmail address:`
        );
      }

      state.email = email;
      state.step = "password";
      return sendMessage(
        chatId,
        `✅ Gmail looks good!\n\n` +
          `🔐 <b>Step 3 of 3 — Set a Password</b>\n` +
          `Send a strong password (minimum <b>8 characters</b>).\n\n` +
          `🛡️ <i>For your privacy, your password message will be deleted immediately after you send it.</i>`
      );
    }

    // Step 3: Password hash & save
    if (state.step === "password") {
      // Security: plain password message turant delete karein
      deleteMessage(chatId, msg.message_id);

      if (!rawText.trim() || rawText.length < 8 || rawText.length > 200) {
        return sendMessage(
          chatId,
          `⚠️ <b>Password Too Short</b>\n\n` +
            `Your password must be at least <b>8 characters</b> long. Please send a new password:`
        );
      }

      const pwHash = await hashPassword(rawText);

      const inserted = await pool.query(
        `INSERT INTO users (username, email, password_hash, telegram_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [state.username, state.email, pwHash, state.tgId]
      );

      userSteps.delete(chatId);

      if (inserted.rowCount === 0) {
        const replyMarkup = getLoginMarkup();
        const linkLine = replyMarkup ? "" : `\n🔗 ${escapeHtml(SITE_URL)}`;
        return sendMessage(
          chatId,
          `ℹ️ <b>Account Already Exists</b>\n\n` +
            `This Gmail or Telegram account is already registered. You can log in directly.${linkLine}`,
          replyMarkup ? { reply_markup: replyMarkup } : {}
        );
      }

      const replyMarkup = getLoginMarkup();
      const linkLine = replyMarkup ? "" : `\n🔗 ${escapeHtml(SITE_URL)}`;

      logLine(`TG BOT SIGNUP: id=${inserted.rows[0].id} tgId=${state.tgId}`);
      return sendMessage(
        chatId,
        `🎉 <b>Account Created Successfully!</b>\n\n` +
          `👤 <b>Username:</b> ${escapeHtml(state.username)}\n` +
          `📧 <b>Gmail:</b> <code>${escapeHtml(state.email)}</code>\n` +
          `🛡️ <b>Password:</b> <i>Saved securely & removed from chat</i>\n\n` +
          `🍿 You're all set — log in now and enjoy streaming on <b>YouTeraPlay</b>!${linkLine}`,
        replyMarkup ? { reply_markup: replyMarkup } : {}
      );
    }
  } catch (err) {
    logLine(`TG BOT error: ${err.message}`);
    userSteps.delete(chatId);
    return sendMessage(
      chatId,
      "⚠️ <b>Something went wrong.</b>\n\nPlease send /start to try again."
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

  // Purana webhook clear karein aur Telegram Menu commands auto-set karein
  await tgCall("deleteWebhook", { drop_pending_updates: false }).catch(() => {});
  await tgCall("setMyCommands", {
    commands: [
      { command: "start", description: "Create your YouTeraPlay account" },
      { command: "cancel", description: "Cancel current signup" }
    ]
  }).catch(() => {});

  // Stale signup sessions ko har 5 minute clean karein
  setInterval(() => {
    const now = Date.now();
    for (const [chatId, state] of userSteps.entries()) {
      if (now - state.updatedAt > SESSION_TTL_MS) {
        userSteps.delete(chatId);
      }
    }
  }, 5 * 60 * 1000).unref();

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
