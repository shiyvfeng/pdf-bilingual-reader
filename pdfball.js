// Content script on native PDF pages: mount the floating ball (shared UI lives in
// ball-ui.js, loaded just before this in the same isolated world). Clicking it
// opens our bilingual viewer for the current PDF — a one-click entry, no toolbar.
//
// Where this runs follows settings.interceptScope: arXiv is a static match in the
// manifest; "all PDFs" is registered dynamically by background.js once the broad
// host permission is granted. When auto-intercept is on, the DNR redirect fires
// before this page loads, so the ball simply doesn't appear — the two are
// complementary: the wrapper document remains scriptable even though the PDF
// content itself is not directly accessible to the extension.

window.PdfBilingualBall?.mount({
  title: "用 PDF随手译打开（右键：关闭悬浮球）",
  onActivate: () => {
    location.href = chrome.runtime.getURL(`viewer.html?file=${encodeURIComponent(location.href)}`);
  },
});
