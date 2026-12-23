const crypto = require("crypto");
const { pool } = require("../db/pool");
const { logLine } = require("../utils/helpers");

const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const SITE_URL = (process.env.PUBLIC_BASE || "http://localhost:8000").trim();
const API_BASE = token ? `https://api.telegram.org/bot${token}` : "";

const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes
const CREDENTIALS_AUTO_DELETE_SECONDS = 15; // sirf yahan badlo, message text khud update hoga
const CREDENTIALS_AUTO_DELETE_MS = CREDENTIALS_AUTO_DELETE_SECONDS * 1000;
const CHAT_AUTO_DELETE_MS = 15 * 60 * 1000; // bot chat ka har message 15 min baad delete
const DELETE_SWEEP_MS = 5000; // pending deletes har 5s check
const GMAIL_REGEX = /^[a-z0-9._%+-]+@gmail\.com$/;
const RESET_TOKEN_REGEX = /^[a-f0-9]{32}$/i;

const scryptAsync = (pw, salt, len) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(pw, salt, len, (e, k) => (e ? reject(e) : resolve(k)))
  );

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
  if (/^https?:\/\/(?!localhost\b|127\.0\.0\.1\b|0\.0\.0\.0\b)/i.test(SITE_URL)) {
    return {
      inline_keyboard: [[{ text: "ðŸš€ Login to YouTeraPlay", url: SITE_URL }]]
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
    await scheduleAutoDelete(chatId, data?.result?.message_id, CHAT_AUTO_DELETE_MS);
    return data;
  } catch (err) {
    logLine(`TG sendMessage error: ${err.message}`);
    return null;
  }
}

// true = kaam khatam (delete ho gaya ya kabhi ho hi nahi sakta), false = baad mein retry
async function deleteMessage(chatId, messageId) {
  if (!messageId) return true;
  try {
    const data = await tgCall("deleteMessage", { chat_id: chatId, message_id: messageId });
    if (data && data.ok) return true;
    const reason = (data && data.description) || "unknown";
    logLine(`TG deleteMessage failed (msg=${messageId}): ${reason}`);
    return /message to delete not found|message can't be deleted|chat not found|bot was blocked/i.test(reason);
  } catch (err) {
    logLine(`TG deleteMessage error (msg=${messageId}): ${err.message}`);
    return false;
  }
}

function answerCallbackQuery(callbackQueryId, text = "") {
  return tgCall("answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    ...(text ? { text } : {})
  }).catch(() => {});
}

let sweeping = false;

// DB mein jo deletes due hain unhe chalao (restart/sleep ke baad bhi)
async function sweepPendingDeletes() {
  if (sweeping) return;
  sweeping = true;
  try {
    const { rows } = await pool.query(
      `SELECT chat_id, message_id FROM tg_pending_deletes
       WHERE delete_at <= NOW() ORDER BY delete_at LIMIT 50`
    );
    for (const r of rows) {
      if (await deleteMessage(r.chat_id, r.message_id)) {
        await pool.query(
          "DELETE FROM tg_pending_deletes WHERE chat_id = $1 AND message_id = $2",
          [r.chat_id, r.message_id]
        );
      }
    }
    // Telegram 48 ghante se purane message delete nahi karne deta
    await pool.query("DELETE FROM tg_pending_deletes WHERE delete_at < NOW() - INTERVAL '48 hours'");
  } catch (err) {
    logLine(`TG delete sweep error: ${err.message}`);
  } finally {
    sweeping = false;
  }
}

async function scheduleAutoDelete(chatId, messageId, delayMs = CREDENTIALS_AUTO_DELETE_MS) {
  if (!messageId) return;
  let task = sweepPendingDeletes;
  try {
    await pool.query(
      `INSERT INTO tg_pending_deletes (chat_id, message_id, delete_at)
       VALUES ($1, $2, NOW() + ($3 || ' milliseconds')::INTERVAL)
       ON CONFLICT (chat_id, message_id)
       DO UPDATE SET delete_at = LEAST(tg_pending_deletes.delete_at, EXCLUDED.delete_at)`,
      [chatId, messageId, String(delayMs)]
    );
  } catch (err) {
    logLine(`TG delete save error: ${err.message}`);
    task = () => deleteMessage(chatId, messageId); // DB fail: kam se kam timer se
  }
  const t = setTimeout(task, delayMs + 500);
  if (typeof t.unref === "function") t.unref();
}

