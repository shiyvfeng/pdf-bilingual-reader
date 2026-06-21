# CLAUDE.md

浏览器内 PDF 双语对照阅读器。背景与产品判断见 `pdf-bilingual-reader-handoff.md`，本文件只记对写代码有用的约束与地图。

## 锁定的设计决策（不要重新论证）

1. **形态 = 扩展 + 自有 viewer**。拦截 PDF 链接 → 路由到 `viewer.html`。理由：PDFium 把 PDF 画成位图、扩展**够不着 PDF 内部的文本/DOM**，所以「把译文原位叠加到 PDF 上」做不到，双语对照必须在自有 viewer 里做——这是硬约束。**⚠️ 易混淆(曾误判两轮)**：原生 PDF 标签页的**外层 wrapper 文档是可脚本化的**，内容脚本能往上面**浮 UI**（见 `pdfball.js` 悬浮球，陪读蛙等扩展同理）；做不到的是「够到 PDF 内容」，不是「页面没有任何可注入 DOM」。两者别再混为一谈。
2. **左右对照，不做原位叠加**。只需阅读顺序，不需文字碎片坐标——绕开坐标重建地狱。
3. **BYO key**，不内置任何 key；浏览器直连 LLM API。
4. **个人阅读工具优先**，为正确性容忍成本/延迟。
5. **数字版 PDF 不跑 OCR**；OCR 只对扫描件有意义。
6. **不自研 BabelDOC 级保排版**；要高保真就接现成引擎当后端。

## 当前实现（MVP，文本抽取路线）

- `background.js`：`declarativeNetRequest` **动态**规则（动态是因为重定向目标含运行时扩展 id）把 PDF 链接的 `main_frame` 重定向到 `viewer.html?file=\0`（`\0`=整段匹配 URL）。**接管是 opt-in**：`settings.autoIntercept`（默认 `false`）是总开关；`settings.interceptScope` = `arxiv`（规则 id 1，正则 `^https?://(?:[a-z0-9-]+\.)?arxiv\.org/pdf/.*`，靠 manifest 的 arxiv host 权限）或 `all`（额外加规则 id 2，正则 `^https?://[^?#]*\.[pP][dD][fF](?:[?#].*)?$`，**仅在广域 optional 权限已授予时才注册**）。`syncRules()` 幂等：每次先清 id 1/2 再按当前设置+权限重建；触发点 = `onInstalled`/`onStartup`/`storage.onChanged`(settings)/`permissions.onAdded`/`onRemoved`。DNR 只能按 URL 匹配、看不到 Content-Type，所以「所有 PDF」只能靠 `.pdf` 结尾这个 URL 启发式。
- `viewer.js`：（fetch 前先过 `ensureHostAccess()` 主机权限闸门——arXiv/三家接口走 manifest 权限，其它源缺权限时在 banner 里弹「授权并加载」按钮、在用户手势内 `permissions.request`）→ fetch PDF → pdf.js（worker/cmap/字体都用 `chrome.runtime.getURL` 指向本地 `lib/`）→ 每页一行 `[canvas | 译文]`，单滚动容器、按页天然对齐（不做双栏滚动同步）。`IntersectionObserver` 懒渲染 + 懒翻译；并发门 `acquire/release`；auto 翻译有 near-viewport 守卫防止快速滚动时翻译已划过的页（省钱）；按页缓存于 `chrome.storage.local` 键 `tr:<url>::<page>::<provider>::<model>::<lang>`。**注意**：每页 canvas 渲染后不回收，长文档（数百页）会涨内存——见下一步「大文档虚拟化」。
- `ball-ui.js` + `pdfball.js`：**悬浮球**。`ball-ui.js` 是**两边共用**的纯 classic 脚本（无 import/export），挂 `window.PdfBilingualBall.mount({title,onActivate})`，封装全部交互：**停靠/悬停 = 右侧贴边的左圆角药丸**（`right:0`、半透明→悬停变宽+不透明；右缘始终贴死，这样光标到不了"球与边框间的缝"——原生 PDF 页上 plugin 上的 mousemove 到不了文档，只能靠元素自身 enter/leave，留缝必抖，故"右侧填死"）、**长按 `200ms` 才变圆球拖动**（自由跟手，松手吸回右缘对应高度、变回药丸，位置存 `chrome.storage.local` 的 `pdfBallPos` 比例键、两个上下文共享）、右键菜单「本次关闭」(写 `sessionStorage`，限本标签)/「永久关闭」(写 `settings.pdfBall=false`)。它在**内容脚本隔离世界**和**我们的 viewer 扩展页**都能跑（chrome.storage 两处都有）。
  - 原生 PDF 页：`pdfball.js`（内容脚本，紧跟 ball-ui.js 同序注入、同世界共享 global）调 `mount`，`onActivate` → `location.href` 跳 `viewer.html?file=<当前URL>`。
  - viewer 内：`viewer.js` 经 `<script src="ball-ui.js">`（classic，在 module 之前）拿到同一 global，`onActivate` → `location.href = fileUrl` **返回原文 PDF**。
  - **范围继承 `interceptScope`**：arxiv 是 manifest 静态 `content_scripts`；`all` 由 `background.js` 的 `syncContentScripts()` 用 `chrome.scripting.registerContentScripts`（id `pdfball-all`，match `*://*/*.pdf*`）动态注册，门槛 = 广域 optional 权限（与 `all` 接管共用那次授权）。需 manifest `scripting` 权限。
  - 开关 = `settings.pdfBall`（默认 `true`）。**和 autoIntercept 互补**：自动接管开着时 DNR 在原生页加载前就重定向了，球在原生页自然不出现。够不到 PDF 内容、只浮在外层 wrapper 文档上——见决策 #1 的易混淆注。
