# CLAUDE.md

PDF随手译，一款浏览器内 PDF 双语对照阅读器。背景与产品判断见 `pdf-bilingual-reader-handoff.md`，本文件只记对写代码有用的约束与地图。

## 锁定的设计决策（不要重新论证）

1. **形态 = 扩展 + 自有 viewer**。拦截 PDF 链接 → 路由到 `viewer.html`。理由：PDFium 把 PDF 画成位图、扩展**够不着 PDF 内部的文本/DOM**，所以「把译文原位叠加到 PDF 上」做不到，双语对照必须在自有 viewer 里做——这是硬约束。**⚠️ 易混淆(曾误判两轮)**：原生 PDF 标签页的**外层 wrapper 文档是可脚本化的**，内容脚本能往上面**浮 UI**（见 `pdfball.js` 悬浮球，陪读蛙等扩展同理）；做不到的是「够到 PDF 内容」，不是「页面没有任何可注入 DOM」。两者别再混为一谈。
2. **左右对照，不做原位叠加**。只需阅读顺序，不需文字碎片坐标——绕开坐标重建地狱。
3. **BYO key**，不内置任何 key；浏览器直连 LLM API。
4. **个人阅读工具优先**，为正确性容忍成本/延迟。
5. **数字版 PDF 不跑 OCR**；OCR 只对扫描件有意义。
6. **不自研 BabelDOC 级保排版**；要高保真就接现成引擎当后端。

## 当前实现（MVP，文本抽取路线）