async function sendTemporaryCredentials(chatId, { heading, username, email, password }) {
  const sent = await sendMessage(
    chatId,
    `ðŸ”‘ <b>${escapeHtml(heading)}</b>\n\n` +
      `ðŸ‘¤ <b>Username:</b> <code>${escapeHtml(username)}</code>\n` +
      `ðŸ“§ <b>Gmail:</b> <code>${escapeHtml(email)}</code>\n` +
      `ðŸ” <b>Password:</b> <code>${escapeHtml(password)}</code>\n\n` +
      `â³ <i>Save these details now â€” this message will auto-delete in ${CREDENTIALS_AUTO_DELETE_SECONDS} seconds for your security.</i>`
  );
  if (sent && sent.ok && sent.result && sent.result.message_id) {
    await scheduleAutoDelete(chatId, sent.result.message_id);
  }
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

async function handleResetTokenSubmission(chatId, tgId, resetToken) {
  const cleanToken = resetToken.toLowerCase();

  // Strictly match token with its linked user account
  const tokRes = await pool.query(
    `SELECT t.token, t.user_id, t.email, t.expires_at, t.used_at, t.used_by_tg_id,
            u.username, u.email AS current_email, u.telegram_id
     FROM password_reset_tokens t
     LEFT JOIN users u ON u.id = t.user_id
     WHERE t.token = $1`,
    [cleanToken]
  );

  if (tokRes.rows.length === 0) {
    return sendMessage(
      chatId,
      `âŒ <b>Invalid Reset Token</b>\n\n` +
        `This token was not found. Please request a fresh token from the <b>Login â†’ Forgot Password</b> option on the website.`
    );
  }

  const tokRow = tokRes.rows[0];
  if (!tokRow.user_id || !tokRow.telegram_id) {
    return sendMessage(
      chatId,
      `âŒ <b>Invalid Reset Token</b>\n\n` +
        `This token is not linked to an active Telegram account. Please generate a new token from the website.`
    );
  }

  const isExpired = new Date(tokRow.expires_at).getTime() <= Date.now();
  if (tokRow.used_at || isExpired) {
    return sendMessage(
      chatId,
      `â³ <b>Token Expired or Already Used</b>\n\n` +
        `Reset tokens are valid for <b>15 minutes</b> and can only be used once. Please generate a new token on the website.`
    );
  }

  // Only the actual Telegram owner of this account can use the token
  if (String(tokRow.telegram_id) !== String(tgId)) {
    return sendMessage(
      chatId,
      `ðŸš« <b>Unauthorized Token</b>\n\n` +
        `This reset token belongs to a different Telegram account. Please open this bot from the Telegram account linked to that Gmail.`
    );
  }

  if (tokRow.used_by_tg_id && String(tokRow.used_by_tg_id) !== String(tgId)) {
    return sendMessage(
      chatId,
      `ðŸš« <b>Token Unavailable</b>\n\n` +
        `This reset token is already linked to another session. Please generate a new token on the website.`
    );
  }

  await pool.query(
    `UPDATE password_reset_tokens
     SET used_by_tg_id = $1
     WHERE token = $2 AND used_at IS NULL AND user_id = $3
       AND (used_by_tg_id IS NULL OR used_by_tg_id = $1)`,
    [tgId, cleanToken, tokRow.user_id]
  );

  userSteps.set(chatId, {
    flow: "reset",
    step: "choose",
    tgId,
    userId: tokRow.user_id,
    username: tokRow.username,
    email: tokRow.current_email,
    token: cleanToken,
    updatedAt: Date.now()
  });

  return sendMessage(
    chatId,
    `âœ… <b>Reset Token Verified!</b>\n\n` +
      `ðŸ‘¤ <b>Username:</b> ${escapeHtml(tokRow.username)}\n` +
      `ðŸ“§ <b>Current Gmail:</b> <code>${escapeHtml(tokRow.current_email)}</code>\n\n` +
      `Choose what you would like to update:`,
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "ðŸ“§ Change Email & Password", callback_data: "reset_both" }],
          [{ text: "ðŸ” Change Password Only", callback_data: "reset_pass" }],
          [{ text: "âŒ Cancel", callback_data: "reset_cancel" }]
        ]
      }
    }
  );
}

