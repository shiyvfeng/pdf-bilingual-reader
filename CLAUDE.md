# CLAUDE.md

浏览器内 PDF 双语对照阅读器。背景与产品判断见 `pdf-bilingual-reader-handoff.md`，本文件只记对写代码有用的约束与地图。

## 锁定的设计决策（不要重新论证）

1. **形态 = 扩展 + 自有 viewer**。拦截 PDF 链接 → 路由到 `viewer.html`。理由：PDFium 把 PDF 画成位图、标签页无可注入 DOM，原位叠加做不到，这是硬约束。
2. **左右对照，不做原位叠加**。只需阅读顺序，不需文字碎片坐标——绕开坐标重建地狱。
3. **BYO key**，不内置任何 key；浏览器直连 LLM API。
4. **个人阅读工具优先**，为正确性容忍成本/延迟。
5. **数字版 PDF 不跑 OCR**；OCR 只对扫描件有意义。
6. **不自研 BabelDOC 级保排版**；要高保真就接现成引擎当后端。

## 当前实现（MVP，文本抽取路线）

- `background.js`：`declarativeNetRequest` **动态**规则（动态是因为重定向目标含运行时扩展 id）把 `^https?://(?:[a-z0-9-]+\.)?arxiv\.org/pdf/.*` 的 `main_frame` 重定向到 `viewer.html?file=\0`（`\0`=整段匹配 URL）。
- `viewer.js`：fetch PDF → pdf.js（worker/cmap/字体都用 `chrome.runtime.getURL` 指向本地 `lib/`）→ 每页一行 `[canvas | 译文]`，单滚动容器、按页天然对齐（不做双栏滚动同步）。`IntersectionObserver` 懒渲染 + 懒翻译；并发门 `acquire/release`；auto 翻译有 near-viewport 守卫防止快速滚动时翻译已划过的页（省钱）；按页缓存于 `chrome.storage.local` 键 `tr:<url>::<page>::<provider>::<model>::<lang>`。
- `translate.js`：OpenAI 兼容 / Anthropic（带 `anthropic-dangerous-direct-browser-access` 头）/ Gemini，三个小函数。
- `config.js`：`DEFAULTS` + `PROVIDER_DEFAULTS` + storage 读写。
- `markdown.js`：极简 MD→HTML，**先 HTML 转义再解析**（所以块级语法里 `>` 要按 `&gt;` 匹配）。数学公式原样保留，未接 KaTeX。

## 关键约束 / 易踩坑

- pdf.js 是**随仓库提供**的构建产物（`lib/pdf.mjs`、`lib/pdf.worker.mjs`、`lib/cmaps/`、`lib/standard_fonts/`），不走打包器；升级见 README「开发」。
- MV3 扩展页 CSP 是 `script-src 'self'`：所有脚本本地、无 CDN、无 inline。
- `viewer.html` 必须在 `web_accessible_resources`（`matches: <all_urls>`，以兼容地址栏直接导航等空 initiator 情况）。
- 跨域 fetch（arXiv PDF、三家 API）靠 `host_permissions` 放行；新增自定义 endpoint 需加 host 权限。
- 改完代码要在 `chrome://extensions` 手动 reload 扩展。
- 无自动化 e2e：拦截、pdf.js 渲染、API 调用都需在真实 Chrome 里手测。

## 验证命令

```bash
node --check <file.js>                 # 语法（package.json 已设 type:module）
node --input-type=module -e '...'      # 单测 markdown.js 等纯函数
npm run icons                          # 生成图标
```

## 下一步（handoff 的 🔓 留白）

KaTeX 公式渲染（最高优先，直接关系"公式能不能接受"）→ 多栏阅读顺序修复 → 视觉/VLM fallback → 流式渲染 → 可选自托管后端。
