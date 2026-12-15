# GitHub 仓库提交与发布步骤

适用版本：**1.3.7**

配套文档：[项目总览](../README.md) · [完整使用说明](使用说明.md) · [工作区目录说明](工作区目录说明.md)

---

## 0. 先看上一级：真正的 Git 仓库在哪里

当前工作目录 `C:\Coding programs\chatsparty` **不是** Git 仓库；上一级目录里还有一个 `chatsparty-repo`，它才是 GitHub 仓库的本地克隆：

```text
C:\Coding programs\
├─ chatsparty\       开发 / 工作副本（无 .git；有 node_modules、dist-renderer、release、.tmp-probe 等）
└─ chatsparty-repo\  真正的 Git 仓库（有 .git；origin = CHIGUAPOP/ChatsParty；含 LICENSE、.gitattributes）
```

2026-12-16 检查时 `chatsparty-repo` 的状态（本次同步提交 / 推送后以 `git status`、`git log` 为准）：

| 检查项 | 结果 |
| --- | --- |
| 远程 `origin` | `https://github.com/CHIGUAPOP/ChatsParty.git` |
| 分支 | `main`，跟踪 `origin/main`，**领先远程 2 个提交** |
| 远程最新 | `2770a90`（Fish 也能问官方要新型号） |
| 待推送的本地提交 | `ca729b9` Fish 的密钥只存一份；`55c5f37` 代理掐断连接给中文提示 |
| 工作树 | `M package-lock.json`（仅新增一行 `"peer": true`，npm 安装产生） |
| 跟踪文件 | 133 个 |
| 仓库级 Git 身份 | `CHIGUAPOP <2812009735@qq.com>` |
| 代理配置 | 仓库级 `http.proxy` / `https.proxy` = `http://127.0.0.1:7897`；检查时该端口未监听，当前可用的是环境变量里的 `127.0.0.1:7890`（见第 5 节） |
| 仓库独有的文件 | `LICENSE`、`.gitattributes`（当前 `chatsparty` 副本没有） |

### 0.1 两个目录的当前差异

排除 `.git`、`node_modules`、构建与临时目录后，`chatsparty` 和 `chatsparty-repo` HEAD 的差异是：

**仅在 `chatsparty` 的新功能（尚未提交到仓库，7 个文件）：**

- `electron/main.cjs`：新增 `modelForProfile()`，型号优先级改为“音色自己指定 → 全局指定 → 平台默认”；
- `electron/store.cjs`：新增 `general.voiceModelScoped` 一次性迁移，清掉旧档案里预填的默认型号；
- `electron/voices.cjs`：新注册音色的 `model` 默认留空（跟随全局 / 平台默认）；
- `src/components/VoiceManager.tsx`：音色管理弹窗增加「每个音色单独指定型号」；
- `src/pages/VoicesPage.tsx`：把平台模型列表与全局模型传给管理弹窗；
- `src/styles.css`：型号选择按钮 / 下拉样式；
- `scripts/smoke.cjs`：对应断言。

**仅本次文档整理涉及的文件：**

- `README.md`（已重写，合并了旧 README 的下载、SmartScreen、升级、免责声明等内容）；
- `docs/`（新增 3 份文档）；
- `.gitignore`（新增忽略 `.tmp-probe/`、`release-v*/`、`tmp-*.png` 的规则）。

**仓库有而 `chatsparty` 没有的文件：** `LICENSE`、`.gitattributes`（同步时不要删）。

**两边版本库层面一致的部分：** `package.json`、`VoicePage.tsx`、`net.cjs`、所有其它源码；`package-lock.json` 在 `chatsparty` 中等于仓库 HEAD（仓库工作树那 1 行 `peer` 是本地未提交改动）。

因此：**不要在当前 `chatsparty` 目录里 `git init` / `git push`，也不要用 `robocopy /MIR` 整个覆盖仓库**（会删掉 `LICENSE`、`.gitattributes` 或覆盖 `package-lock.json`）。正确做法是把需要提交的文件**有选择地同步**到 `chatsparty-repo`，再从那个目录提交、推送。

---

## 1. 先处理两个仓库的杂项

```powershell
cd 'C:\Coding programs\chatsparty-repo'
git status --short
git diff -- package-lock.json
```

如果 `package-lock.json` 的差异只是 npm 加的一行 `peer: true`，且不打算提交它：

```powershell
git restore -- package-lock.json
git status --short
```

要确认本地领先的两个提交是否确实是你要推送的内容：

```powershell
git log --oneline origin/main..HEAD
git show --stat ca729b9
git show --stat 55c5f37
```

> 注意：一旦 `git push origin main`，这两个原本未推送的本地提交也会一起推上去。如果其中有不想发布的提交，先停下来处理（不要直接 reset 丢弃，先备份分支：`git branch backup-before-sync`）。