- `translate.js`：OpenAI 兼容 / Anthropic（带 `anthropic-dangerous-direct-browser-access` 头）/ Gemini，三个小函数。
- `config.js`：`DEFAULTS` + `PROVIDER_DEFAULTS` + storage 读写。
- `markdown.js`：极简 MD→HTML，**先 HTML 转义再解析**（所以块级语法里 `>` 要按 `&gt;` 匹配）。数学公式原样保留，未接 KaTeX。

## 关键约束 / 易踩坑

- pdf.js 是**随仓库提供**的构建产物（`lib/pdf.mjs`、`lib/pdf.worker.mjs`、`lib/cmaps/`、`lib/standard_fonts/`），不走打包器；升级见 README「开发」。
- MV3 扩展页 CSP 是 `script-src 'self'`：所有脚本本地、无 CDN、无 inline。
- `viewer.html` 必须在 `web_accessible_resources`（`matches: <all_urls>`，以兼容地址栏直接导航等空 initiator 情况）。
- 跨域 fetch 的权限分两层：arXiv PDF + 三家 API 写死在 `host_permissions`；**任意其它 PDF 源走 `optional_host_permissions`（`http/https://*/*`）运行时申请**——「所有 PDF」接管在设置页保存时申请广域权限，手动打开某个新源的 PDF 在 viewer 里按需申请该源。新增自定义 API endpoint 仍需加进 `host_permissions`。
- 改完代码要在 `chrome://extensions` 手动 reload 扩展。
- 无自动化 e2e：拦截、pdf.js 渲染、API 调用都需在真实 Chrome 里手测。

## 验证命令

```bash
node --check <file.js>                 # 语法（package.json 已设 type:module）
node --input-type=module -e '...'      # 单测 markdown.js 等纯函数
npm run icons                          # 生成图标
```

## 路线图（MVP→正式版，按实测痛点重排）

定位：**先自用、留好上架余地**（架构不重写，权限/打包按可发布标准走）。顺序按用户验证 MVP 后的真实痛点排，**不照搬 handoff 的「KaTeX 优先」**——公式没进痛点清单，降后。

1. ✅ **接管改 opt-in + PDF 范围泛化**（done）。auto-takeover 变设置开关（默认关）；范围 arxiv→「所有 .pdf」；广域用 optional 权限运行时申请，保持商店审核干净。涉及 `config.js`/`manifest.json`/`background.js`/`options.*`/`viewer.js`。
1b. ✅ **PDF 页悬浮球入口**（done，`ball-ui.js`+`pdfball.js`）。原生 PDF 页右侧浮「译」球一键进对照阅读，取代「工具栏图标→弹窗」两步；viewer 内同一个球点击返回原文。右侧贴边药丸（悬停变宽、右缘填死防 hover 抖动）、长按变圆球拖动+吸回、右键本次/永久关闭、设置开关；**范围继承 `interceptScope`**（arxiv 静态、`all` 动态注册）。**可选待办**：viewer 内的球目前是「返回原文 PDF」(导航)，若想要「译文显隐」就地 toggle 可再加；`all` 范围的 `.pdf` 启发式同 DNR 一样漏不带 `.pdf` 后缀的源。
2. **导出带图（轻量版）+ 阅读体验打磨**。`exportBilingual()` 现在只导文字——把每页 canvas 一并存进导出物，信息不丢；深色模式、左右对齐微调。
3. **大文档 canvas 虚拟化**。现 `viewer.js` 每页 canvas 渲染后永不释放，数百页会爆内存——滚出视野的 canvas 回收。现实现唯一会真绷不住的点。
4. **图表嵌入译文流（完整版）**。从页面裁出图表 bbox（pdf.js image XObject 变换矩阵 / 大块留白推断）按位置嵌进右栏，读译文时图文一体。本批最重。
5. **KaTeX 公式渲染**。`markdown.js` 已把 `$...$` 原样保留，只差接 KaTeX。handoff 列第一，但实测未进痛点，降到这。

更远（handoff 的 🔓）：多栏阅读顺序修复 → 跨页上下文/术语表一致性 → 视觉/VLM fallback（扫描件）→ 流式渲染 → 可选自托管后端（BabelDOC 级保真）。上架那条线（跨浏览器、隐私说明、引导/无 key 态）等「要发布给别人」时再起。
