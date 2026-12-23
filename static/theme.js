(function () {
  const THEME_KEY = "ytp_theme";

  function applyTheme(mode) {
    const isLight = mode === "light";
    document.body.classList.toggle("light-theme", isLight);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", isLight ? "#ffffff" : "#090914");
    }

    const btn = document.getElementById("appearanceToggleBtn");
    if (btn) {
      btn.classList.toggle("is-dark", !isLight);
      btn.setAttribute("aria-pressed", String(!isLight));
    }
  }

  const saved = localStorage.getItem(THEME_KEY) || "dark";
  applyTheme(saved);

  document.addEventListener("DOMContentLoaded", () => {
    applyTheme(localStorage.getItem(THEME_KEY) || "dark");
    const btn = document.getElementById("appearanceToggleBtn");
    if (btn) {
      btn.addEventListener("click", () => {
        const nextMode = document.body.classList.contains("light-theme") ? "dark" : "light";
        localStorage.setItem(THEME_KEY, nextMode);
        applyTheme(nextMode);
      });
    }
  });
})();

// Drawer: apna dim layer + peeche ke page ka scroll band. Saare style yahin hain,
// isliye purani/cached CSS ya adblock ka asar nahi padta.
(function () {
    var drawer = document.getElementById("sideDrawer");
    if (!drawer) return;
    var old = document.getElementById("drawerBackdrop");
    if (old) old.style.setProperty("display", "none", "important");

    var dim = document.createElement("div");
    dim.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.65);" +
        "z-index:1000;display:none;touch-action:none;";
    document.body.appendChild(dim);
    drawer.style.overflowY = "auto";
    drawer.style.overscrollBehavior = "contain";

    var locked = false, scrollY = 0;
    function sync() {
        var open = drawer.classList.contains("open");
        if (open === locked) return;
        locked = open;
        dim.style.display = open ? "block" : "none";
        var b = document.body.style, h = document.documentElement.style;
        if (open) {
            scrollY = window.pageYOffset;
            b.position = "fixed";
            b.top = -scrollY + "px";
            b.left = "0";
            b.width = "100%";
            h.overflow = "hidden";
        } else {
            b.position = b.top = b.left = b.width = "";
            h.overflow = "";
            h.scrollBehavior = "auto";
            window.scrollTo(0, scrollY);
            h.scrollBehavior = "";
        }
    }
    new MutationObserver(sync).observe(drawer, { attributes: true, attributeFilter: ["class"] });
    sync();

    function close() {
        drawer.classList.remove("open");
        drawer.setAttribute("aria-hidden", "true");
        if (old) old.classList.remove("open");
    }
    dim.addEventListener("touchmove", function (e) { e.preventDefault(); }, { passive: false });
    dim.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        close();
    });
})();