---

## 2. 把 chatsparty 的改动同步到 chatsparty-repo

下面的脚本只复制“要提交的文件”，不会删除仓库里的 `LICENSE`、`.gitattributes`，也不会复制 `node_modules`、`release` 等生成目录。

```powershell
$work = 'C:\Coding programs\chatsparty'
$repo = 'C:\Coding programs\chatsparty-repo'
cd $repo

# 1) 每个音色可单独指定型号：7 个源码文件
$srcFiles = @(
  'electron\main.cjs',
  'electron\store.cjs',
  'electron\voices.cjs',
  'src\components\VoiceManager.tsx',
  'src\pages\VoicesPage.tsx',
  'src\styles.css',
  'scripts\smoke.cjs'
)
foreach ($f in $srcFiles) {
  Copy-Item -LiteralPath (Join-Path $work $f) (Join-Path $repo $f) -Force
}

# 2) 文档与 .gitignore
Copy-Item -LiteralPath (Join-Path $work 'README.md') (Join-Path $repo 'README.md') -Force
Copy-Item -LiteralPath (Join-Path $work '.gitignore') (Join-Path $repo '.gitignore') -Force
if (-not (Test-Path (Join-Path $repo 'docs'))) {
  New-Item -ItemType Directory -Path (Join-Path $repo 'docs') | Out-Null
}
Copy-Item -Path (Join-Path $work 'docs\*') -Destination (Join-Path $repo 'docs') -Recurse -Force

# 3) 检查同步结果
git status --short
git diff --stat
```

同步后应看到（至少）：

- 修改：`README.md`、`.gitignore`、上述 7 个源码文件；
- 新增：`docs/使用说明.md`、`docs/工作区目录说明.md`、`docs/GitHub提交步骤.md`；
- 未修改 / 未出现：`LICENSE`、`.gitattributes`、`package.json`、`package-lock.json`（若已 restore）。

> `LICENSE`、`.gitattributes` 只在仓库里，**不要**从工作副本同步成“删除”；`node_modules`、`dist-renderer`、`release`、`.tmp-probe`、`.shots`、`.workbuddy` 等都不应出现在 `git status` 中。

---

## 3. 验证改动后再提交

在 `chatsparty-repo` 目录运行（依赖已安装；如果缺依赖先 `npm install`，但 npm 可能再次改写 `package-lock.json` 的 `peer` 行）：

```powershell
npm run typecheck
npm test
npm run build:renderer
# 可选：npm run build  然后用 npm run verify:package 验证打包产物
```

- `npm test` 的 smoke 含真实 B 站 / Edge 等网络检查，网络不通时个别项可能失败；先看失败项是否与本次改动相关。
- `npm run typecheck` 若失败，先解决类型错误再提交。
- `npm run verify:package` 结束时会强制结束所有 `ChatsParty` 进程，直播中或开着自己的打包版时不要运行。

---

## 4. 分两次提交（推荐）

### 4.1 功能提交：每个音色独立型号

```powershell
git add electron/main.cjs electron/store.cjs electron/voices.cjs src/components/VoiceManager.tsx src/pages/VoicesPage.tsx src/styles.css scripts/smoke.cjs
git diff --cached --stat
git diff --cached
git commit -m "feat(voices): 每个音色可单独指定模型"
```

### 4.2 文档与忽略规则提交

```powershell
git add README.md .gitignore docs
git diff --cached --stat
git commit -m "docs: 补充完整使用说明、工作区结构与提交步骤"
```

确认当前状态：

```powershell
git status --short
git log --oneline --decorate -6
git log --oneline origin/main..HEAD
```

最后一个命令应列出：原本领先的两个提交 + 本次两个提交（共 4 个待推送提交）。

---

## 5. 推送到 GitHub

```powershell
cd 'C:\Coding programs\chatsparty-repo'
git fetch origin
git status -sb
git push origin main
```

说明：

- 当前分支已跟踪 `origin/main`，也可以直接执行 `git push`。
- 检查时仓库级 `http.proxy` / `https.proxy` 指向 `http://127.0.0.1:7897`，全局 `~/.gitconfig` 还有 `http.https://github.com/.proxy = http://127.0.0.1:7897`，但当时真正监听的是 `127.0.0.1:7890`。如果 `git ls-remote origin` / `git push` 报 `Failed to connect ... over proxy 127.0.0.1`，可以**临时用命令行覆盖**（不改配置文件）：

```powershell
git -c http.https://github.com/.proxy=http://127.0.0.1:7890 push origin main
```

  或者确实要修改配置时：

