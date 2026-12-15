# ChatsParty

> B 站直播弹幕姬 · 弹幕 TTS 语音播报 · 观众自助音色 · 点歌 / B 站视频 · OBS 叠加层 · 桌面浮窗

当前版本：**1.3.7**（见 [package.json](package.json)）

技术栈：Electron 33 + React 18 + TypeScript + Vite 6 + Material 3 Expressive 样式体系

主要运行平台：Windows 10 / 11（部分能力依赖 Windows，例如系统语音、直播姬提权、`start.bat` / `stop.bat`）

开源许可：MIT

---

## 一、这个项目是什么

ChatsParty 是一个常驻桌面的 B 站直播辅助工具，把直播间的弹幕、礼物、醒目留言、上舰、进场消息和观众榜串成一条实时事件流，并提供这些能力：

- **弹幕接收**：连接 B 站直播间 WebSocket，显示弹幕、礼物、醒目留言、上舰、进场；支持表情图片、粉丝勋章、房管 / 主播标识、点击头像打开 B 站主页。
- **可选语音播报**：支持 Edge 朗读（免费免 Key）、Windows 系统语音（离线）、小米 MiMo、OpenAI、Fish Audio（fish.audio）和自定义 OpenAI 兼容服务；支持单条屏蔽、去重、限流、播报队列、队列堆积自动加速、纯标点语气词、故障自动切备用嗓子、TTS 合成缓存。
- **观众自助音色**：观众在弹幕里用指令搜索、绑定、设计、解绑自己的专属音色；支持粉丝牌门槛、命令改名、冷却、配额、主播 / 房管豁免、OBS 候选人面板。
- **点歌**：网易云音乐搜索、音质选择、账号歌单、B 站视频（BV 号 / 链接）点播，歌和视频共用一条队列；支持弹幕点歌、回执、播报、队列上限、按人冷却；跨窗口只保留一个“出声窗口”。
- **OBS 叠加层**：本地 HTTP + WebSocket 服务，可在 OBS 中添加一个或拆分为多个“浏览器”源，显示弹幕、歌词、点歌面板、音色候选、在线观众榜。
- **桌面浮窗**：弹幕 / 当前观众 / 礼物付费 / 音乐控制台四块可独立弹出，支持拖动、相互合并 / 拆分、透明度、字号、置顶、位置记忆。
- **开播准备**：扫描 Steam 库和本机安装的 OBS、VTube Studio、VBridger、直播姬、Voicemeeter 等程序，按勾选顺序拉起，并可自动连接直播间。
- **系统能力**：B 站扫码登录、单实例锁、关闭到托盘、新手引导、GitHub 更新检查、GPU 加速开关、主题色 / 深浅色、日志与配置备份。

更完整的说明见文末“文档索引”。

---

## 二、快速开始

### 1. 直接使用打包版（普通用户）

1. 从项目的 GitHub Releases 下载 `ChatsParty-<版本>-Portable.exe`。
2. 双击运行（免安装；首次启动会解压到临时目录）。
3. 程序没有购买代码签名证书，SmartScreen 首次可能拦截：点“更多信息”→“仍要运行”。
4. 如果 Windows 防火墙弹出提示，允许“专用网络”访问，叠加层需要在 `127.0.0.1` 上监听端口给 OBS 使用。
5. 升级时直接用新 exe 覆盖旧的即可；**不要删除 `%APPDATA%\ChatsParty`**，你的密钥、Cookie、音色库和绑定都在那里。
6. 首次打开会自动进入新手引导，按提示完成 B 站登录、连接直播间、配置一个语音模型即可；每一步都可以跳过。

> 便携版不会自动覆盖自身。有新版本时，顶栏会提示并在“关于”页给出下载入口；下载新的 exe 即可。

### 2. 从源码运行（开发者）

环境要求：**Node.js 18+**（本项目在 Node 24 下验证过）、npm、Windows（推荐）。

