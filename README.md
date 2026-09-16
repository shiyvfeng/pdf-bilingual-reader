# PDF随手译

**[从 Chrome 应用商店安装](https://chromewebstore.google.com/detail/obdeikimoajobgihbbaepebpcfgpbkdg?utm_source=item-share-cb)**

打开一个在线 PDF 链接（首要场景：arXiv 论文），直接在浏览器内得到**左原文 / 右译文**的双语对照阅读视图——免去"下载到本地 → 上传到另一个工具"这一步。

- Chrome 扩展（Manifest V3），自带 viewer 页面
- 左 = pdf.js 渲染的原文，右 = LLM 翻译的可重排译文，按页对齐
- 常见双栏 / 三栏页面会先按几何栏位重建阅读顺序，再送翻译
- 正文页若模型只返回图占位符或极少内容，会拒绝该结果并自动严格重试一次
- **使用自定义 API Key**：填写你自己的 API Key，翻译请求从浏览器直连你配置的接口，不经过本扩展开发者的服务器
- 支持 OpenAI 兼容 / Anthropic / Gemini

> 状态：MVP。能回答的核心问题是"点开 arXiv 链接 → 不离开浏览器 → 左右对照读完一篇"这个体验顺不顺、译文能不能接受。

---

## 产品预览

![无需下载或上传文件，一键接管 PDF 链接](docs/images/product-preview/v2-04-no-upload-takeover.png)

![沉浸式对照翻译并实时流式输出](docs/images/product-preview/v2-01-immersive-streaming.png)

![兼容主流 API 格式并支持自定义思考强度](docs/images/product-preview/v2-03-mainstream-api-reasoning.png)

---

## 安装

### 从 Chrome 应用商店安装（推荐）

1. 打开 [PDF随手译商店页面](https://chromewebstore.google.com/detail/obdeikimoajobgihbbaepebpcfgpbkdg?utm_source=item-share-cb)，点击 **添加至 Chrome**。
2. 安装后，建议把扩展固定到工具栏。
3. 打开扩展设置，按下方说明配置自己的 API Key 和模型。

### 从源码加载（开发者）

1. 打开 `chrome://extensions`
2. 右上角打开 **开发者模式 / Developer mode**
3. 点 **加载已解压的扩展程序 / Load unpacked**，选择本项目根目录（含 `manifest.json` 的目录）
4. 扩展出现后，建议把它固定到工具栏

> 如果你修改了源码：回到 `chrome://extensions` 点该扩展的"刷新"按钮即可重载。
> `lib/` 里的 pdf.js 已随仓库提供；若需重新生成，见下方"开发"。

## 配置 API Key

点工具栏图标 → **设置**（或 `chrome://extensions` 里该扩展的"扩展程序选项"）：

- **翻译服务商**：OpenAI 兼容 / Anthropic / Gemini
- **API Key**：填写你自己的 API Key（仅存在本机 `chrome.storage.local`，可随时在设置页清除）
- **接口地址**：留空使用服务商默认地址；也可指向代理或自托管端点
- **模型**：不预设默认值，请填写接口实际支持的模型 ID
- **思考强度**：默认“关闭”，优先保证首次翻译的速度与成本；首次保存或测试连接时会读取模型信息，必要时发送一次极短兼容探测并缓存可用档位。若模型不支持关闭，则选择它的最低可用思考档。设置页使用下拉列表，阅读页显示为“思考强度 + 滑杆 + 当前档位”
- **目标语言**：默认 `中文`；**源语言**默认 `auto`
- 可点 **测试连接** 验证 key 是否可用

- **悬浮球（最省事）**：PDF 页右侧贴着一个暖白半透明的品牌图标标签，静止时低透明度融入页面，鼠标移入或键盘聚焦后变宽、变清晰。点一下即进对照阅读；在对照页里同一个标签再点一下返回原文。**长按会变成圆球、可上下拖动**位置（松手吸回右缘）。右键可「本次关闭 / 永久关闭」，也可在 **设置 → PDF 接管** 里开关。出现范围跟随「范围」设置（仅 arXiv / 所有 .pdf）。（原生 PDF 页的 PDF 内容够不着，但页面可浮 UI，所以标签能在；点它后在我们自己的 viewer 里做双语对照。）
- **手动打开**：点工具栏图标 → 粘贴 PDF 链接 → "打开"；或在 PDF 标签页里点 "把当前标签页的 PDF 打开为对照阅读"。打开非 arXiv 的源时，阅读页会弹一次"授权并加载"按钮请求该网站权限。
- **自动接管（可选，默认关）**：在 **设置 → PDF 接管** 里打开"自动接管 PDF 链接"，点 PDF 链接即直接进对照阅读。范围可选"仅 arXiv"或"所有 PDF 链接（.pdf）"；选"所有"会请求一次"访问所有网站"权限。
- 阅读页：开启"滚动时自动翻译"后，滚到哪翻到哪（只翻看得到的页，省钱）；也可对单页点"翻译 / 重新翻译"。新译文会边生成边显示，完整响应通过质量检查后才正式渲染并写入缓存；中断或不完整的半截结果不会落盘。顶部滑杆可切换当前模型实际支持的思考强度，右侧用独立标签显示“当前：关闭 / 高 / 最大”等档位；设置页与阅读页会实时同步同一模型的档位，进行中的任务继续使用启动时的档位。已有译文不会立即变化，需点"重新翻译"并确认。任务运行时滑杆锁定，可用"停止翻译"中断在途及排队请求。译文按页缓存，重开同一篇不重复花钱。

---

## 工作原理（简）

```
arxiv.org/pdf/xxx  ──(declarativeNetRequest 重定向)──▶  viewer.html?file=<原始URL>
                                                              │
   background.js 注册动态重定向规则                            ▼
                                              viewer.js: fetch PDF → pdf.js
                                                ├─ 左：逐页渲染 canvas（懒加载）
                                                └─ 右：getTextContent 抽文本
                                                       → reading-order.js 检测栏间空白带并重排
                                                       → translate.js 直连 LLM 并解析 SSE
                                                       → 流式预览 → 完整性检查
                                                       → markdown.js 正式渲染 → 缓存
```

**为什么是"拦截 + 自有 viewer"而不是原位翻译**：Chrome 用 PDFium 在独立进程把 PDF 画成位图，那个标签页里没有可注入的 DOM，扩展无法在原页叠加译文。拦截链接、打开自己的 viewer 是唯一可行入口（这是浏览器硬约束）。

**为什么左右对照能极大简化**：一旦只做对照阅读，就只需要**阅读顺序**，不需要每个文字碎片的精确坐标——绕开了坐标/碎片重建的工程地狱。

### 文件结构

| 文件 | 作用 |
|---|---|
| `manifest.json` | MV3 清单：权限、重定向、viewer/options/popup 入口 |
| `background.js` | service worker：按设置（opt-in）注册 PDF→viewer 的动态重定向规则 |
| `viewer.html/.css/.js` | 对照阅读页：pdf.js 渲染 + 抽文本 + 翻译 + 懒加载 + 缓存 |
| `reading-order.js` | 纯函数版多栏检测：持续栏间空白带、跨栏块分段、栏内自上而下排序 |
| `translation-quality.js` | 翻译结果完整性守卫：拦截正文缺失的模型响应与旧缓存 |
| `translate.js` | 三家 provider 的直连与流式解析（OpenAI / Anthropic / Gemini），兼容完整 JSON 回退 |
| `reasoning.js` | 模型思考档位识别、一次性兼容探测、能力缓存与三家请求参数映射 |
| `markdown.js` | 极简 Markdown→HTML（数学公式暂以原文保留） |
| `config.js` | 设置默认值 + storage 读写 |
| `options.html/.css/.js` | 设置页（key / 模型 / 语言 / 测试连接 / 清缓存） |
| `popup.html/.css/.js` | 工具栏弹窗（打开当前/任意 PDF） |
| `ball-ui.js` | 悬浮球的共用 UI/交互（吸右、悬停滑出、长按拖动）；内容脚本与 viewer 共用 |
| `pdfball.js` | 在原生 PDF 页挂悬浮球（调用 `ball-ui.js`）；内容脚本 |
| `lib/` | 随仓库提供的 pdf.js 构建产物 + cmaps + 标准字体 |
| `icons/icon-master.png` | 使用图像生成工具创作的品牌图标母版（透明背景） |
| `scripts/generate-icons.mjs` | 从品牌母版统一导出扩展所需的 16/32/48/128px PNG |

---

## 已知限制（MVP）

- **数学公式不渲染**：LaTeX 以原文文本形式保留（如 `$E=mc^2$`），尚未接 KaTeX。这是"公式能不能接受"这个核心问题的最大改进点。
- **异常复杂的混合版面**：常见双栏 / 三栏、跨栏标题和宽图表已做几何重排；旋转文字、竖排、嵌套侧栏等低置信页会保留 pdf.js 原顺序，仍由 prompt 兜底。
- **扫描件 / 纯图表页**：当前只走文本抽取，扫描页无文本会提示"无可提取文本"（视觉/VLM 路线尚未做）。
- **拦截范围**：自动接管默认关闭，需在设置里开启；范围可选"仅 arXiv"或"所有 .pdf 链接"。declarativeNetRequest 只能按 URL 匹配，识别不了不以 `.pdf` 结尾、又非 arXiv 的 PDF（如某些期刊的动态链接）——这类用弹窗手动打开。
- **登录墙后的期刊 PDF** 不在范围内。

## 路线图（对应 handoff 的"🔓 留白"）

### 速度提升待办

- [x] 模型感知的思考强度控制：默认关闭；不支持关闭时回退到模型最低可用档；设置页下拉，阅读页采用固定宽度滑杆和独立当前档位标签；首次配置能力识别与缓存、停止翻译、重新翻译确认
- [x] 流式返回与边翻边显示：SSE 分片解析、节流预览、完成后质量检查与缓存，异常/中断不缓存半截结果
- [ ] 将“分析中 / 排队中 / 请求翻译中”拆开显示，避免排队页被误算为正在请求

- [ ] KaTeX 渲染数学公式（§A 保真度的关键一环）
- [ ] 视觉 / VLM 路线作为扫描件与排版无解时的 fallback（§A 混合）
- [x] 多栏版面检测与阅读顺序修复（§A / §D）
- [ ] 可选自托管后端（BabelDOC / pdf2zh）作为高保真后端（§B）
- [x] PDF 接管改 opt-in + 范围泛化到「所有 .pdf」（广域走 `optional_host_permissions` 运行时申请）

## 隐私

不内置任何 key；所有翻译请求由你的浏览器**直连你配置的接口服务商**，使用你自己的 key，开发者不运营中转服务器，也不接收 PDF 内容、API Key 或译文。设置与译文缓存只存在本机 `chrome.storage.local`。详见 [隐私政策](PRIVACY.md)。

## 开发

```bash
npm install            # 安装 pdfjs-dist（仅用于取构建产物）
npm run icons          # 重新生成 icons/*.png
# 重新取 pdf.js 构建产物到 lib/（升级 pdfjs-dist 后）：
cp node_modules/pdfjs-dist/build/pdf.min.mjs        lib/pdf.mjs
cp node_modules/pdfjs-dist/build/pdf.worker.min.mjs lib/pdf.worker.mjs
cp -R node_modules/pdfjs-dist/standard_fonts/.      lib/standard_fonts/
cp -R node_modules/pdfjs-dist/cmaps/.               lib/cmaps/
```

## 许可证

除 `lib/` 中保留各自上游许可声明的第三方组件外，本项目采用 [GNU General Public License v3.0 或更高版本](LICENSE) 开源。

你可以使用、修改和分发本项目；如果分发本项目或基于本项目的衍生作品，必须继续按 GPL 提供对应源代码，并保留相同的开源许可。