```powershell
git config --local http.proxy http://127.0.0.1:<新的端口>
git config --local https.proxy http://127.0.0.1:<新的端口>
# 不需要代理时：
git config --local --unset http.proxy
git config --local --unset https.proxy
```

- 凭据：Windows 凭据管理器里有 `git:https://github.com`（用户 `CHIGUAPOP`）；如果 Git 没有自动读取它（提示输入 Username），可显式指定 Git Credential Manager：

```powershell
git -c credential.helper='C:/Program Files/Git/mingw64/bin/git-credential-manager.exe' -c http.https://github.com/.proxy=http://127.0.0.1:7890 push origin main
```

- 如果 `git fetch origin` 发现远程有新提交（本地不领先或分叉）：先 `git pull --rebase origin main`，有冲突先解决再继续；**不要**使用 `git push --force` 覆盖远程。
- 如果推送要求登录：Git for Windows 的 Credential Manager 会弹浏览器登录；也可使用 Personal Access Token（`repo` 权限）。仓库级身份已经配置为 `CHIGUAPOP <2812009735@qq.com>`，一般不需要再设。
- 推送成功后执行 `git status -sb`，应显示 `## main...origin/main`（不再有 ahead）。

在 GitHub 页面确认：

- 分支 `main` 最新提交是 `docs: ...`；
- `docs/`、新的 `README.md`、`.gitignore` 和 7 个源码改动都在；
- `LICENSE`、`.gitattributes` 仍在；
- 没有 `node_modules/`、`release/`、`.tmp-probe/`、`*.enc`、`*.log`、`dist-renderer/` 等。

---

## 6. 以后怎么改、怎么提交

**建议把 `chatsparty-repo` 作为唯一提交源**；如果继续在 `chatsparty` 里开发，每次改完按第 2 节的方式同步到仓库，不要两边各改各的。

```powershell
cd 'C:\Coding programs\chatsparty-repo'
git pull --rebase
# ...修改或同步文件...
git status --short
git diff
npm run typecheck
git add <本次修改的文件>
git commit -m "feat/fix/docs: 简要说明"
git push
```

提交信息建议：

- 功能：`feat(voices): ...`、`feat(music): ...`；
- 修复：`fix(tts): ...`、`fix(float): ...`；
- 文档：`docs: ...`；
- 杂务 / 版本：`chore: ...`、`chore(release): v1.3.7`。

协作时用特性分支 + Pull Request，不直接强推 `main`。

---

## 7. 发版与 GitHub Releases

### 7.1 准备版本号与更新说明

在 `chatsparty-repo` 中：

1. 更新 `package.json` 的 `version`（并同步 `package-lock.json`）；可用：

```powershell
npm version 1.3.7 --no-git-tag-version
```

2. 新增 `release-notes/v1.3.7.md`（版本号替换为实际值）。`scripts/release.cjs` 会优先把该文件作为 Release 说明；没有时可用 `--notes`，再没有则用兜底提示。

### 7.2 发版前验证

```powershell
cd 'C:\Coding programs\chatsparty-repo'
npm run typecheck
npm test
npm run build:renderer
npm run build               # 输出 release/ChatsParty-<version>-Portable.exe
npm run verify:package      # 隔离启动并验证端口；会强制结束测试进程
```

### 7.3 发布

前置条件：

- 已安装 `gh` 并登录：当前机器 PATH 里还没有 `gh`，可执行 `winget install --id GitHub.cli --source winget`，再 `gh auth login`；或设置 `GH_TOKEN` / `GITHUB_TOKEN`；
- 在仓库目录运行，让 `gh` 识别到 `origin` 对应的 `CHIGUAPOP/ChatsParty`；必要时 `gh repo set-default CHIGUAPOP/ChatsParty`；
- 网络与代理可用（`gh` 使用 `HTTPS_PROXY` 环境变量；如果系统代理已开启通常会自动使用）；
- 版本号与要生成的 tag 一致：脚本使用 `v${package.json.version}` 作为 tag。

`npm run release` 的流程：找 `gh` → 取 token（`GH_TOKEN` / `GITHUB_TOKEN` → `gh auth token` → `git credential fill`）→ `npm run build` → 在 `release/` 中找当前版本 Portable exe → 若 Release 已存在则 `gh release upload <tag> <exe> --clobber`，否则 `gh release create <tag> <exe> --title "ChatsParty <tag>" --notes <说明>`。

```powershell
# 只打包不上传，检查产物与说明
npm run release -- --dry-run

# 正式发布
npm run release

# 先发草稿，网页确认后再 Publish
npm run release -- --draft

# 只上传现成产物
npm run release -- --skip-build

# 上传指定路径的包
npm run release -- --file 'C:\path\to\ChatsParty-1.3.7-Portable.exe'

# 自定义更新说明
npm run release -- --notes '本次更新：...'
```