```powershell
# 在项目根目录
npm install

# 生产模式：必要时自动安装依赖、构建界面并启动 Electron
npm run launch
# 或
.\start.bat

# 已经构建过界面时，也可以直接启动 Electron（不经过启动器）
npm start

# 开发模式：Vite 开发服务器 + Electron，改代码热更新
npm run dev
# 或
.\start-dev.bat

# 只构建界面（输出 dist-renderer/）
npm run build:renderer

# 停掉开发服务器和 Electron（Windows）
npm run stop
# 或
.\stop.bat
```

`npm run launch` / `start.bat` 会自动处理依赖检查、界面构建、Electron 启动，并避开会破坏 Electron 的 `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS` 环境变量；`npm start` 只是直接执行 `electron .`，不会自动构建。启动日志在：

- `%TEMP%\chatsparty-launch.log`（启动）
- `%TEMP%\chatsparty-stop.log`（停止）

### 3. 最小可用配置（5 分钟）

1. **连接 → B站扫码登录**：点击“生成二维码”，用手机 B 站 App 扫码。
2. **连接 → 连接直播间**：填写直播间号（短号会自动换算真实房间号），点击“连接”。
3. **朗读 → TTS 服务**：选择提供方并填写 Key；不想申请 Key 可先用“Edge 朗读（免费）”。小米 MiMo 默认已选好，去 `platform.xiaomimimo.com` 申请 Key 粘贴即可。
4. **朗读 → 开关**：确认“启用语音播报”已打开，点“测试语音”听一句。
5. **叠加层 / 桌面浮窗**：到“OBS 叠加层”复制地址填入 OBS 浏览器源；或到“桌面浮窗”打开弹幕浮窗。

---

## 三、界面与功能地图

左侧导航分为四组：

| 分组 | 页面 | 主要用途 |
| --- | --- | --- |
| 直播 | 连接 | 开播准备（一键拉起直播软件）、直播间连接、B 站扫码登录 |
| 直播 | 弹幕 | 实时事件流、发送弹幕、当前观众、礼物 / 付费留言、音乐控制台、弹出浮窗入口 |
| 声音 | 点歌 | 播放器、搜歌、我的歌单、B 站视频、点歌设置与网易云登录、播放队列 |
| 声音 | 朗读 | TTS 提供方、语速 / 语气、播报开关、节流 / 屏蔽词、加速朗读、语气词、备用嗓子、合成缓存 |
| 声音 | 音色 | 平台音色搜索、注册与试听、密钥校验、网络自检、LLM 音色扩写、观众指令与门槛、音色管理 |
| 画面 | 叠加层 | 本地服务启动 / 停止、OBS 地址与分块地址、显示项、大小 / 字体、位置、自动避让、样式、自定义 CSS |
| 画面 | 桌面浮窗 | 四个浮窗开关、置顶、每个浮窗的不透明度 / 字号 / 静音 |
| 系统 | 外观 | 主题色、明暗模式、关闭到托盘、GPU 加速（重启生效） |
| 系统 | 关于 | 版本、检查更新、重新打开新手引导、运行环境、项目地址 |

顶栏还会显示：当前连接状态、人气值、当前播报胶囊（`跳过` / `清空 N`，非输入框状态下可按 `Esc` 跳过）、发现新版本提示、直播间标题。

### 弹幕指令速查（默认配置）

音色指令默认使用前缀 `#`（全角 `＃` 也识别），英文大小写不敏感。每类指令的第一个名称是“正名”，其余是别名，均可在“音色”页修改。

| 功能 | 默认正名 / 别名 | 示例 |
| --- | --- | --- |
| 查看当前音色 | `我的音色`、`音色`、`当前音色`、`查音色`、`voice`、`myvoice` | `#我的音色` |
| 搜索音色 | `音色列表`、`搜音色`、`音色库`、`音色搜索`、`搜声音`、`list`、`voices`、`search` | `#音色列表 御姐` |
| 绑定音色 | `绑定`、`用`、`换成`、`我要`、`选`、`bind`、`use` | `#绑定 2` 或 `#绑定 晓晓` |
| 设计专属音色 | `设计`、`定制`、`造一个`、`创建音色`、`design`、`create` | `#设计 温柔的御姐音` |
| 恢复默认音色 | `删除音色`、`解绑`、`取消音色`、`恢复默认音色`、`unbind`、`reset` | `#删除音色` |
| 帮助 | `帮助音色`、`音色帮助`、`怎么换音色`、`音色怎么用`、`help` | `#帮助音色` |

