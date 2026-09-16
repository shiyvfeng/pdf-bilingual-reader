# PDF随手译 Chrome Web Store 上架资料

本文件对应扩展版本 `0.1.1`。如果该版本号已经上传过 Chrome Web Store，必须先把 `manifest.json` 的版本提高后重新打包。

2026-09-12 已提交 Chrome Web Store 审核，后台确认状态为 `Pending review`。扩展 ID：`obdeikimoajobgihbbaepebpcfgpbkdg`。已选择审核通过后自动发布，免费、公开、所有地区。提交记录见 `chrome-web-store-submission-2026-09-12.md`。

## 商店基本信息

- 名称：`PDF随手译`
- 默认语言：`中文（简体）`
- 类别：`Productivity > Tools`
- 主页：<https://github.com/shiyvfeng/pdf-bilingual-reader>
- 支持：<https://github.com/shiyvfeng/pdf-bilingual-reader/issues>
- 隐私政策：<https://github.com/shiyvfeng/pdf-bilingual-reader/blob/main/PRIVACY.md>

### 简短说明

打开在线或本地 PDF，在浏览器内按页查看左侧原文与右侧 LLM 译文；使用你自己的翻译接口和 API Key。

### 详细说明

PDF随手译把“下载 PDF、上传到别处、再切换阅读”的流程变成浏览器内的一步操作。

打开 arXiv 或其他公开 PDF 后，即可进入按页对齐的双语阅读视图：左侧由 pdf.js 渲染原始页面，右侧显示可重排的译文。常见双栏和三栏页面会先按几何栏位恢复阅读顺序；译文支持流式显示，完整结果通过质量检查后才写入本地缓存。

主要功能：

- 原文与译文左右对照，按页滚动阅读；
- 支持 OpenAI 兼容、Anthropic 和 Gemini 接口；
- 模型名称和 API Key 由用户自行提供；
- 支持模型感知的思考强度、停止翻译和重新翻译；
- 支持工具栏打开、PDF 页面悬浮入口和可选的 PDF 链接自动接管；
- 支持在线 PDF，以及用户在 Chrome 中明确开启文件访问后的本地 PDF；
- 设置与译文缓存仅保存在本机，可在设置页清除。

隐私说明：翻译时，API Key、模型参数和当前 PDF 页提取的文字会从浏览器直接发送给用户选择的接口服务商。本扩展开发者不运营中转服务器，不接收 PDF 内容、API Key 或译文，也不包含广告、遥测或跟踪代码。详情见隐私政策。

当前限制：扫描件暂不提供 OCR；复杂旋转或嵌套版面可能回退到 PDF 原始文字顺序；数学公式以原文符号保留。

## Privacy practices

### Single purpose

让用户在 Chrome 内打开自己选择的 PDF，并通过用户自行配置的 LLM 接口获得按页对齐的双语对照阅读体验。

### 权限说明

- `declarativeNetRequest`：在用户开启自动接管后，把匹配的 PDF 顶层导航重定向到扩展自带阅读页；不拦截或修改其他网络流量。
- `scripting`：在用户允许的 PDF 页面动态注册悬浮入口内容脚本。
- `storage`：保存本机设置、模型能力信息和逐页译文缓存。
- `unlimitedStorage`：长 PDF 的逐页译文缓存可能超过默认存储额度。
- `activeTab`：仅在用户点击弹窗按钮时读取当前标签页 URL，以判断并打开当前 PDF。
- arXiv host permissions：识别、打开并读取 arXiv PDF。
- `file:///*`：让 Chrome 显示“允许访问文件网址”开关；只有用户手动开启后才读取本地 PDF。
- OpenAI、Anthropic、Gemini host permissions：从扩展页面直连用户选择的官方翻译接口。
- 可选 `http://*/*` / `https://*/*`：仅在用户主动打开其他来源 PDF、配置自定义接口或选择“所有 PDF”范围时请求相应访问权限。

### Remote code

选择：`No, I am not using remote code`。

说明：所有 JavaScript 和 pdf.js 均随安装包提供。翻译 API 返回的是待显示的数据，不会作为代码执行。

### 数据类别

按 Chrome Web Store 对“本机处理也属于处理”的口径，建议如实勾选：

- `Authentication information`：用户提供的 LLM API Key；
- `Web history`：用户主动选择的 PDF URL，会出现在本地缓存键中；
- `Website content`：PDF 内容、提取文字和译文。

用途只选核心功能所需的 `App functionality`。不用于分析、个性化广告、信用评估或出售。确认所有 Limited Use 声明。

### 数据流说明

开发者不收集或接收上述数据。API Key、模型参数和当前 PDF 页提取文字仅在用户触发翻译时直接发送给用户选择的接口服务商；设置、PDF URL 与译文缓存保存在本机。接口服务商是实现翻译所必需的第三方接收方，其处理受自身政策约束。

## 审核测试说明

1. 安装后点击工具栏中的 PDF随手译图标。
2. 打开“设置”，选择 OpenAI 兼容、Anthropic 或 Gemini，填写审核人员自有的有效 API Key 和对应模型 ID，点击“测试连接”。扩展不附带共享测试密钥。
3. 打开任意公开 arXiv PDF，例如 `https://arxiv.org/pdf/1706.03762`，点击页面右侧悬浮入口；也可以在工具栏弹窗中粘贴该地址。
4. 在双语阅读页点击单页“翻译”，确认译文流式出现并在完成后保留。
5. 可选：在设置中打开自动接管或“所有 PDF”范围，验证 Chrome 会先显示权限请求。
6. 可选：在 `chrome://extensions` 的扩展详情中开启“允许访问文件网址”，再用阅读页打开本地 PDF。

不配置 API Key 时，PDF 阅读页仍可加载原文并明确提示完成翻译服务配置；不会向开发者服务器发起请求。

## 图像资产

运行 `npm run store:assets` 后，以下文件生成到 `release/chrome-web-store/assets/`：

- `icon-128.png`：128×128 商店图标；
- `small-promo-440x280.png`：必需的小型宣传图；
- `marquee-promo-1400x560.png`：可选的大型宣传图；
- `screenshots/*.png`：3 张 1280×800 商店截图。

## 提交前人工确认

- GitHub 上的 `PRIVACY.md` 已公开可访问；
- 商店开发者账号已完成注册、两步验证和联系邮箱验证；
- 隐私披露、扩展内提示和本文件描述一致；
- 上传 `release/chrome-web-store/pdf-sui-shou-yi-<version>.zip`，不要上传源码仓库 ZIP；
- 如希望审核通过后先不自动公开，提交审核时启用 deferred publishing。
