(function () {
  const TOKEN_KEY = "ytp_auth_token";
  const USER_KEY = "ytp_auth_user";
  const TG_BOT_URL = "https://t.me/YouTeraPlaySIGNUPbot";
  const GMAIL_REGEX = /^[a-z0-9._%+-]+@gmail\.com$/;

  const authBtn = document.getElementById("headerAuthBtn");
  const avatarWrap = document.getElementById("headerAvatarWrap");
  const avatarBtn = document.getElementById("headerAvatarBtn");
  const avatarLetter = document.getElementById("headerAvatarLetter");
  const avatarMenu = document.getElementById("avatarDropdownMenu");
  const menuUsername = document.getElementById("menuUsername");
  const menuEmail = document.getElementById("menuEmail");
  const logoutBtn = document.getElementById("logoutBtn");

  const modal = document.getElementById("authModal");
  const modalClose = document.getElementById("authModalClose");
  const tabLogin = document.getElementById("tabLogin");
  const tabSignup = document.getElementById("tabSignup");
  const loginForm = document.getElementById("loginForm");
  const signupForm = document.getElementById("signupForm");
  const authError = document.getElementById("authErrorBox");

  const TG_ICON_SVG = `
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="flex-shrink:0;">
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/>
    </svg>
  `;

  function ensureTelegramAuthStyles() {
    if (document.getElementById("ytpTgAuthStyle")) return;
    const st = document.createElement("style");
    st.id = "ytpTgAuthStyle";
    st.textContent = `
      .ytp-tg-box {
        display: flex;
        flex-direction: column;
        gap: 14px;
        text-align: center;
        padding: 4px 0 2px;
      }
      .ytp-tg-desc {
        font-size: 0.88rem;
        line-height: 1.5;
        opacity: 0.82;
        margin: 0;
      }
      .ytp-tg-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        width: 100%;
        padding: 12px 16px;
        border-radius: 12px;
        border: none;
        background: linear-gradient(135deg, #2AABEE 0%, #229ED9 100%);
        color: #ffffff !important;
        font-weight: 600;
        font-size: 0.96rem;
        text-decoration: none;
        cursor: pointer;
        box-shadow: 0 6px 18px rgba(34, 158, 217, 0.30);
        transition: transform 0.15s ease, filter 0.15s ease;
        box-sizing: border-box;
      }
      .ytp-tg-btn:hover {
        filter: brightness(1.06);
        transform: translateY(-1px);
      }
      .ytp-tg-btn:active {
        transform: translateY(0);
      }
      .ytp-primary-btn {
        width: 100%;
        padding: 12px 16px;
        border-radius: 12px;
        border: none;
        background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
        color: #ffffff;
        font-weight: 600;
        font-size: 0.95rem;
        cursor: pointer;
        transition: filter 0.15s ease;
      }
      .ytp-primary-btn:hover {
        filter: brightness(1.08);
      }
      .ytp-primary-btn:disabled {
        opacity: 0.65;
        cursor: not-allowed;
      }
      .ytp-forgot-row {
        display: flex;
        justify-content: flex-end;
        margin-top: -4px;
        margin-bottom: 2px;
      }
      .ytp-link-btn {
        background: none;
        border: none;
        padding: 4px 2px;
        color: #3b82f6;
        font-size: 0.84rem;
        font-weight: 500;
        cursor: pointer;
        text-decoration: none;
      }
      .ytp-link-btn:hover {
        text-decoration: underline;
      }
      .ytp-forgot-panel {
        display: none;
        flex-direction: column;
        gap: 12px;
      }
      .ytp-forgot-step {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .ytp-forgot-email-form {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .ytp-forgot-input {
        width: 100%;
        box-sizing: border-box;
        padding: 12px 14px;
        border-radius: 10px;
        border: 1px solid rgba(148, 163, 184, 0.30);
        background: rgba(148, 163, 184, 0.10);
        color: inherit;
        font-size: 0.94rem;
        outline: none;
      }
      .ytp-forgot-input:focus {
        border-color: #3b82f6;
      }
      .ytp-forgot-title {
        font-size: 0.98rem;
        font-weight: 600;
        margin: 0;
      }
      .ytp-token-meta {
        font-size: 0.82rem;
        line-height: 1.45;
        opacity: 0.82;
        margin: 0;
        word-break: break-word;
      }
      .ytp-token-card {
        border: 1px solid rgba(148, 163, 184, 0.28);
        background: rgba(148, 163, 184, 0.08);
        border-radius: 12px;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .ytp-token-value {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 0.86rem;
        letter-spacing: 0.4px;
        word-break: break-all;
        user-select: all;
        padding: 10px;
        border-radius: 8px;
        background: rgba(148, 163, 184, 0.12);
        border: 1px dashed rgba(148, 163, 184, 0.38);
        text-align: center;
      }
      .ytp-token-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .ytp-token-timer {
        font-size: 0.8rem;
        opacity: 0.82;
        font-weight: 500;
      }
      .ytp-token-timer.is-expired {
        color: #ef4444;
        opacity: 1;
      }
      .ytp-copy-btn {
        border: 1px solid rgba(59, 130, 246, 0.5);
        background: rgba(59, 130, 246, 0.14);
        color: #60a5fa;
        font-size: 0.82rem;
        font-weight: 600;
        padding: 6px 12px;
        border-radius: 8px;
        cursor: pointer;
      }
      .ytp-copy-btn:hover {
        background: rgba(59, 130, 246, 0.24);
      }
      .ytp-copy-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .ytp-reset-steps {
        margin: 0;
        padding-left: 18px;
        font-size: 0.83rem;
        line-height: 1.5;
        opacity: 0.82;
        text-align: left;
      }
      .ytp-back-btn {
        background: none;
        border: 1px solid rgba(148, 163, 184, 0.28);
        color: inherit;
        border-radius: 10px;
        padding: 9px 12px;
        font-size: 0.86rem;
        font-weight: 500;
        cursor: pointer;
        width: 100%;
        opacity: 0.88;
      }
      .ytp-back-btn:hover {
        opacity: 1;
        background: rgba(148, 163, 184, 0.08);
      }
    `;
    document.head.appendChild(st);
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) resolve();
        else reject(new Error("copy failed"));
      } catch (err) {
        reject(err);
      }
    });
  }

  let forgotPanel = null;
  let activeResetToken = null;
  let activeResetEmail = "";
  let activeResetExpiresAt = 0;
  let resetTimerId = null;

  function stopResetTimer() {
    if (resetTimerId) {
      clearInterval(resetTimerId);
      resetTimerId = null;
    }
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const min = String(Math.floor(totalSec / 60)).padStart(2, "0");
    const sec = String(totalSec % 60).padStart(2, "0");
    return `${min}:${sec}`;
  }

  function showForgotStep(step) {
    const emailStep = document.getElementById("forgotEmailStep");
    const tokenStep = document.getElementById("forgotTokenStep");
    if (emailStep) emailStep.style.display = step === "token" ? "none" : "flex";
    if (tokenStep) tokenStep.style.display = step === "token" ? "flex" : "none";
  }

  function renderTokenCard(token, email, expiresAt) {
    const tokenEl = document.getElementById("resetTokenValue");
    const metaEl = document.getElementById("forgotTokenEmailLabel");
    if (tokenEl) tokenEl.textContent = token;
    if (metaEl) metaEl.textContent = email ? `Token generated for ${email}` : "";
    activeResetToken = token;
    activeResetEmail = email || activeResetEmail;
    activeResetExpiresAt = expiresAt;
    stopResetTimer();
    updateResetTimerUI();
    resetTimerId = setInterval(updateResetTimerUI, 1000);
  }

  function setupTelegramAuthUI() {
    ensureTelegramAuthStyles();

    // 1. Replace Sign Up form inputs with Telegram button
    if (signupForm) {
      signupForm.innerHTML = `
        <div class="ytp-tg-box">
          <p class="ytp-tg-desc">
            Create your <strong>YouTeraPlay</strong> account instantly using our official Telegram Bot, then return here to log in with your Gmail &amp; password.
          </p>
          <a href="${TG_BOT_URL}" target="_blank" rel="noopener noreferrer" class="ytp-tg-btn" id="tgSignupBtn">
            ${TG_ICON_SVG}
            <span>Login via Telegram</span>
          </a>
          <button type="button" class="ytp-link-btn" id="goBackToLoginLink">
            Already created an account? Go to Login
          </button>
        </div>
      `;
      signupForm.addEventListener("submit", (e) => e.preventDefault());
      const backLink = document.getElementById("goBackToLoginLink");
      if (backLink) backLink.addEventListener("click", () => switchTab("login"));
    }

    // 2. Add "Forgot password?" button inside Login form
    if (loginForm && !document.getElementById("forgotPasswordBtn")) {
      const loginSubmitBtn = document.getElementById("loginSubmitBtn");
      const forgotRow = document.createElement("div");
      forgotRow.className = "ytp-forgot-row";
      forgotRow.innerHTML = `<button type="button" class="ytp-link-btn" id="forgotPasswordBtn">Forgot password?</button>`;
      if (loginSubmitBtn) {
        loginForm.insertBefore(forgotRow, loginSubmitBtn);
      } else {
        loginForm.appendChild(forgotRow);
      }
      document.getElementById("forgotPasswordBtn").addEventListener("click", openForgotPanel);
    }

    // 3. Create Forgot Password panel (Step 1: Gmail check, Step 2: Token card)
    const modalCard = modal ? modal.querySelector(".auth-modal-card") : null;
    if (modalCard && !document.getElementById("forgotPasswordPanel")) {
      forgotPanel = document.createElement("div");
      forgotPanel.id = "forgotPasswordPanel";
      forgotPanel.className = "ytp-forgot-panel";
      forgotPanel.innerHTML = `
        <div id="forgotEmailStep" class="ytp-forgot-step">
          <p class="ytp-forgot-title">Reset Account via Telegram</p>
          <p class="ytp-token-meta">Enter your registered Gmail address to get a 15-minute reset token.</p>
          <form id="forgotEmailForm" class="ytp-forgot-email-form" novalidate>
            <input type="email" id="forgotEmailInput" class="ytp-forgot-input" placeholder="Enter registered @gmail.com" autocomplete="email" required>
            <button type="submit" class="ytp-primary-btn" id="forgotEmailSubmitBtn">Get Reset Token</button>
          </form>
          <button type="button" class="ytp-back-btn" id="backFromForgotEmailBtn">鈫� Back to Login</button>
        </div>

        <div id="forgotTokenStep" class="ytp-forgot-step" style="display:none;">
          <p class="ytp-forgot-title">Reset Token Ready</p>
          <p class="ytp-token-meta" id="forgotTokenEmailLabel"></p>
          <div class="ytp-token-card">
            <div class="ytp-token-value" id="resetTokenValue"></div>
            <div class="ytp-token-actions">
              <span class="ytp-token-timer" id="resetTokenTimer">Valid for 15:00</span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="ytp-copy-btn" id="copyResetTokenBtn">Copy Token</button>
                <button type="button" class="ytp-copy-btn" id="regenResetTokenBtn" style="display:none;">New Token</button>
              </div>
            </div>
          </div>
          <ol class="ytp-reset-steps">
            <li>Copy your 32-character token above (valid for 15 minutes).</li>
            <li>Open the Telegram Bot and paste the token to change your Password or Gmail.</li>
          </ol>
          <a href="${TG_BOT_URL}" target="_blank" rel="noopener noreferrer" class="ytp-tg-btn" id="tgForgotBtn">
            ${TG_ICON_SVG}
            <span>Change Password via Telegram</span>
          </a>
          <button type="button" class="ytp-link-btn" id="changeForgotEmailBtn">Use a different Gmail</button>
          <button type="button" class="ytp-back-btn" id="backFromForgotBtn">鈫� Back to Login</button>
        </div>
      `;
      modalCard.appendChild(forgotPanel);

      document.getElementById("forgotEmailForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = document.getElementById("forgotEmailInput");
        const email = input ? input.value.trim().toLowerCase() : "";
        await requestResetToken(email);
      });

      document.getElementById("forgotEmailInput").addEventListener("input", () => setError(""));
      document.getElementById("backFromForgotEmailBtn").addEventListener("click", () => switchTab("login"));
      document.getElementById("backFromForgotBtn").addEventListener("click", () => switchTab("login"));

      document.getElementById("changeForgotEmailBtn").addEventListener("click", () => {
        setError("");
        stopResetTimer();
        activeResetToken = null;
        activeResetExpiresAt = 0;
        showForgotStep("email");
        const input = document.getElementById("forgotEmailInput");
        if (input) input.focus();
      });

      document.getElementById("regenResetTokenBtn").addEventListener("click", () => {
        if (activeResetEmail) {
          requestResetToken(activeResetEmail);
        } else {
          showForgotStep("email");
        }
      });

      document.getElementById("copyResetTokenBtn").addEventListener("click", async () => {
        if (!activeResetToken) return;
        const btn = document.getElementById("copyResetTokenBtn");
        try {
          await copyToClipboard(activeResetToken);
          btn.textContent = "Copied!";
          setTimeout(() => {
            btn.textContent = "Copy Token";
          }, 1800);
        } catch {
          setError("Please select and copy the token manually.");
        }
      });
    }
  }

  function updateResetTimerUI() {
    const timerEl = document.getElementById("resetTokenTimer");
    const copyBtn = document.getElementById("copyResetTokenBtn");
    const regenBtn = document.getElementById("regenResetTokenBtn");
    if (!timerEl) return;

    const remaining = activeResetExpiresAt - Date.now();
    if (remaining <= 0) {
      stopResetTimer();
      activeResetToken = null;
      timerEl.textContent = "Token expired";
      timerEl.classList.add("is-expired");
      if (copyBtn) copyBtn.disabled = true;
      if (regenBtn) regenBtn.style.display = "inline-block";
    } else {
      timerEl.textContent = "Valid for " + formatCountdown(remaining);
      timerEl.classList.remove("is-expired");
      if (copyBtn) copyBtn.disabled = false;
      if (regenBtn) regenBtn.style.display = "none";
    }
  }

  async function requestResetToken(email) {
    setError("");
    const cleanEmail = String(email || "").trim().toLowerCase();

    if (!cleanEmail || !GMAIL_REGEX.test(cleanEmail)) {
      setError("Invalid Gmail address. Please enter a valid @gmail.com address.");
      return;
    }

    const submitBtn = document.getElementById("forgotEmailSubmitBtn");
    const regenBtn = document.getElementById("regenResetTokenBtn");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Checking Gmail...";
    }
    if (regenBtn) regenBtn.disabled = true;

    try {
      const r = await fetch("/api/auth/forgot-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail })
      });
      const rawText = await r.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        data = { error: "Server error (" + r.status + ")" };
      }

      if (!r.ok || !data.ok || !data.token) {
        stopResetTimer();
        activeResetToken = null;
        activeResetExpiresAt = 0;
        showForgotStep("email");
        setError(data.error || "Invalid Gmail. No account found.");
        return;
      }

      const expMs = data.expires_at
        ? new Date(data.expires_at).getTime()
        : Date.now() + 15 * 60 * 1000;

      renderTokenCard(data.token, data.email || cleanEmail, expMs);
      showForgotStep("token");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Get Reset Token";
      }
      if (regenBtn) regenBtn.disabled = false;
    }
  }

  function openForgotPanel() {
    setError("");
    if (tabLogin) tabLogin.classList.add("active");
    if (tabSignup) tabSignup.classList.remove("active");
    if (loginForm) loginForm.style.display = "none";
    if (signupForm) signupForm.style.display = "none";
    if (forgotPanel) forgotPanel.style.display = "flex";

    if (activeResetToken && activeResetExpiresAt - Date.now() > 15000) {
      renderTokenCard(activeResetToken, activeResetEmail, activeResetExpiresAt);
      showForgotStep("token");
      return;
    }

    stopResetTimer();
    showForgotStep("email");

    const emailInput = document.getElementById("forgotEmailInput");
    const loginEmail = document.getElementById("loginEmail");
    if (emailInput && !emailInput.value.trim() && loginEmail && loginEmail.value.trim()) {
      const candidate = loginEmail.value.trim().toLowerCase();
      if (GMAIL_REGEX.test(candidate)) emailInput.value = candidate;
    }
    if (emailInput) setTimeout(() => emailInput.focus(), 50);
  }

  function setError(msg) {
    if (!authError) return;
    if (!msg) {
      authError.style.display = "none";
      authError.textContent = "";
    } else {
      authError.style.display = "block";
      authError.textContent = msg;
    }
  }

  function switchTab(mode) {
    setError("");
    stopResetTimer();
    if (forgotPanel) forgotPanel.style.display = "none";

    if (mode === "signup") {
      if (tabSignup) tabSignup.classList.add("active");
      if (tabLogin) tabLogin.classList.remove("active");
      if (signupForm) signupForm.style.display = "flex";
      if (loginForm) loginForm.style.display = "none";
    } else {
      if (tabLogin) tabLogin.classList.add("active");
      if (tabSignup) tabSignup.classList.remove("active");
      if (loginForm) loginForm.style.display = "flex";
      if (signupForm) signupForm.style.display = "none";
    }
  }

  function openModal(mode = "login") {
    switchTab(mode);
    if (modal) modal.classList.add("open");
  }

  function closeModal() {
    stopResetTimer();
    if (modal) modal.classList.remove("open");
    setError("");
  }

  window.openAuthModal = openModal;

  let currentPremUntil = null;

  function ensureGlobalPremiumStyles() {
    if (document.getElementById("ytpGlobalPremiumStyle")) return;
    const st = document.createElement("style");
    st.id = "ytpGlobalPremiumStyle";
    st.textContent = `
      #headerAvatarWrap { position: relative; }
      #headerAvatarBtn.is-premium-avatar {
        border: 2.5px solid #fbbf24 !important;
        box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.32), 0 0 18px rgba(245, 158, 11, 0.78) !important;
      }
      #headerAvatarWrap .ytp-global-crown {
        display: none;
        position: absolute;
        top: -11px;
        left: 50%;
        transform: translateX(-50%) rotate(-4deg);
        width: 21px;
        height: 21px;
        pointer-events: none;
        filter: drop-shadow(0 2px 5px rgba(245, 158, 11, 0.9));
        z-index: 6;
      }
      #headerAvatarWrap.has-crown .ytp-global-crown {
        display: block;
      }
    `;
    document.head.appendChild(st);
  }

  function ensureHeaderCrownElement() {
    if (!avatarWrap || avatarWrap.querySelector(".ytp-global-crown")) return;
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "ytp-global-crown");
    svg.setAttribute("viewBox", "0 0 64 48");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = `
      <defs>
        <linearGradient id="ytpGlobalCrownGrad" x1="0" y1="0" x2="64" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#FEF08A"/>
          <stop offset="45%" stop-color="#FBBF24"/>
          <stop offset="100%" stop-color="#D97706"/>
        </linearGradient>
      </defs>
      <path d="M6 38L2 12L19 24L32 6L45 24L62 12L58 38H6Z" fill="url(#ytpGlobalCrownGrad)" stroke="#FFFBEB" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="6" y="40" width="52" height="5" rx="2.5" fill="url(#ytpGlobalCrownGrad)"/>
      <circle cx="32" cy="5" r="3" fill="#FEF9C3"/>
      <circle cx="2" cy="11" r="2.5" fill="#FEF9C3"/>
      <circle cx="62" cy="11" r="2.5" fill="#FEF9C3"/>
    `;
    avatarWrap.insertBefore(svg, avatarBtn || avatarWrap.firstChild);
  }

  function syncGlobalPremiumRing(untilIso) {
    if (untilIso !== undefined) {
      currentPremUntil = untilIso;
    }
    ensureGlobalPremiumStyles();
    ensureHeaderCrownElement();
    const active = Boolean(currentPremUntil && new Date(currentPremUntil).getTime() > Date.now());
    if (avatarWrap) avatarWrap.classList.toggle("has-crown", active);
    if (avatarBtn) avatarBtn.classList.toggle("is-premium-avatar", active);
    if (!active && currentPremUntil) {
      currentPremUntil = null;
      try {
        const saved = getSavedUser();
        if (saved && saved.premium_until) {
          saved.premium_plan = null;
          saved.premium_until = null;
          localStorage.setItem(USER_KEY, JSON.stringify(saved));
        }
      } catch {}
    }
  }

  window.YTPSetPremiumStatus = function (plan, untilIso) {
    try {
      const saved = getSavedUser();
      if (saved) {
        saved.premium_plan = plan || null;
        saved.premium_until = untilIso || null;
        localStorage.setItem(USER_KEY, JSON.stringify(saved));
      }
    } catch {}
    syncGlobalPremiumRing(untilIso || null);
  };

  setInterval(() => syncGlobalPremiumRing(), 1000);

  function renderAuthState(user) {
    if (user && user.username) {
      if (authBtn) authBtn.style.display = "none";
      if (avatarWrap) avatarWrap.style.display = "inline-flex";
      const firstChar = String(user.username).trim().charAt(0).toUpperCase() || "U";
      if (avatarLetter) avatarLetter.textContent = firstChar;
      if (menuUsername) menuUsername.textContent = user.username;
      if (menuEmail) menuEmail.textContent = user.email || "";
      syncGlobalPremiumRing(user.premium_until || null);
    } else {
      if (avatarWrap) avatarWrap.style.display = "none";
      if (avatarMenu) avatarMenu.classList.remove("open");
      if (authBtn) authBtn.style.display = "inline-flex";
      syncGlobalPremiumRing(null);
    }
    if (window.YTPQuota && typeof window.YTPQuota.refreshStatus === "function") {
      window.YTPQuota.refreshStatus();
    }
    window.dispatchEvent(new CustomEvent("ytp:auth-change", { detail: { user: user || null } }));
  }

  function getSavedUser() {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  setupTelegramAuthUI();

  renderAuthState(getSavedUser());
  const savedToken = localStorage.getItem(TOKEN_KEY);
  if (savedToken) {
    fetch("/api/auth/me", {
      headers: { Authorization: "Bearer " + savedToken }
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && data.ok && data.user) {
          localStorage.setItem(USER_KEY, JSON.stringify(data.user));
          renderAuthState(data.user);
        } else {
          localStorage.removeItem(TOKEN_KEY);
          localStorage.removeItem(USER_KEY);
          renderAuthState(null);
        }
      })
      .catch(() => {});
  }

  if (authBtn) authBtn.addEventListener("click", () => openModal("login"));
  if (modalClose) modalClose.addEventListener("click", closeModal);
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
  }

  if (tabLogin) tabLogin.addEventListener("click", () => switchTab("login"));
  if (tabSignup) tabSignup.addEventListener("click", () => switchTab("signup"));

  if (avatarBtn && avatarMenu) {
    avatarBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      avatarMenu.classList.toggle("open");
    });
  }

  document.addEventListener("click", (e) => {
    if (avatarWrap && avatarMenu && !avatarWrap.contains(e.target)) {
      avatarMenu.classList.remove("open");
    }
  });

  if (logoutBtn) {
    logoutBtn.addEventListener("click", () => {
      const token = localStorage.getItem(TOKEN_KEY);
      if (token) {
        fetch("/api/auth/logout", {
          method: "POST",
          headers: { Authorization: "Bearer " + token },
          keepalive: true
        }).catch(() => {});
      }
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      renderAuthState(null);
    });
  }

  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      setError("");
      const email = document.getElementById("loginEmail").value.trim();
      const password = document.getElementById("loginPassword").value;
      const submitBtn = document.getElementById("loginSubmitBtn");
      submitBtn.disabled = true;
      submitBtn.textContent = "Logging in...";

      try {
        const r = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password })
        });
        const rawText = await r.text();
        let data = {};
        try {
          data = JSON.parse(rawText);
        } catch {
          data = { error: "Server error (" + r.status + ")" };
        }
        if (!r.ok || !data.ok) {
          setError(data.error || "Invalid login credentials");
        } else {
          localStorage.setItem(TOKEN_KEY, data.token);
          localStorage.setItem(USER_KEY, JSON.stringify(data.user));
          renderAuthState(data.user);
          loginForm.reset();
          closeModal();
        }
      } catch {
        setError("Network error. Please try again.");
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Login";
      }
    });
  }
})();