点歌触发词默认是 `点歌`、`点首歌`（**不加 `#`**）：

- 点网易云歌曲：`点歌 晴天` / `点首歌 晴天 周杰伦`
- 点 B 站视频：`点歌 BV1xx411c7mD` 或 `点歌 https://www.bilibili.com/video/BV...`（也支持带 `?p=2` 的分 P 链接）

> 规则：按人和按指令限流，支持冷却；搜索音色后需在 5 分钟内绑定序号；开启“需要粉丝牌”后主播、房管不受限制；观众设计音色使用 MiMo 的 `voicedesign` 模型并受每日配额限制。

### OBS 叠加层地址

默认服务地址为 `http://127.0.0.1:12450`（可在“叠加层”页修改端口；端口被占用时会自动尝试后续端口，界面会显示实际端口）。

| 地址 | 内容 |
| --- | --- |
| `http://127.0.0.1:12450/overlay` | 全部（弹幕 + 歌词 + 点歌 + 音色候选 + 在线观众，自动避让） |
| `http://127.0.0.1:12450/overlay/danmaku` | 仅弹幕 |
| `http://127.0.0.1:12450/overlay/lyric` | 仅歌词 |
| `http://127.0.0.1:12450/overlay/music` | 仅点歌面板 |
| `http://127.0.0.1:12450/overlay/voicepick` | 仅音色选择面板 |
| `http://127.0.0.1:12450/overlay/viewers` | 仅在线观众榜 |

在 OBS 中添加“浏览器”源，URL 填上述地址，宽高设为 1920×1080，背景透明；不要勾选“源不可见时关闭浏览器源”。

---

## 四、工作区里有什么

```text
chatsparty/
├─ electron/            Electron 主进程（窗口、直播、TTS、点歌、叠加层、浮窗等）
├─ src/                 React 渲染层（页面、组件、样式、音乐引擎、主题）
├─ overlay/             自包含的 OBS 叠加层页面（index.html）
├─ scripts/             启动 / 停止 / 发布 / 打包校验 / 冒烟测试 / E2E / 截图审计脚本
├─ release-notes/       各版本正式更新说明（v1.1.0 ~ v1.3.7）
├─ build/               打包图标资源（icon.ico / icon.png）
├─ docs/                本说明、工作区目录说明、GitHub 提交步骤
├─ release/             打包产物（已 .gitignore，不入库）
├─ release-v11/         旧版打包副本（已 .gitignore，不入库）
├─ .shots/              截图与 UI 审计产物（已 .gitignore，不入库）
├─ .tmp-probe/          本地探针与临时 userData 副本（已 .gitignore，不入库）
├─ .workbuddy/          个人工作记忆（已 .gitignore，不入库）
├─ dist-renderer/       Vite 构建产物（已 .gitignore，可重新生成）
├─ node_modules/        依赖（已 .gitignore）
├─ package.json         项目脚本、依赖与 electron-builder 配置
├─ index.html           Vite 入口页面
├─ vite.config.mts      Vite 配置（端口 5180，输出 dist-renderer）
├─ tsconfig.json        TypeScript 严格模式配置
├─ start.bat / start-dev.bat / stop.bat
├─ icon.png / icon.psd  应用图标素材
└─ tmp-*.png            历史临时截图（已 .gitignore）
```

各目录 / 文件的详细用途见 [docs/工作区目录说明.md](docs/工作区目录说明.md)。

---

## 五、测试、构建与发布

