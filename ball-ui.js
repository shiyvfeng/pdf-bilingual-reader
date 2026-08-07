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
  const MESSAGE_GET_STATE = "pdf-ball:get-state";
  const MESSAGE_SET_POSITION = "pdf-ball:set-position";
  const MESSAGE_DISABLE = "pdf-ball:disable";
  const SIZE = 44;
  const RADIUS = SIZE / 2;
  const BORDER = "1px solid rgba(39, 49, 61, .14)";
  const EDGE_BACKING_BORDER = "1px solid transparent";
  // Keep the same 44px footprint and centred icon in every state. At rest the circle
  // sits partly beyond the viewport, leaving 23px visible (just over half). Hover
  // restores the flat right-side backing so the hit area stays solid all the way to
  // the page edge, including the two corners that otherwise cause enter/leave jitter.
  const REST_OFFSET_X = 21;
  const REST_OPACITY = "0.58";
  const INTERACTIVE_OPACITY = "0.96";
  const LONG_PRESS_MS = 200;

  async function sendBallMessage(type, payload = {}) {
    const response = await chrome.runtime.sendMessage({ type, ...payload });
    if (!response?.ok) throw new Error(response?.error || "BALL_STATE_UNAVAILABLE");
    return response;
  }

  async function mount(opts) {
    if (window.top !== window) return; // top frame only
    if (document.getElementById(BALL_ID)) return; // already mounted

    let state;
    try {
      state = await sendBallMessage(MESSAGE_GET_STATE);
    } catch (error) {
      console.warn("[pdf-bilingual] floating ball state unavailable:", error);
      return;
    }
    if (state.pdfBall === false) return; // permanently disabled
    try {
      if (sessionStorage.getItem(BALL_ID) === "hidden") return; // "本次关闭" for this tab
    } catch {
      /* sessionStorage may be unavailable; ignore */
    }

    let posRatio = typeof state.posRatio === "number" ? state.posRatio : 0.5;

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
      transition: "opacity .16s ease",
    });
    ball.appendChild(icon);

    Object.assign(ball.style, {
      position: "fixed",
      right: "0px",
      width: `${SIZE}px`,
      height: `${SIZE}px`,
      borderRadius: "50%",
      boxSizing: "border-box",
      background: "rgba(250, 248, 243, .92)",
      border: BORDER,
      borderRight: BORDER,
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
      transform: `translateX(${REST_OFFSET_X}px)`,
      touchAction: "none",
      outline: "none",
      transition:
        "opacity .16s ease, top .18s ease, border-radius .16s ease, transform .16s ease, box-shadow .16s ease",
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
    const setDocked = (offsetX, opacity, iconOpacity, hasEdgeBacking) => {
      ball.style.left = "auto";
      ball.style.right = "0px";
      ball.style.borderRadius = hasEdgeBacking ? `${RADIUS}px 0 0 ${RADIUS}px` : "50%";
      // Keep a transparent 1px border so flex centring remains geometrically exact;
      // the background still paints beneath it and the square edge stays hittable.
      ball.style.borderRight = hasEdgeBacking ? EDGE_BACKING_BORDER : BORDER;
      ball.style.opacity = opacity;
      ball.style.transform = offsetX ? `translateX(${offsetX}px)` : "";
      ball.style.boxShadow =
        opacity === REST_OPACITY
          ? "0 3px 14px rgba(31, 35, 40, .14), inset 0 1px 0 rgba(255, 255, 255, .72)"
          : "0 5px 18px rgba(31, 35, 40, .18), inset 0 1px 0 rgba(255, 255, 255, .82)";
      icon.style.opacity = iconOpacity;
    };
    const dock = () => setDocked(REST_OFFSET_X, REST_OPACITY, "0.78", false);
    const slideOut = () => setDocked(0, INTERACTIVE_OPACITY, "1", true);
    const becomeBall = () => {
      ball.style.borderRadius = "50%";
      ball.style.borderRight = BORDER;
      ball.style.opacity = INTERACTIVE_OPACITY;
      ball.style.transform = "";
      ball.style.boxShadow =
        "0 8px 24px rgba(31, 35, 40, .22), inset 0 1px 0 rgba(255, 255, 255, .86)";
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
          "opacity .16s ease, top .18s ease, border-radius .16s ease, transform .16s ease, box-shadow .16s ease";
        applyTop();
        if (hovering || focused) slideOut();
        else dock();
        dragging = false;
        void sendBallMessage(MESSAGE_SET_POSITION, { posRatio }).catch((error) => {
          console.warn("[pdf-bilingual] failed to save floating ball position:", error);
        });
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
        try {
          await sendBallMessage(MESSAGE_DISABLE);
          removeBall();
        } catch (error) {
          console.warn("[pdf-bilingual] failed to disable floating ball:", error);
        }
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
