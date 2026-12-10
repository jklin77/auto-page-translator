# 自动翻译界面 · Auto Page Translator

一个轻量的 Edge / Chrome 扩展：把**英文网页界面**自动翻成中文。正文、按钮、标题栏、输入框占位提示、图片 alt 一并处理，页面 AJAX 加载的新内容也会跟上翻译，随时可一键还原原文。

## 功能

- **整页翻译**：扫描页面所有可见文本节点，批量送翻 → 原地替换，不破坏布局与交互
- **界面元素覆盖**：`placeholder` / `title` / `alt` / `aria-label` 也会翻译
- **动态内容**：`MutationObserver` 监听新增节点，懒加载、弹窗、单页应用路由切换都能续翻
- **按站自动**：对指定站点开启「自动翻译」，页面打开即翻；也可开启「所有英文页面自动翻译」
- **一键还原**：保留原文快照，随时还原，来回切换无残留
- **多引擎**：内置免费接口（Google、MyMemory）开箱即用，也可填 DeepL / 任意 OpenAI 兼容接口的 Key
- **智能跳过**：代码块、`pre`、输入框、`contenteditable`、`translate="no"` 区域不动；纯数字、链接、已是中文的文本不送翻
- **快捷键**：`Alt + T` 翻译 / 还原当前页面
- **右键菜单**：翻译此页面为中文 / 还原原文

## 安装（Edge）

1. 下载或克隆本仓库到本地任意目录
2. 生成图标（仓库不提交二进制，克隆后跑一次即可，已装 node 的话）：
   ```bash
   node tools/make-icons.js
   ```
   生成 `icons/icon16.png` 等 4 个文件。没装 node 也可以自己放同名 PNG 图标进 `icons/` 目录。
3. 地址栏打开 `edge://extensions/`
4. 打开左下角「开发人员模式」
5. 点「加载解压缩的扩展」，选择本目录（含 `manifest.json` 的那一层）
6. 打开任意英文网页，点工具栏的「⇄」图标 → 翻译此页面

> Chrome 同理：`chrome://extensions/` → 开发人员模式 → 加载已解压的扩展程序。

## 使用

- 单击图标：面板里可直接「翻译此页面」/「还原原文」，右上角开关控制「本站在打开时自动翻译」
- `Alt + T`：快速翻译 / 还原（快捷键可在 `edge://extensions/shortcuts` 里改）
- 右键页面：翻译 / 还原
- 设置项（引擎、目标语言、Key、自动翻译）改动即存，无需保存按钮

## 翻译引擎

| 引擎 | 是否需要 Key | 说明 |
| --- | --- | --- |
| 自动（默认） | 否 | 先走 Google 免费接口，失败自动退到 MyMemory |
| Google 免费接口 | 否 | 质量好、支持长文本，但部分网络环境直连不通 |
| MyMemory 免费接口 | 否 | 无需注册的兜底方案，单条有长度与每日额度限制 |
| DeepL | 是 | 质量稳定，Key 以 `:fx` 结尾的走免费版接口，否则走 Pro |
| 大模型 / OpenAI 兼容 | 是 | 填 `接口地址 + 模型 + Key`，DeepSeek、通义、本地 vLLM 等兼容 `/chat/completions` 的服务都能用 |

**免费接口为什么可能失败？** 它们都是公开的演示级接口，没有 SLA：Google 的 `translate.googleapis.com` 在部分网络下不可达，MyMemory 匿名额度约每天几千词。日常轻度使用没问题，重度或商业场景建议填自己的 Key。

## 目录结构

```
auto-translate-page/
├── manifest.json    # MV3 清单：权限、内容脚本、图标、快捷键
├── background.js    # Service Worker：引擎调度、请求转发、右键菜单、快捷键
├── content.js       # 内容脚本：文本采集、批量翻译、替换、还原、动态监听
├── popup.html       # 工具栏面板
├── popup.css
├── popup.js
├── icons/           # 16 / 32 / 48 / 128 图标（由脚本生成）
└── tools/
    └── make-icons.js  # 零依赖图标生成器：node tools/make-icons.js
```

## 工作原理

1. 内容脚本用 `TreeWalker` 遍历 DOM，挑出「含英文、非代码、非输入、未翻译过」的文本节点
2. 按 12 条 / 1200 字符切批，交给后台 Service Worker（后台发请求可绕开页面 CORS 限制）
3. 引擎按批翻译，结果回来后写回 `nodeValue`，原文快照存进 `WeakMap` 供还原
4. `MutationObserver` 接住后续新增节点，防抖 600ms 后增量翻译
5. 同一文本命中内存缓存直接复用，避免重复请求

## 隐私说明

扩展本身不收集任何数据、不上传任何内容。只有被翻译的**文本片段**会发送到你选择的翻译服务（Google / MyMemory / DeepL / 你自己填的接口），API Key 只保存在浏览器本地 `chrome.storage.local`。

## 已知限制

- 浏览器内置页（`edge://`、`chrome://`、扩展商店）不允许注入脚本，无法翻译
- Shadow DOM 内部的文本暂不覆盖
- 单页应用里被框架整体重绘的区域，可能需要再点一次「翻译此页面」
- 免费引擎有速率限制，超大页面可能出现部分条目失败，重试即可

## License

MIT