```powershell
# 类型检查
npm run typecheck

# 非侵入式冒烟测试（纯逻辑与网络层，不启动窗口）
npm test

# 截图 / 审计 / E2E 都通过 CP_PROD=1 加载构建产物，先构建渲染层
npm run build:renderer

# 界面截图 / UI 审计（临时 userData，不碰真实配置）
npm run shots
npm run audit

# 主要端到端验证（需要先用 npm run build:renderer 生成 dist-renderer）
npm run e2e:danmaku
npm run e2e:lyric
npm run e2e:tts
npm run e2e:onboard
npm run e2e:tone
npm run e2e:tray
npm run e2e:float
npm run e2e:fallback
npm run e2e:voicepick
npm run e2e:voicemanager
npm run e2e:launchpad
npm run e2e:panels
npm run e2e:video
npm run e2e:music
npm run e2e:volume
npm run e2e:song
npm run e2e:emote
npm run e2e:viewers

# 打包免安装版（输出 release/ChatsParty-<version>-Portable.exe）
npm run build

# 验证打包产物能启动（会强制结束测试进程）
npm run verify:package

# 一键发布到 GitHub Releases（需要 gh CLI 和仓库写权限）
npm run release -- --dry-run
npm run release
```

发布流程、凭据准备和 GitHub 首次提交步骤见 [docs/GitHub提交步骤.md](docs/GitHub提交步骤.md)。

---

## 六、配置、日志与隐私

运行时数据位于 Electron 的 `userData` 目录，Windows 下通常是：

`%APPDATA%\ChatsParty\`

| 文件 / 目录 | 说明 |
| --- | --- |
| `chatsparty.enc` | 应用配置。Windows 上使用 Electron `safeStorage`（DPAPI）加密；包含 B 站 Cookie、TTS / LLM / 平台 API Key、网易云 Cookie、音色库与绑定等 |
| `chatsparty.enc.bak` | 上一次配置快照（每次保存前最多每 5 分钟备份一次） |
| `gpu.json` | GPU 加速开关的明文镜像，用于在 app ready 前决定是否禁用硬件加速 |
| `chatsparty.log` | 诊断日志，单文件上限 512KB |
| `faces-cache.json` | B 站头像缓存（96×96 WebP，最多 500 条） |
| `tts-models.json` | 从平台拉取的音频模型缓存 |
| `tts-cache/` | TTS 音频缓存（`index.json` + `<hash>.bin`，索引只存 Key 指纹，不存明文 Key） |

**隐私提醒**：`chatsparty.enc` 虽然加密，但仍属于个人凭据数据，不要提交到 Git，也不要发给不可信的人。项目根目录下的 `*.enc` 和 `userData/` 已被 `.gitignore` 忽略。

---

## 七、文档索引

- [docs/使用说明.md](docs/使用说明.md)：完整使用手册（每个页面、每个开关、弹幕指令、故障排查、边界说明）。
- [docs/工作区目录说明.md](docs/工作区目录说明.md)：工作区全部目录 / 文件说明、模块职责、脚本清单、数据流与清理建议。
- [docs/GitHub提交步骤.md](docs/GitHub提交步骤.md)：首次初始化 Git、提交、推送到 GitHub、创建 Release 的完整步骤与注意事项。

---

## 八、许可

MIT License。可自由使用、修改与分发，需保留版权声明（仓库根目录有 `LICENSE` 文件）。

项目地址：<https://github.com/CHIGUAPOP/ChatsParty>（代码内“检查更新”使用的仓库；如果 fork 或迁移，请同步修改 `electron/update.cjs` 与 `src/pages/AboutPage.tsx` 中的仓库地址）。

## 九、声明与致谢

- 本项目仅供学习交流与个人直播辅助使用，请遵守 B 站、网易云音乐及各 TTS 服务商的用户协议。
- 通过非官方接口获取的内容（如网易云歌曲直链、B 站直播事件与视频流）仅供个人使用，请勿用于任何商业或传播用途。
- 使用本程序产生的一切后果由使用者自行承担。
- 开发：Hy4 preview、DeepSeek V4.1 Flash 与 MiniMax M4（应用内“关于”页有同样说明）。
