# Chrome Web Store 提交记录

- 日期：2026-09-12（北京时间）。
- 插件：PDF随手译 0.1.1。
- 扩展 ID：`obdeikimoajobgihbbaepebpcfgpbkdg`。
- 后台：https://chrome.google.com/webstore/devconsole/14d314be-cbc2-49ee-9e87-c26c21267c19/obdeikimoajobgihbbaepebpcfgpbkdg/edit/status
- 提交结果：后台显示 `Your extension was submitted for review`，关闭提示后显示 `Status: Pending review`。
- 发布方式：审核通过后自动公开；免费安装，所有地区。
- 当前尚未确认审核通过或商店可安装。

## 提交内容

- 复用现有 0.1.0 草稿，上传 0.1.1 包；仅修改版本号及摘要，没有改动运行逻辑。
- 摘要改为：在浏览器内左右对照阅读 PDF 原文与 AI 译文。支持在线和本地 PDF，自备 API Key，直连你选择的模型服务。
- 中文详细介绍包含功能、使用步骤、自备 API Key、模型可能收费、OCR 与本地文件访问限制及隐私说明。
- 类目：Productivity > Tools；语言：Chinese (China)。
- 上传 128×128 图标、3 张 1280×800 截图、440×280 小型宣传图。未上传可选的大型宣传图或视频。
- 已保存主页、GitHub Issues 支持链接及公开 PRIVACY.md 隐私政策链接；后者 HTTP 200。
- 填写所有权限用途、单一用途及不使用远程代码声明。
- 披露 Authentication information、Web history、Website content。Web history 仅指主动选择的 PDF URL 存在本地译文缓存键中，不读取完整浏览历史，说明已明确这一范围。
- 保存三项 Limited Use 真实性声明。
- 保存 500 字符英文审核步骤，说明无扩展账户、自备服务商 API Key、设置模型、打开示例 PDF、翻译及文件访问开关。未上传用户私人密钥或共享测试密钥。

## 安装包与验证

- 文件：`release/chrome-web-store/pdf-sui-shou-yi-0.1.1.zip`。
- SHA-256：`9a3d636ac3a30c9c4fe14372c842e6b2c93026a22b5b298cd556ba6a7355472c`。
- 214 个文件，2,140,017 字节；ZIP 完整性检查通过。
- 本次运行现有 44 项测试全部通过，随后只修改了版本号及摘要并重新打包。
- 本次未执行新的付费模型端到端翻译；审核通过与公开可用需以 Chrome 后台后续结果为准。

## 商店详细介绍

PDF随手译，让外文 PDF 阅读更顺手。

在 Chrome 中打开 arXiv 论文、在线 PDF 或本地 PDF，按页左右对照阅读原文与译文。使用你自己的模型服务与 API Key，翻译请求从浏览器直达你选择的服务商。

主要功能

- 左侧原文、右侧译文，按页对照阅读。
- 译文流式显示，支持停止翻译、重新翻译及滚动自动翻译。
- 支持 OpenAI 兼容、Anthropic 和 Gemini 接口，可自行配置模型与接口地址。
- 支持按模型能力设置思考强度。
- 提供工具栏入口、PDF 页面悬浮入口，以及可选的 PDF 链接自动打开。
- 设置和已完成的译文缓存在本机，可在设置页删除密钥与缓存。

开始使用

1. 在设置页选择服务商，填写有效的 API Key 和模型名称。
2. 打开 PDF，通过扩展工具栏或悬浮入口进入双语阅读。
3. 点击翻译，或按需开启滚动自动翻译。

费用与限制

用户需自行提供模型 API Key；模型服务可能收费，不包含免费翻译额度。扫描件暂不支持 OCR，复杂版面可能影响文字顺序，数学公式以原文符号保留。本地 PDF 需在 Chrome 扩展详情页开启“允许访问文件网址”。

隐私

翻译时，当前 PDF 页提取的文字、API Key 和模型参数直接发送给用户选择的翻译服务商，受该服务商政策约束。开发者不运营中转服务器，不接收 PDF 内容、密钥或译文。扩展不含广告、遥测或跟踪代码。