async function handleCallbackQuery(cb) {
  if (!cb || !cb.message || !cb.from) return;

  const chatId = cb.message.chat.id;
  const tgId = cb.from.id;
  const action = String(cb.data || "");

  await answerCallbackQuery(cb.id);

  const state = getActiveState(chatId);
  if (!state || state.flow !== "reset" || String(state.tgId) !== String(tgId)) {
    return sendMessage(
      chatId,
      `â³ <b>Reset Session Expired</b>\n\n` +
        `Please paste your valid 32-character token again or generate a new one from the Login page.`
    );
  }

  const tokCheck = await pool.query(
    `SELECT token FROM password_reset_tokens
     WHERE token = $1 AND user_id = $2 AND used_at IS NULL
       AND expires_at > NOW() AND used_by_tg_id = $3`,
    [state.token, state.userId, tgId]
  );

  if (tokCheck.rows.length === 0) {
    userSteps.delete(chatId);
    return sendMessage(
      chatId,
      `â³ <b>Token Expired</b>\n\n` +
        `Your 15-minute reset token has expired. Please generate a new token from the website.`
    );
  }

  state.updatedAt = Date.now();

  if (action === "reset_cancel") {
    userSteps.delete(chatId);
    return sendMessage(chatId, "âŒ <b>Account Recovery Cancelled.</b>");
  }

  if (action === "reset_pass") {
    state.mode = "pass_only";
    state.step = "reset_new_password";
    return sendMessage(
      chatId,
      `ðŸ” <b>Change Password</b>\n\n` +
        `Send your new password (minimum <b>8 characters</b>).\n\n` +
        `ðŸ›¡ï¸ <i>Your password message will be deleted immediately after you send it.</i>`
    );
  }

  if (action === "reset_both") {
    state.mode = "email_and_pass";
    state.step = "reset_new_email";
    return sendMessage(
      chatId,
      `ðŸ“§ <b>Step 1 of 2 â€” New Gmail Address</b>\n\n` +
        `Send the new <code>@gmail.com</code> address you want to link to your account:`
    );
  }
}