- `background.js`：`declarativeNetRequest` **动态**规则（动态是因为重定向目标含运行时扩展 id）把 PDF 链接的 `main_frame` 重定向到 `viewer.html?file=\0`（`\0`=整段匹配 URL）。**接管是 opt-in**：`settings.autoIntercept`（默认 `false`）是总开关；`settings.interceptScope` = `arxiv`（规则 id 1，正则 `^https?://(?:[a-z0-9-]+\.)?arxiv\.org/pdf/.*`，靠 manifest 的 arxiv host 权限）或 `all`（额外加规则 id 2，正则 `^https?://[^?#]*\.[pP][dD][fF](?:[?#].*)?$`，**仅在广域 optional 权限已授予时才注册**）。`syncRules()` 幂等：每次先清 id 1/2 再按当前设置+权限重建；触发点 = `onInstalled`/`onStartup`/`storage.onChanged`(settings)/`permissions.onAdded`/`onRemoved`。DNR 只能按 URL 匹配、看不到 Content-Type，所以「所有 PDF」只能靠 `.pdf` 结尾这个 URL 启发式。
- `viewer.js`：（fetch 前先过 `ensureHostAccess()` 权限闸门——arXiv/三家接口走 manifest 权限；其它 HTTP(S) 源缺权限时在 banner 里弹「授权并加载」按钮、在用户手势内 `permissions.request`；本地 `file://` PDF 改查 `extension.isAllowedFileSchemeAccess()`，未开启则引导用户到扩展详情开启「允许访问文件网址」，不走 `permissions.request`）→ fetch PDF → pdf.js（worker/cmap/字体都用 `chrome.runtime.getURL` 指向本地 `lib/`）→ 每页一行 `[canvas | 译文]`，单滚动容器、按页天然对齐（不做双栏滚动同步；row `align-items:stretch` 让译文栏撑满页高，骨架屏才能整页）。`IntersectionObserver` 懒渲染 + 懒翻译；并发门 `acquire/release`；auto 翻译有 near-viewport 守卫防止快速滚动时翻译已划过的页（省钱）；按页缓存于 `chrome.storage.local` 键 `tr:<url>::<page>::<provider>::<model>::<lang>::<ro-vN+fig-vN|ro-vN+txt>`（阅读顺序与图表分析分别有版本，任一输入逻辑变更都主动失效旧缓存；`embedFigures` 切换也会重译）。**翻译流程**（`translatePage`）：`ensureAnalysis(idx)` 取 `{regions, markedText, layout}`（记忆化）→ 无正文但有图 = 直接出图、不调 API（整页图/扫描页）→ 有正文则调 API；`translation-quality.js` 用跨语言词汇单元检查结果，正文丰富却只返回图占位符/极少文字时拒绝缓存并严格重试一次（旧的不完整缓存也先淘汰）→ `ensureCrops(idx)` 离屏整页渲染后裁图、`injectFigures()` 把 `{{FIGURE_n}}` 占位符换回 `<img>`、模型漏掉的占位符对应图追加到末尾。翻译中 `showSkeleton()` 显示整页 shimmer 骨架屏。导出 `exportBilingual()` 经 `mdWithFigures()` 把占位符换成内嵌 dataURL 图（路线图 §2「导出带图」）。**注意**：每页 canvas + 裁出的图 dataURL 渲染后都不回收，长文档（数百页）会涨内存——见下一步「大文档虚拟化」。
- `reading-order.js`（**纯函数、无 pdf.js/DOM 依赖**）：将文本 token 按基线聚成行，再用页面纵向投影寻找持续栏间空白带（最多三栏）；跨栏标题/宽图表作为水平分隔，只在有足够多栏证据的 band 内做「左栏自上而下 → 右栏自上而下」。低置信/单栏页 fail closed，原样返回 pdf.js 内容流顺序；图表检测标为 `removeText` 的 token 不参与栏位投票，避免表格伪装成三栏正文（即使用户关闭裁图，viewer 也会只跑文本表格检测供版面排除，不会删表格文本）。`orderTextItems()` 另有「排序后非空文本数必须守恒」的丢字保护。
- `figures.js`（**纯函数、无 pdf.js/DOM 依赖，故 `node` 可单测**）：图/表检测 + 占位符。`detectRegions({images,paths,textItems,pageView})`：矢量墨迹(paths，含 image mask)+图像(images) 的 user-space bbox 栅格化到粗网格 → 连通域聚类 → 按「是图像 / 够大且非细线且填充率够 / 不像正文」保留、合并相邻块、按阅读序(user-y 降序)编号。**外加 `detectTextTables()`——无框线纯文字表格检测**（关键：很多表格没有任何线框，矢量/图像那条管道看不见，单元格会被拍平进正文、数字被译成乱码）：纯靠文字几何——把 token 按基线 y 聚成行 → 标记「列状行」(≥3 单元格且 ≥2 个真列间距；目录点引导线、同一基线上的两段长正文除外) → 取竖直连续的列状行段(容忍中间 ≤2 行子标题) → 段内单元格左 x 聚类成列、要求 ≥3 条被半数以上列状行支持的「强列」(列对齐正是表格区别于正文的特征，正文行即便有行内引用也不会跨行对齐) → 向上下吸收相邻的窄对齐行(表头/单位行，但禁止吸收同一基线上的两段长正文)。**保守且只增不减**：漏检只是「这块没图」，误检会把正文当图删掉，故 `looksProse`(≥4 项且均长≥25 字)的块永不裁、永不删字；`removeText` 仅对非正文块为真（文字表格恒为真）。`buildMarkedText()`：按内容序拼页文本，删掉「删字」块圈住的文字、在该位置插 `{{FIGURE_n}}`（无文字的图锚到其下方图注前），再做页码/arXiv 角标清洗。viewer 侧 `rawGraphics()` 走 `page.getOperatorList()`、按 save/restore/`transform` 跟踪 CTM，`Util.getAxialAlignedBoundingBox` 把 image 单位方阵 / `constructPath` 的 `args[2]` 局部 bbox 映射到 user space。**已端到端验证**（2606.19534 + 真实 deepseek-v4-flash）：p9 无框线 Table 2 被检出并裁图、单元格从送译文本中删除、`{{FIGURE_1}}` 占位符被模型保留、图注+正文(含 62.4%/276s 等行内数字)干净翻译；纯正文页(p7/p16，含 `4×10⁻⁵` 行内公式)零误检；p27 三个「Figure 9/10/11」prompt 框靠矢量框检出；2608.02711 p3 目录保留为可翻译文本，2607.28956 p2 双栏正文零误检。**已知局限**：旋转页(`page.rotate`)的 frac 会错；重矢量框的代码/JSON 清单会被当图裁出（反而规避了字面 token 被译，可接受）。
- `ball-ui.js` + `pdfball.js`：**悬浮球**。`ball-ui.js` 是**两边共用**的纯 classic 脚本（无 import/export），挂 `window.PdfBilingualBall.mount({title,onActivate})`，封装全部交互：**停靠/悬停 = 右侧贴边的暖白品牌图标药丸**（`right:0`、静止态 58% 透明度→悬停/聚焦时变宽并提升到 96%；右缘始终贴死，这样光标到不了"球与边框间的缝"——原生 PDF 页上 plugin 上的 mousemove 到不了文档，只能靠元素自身 enter/leave，留缝必抖，故"右侧填死"）、**长按 `200ms` 才变圆球拖动**（自由跟手，松手吸回右缘对应高度、变回药丸，位置存 `chrome.storage.local` 的 `pdfBallPos` 比例键、两个上下文共享）、右键菜单「本次关闭」(写 `sessionStorage`，限本标签)/「永久关闭」(写 `settings.pdfBall=false`)。它在**内容脚本隔离世界**和**我们的 viewer 扩展页**都能跑（chrome.storage 两处都有）；图标资源需保留在 manifest 的 `web_accessible_resources` 中。
  - 原生 PDF 页：`pdfball.js`（内容脚本，紧跟 ball-ui.js 同序注入、同世界共享 global）调 `mount`，`onActivate` → `location.href` 跳 `viewer.html?file=<当前URL>`。
  - viewer 内：`viewer.js` 经 `<script src="ball-ui.js">`（classic，在 module 之前）拿到同一 global，`onActivate` → `location.href = fileUrl` **返回原文 PDF**。
  - **范围继承 `interceptScope`**：arxiv 是 manifest 静态 `content_scripts`；`all` 由 `background.js` 的 `syncContentScripts()` 用 `chrome.scripting.registerContentScripts`（id `pdfball-all`，match `*://*/*.pdf*`）动态注册，门槛 = 广域 optional 权限（与 `all` 接管共用那次授权）。需 manifest `scripting` 权限。
  - 开关 = `settings.pdfBall`（默认 `true`）。**和 autoIntercept 互补**：自动接管开着时 DNR 在原生页加载前就重定向了，球在原生页自然不出现。够不到 PDF 内容、只浮在外层 wrapper 文档上——见决策 #1 的易混淆注。