> 先推送源码提交，再发 Release。`npm run release` 只负责打包和上传 Release 附件，不会替你提交或推送源码；Release 与 tag 在 GitHub 远端创建。

### 7.4 发布后验证

1. 打开 `https://github.com/CHIGUAPOP/ChatsParty/releases`，确认 tag、附件 `ChatsParty-<版本>-Portable.exe` 和说明内容；
2. 下载附件，或 `npm run verify:package -- release/ChatsParty-1.3.7-Portable.exe` 再验一次；
3. 在旧版本应用的“关于”页点“检查更新”，确认能发现新版本并打开下载页；
4. 若用了 `--draft`，去网页点 Publish。

---

## 8. 常见问题

| 现象 | 处理 |
| --- | --- |
| 在 `chatsparty` 里执行 `git status` 报 not a git repository | 正常，当前工作副本没有 `.git`；进入上一级克隆 `C:\Coding programs\chatsparty-repo` 操作 |
| 同步后 `LICENSE` / `.gitattributes` 不见了 | 不要用 `/MIR` 或整目录覆盖；用 `git restore LICENSE .gitattributes` 恢复，只按第 2 节复制需要的文件 |
| `package-lock.json` 出现 `peer: true` 一行差异 | 这是 npm 安装时写入的；不需要提交就 `git restore -- package-lock.json`，或在提交前确认是否要保留 |
| 推送时连不上 GitHub（报 `over proxy 127.0.0.1`） | 检查时配置的 `7897` 未监听、实际可用代理是 `7890`；用 `git -c http.https://github.com/.proxy=http://127.0.0.1:7890 push origin main` 临时覆盖，或修改 / 清除 `http.proxy`、`https.proxy` 与全局 `http.https://github.com/.proxy` |
| 推送被拒绝（non-fast-forward） | `git fetch origin` 后 `git pull --rebase origin main`，解决冲突再推；不要强推 |
| `gh: command not found` | `winget install --id GitHub.cli --source winget`，再 `gh auth login`；只提交代码不发布 Release 时可以暂不安装 |
| 发布时找不到 exe | 确认 `npm run build` 成功且 `release/` 里有对应版本的 `ChatsParty-*-Portable.exe`；或 `--file` 指定路径 |
| 误提交了密钥 / 大文件 | 还没 push：`git restore --staged` 或 `git reset --soft HEAD~1` 重来并删除文件；已 push：立刻吊销对应 Key，再用 `git filter-repo` / BFG 清理历史，并通知协作者重新克隆 |
| 远端实际仓库不是 `CHIGUAPOP/ChatsParty` | 修改 `electron/update.cjs` 的 `REPO`、`src/pages/AboutPage.tsx` 的 `REPO_URL` / `REPO_LABEL`，以及 `package.json > build.appId`（如需） |
| 换电脑后没有仓库 | `git clone https://github.com/CHIGUAPOP/ChatsParty.git`，在克隆目录 `npm install`、`npm run launch`；不要从无 `.git` 的工作副本做首次推送 |

---

## 9. 本次同步命令速查

```powershell
# 进入真正的仓库
cd 'C:\Coding programs\chatsparty-repo'
git status --short
git restore -- package-lock.json   # 仅在确认只多一行 peer 时

# 同步 7 个源码文件
$work = 'C:\Coding programs\chatsparty'
$repo = 'C:\Coding programs\chatsparty-repo'
'electron\main.cjs','electron\store.cjs','electron\voices.cjs','src\components\VoiceManager.tsx','src\pages\VoicesPage.tsx','src\styles.css','scripts\smoke.cjs' | ForEach-Object {
  Copy-Item -LiteralPath (Join-Path $work $_) (Join-Path $repo $_) -Force
}
Copy-Item -LiteralPath (Join-Path $work 'README.md') (Join-Path $repo 'README.md') -Force
Copy-Item -LiteralPath (Join-Path $work '.gitignore') (Join-Path $repo '.gitignore') -Force
if (-not (Test-Path (Join-Path $repo 'docs'))) { New-Item -ItemType Directory -Path (Join-Path $repo 'docs') | Out-Null }
Copy-Item -Path (Join-Path $work 'docs\*') -Destination (Join-Path $repo 'docs') -Recurse -Force

# 验证并提交
git status --short
npm run typecheck
git add electron/main.cjs electron/store.cjs electron/voices.cjs src/components/VoiceManager.tsx src/pages/VoicesPage.tsx src/styles.css scripts/smoke.cjs
git commit -m "feat(voices): 每个音色可单独指定模型"
git add README.md .gitignore docs
git commit -m "docs: 补充完整使用说明、工作区结构与提交步骤"
git push origin main
```