async function handleMessage(msg) {
  if (!msg || !msg.chat || !msg.from) return;

  const chatId = msg.chat.id;
  const tgId = msg.from.id;
  const rawText = typeof msg.text === "string" ? msg.text : "";
  const text = rawText.trim();

  // User ka message bhi (text, photo, kuch bhi) 15 min baad delete
  await scheduleAutoDelete(chatId, msg.message_id, CHAT_AUTO_DELETE_MS);

  if (!text) {
    if (getActiveState(chatId)) {
      return sendMessage(chatId, "âš ï¸ Please send a plain text message to continue.");
    }
    return;
  }

  try {
    if (text === "/cancel") {
      if (userSteps.delete(chatId)) {
        return sendMessage(
          chatId,
          "âŒ <b>Action Cancelled</b>\n\nSend /start to sign up, or paste a 32-character reset token to recover your account."
        );
      }
      return sendMessage(
        chatId,
        "â„¹ï¸ Nothing is active right now. Send /start to sign up or paste a reset token."
      );
    }

    if (text === "/start" || text.startsWith("/start ")) {
      userSteps.delete(chatId);

      const startArg = text.slice(6).trim();
      if (RESET_TOKEN_REGEX.test(startArg)) {
        return await handleResetTokenSubmission(chatId, tgId, startArg);
      }

      const existing = await pool.query(
        "SELECT id, username, email FROM users WHERE telegram_id = $1",
        [tgId]
      );

      if (existing.rows.length > 0) {
        const user = existing.rows[0];
        const replyMarkup = getLoginMarkup();
        const linkLine = replyMarkup ? "" : `\nðŸ”— ${escapeHtml(SITE_URL)}`;

        return sendMessage(
          chatId,
          `ðŸ‘‹ <b>Welcome back, ${escapeHtml(user.username)}!</b>\n\n` +
            `âœ… Your YouTeraPlay account is already active.\n` +
            `ðŸ“§ Gmail: <code>${escapeHtml(user.email)}</code>\n\n` +
            `Log in on the website with your Gmail & password. Forgot your password? Tap <b>Forgot Password</b> on the Login page and paste your 32-character token here.${linkLine}`,
          replyMarkup ? { reply_markup: replyMarkup } : {}
        );
      }

      userSteps.set(chatId, {
        flow: "signup",
        step: "username",
        tgId,
        updatedAt: Date.now()
      });

      return sendMessage(
        chatId,
        `ðŸŽ¬ <b>Welcome to YouTeraPlay!</b>\n` +
          `<i>Let's create your account in under 30 seconds.</i>\n\n` +
          `ðŸ‘¤ <b>Step 1 of 3 â€” Choose a Username</b>\n` +
          `Send the username you'd like to use (2â€“50 characters).\n\n` +
          `<i>Send /cancel anytime to stop.</i>`
      );
    }

    if (text.startsWith("/")) {
      return sendMessage(
        chatId,
        "â„¹ï¸ Send /start to create an account, /cancel to stop, or paste a 32-character reset token."
      );
    }

    const state = getActiveState(chatId);
    const isTypingPassword =
      state && (state.step === "password" || state.step === "reset_new_password");

    if (!isTypingPassword && RESET_TOKEN_REGEX.test(text)) {
      return await handleResetTokenSubmission(chatId, tgId, text);
    }

    if (!state) {
      return sendMessage(
        chatId,
        "ðŸ‘‹ Send /start to create your <b>YouTeraPlay</b> account, or paste a <b>32-character reset token</b> to recover your account."
      );
    }

    state.updatedAt = Date.now();

    // ================= SIGNUP FLOW =================
    if (state.flow === "signup") {
      if (state.step === "username") {
        if (text.length < 2 || text.length > 50) {
          return sendMessage(
            chatId,
            `âš ï¸ <b>Invalid Username</b>\n\n` +
              `Your username must be between <b>2 and 50 characters</b>. Please try again:`
          );
        }

        state.username = text;
        state.step = "email";
        return sendMessage(
          chatId,
          `âœ¨ Nice to meet you, <b>${escapeHtml(state.username)}</b>!\n\n` +
            `ðŸ“§ <b>Step 2 of 3 â€” Enter Your Gmail</b>\n` +
            `Please send a valid <code>@gmail.com</code> address:`
        );
      }

      if (state.step === "email") {
        const email = text.toLowerCase();
        if (!GMAIL_REGEX.test(email) || email.length > 254) {
          return sendMessage(
            chatId,
            `âš ï¸ <b>Invalid Gmail Address</b>\n\n` +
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
            `ðŸš« <b>Gmail Already Registered</b>\n\n` +
              `<code>${escapeHtml(email)}</code> is already in use.\n` +
              `Please send a different Gmail address:`
          );
        }

        state.email = email;
        state.step = "password";
        return sendMessage(
          chatId,
          `âœ… Gmail looks good!\n\n` +
            `ðŸ” <b>Step 3 of 3 â€” Set a Password</b>\n` +
            `Send a strong password (minimum <b>8 characters</b>).\n\n` +
            `ðŸ›¡ï¸ <i>Your message will be deleted right away, and your full credentials will appear once for ${CREDENTIALS_AUTO_DELETE_SECONDS} seconds before auto-deleting.</i>`
        );
      }

      if (state.step === "password") {
        deleteMessage(chatId, msg.message_id);

        if (!rawText.trim() || rawText.length < 8 || rawText.length > 200) {
          return sendMessage(
            chatId,
            `âš ï¸ <b>Password Too Short</b>\n\n` +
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
          const linkLine = replyMarkup ? "" : `\nðŸ”— ${escapeHtml(SITE_URL)}`;
          return sendMessage(
            chatId,
            `â„¹ï¸ <b>Account Already Exists</b>\n\n` +
              `This Gmail or Telegram account is already registered. You can log in directly.${linkLine}`,
            replyMarkup ? { reply_markup: replyMarkup } : {}
          );
        }

        const replyMarkup = getLoginMarkup();
        const linkLine = replyMarkup ? "" : `\nðŸ”— ${escapeHtml(SITE_URL)}`;

        logLine(`TG BOT SIGNUP: id=${inserted.rows[0].id} tgId=${state.tgId}`);

        await sendMessage(
          chatId,
          `ðŸŽ‰ <b>Account Created Successfully!</b>\n\n` +
            `ðŸ¿ You're all set â€” log in now and enjoy streaming on <b>YouTeraPlay</b>!${linkLine}`,
          replyMarkup ? { reply_markup: replyMarkup } : {}
        );

        await sendTemporaryCredentials(chatId, {
          heading: `Your Login Credentials (Auto-Deletes in ${CREDENTIALS_AUTO_DELETE_SECONDS}s)`,
          username: state.username,
          email: state.email,
          password: rawText
        });
        return;
      }
    }

    // ================= RESET FLOW =================
    if (state.flow === "reset") {
      if (state.step === "choose") {
        return sendMessage(
          chatId,
          "ðŸ‘† Please tap one of the buttons above (<b>Change Email & Password</b> or <b>Change Password Only</b>), or send /cancel."
        );
      }

      if (state.step === "reset_new_email") {
        const newEmail = text.toLowerCase();
        if (!GMAIL_REGEX.test(newEmail) || newEmail.length > 254) {
          return sendMessage(
            chatId,
            `âš ï¸ <b>Invalid Gmail Address</b>\n\n` +
              `Please enter a valid <code>@gmail.com</code> address:`
          );
        }

        const dup = await pool.query(
          "SELECT id FROM users WHERE email = $1 AND id <> $2",
          [newEmail, state.userId]
        );
        if (dup.rows.length > 0) {
          return sendMessage(
            chatId,
            `ðŸš« <b>Gmail Already Registered</b>\n\n` +
              `<code>${escapeHtml(newEmail)}</code> is already linked to another account. Please send a different Gmail:`
          );
        }

        state.newEmail = newEmail;
        state.step = "reset_new_password";
        return sendMessage(
          chatId,
          `âœ… New Gmail set to <code>${escapeHtml(newEmail)}</code>\n\n` +
            `ðŸ” <b>Step 2 of 2 â€” New Password</b>\n` +
            `Send your new password (minimum <b>8 characters</b>).\n\n` +
            `ðŸ›¡ï¸ <i>Your message will be deleted immediately after sending.</i>`
        );
      }

      if (state.step === "reset_new_password") {
        deleteMessage(chatId, msg.message_id);

        if (!rawText.trim() || rawText.length < 8 || rawText.length > 200) {
          return sendMessage(
            chatId,
            `âš ï¸ <b>Password Too Short</b>\n\n` +
              `Your password must be at least <b>8 characters</b> long. Please send a new password:`
          );
        }

        const pwHash = await hashPassword(rawText);
        const finalEmail =
          state.mode === "email_and_pass" && state.newEmail
            ? state.newEmail
            : state.email;

        const client = await pool.connect();
        try {
          await client.query("BEGIN");

          const consumed = await client.query(
            `UPDATE password_reset_tokens
             SET used_at = NOW()
             WHERE token = $1 AND user_id = $2 AND used_at IS NULL
               AND expires_at > NOW() AND used_by_tg_id = $3
             RETURNING token`,
            [state.token, state.userId, tgId]
          );

          if (consumed.rowCount === 0) {
            await client.query("ROLLBACK");
            userSteps.delete(chatId);
            return sendMessage(
              chatId,
              `â³ <b>Token Expired or Already Used</b>\n\n` +
                `Please generate a fresh token from the Login page â†’ Forgot Password.`
            );
          }

          if (state.mode === "email_and_pass") {
            await client.query(
              `UPDATE users SET email = $1, password_hash = $2, password_changed_at = NOW() WHERE id = $3 AND telegram_id = $4`,
              [finalEmail, pwHash, state.userId, tgId]
            );
          } else {
            await client.query(
              `UPDATE users SET password_hash = $1, password_changed_at = NOW() WHERE id = $2 AND telegram_id = $3`,
              [pwHash, state.userId, tgId]
            );
          }

          await client.query("COMMIT");
        } catch (dbErr) {
          await client.query("ROLLBACK").catch(() => {});
          if (dbErr && dbErr.code === "23505") {
            state.step = "reset_new_email";
            return sendMessage(
              chatId,
              `ðŸš« <b>Gmail Already Registered</b>\n\n` +
                `That Gmail was just claimed by another account. Please send a different Gmail address:`
            );
          }
          throw dbErr;
        } finally {
          client.release();
        }

        userSteps.delete(chatId);
        const replyMarkup = getLoginMarkup();
        const linkLine = replyMarkup ? "" : `\nðŸ”— ${escapeHtml(SITE_URL)}`;

        logLine(`TG BOT RESET (${state.mode}): id=${state.userId} tgId=${tgId}`);

        await sendMessage(
          chatId,
          `âœ… <b>Account Updated Successfully!</b>\n\n` +
            `You can now log in on <b>YouTeraPlay</b> with your updated details.${linkLine}`,
          replyMarkup ? { reply_markup: replyMarkup } : {}
        );

        await sendTemporaryCredentials(chatId, {
          heading: `Your Updated Credentials (Auto-Deletes in ${CREDENTIALS_AUTO_DELETE_SECONDS}s)`,
          username: state.username,
          email: finalEmail,
          password: rawText
        });
        return;
      }
    }
  } catch (err) {
    logLine(`TG BOT error: ${err.message}`);
    userSteps.delete(chatId);
    return sendMessage(
      chatId,
      "âš ï¸ <b>Something went wrong.</b>\n\nPlease try again with /start or a fresh reset token."
    );
  }
}

async function startPolling() {
  try {
    await pool.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_id BIGINT UNIQUE;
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
  } catch (err) {
    logLine(`TG BOT DB check error: ${err.message}`);
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tg_pending_deletes (
        chat_id BIGINT NOT NULL,
        message_id BIGINT NOT NULL,
        delete_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (chat_id, message_id)
      )
    `);
  } catch (err) {
    logLine(`TG delete table error: ${err.message}`);
  }
  sweepPendingDeletes(); // restart se pehle ke bache messages
  setInterval(sweepPendingDeletes, DELETE_SWEEP_MS).unref();

  await tgCall("deleteWebhook", { drop_pending_updates: false }).catch(() => {});
  await tgCall("setMyCommands", {
    commands: [
      { command: "start", description: "Create your YouTeraPlay account" },
      { command: "cancel", description: "Cancel current signup or reset" }
    ]
  }).catch(() => {});

  setInterval(async () => {
    const now = Date.now();
    for (const [chatId, state] of userSteps.entries()) {
      if (now - state.updatedAt > SESSION_TTL_MS) {
        userSteps.delete(chatId);
      }
    }
    try {
      await pool.query(
        "DELETE FROM password_reset_tokens WHERE expires_at < NOW() - INTERVAL '1 hour'"
      );
    } catch {}
  }, 5 * 60 * 1000).unref();

  let offset = 0;
  logLine("TG Auth Bot started (native fetch polling)");

  while (true) {
    try {
      const data = await tgCall(
        "getUpdates",
        {
          offset,
          timeout: 25,
          allowed_updates: ["message", "callback_query"]
        },
        35000
      );

      if (data && data.ok && Array.isArray(data.result)) {
        for (const update of data.result) {
          offset = update.update_id + 1;
          if (update.callback_query) {
            await handleCallbackQuery(update.callback_query);
          } else if (update.message) {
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