- `translate.js`：OpenAI 兼容 / Anthropic（带 `anthropic-dangerous-direct-browser-access` 头）/ Gemini，按各家原生 SSE 协议流式返回；OpenAI/DeepSeek 读取 `delta.content` 并忽略 `reasoning_content`，Anthropic 只读取 `text_delta`，Gemini 使用 `streamGenerateContent?alt=sse`。少数忽略流式参数的兼容端点可回退完整 JSON。请求体经 `reasoning.js` 注入各家原生思考参数，并把 viewer 的 `AbortSignal` 传给 fetch。系统提示词额外要求**原样保留 `{{FIGURE_n}}` 占位符**（独占一行、不译不改不删）且不得因此省略正文；完整性重试会附加更严格的逐页全译要求。
- `reasoning.js`：思考强度单一事实源。默认偏好 `low`，保留 `off`；能力以 `provider + Base URL + model` 为键缓存。首次在设置页保存/测试时先查模型目录；已知模型用官方精确档位，未知模型才发极短兼容探测。DeepSeek V4 必须只暴露 `off/high/max`，因为接口会把 `low/medium` 映射为 `high`，不能把它伪装成真正低档。viewer 用“思考强度 + 滑杆 + 当前档位”表达，滑杆列和输出标签必须保持固定宽度，避免档位字数变化触发工具栏横向重排；设置页和阅读页通过 `chrome.storage.onChanged` 双向同步同一模型的档位，在途请求继续使用启动时快照。
- `config.js`：`DEFAULTS` + `PROVIDER_DEFAULTS` + storage 读写。`reasoningEffort` 默认 `low`（若不支持则归一到最低非关闭档）；`embedFigures`（默认 `true`）= 图/表裁图嵌入译文总开关，设置页可关。
- `markdown.js`：极简 MD→HTML，**先 HTML 转义再解析**（所以块级语法里 `>` 要按 `&gt;` 匹配）。数学公式原样保留，未接 KaTeX。

## 关键约束 / 易踩坑

- pdf.js 是**随仓库提供**的构建产物（`lib/pdf.mjs`、`lib/pdf.worker.mjs`、`lib/cmaps/`、`lib/standard_fonts/`），不走打包器；升级见 README「开发」。
- MV3 扩展页 CSP 是 `script-src 'self'`：所有脚本本地、无 CDN、无 inline。
- `viewer.html` 必须在 `web_accessible_resources`（`matches: <all_urls>`，以兼容地址栏直接导航等空 initiator 情况）。
- PDF fetch 权限分三类：arXiv PDF + 三家 API 写死在 `host_permissions`；**任意其它网络 PDF 源走 `optional_host_permissions`（`http/https://*/*`）运行时申请**——「所有 PDF」接管在设置页保存时申请广域权限，手动打开某个新源的 PDF 在 viewer 里按需申请该源；本地 PDF 由 `file:///*` + Chrome 扩展详情页的「允许访问文件网址」开关控制，只检测、不调用 `permissions.request`。新增自定义 API endpoint 仍需加进 `host_permissions`。
- 改完代码要在 `chrome://extensions` 手动 reload 扩展。
- 无自动化 e2e：拦截、pdf.js 渲染、API 调用都需在真实 Chrome 里手测。

