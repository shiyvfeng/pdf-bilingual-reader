// Shared floating-ball UI, used in two contexts:
//   1. pdfball.js content script, injected on native PDF pages (click → open viewer)
//   2. viewer.js, on our own bilingual page (click → return to the original PDF)
// It's a CLASSIC script (no import/export) so it runs in a content-script isolated
// world AND on our extension page; it publishes window.PdfBilingualBall.mount().
//
// Behaviour (per user spec):
//  - a quiet brand-icon tab docked to the right edge; on hover/focus it slides
//    fully out and becomes more opaque
//  - long-press to drag; it free-follows the cursor, then snaps back to the right
//    edge at the released height (vertical position persists across pages)
//  - plain click → opts.onActivate(); right-click → close-this-tab / disable-forever

(() => {
  if (window.PdfBilingualBall) return;

  const BALL_ID = "__pdf_bilingual_ball__";
  const MENU_ID = BALL_ID + "__menu__";
  const POS_KEY = "pdfBallPos"; // vertical position as a 0..1 ratio of viewport height
  const SIZE = 44;
  // The docked/hover shape is a left-rounded "pill" pinned FLUSH to the right edge
  // (right:0), so its hit area always reaches the edge — there's no gap between the
  // shape and the border to fall into, which is what caused the hover flicker (the
  // cursor in a gap was over the shape → slide out → no longer over it → dock → …).
  // It morphs into a round ball only while being dragged. (On native PDF pages
  // mousemove over the plugin never reaches the document, so a fixed proximity zone
  // isn't an option — the element's own enter/leave is all we have, hence "fill the
  // right side solid" rather than "leave a gap".)
  const RADIUS = SIZE / 2; // fully rounds the pill's left end / the dragged ball
  const PILL_REST_W = 32; // tab width at rest (semi-transparent)
  const PILL_HOVER_W = 50; // widens leftward on hover; right edge stays flush
  const REST_OPACITY = "0.58";
  const INTERACTIVE_OPACITY = "0.96";
  const LONG_PRESS_MS = 200;

  async function mount(opts) {
    if (window.top !== window) return; // top frame only
    if (document.getElementById(BALL_ID)) return; // already mounted

    const store = await chrome.storage.local.get(["settings", POS_KEY]);
    const settings = store.settings || {};
    if (settings.pdfBall === false) return; // permanently disabled
    try {
      if (sessionStorage.getItem(BALL_ID) === "hidden") return; // "本次关闭" for this tab
    } catch {
      /* sessionStorage may be unavailable; ignore */
    }

    let posRatio = typeof store[POS_KEY] === "number" ? store[POS_KEY] : 0.5;

    const ball = document.createElement("div");
    ball.id = BALL_ID;
    ball.title = opts.title || "使用 PDF随手译（右键：关闭悬浮球）";
    ball.setAttribute("role", "button");
    ball.setAttribute("aria-label", ball.title);
    ball.tabIndex = 0;

    const icon = document.createElement("img");
    icon.src = chrome.runtime.getURL("icons/icon48.png");
    icon.alt = "";
    icon.draggable = false;
    Object.assign(icon.style, {
      width: "26px",
      height: "26px",
      display: "block",
      pointerEvents: "none",
      opacity: "0.78",
      transition: "width .16s ease, height .16s ease, opacity .16s ease, transform .12s ease",
    });
    ball.appendChild(icon);

    Object.assign(ball.style, {
      position: "fixed",
      right: "0px",
      width: `${PILL_REST_W}px`,
      height: `${SIZE}px`,
      borderRadius: `${RADIUS}px 0 0 ${RADIUS}px`,
      boxSizing: "border-box",
      background: "rgba(250, 248, 243, .92)",
      border: "1px solid rgba(39, 49, 61, .14)",
      borderRight: "0",
      color: "#334155",
      zIndex: "2147483647",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer",
      boxShadow: "0 3px 14px rgba(31, 35, 40, .14), inset 0 1px 0 rgba(255, 255, 255, .72)",
      backdropFilter: "blur(8px)",
      WebkitBackdropFilter: "blur(8px)",
      overflow: "hidden",
      userSelect: "none",
      opacity: REST_OPACITY,
      touchAction: "none",
      outline: "none",
      transition:
        "width .16s ease, opacity .16s ease, top .18s ease, border-radius .16s ease, transform .12s ease, box-shadow .16s ease",
    });

    const topFor = (ratio) => {
      const h = window.innerHeight;
      return Math.max(8, Math.min(h - SIZE - 8, ratio * h - SIZE / 2));
    };
    const applyTop = () => {
      ball.style.top = `${topFor(posRatio)}px`;
    };
    applyTop();

    let hovering = false;
    let focused = false;
    let dragging = false;
    // Pinned pill (rest / hover) vs. the round ball shown while dragging.
    const setPill = (w, opacity, iconSize, iconOpacity) => {
      ball.style.left = "auto";
      ball.style.right = "0px";
      ball.style.width = `${w}px`;
      ball.style.borderRadius = `${RADIUS}px 0 0 ${RADIUS}px`;
      ball.style.borderRight = "0";
      ball.style.opacity = opacity;
      ball.style.transform = "";
      ball.style.boxShadow =
        opacity === REST_OPACITY
          ? "0 3px 14px rgba(31, 35, 40, .14), inset 0 1px 0 rgba(255, 255, 255, .72)"
          : "0 5px 18px rgba(31, 35, 40, .18), inset 0 1px 0 rgba(255, 255, 255, .82)";
      icon.style.width = `${iconSize}px`;
      icon.style.height = `${iconSize}px`;
      icon.style.opacity = iconOpacity;
      icon.style.transform = "";
    };
    const dock = () => setPill(PILL_REST_W, REST_OPACITY, 26, "0.78");
    const slideOut = () => setPill(PILL_HOVER_W, INTERACTIVE_OPACITY, 30, "1");
    const becomeBall = () => {
      ball.style.width = `${SIZE}px`;
      ball.style.borderRadius = "50%";
      ball.style.borderRight = "1px solid rgba(39, 49, 61, .14)";
      ball.style.opacity = INTERACTIVE_OPACITY;
      ball.style.transform = "";
      ball.style.boxShadow =
        "0 8px 24px rgba(31, 35, 40, .22), inset 0 1px 0 rgba(255, 255, 255, .86)";
      icon.style.width = "30px";
      icon.style.height = "30px";
      icon.style.opacity = "1";
    };

    ball.addEventListener("mouseenter", () => {
      hovering = true;
      if (!dragging) slideOut();
    });
    ball.addEventListener("mouseleave", () => {
      hovering = false;
      if (!dragging && !focused) dock();
    });
    ball.addEventListener("focus", () => {
      focused = true;
      if (!dragging) slideOut();
    });
    ball.addEventListener("blur", () => {
      focused = false;
      if (!dragging && !hovering) dock();
    });
    ball.addEventListener("keydown", (e) => {
      if ((e.key !== "Enter" && e.key !== " ") || e.repeat) return;
      e.preventDefault();
      slideOut();
      ball.style.transform = "scale(.96)";
      opts.onActivate();
    });

    // --- click vs. long-press-drag (pointer events) ---
    let pressTimer = null;
    let downX = 0;
    let downY = 0;
    let grabDY = 0;
    let movedFar = false;

    ball.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return; // left button only; right-click → contextmenu
      downX = e.clientX;
      downY = e.clientY;
      movedFar = false;
      grabDY = e.clientY - ball.getBoundingClientRect().top;
      slideOut();
      ball.style.transform = "scale(.96)";
      try {
        ball.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      pressTimer = setTimeout(() => {
        dragging = true;
        ball.style.transition = "none";
        becomeBall(); // morph pill → round ball for dragging
        ball.style.right = "auto";
        ball.style.left = `${Math.min(window.innerWidth - SIZE, Math.max(0, downX - SIZE / 2))}px`;
        ball.style.top = `${Math.max(8, Math.min(window.innerHeight - SIZE - 8, downY - grabDY))}px`;
      }, LONG_PRESS_MS);
    });

    ball.addEventListener("pointermove", (e) => {
      if (dragging) {
        // Free-follow the cursor so dragging toward the left is visible…
        ball.style.right = "auto";
        ball.style.left = `${Math.min(window.innerWidth - SIZE, Math.max(0, e.clientX - SIZE / 2))}px`;
        ball.style.top = `${Math.max(8, Math.min(window.innerHeight - SIZE - 8, e.clientY - grabDY))}px`;
      } else if (Math.abs(e.clientX - downX) > 6 || Math.abs(e.clientY - downY) > 6) {
        // Moved before the long-press fired: treat as neither click nor drag.
        movedFar = true;
        clearTimeout(pressTimer);
      }
    });

    const endPress = (e, cancelled = false) => {
      clearTimeout(pressTimer);
      pressTimer = null;
      const wasDragging = dragging;
      try {
        ball.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (dragging) {
        // …then snap back to the right edge at the released height and remember it.
        const rect = ball.getBoundingClientRect();
        posRatio = Math.max(0, Math.min(1, (rect.top + SIZE / 2) / window.innerHeight));
        ball.style.transition =
          "width .16s ease, opacity .16s ease, top .18s ease, border-radius .16s ease, transform .12s ease, box-shadow .16s ease";
        applyTop();
        if (hovering || focused) slideOut();
        else dock();
        dragging = false;
        chrome.storage.local.set({ [POS_KEY]: posRatio });
      } else {
        if (hovering || focused) slideOut();
        else dock();
      }
      if (!wasDragging && !cancelled && !movedFar) {
        opts.onActivate(); // clean tap
      }
    };
    ball.addEventListener("pointerup", (e) => endPress(e));
    ball.addEventListener("pointercancel", (e) => endPress(e, true));

    ball.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showMenu();
    });

    window.addEventListener("resize", applyTop);
    (document.body || document.documentElement).appendChild(ball);

    function removeBall() {
      ball.remove();
      document.getElementById(MENU_ID)?.remove();
      window.removeEventListener("resize", applyTop);
    }

    function showMenu() {
      document.getElementById(MENU_ID)?.remove();
      const menu = document.createElement("div");
      menu.id = MENU_ID;
      Object.assign(menu.style, {
        position: "fixed",
        right: "8px",
        top: `${topFor(posRatio) + SIZE + 6}px`,
        zIndex: "2147483647",
        background: "#fbfaf7",
        color: "#2f343b",
        border: "1px solid rgba(39, 49, 61, .12)",
        borderRadius: "12px",
        boxShadow: "0 10px 30px rgba(31, 35, 40, .18)",
        overflow: "hidden",
        font: "13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif",
        minWidth: "150px",
      });
      const addItem = (label, onPick) => {
        const item = document.createElement("div");
        item.textContent = label;
        Object.assign(item.style, { padding: "10px 14px", cursor: "pointer", whiteSpace: "nowrap" });
        item.addEventListener("mouseenter", () => (item.style.background = "#f0ede5"));
        item.addEventListener("mouseleave", () => (item.style.background = "#fbfaf7"));
        item.addEventListener("click", () => {
          menu.remove();
          onPick();
        });
        menu.appendChild(item);
      };
      addItem("本次关闭悬浮球", () => {
        try {
          sessionStorage.setItem(BALL_ID, "hidden");
        } catch {
          /* ignore */
        }
        removeBall();
      });
      addItem("永久关闭悬浮球", async () => {
        const cur = (await chrome.storage.local.get("settings")).settings || {};
        cur.pdfBall = false;
        await chrome.storage.local.set({ settings: cur });
        removeBall();
      });
      document.body.appendChild(menu);
      const onAway = (ev) => {
        if (!menu.contains(ev.target) && ev.target !== ball) {
          menu.remove();
          document.removeEventListener("mousedown", onAway);
        }
      };
      setTimeout(() => document.addEventListener("mousedown", onAway), 0);
    }
  }

  window.PdfBilingualBall = { mount };
})();
