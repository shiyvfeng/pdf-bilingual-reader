// Service worker: optionally intercept PDF links and route them to our own viewer.
//
// Mechanism (handoff §C): a declarativeNetRequest dynamic rule redirects a
// top-level navigation to a PDF URL into viewer.html?file=<original>. We use a
// *dynamic* rule (registered at runtime) rather than a static one because the
// redirect target must contain this extension's runtime id, only known at
// runtime via chrome.runtime.getURL().
//
// Takeover is OPT-IN (settings.autoIntercept, default off) so a plain PDF click
// still opens Chrome's native viewer; when off, the user invokes us via the
// toolbar popup. Scope is "arxiv" (flagship, ships as a manifest host permission)
// or "all" (any *.pdf URL — needs the broad optional host permission granted).
//
// Why an own viewer at all: Chrome renders PDFs with PDFium in a separate process
// as a bitmap — there is no injectable DOM in that tab, so an extension cannot
// overlay a translation in place. It must intercept the link and open its own
// viewer. This is a hard browser constraint, not a choice.

import { getSettings, saveSettings } from "./config.js";

const RULE_ARXIV = 1;
const RULE_ALL = 2;
const ALL_RULE_IDS = [RULE_ARXIV, RULE_ALL];

// arXiv PDF endpoints: /pdf/<id>, /pdf/<id>v2, /pdf/<id>.pdf, export.arxiv.org
// mirror. Its URLs don't reliably end in .pdf, hence a dedicated pattern.
const ARXIV_PDF_REGEX = "^https?://(?:[a-z0-9-]+\\.)?arxiv\\.org/pdf/.*";
// Any URL whose path ends in .pdf (case-insensitive), optionally followed by a
// ?query or #fragment. declarativeNetRequest matches on URL only (never on
// Content-Type), so this URL heuristic is the best a static rule can do.
const ANY_PDF_REGEX = "^https?://[^?#]*\\.[pP][dD][fF](?:[?#].*)?$";

const BROAD_ORIGINS = { origins: ["http://*/*", "https://*/*"] };
const BALL_POSITION_KEY = "pdfBallPos";
const BALL_MESSAGE_GET_STATE = "pdf-ball:get-state";
const BALL_MESSAGE_SET_POSITION = "pdf-ball:set-position";
const BALL_MESSAGE_DISABLE = "pdf-ball:disable";
const BALL_MESSAGE_TYPES = new Set([
  BALL_MESSAGE_GET_STATE,
  BALL_MESSAGE_SET_POSITION,
  BALL_MESSAGE_DISABLE,
]);

// API keys live in settings, so do not expose chrome.storage.local directly to
// content scripts. The floating ball gets and updates only its two allowlisted
// fields through the narrow message handler below.
async function restrictLocalStorageAccess() {
  if (typeof chrome.storage.local.setAccessLevel !== "function") return;
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch (error) {
    console.error("[pdf-bilingual] failed to restrict local storage access:", error);
  }
}

async function handleBallMessage(message) {
  switch (message.type) {
    case BALL_MESSAGE_GET_STATE: {
      const [settings, stored] = await Promise.all([
        getSettings(),
        chrome.storage.local.get(BALL_POSITION_KEY),
      ]);
      return {
        ok: true,
        pdfBall: settings.pdfBall !== false,
        posRatio:
          typeof stored[BALL_POSITION_KEY] === "number" ? stored[BALL_POSITION_KEY] : 0.5,
      };
    }
    case BALL_MESSAGE_SET_POSITION: {
      if (!Number.isFinite(message.posRatio)) throw new Error("INVALID_POSITION");
      const posRatio = Math.max(0, Math.min(1, message.posRatio));
      await chrome.storage.local.set({ [BALL_POSITION_KEY]: posRatio });
      return { ok: true };
    }
    case BALL_MESSAGE_DISABLE: {
      const settings = await getSettings();
      await saveSettings({ ...settings, pdfBall: false });
      return { ok: true };
    }
    default:
      return { ok: false, error: "UNKNOWN_MESSAGE" };
  }
}

void restrictLocalStorageAccess();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    sender.id !== chrome.runtime.id ||
    !message ||
    typeof message !== "object" ||
    !BALL_MESSAGE_TYPES.has(message.type)
  ) {
    return false;
  }
  void handleBallMessage(message)
    .then(sendResponse)
    .catch((error) => {
      console.error("[pdf-bilingual] floating ball message failed:", error);
      sendResponse({ ok: false, error: "BALL_STATE_UNAVAILABLE" });
    });
  return true;
});

function redirectRule(id, regexFilter) {
  const viewer = chrome.runtime.getURL("viewer.html");
  return {
    id,
    priority: 1,
    // \0 in regexSubstitution = the whole matched URL.
    action: { type: "redirect", redirect: { regexSubstitution: `${viewer}?file=\\0` } },
    condition: { regexFilter, resourceTypes: ["main_frame"] },
  };
}

// Rebuild the dynamic rule set from current settings + granted permissions.
// Idempotent: always clears our id range first, then adds whatever is active.
async function syncRules() {
  const s = await getSettings();
  const rules = [];
  if (s.autoIntercept) {
    // arXiv is always covered when takeover is on (manifest host permission, no
    // runtime grant needed).
    rules.push(redirectRule(RULE_ARXIV, ARXIV_PDF_REGEX));
    if (s.interceptScope === "all") {
      // Redirecting (and later fetching) arbitrary hosts requires host access to
      // them. Only add the broad rule once the user has granted the optional
      // permission; otherwise we'd register a rule that can't fire.
      const hasBroad = await chrome.permissions.contains(BROAD_ORIGINS);
      if (hasBroad) rules.push(redirectRule(RULE_ALL, ANY_PDF_REGEX));
    }
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: ALL_RULE_IDS,
      addRules: rules,
    });
    console.log("[pdf-bilingual] rules synced:", rules.map((r) => r.id));
  } catch (e) {
    console.error("[pdf-bilingual] failed to sync redirect rules:", e);
  }
}

// The floating ball's reach mirrors interceptScope (handoff: "范围继承"). arXiv is
// a static content script in the manifest; the "all PDFs" case is registered here
// dynamically, gated on the same broad host permission the "all" redirect needs.
const BALL_ALL_ID = "pdfball-all";

async function syncContentScripts() {
  let existing = [];
  try {
    existing = await chrome.scripting.getRegisteredContentScripts({ ids: [BALL_ALL_ID] });
  } catch {
    /* ignore */
  }
  const hasIt = existing.length > 0;
  const s = await getSettings();
  const wantIt = s.interceptScope === "all" && (await chrome.permissions.contains(BROAD_ORIGINS));
  try {
    if (wantIt && !hasIt) {
      await chrome.scripting.registerContentScripts([
        {
          id: BALL_ALL_ID,
          matches: ["*://*/*.pdf*"],
          js: ["ball-ui.js", "pdfball.js"],
          runAt: "document_idle",
        },
      ]);
    } else if (!wantIt && hasIt) {
      await chrome.scripting.unregisterContentScripts({ ids: [BALL_ALL_ID] });
    }
  } catch (e) {
    console.error("[pdf-bilingual] failed to sync content scripts:", e);
  }
}

async function sync() {
  await Promise.all([syncRules(), syncContentScripts()]);
}

chrome.runtime.onInstalled.addListener(sync);
chrome.runtime.onStartup.addListener(sync);
// Re-sync when the user flips the toggle / scope in options, or when the broad
// host permission needed for "all" is granted or revoked.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) sync();
});
chrome.permissions.onAdded.addListener(sync);
chrome.permissions.onRemoved.addListener(sync);