## 验证命令

```bash
npm test                               # 全部纯函数/源码契约回归
node --check <file.js>                 # 语法（package.json 已设 type:module）
node --input-type=module -e '...'      # 单测 markdown.js / figures.js 等纯函数
# figures.js 可对 test-v1/*.pdf 跑端到端检测：node 里 import lib/pdf.mjs 拿 OPS/Util，
# 复刻 viewer 的 rawGraphics()+extractTextItems()，喂给 detectRegions/buildMarkedText 打印结果
npm run icons                          # 生成图标
```

## 路线图（MVP→正式版，按实测痛点重排）

定位：**先自用、留好上架余地**（架构不重写，权限/打包按可发布标准走）。顺序按用户验证 MVP 后的真实痛点排，**不照搬 handoff 的「KaTeX 优先」**——公式没进痛点清单，降后。

### 速度提升待办

1. ✅ **模型感知的思考强度控制**。默认优先低档且保留关闭档；设置页用下拉，viewer 用固定宽度的分段感滑杆和独立当前档位标签，切换时不改变工具栏布局。首次配置读取/探测并缓存模型档位；运行中锁定滑杆并允许 AbortController 停止；已有译文点击重新翻译先弹确认，可先导出。
2. ✅ **流式返回与边翻边显示**。三家 provider 使用原生 SSE，阅读页以 80ms 节流预览累积 Markdown；完整响应仍需通过完整性守卫才正式渲染并缓存，重试会清空上一轮预览，中断/错误不缓存。
3. ⬜ **细分处理状态**。把版面分析、并发排队和真实 API 请求拆开，避免当前 `translating` 把三者都显示成“翻译中”。

1. ✅ **接管改 opt-in + PDF 范围泛化**（done）。auto-takeover 变设置开关（默认关）；范围 arxiv→「所有 .pdf」；广域用 optional 权限运行时申请，保持商店审核干净。涉及 `config.js`/`manifest.json`/`background.js`/`options.*`/`viewer.js`。
1b. ✅ **PDF 页悬浮球入口**（done，`ball-ui.js`+`pdfball.js`）。原生 PDF 页右侧浮「译」球一键进对照阅读，取代「工具栏图标→弹窗」两步；viewer 内同一个球点击返回原文。右侧贴边药丸（悬停变宽、右缘填死防 hover 抖动）、长按变圆球拖动+吸回、右键本次/永久关闭、设置开关；**范围继承 `interceptScope`**（arxiv 静态、`all` 动态注册）。**可选待办**：viewer 内的球目前是「返回原文 PDF」(导航)，若想要「译文显隐」就地 toggle 可再加；`all` 范围的 `.pdf` 启发式同 DNR 一样漏不带 `.pdf` 后缀的源。
2. 🟡 **导出带图 + 阅读体验打磨**（主体 done）。✅ 图/表裁图嵌入译文流（见 `figures.js`，治住「图翻译后没了 / 表格乱码」与报告 L3/C7：图内乱序标签删掉换整图）；✅ 翻译中整页 shimmer 骨架屏（替代仅顶部「翻译中」提示）；✅ `exportBilingual()` 导出内嵌图/表 dataURL。**剩余**：深色模式、左右对齐微调；真实 Chrome 重译验证检测精度（阈值在 `figures.js`，按实测调）。
3. **大文档 canvas 虚拟化**。现 `viewer.js` 每页 canvas + 裁出的图 dataURL 渲染后永不释放，数百页会爆内存——滚出视野的回收。现实现唯一会真绷不住的点。
4. **图表嵌入译文流（完整版）**。§2 已用「裁图按阅读位嵌入」实现务实版（绕开坐标重建）；完整版指真正的版面重排/图文环绕，非必须，视实测决定是否做。
5. **KaTeX 公式渲染**。`markdown.js` 已把 `$...$` 原样保留，只差接 KaTeX。handoff 列第一，但实测未进痛点，降到这。
6. ✅ **多栏阅读顺序（handoff §A / §D）**。`reading-order.js` 已实现 2–3 栏检测、跨栏块分段、图表排除和低置信回退；排序在 `buildMarkedText()` 插图前完成，因此 viewer 和导出共用同一顺序。

更远（handoff 的 🔓）：跨页上下文/术语表一致性 → 视觉/VLM fallback（扫描件）→ 可选自托管后端（BabelDOC 级保真）。上架那条线（跨浏览器、隐私说明、引导/无 key 态）等「要发布给别人」时再起。
