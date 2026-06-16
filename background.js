// Service worker: intercept arXiv PDF links and route them to our own viewer.
//
// Mechanism (handoff §C): declarativeNetRequest dynamic rule redirects any
// top-level navigation to an arXiv /pdf/ URL into viewer.html?file=<original>.
// We use a *dynamic* rule (registered at runtime) rather than a static one
// because the redirect target must contain this extension's runtime id, which
// is only known at runtime via chrome.runtime.getURL().
//
// Why this is the only viable entry point: Chrome renders PDFs with PDFium in a
// separate process as a bitmap — there is no injectable DOM in that tab. So an
// extension cannot overlay a translation in place; it must intercept the link
// and open its own viewer. This is a hard browser constraint, not a choice.

const RULE_ID = 1;

// Matches arXiv PDF endpoints: /pdf/<id>, /pdf/<id>v2, /pdf/<id>.pdf, and the
// export.arxiv.org mirror. \0 in regexSubstitution = the whole matched URL.
const ARXIV_PDF_REGEX = "^https?://(?:[a-z0-9-]+\\.)?arxiv\\.org/pdf/.*";

async function registerRedirectRule() {
  const viewer = chrome.runtime.getURL("viewer.html");
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [RULE_ID],
      addRules: [
        {
          id: RULE_ID,
          priority: 1,
          action: {
            type: "redirect",
            redirect: { regexSubstitution: `${viewer}?file=\\0` },
          },
          condition: {
            regexFilter: ARXIV_PDF_REGEX,
            resourceTypes: ["main_frame"],
          },
        },
      ],
    });
    console.log("[pdf-bilingual] redirect rule registered:", viewer);
  } catch (e) {
    console.error("[pdf-bilingual] failed to register redirect rule:", e);
  }
}

chrome.runtime.onInstalled.addListener(registerRedirectRule);
chrome.runtime.onStartup.addListener(registerRedirectRule);
