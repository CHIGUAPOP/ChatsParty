'use strict'
/**
 * 一键停止器
 *   node scripts/stop.cjs               # 停掉本项目的开发服务器 + 应用实例
 *   node scripts/stop.cjs --server-only # 只停开发服务器（Vite），应用留着
 *
 * 为什么需要它：
 *   start-dev.bat 起的是「launch.cjs -> Vite(5180) + electron.exe」三层进程。
 *   关掉黑框窗口、或者应用窗口缩回托盘时，Vite 常常活下来继续占着 5180。
 *   下次启动时 launch.cjs 看到端口被占就打印「直接复用」，于是你改的代码不生效，
 *   还以为热更新坏了 —— 实则是上一个僵尸 Vite 在服务。
 *
 * 三个关键点：
 *   1. 应用点×是「缩到托盘」不是退出（main.cjs 里 close 被拦了），
 *      所以温和关闭对 Electron 没用，这里一律强杀。
 *   2. launch.cjs 是用相对路径调的（node scripts/launch.cjs），
 *      命令行里没有项目绝对路径，只能靠父进程链认出来。
 *   3. 强杀不会丢配置：store.cjs 每次 patch 都是「写临时文件再 rename」的原子写，
 *      正在写的那一下被杀也不会留下截断的配置文件。
 *
 * 只动本项目的进程：靠命令行里的项目绝对路径 + 父子关系匹配，不会误杀别的 node.exe。
 */
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const VITE_PORT = 5180
const OVERLAY_PORT = 12450
const SERVER_ONLY = process.argv.slice(2).includes('--server-only')

/* 与启动器同一份落盘日志，排查「双击没反应」时看 %TEMP%\chatsparty-stop.log */
const LOG_FILE = path.join(process.env.TEMP || process.env.TMPDIR || ROOT, 'chatsparty-stop.log')
const log = (...a) => {
  const line = '[ChatsParty] ' + a.map((x) => (typeof x === 'string' ? x : String(x))).join(' ')
  console.log(line)
  try {
    fs.appendFileSync(LOG_FILE, '[' + new Date().toISOString() + '] ' + line + '\n')
  } catch {}
}

if (process.platform !== 'win32') {
  log('这个脚本只针对 Windows。')
  process.exit(1)
}

/**
 * 路径是否属于本项目。
 * 注意不能直接用 includes(ROOT) —— 交付仓库目录叫 chatsparty-repo，
 * 它包含 chatsparty 这个前缀，用子串判断会把仓库里的进程一起误杀。
 * 所以命中之后还要看下一个字符是不是路径分隔符或引号。
 */
function ownsPath(text) {
  if (!text) return false
  const hay = String(text).toLowerCase()
  const needle = ROOT.toLowerCase()
  let from = 0
  for (;;) {
    const at = hay.indexOf(needle, from)
    if (at < 0) return false
    const next = hay[at + needle.length]
    if (next === undefined || next === '\\' || next === '/' || next === '"' || next === "'" || next === ' ') {
      return true
    }
    from = at + needle.length
  }
}

/* ---------- 列出候选进程 ---------- */
/**
 * 用 PowerShell 的 CIM 查进程。
 * 注意每一行之间必须用换行隔开 —— 用空格拼的话，
 * "$ErrorActionPreference='SilentlyContinue' Get-CimInstance ..." 会被当成一条语句，
 * 直接抛 ParserError，什么都查不到。
 * OutputEncoding 也要显式设成 UTF8，否则中文路径出来是乱码。
 */
function listProcesses() {
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    'Get-CimInstance Win32_Process |',
    "Where-Object { $_.Name -match '^(node|electron|Chatsparty)\.exe$' } |",
    'ForEach-Object { [PSCustomObject]@{',
    ' pid=$_.ProcessId; ppid=$_.ParentProcessId; name=$_.Name;',
    ' exe=$_.ExecutablePath; cmd=$_.CommandLine } } |',
    'ConvertTo-Json -Compress -Depth 3',
  ].join('\n')
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const out = String(r.stdout || '').trim()
  if (!out) return []
  try {
    const parsed = JSON.parse(out)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

/* ---------- 端口占用 ---------- */
function portPid(port) {
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true })
  const lines = String(r.stdout || '').split(/\r?\n/)
  const pids = new Set()
  for (const line of lines) {
    const m = /^\s*TCP\s+(\S+:\d+)\s+(\S+:\d+)\s+(LISTENING|ESTABLISHED)\s+(\d+)/i.exec(line)
    if (!m) continue
    const local = m[1]
    const localPort = Number(local.slice(local.lastIndexOf(':') + 1))
    if (localPort !== port) continue
    pids.add(Number(m[4]))
  }
  return [...pids]
}

function portFree(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port })
    const done = (ok) => {
      try {
        sock.destroy()
      } catch {}
      resolve(ok)
    }
    sock.setTimeout(1000)
    sock.once('connect', () => done(false))
    sock.once('timeout', () => done(true))
    sock.once('error', () => done(true))
  })
}

/* ---------- 结束进程 ---------- */
function killPid(pid) {
  const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  return r.status === 0
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 把进程分堆。
 * vite / electron 靠命令行里的项目绝对路径认；
 * launch.cjs 是相对路径调的，靠「是不是本项目 vite/electron 的父进程」来认。
 */
function classify(procs) {
  const byPid = new Map()
  for (const p of procs) byPid.set(Number(p.pid), p)

  const vite = []
  const electronMain = []
  const appInstances = []
  const launcherPids = new Set()

  for (const p of procs) {
    const pid = Number(p.pid)
    if (!pid || pid === process.pid) continue
    const cmd = p.cmd || ''
    const name = String(p.name || '').toLowerCase()
    const mine = ownsPath(cmd) || ownsPath(p.exe)

    if (name === 'node.exe') {
      if (/vite[\\/]bin[\\/]vite\.js/i.test(cmd) && mine) {
        vite.push(p)
      } else if (mine && /scripts[\\/]launch\.cjs/i.test(cmd)) {
        launcherPids.add(pid)
      }
      continue
    }

    if (name === 'electron.exe') {
      /* 渲染进程命令行里带 --type=renderer，杀主进程会带走它们 */
      if (mine && !/--type=/i.test(cmd)) electronMain.push(p)
      continue
    }

    /* 打包版（portable）会把内层程序解压到 %TEMP%，路径里不含项目目录，
       但它自己就叫 Chatsparty.exe —— 按名字兜底收掉同名实例 */
    if (name === 'chatsparty.exe') appInstances.push(p)
  }

  /* 往上一层找 launch.cjs：它是本项目 vite / electron 的直接父进程 */
  for (const p of [...vite, ...electronMain]) {
    const parent = byPid.get(Number(p.ppid))
    if (!parent) continue
    if (/launch\.cjs/i.test(parent.cmd || '')) launcherPids.add(Number(parent.pid))
  }

  const launchers = procs.filter((p) => launcherPids.has(Number(p.pid)))
  return { vite, launchers, electronMain, appInstances }
}

async function main() {
  log('工作目录：' + ROOT)
  log('模式：' + (SERVER_ONLY ? '只停开发服务器' : '停开发服务器 + 应用实例'))

  const before = listProcesses()
  const groups = classify(before)
  const vitePids = [...new Set([...groups.vite.map((p) => Number(p.pid)), ...portPid(VITE_PORT)])]
  const launchPids = groups.launchers.map((p) => Number(p.pid))
  const electronPids = groups.electronMain.map((p) => Number(p.pid))
  const appPids = groups.appInstances.map((p) => Number(p.pid))

  if (!vitePids.length && !launchPids.length && !electronPids.length && !appPids.length) {
    log('没有找到本项目正在运行的进程，服务已经是停的状态。')
    log('端口 ' + VITE_PORT + ' 占用：' + ((await portFree(VITE_PORT)) ? '无' : '有'))
    process.exit(0)
  }

  if (vitePids.length) log('开发服务器（Vite，端口 ' + VITE_PORT + '）：PID ' + vitePids.join('、'))
  if (launchPids.length) log('启动器（launch.cjs）：PID ' + launchPids.join('、'))
  if (electronPids.length) log('应用窗口（electron.exe）：PID ' + electronPids.join('、'))
  if (appPids.length) log('打包版应用（Chatsparty.exe）：PID ' + appPids.join('、'))

  if (SERVER_ONLY) {
    /* 只停服务器：绝不能碰 launch.cjs —— 它是 electron 的父进程，
       taskkill /T 会把整棵子树带走，应用就跟着没了 */
    for (const pid of vitePids) killPid(pid)
  } else {
    /* 先收应用：主进程一死，launch.cjs 收到 exit 会顺手把 Vite 也带走，
       这条路最干净 —— 顺带让 before-quit 把托盘图标清掉 */
    for (const pid of electronPids) killPid(pid)
    for (const pid of appPids) killPid(pid)
    await sleep(1500)

    /* 再收剩下的（Vite / 启动器 / 没退干净的窗口） */
    for (const pid of vitePids) killPid(pid)
    for (const pid of launchPids) killPid(pid)
  }
  await sleep(800)

  /* 收尾：再扫一遍，防止有渲染进程/僵尸残留 */
  const after = classify(listProcesses())
  const leftovers = SERVER_ONLY ? [...after.vite] : [...after.vite, ...after.launchers, ...after.electronMain]
  for (const p of leftovers) killPid(Number(p.pid))
  if (leftovers.length) {
    log('又清掉了 ' + leftovers.length + ' 个残留进程。')
    await sleep(500)
  }

  const viteFree = await portFree(VITE_PORT)
  log('端口 ' + VITE_PORT + '：' + (viteFree ? '已释放' : '仍被占用'))
  log('端口 ' + OVERLAY_PORT + '（OBS 叠加层）：' + ((await portFree(OVERLAY_PORT)) ? '空闲' : '仍有占用'))
  log(viteFree ? '服务已停止。' : '端口没释放干净，可能有别的程序占着，关掉它再试一次。')
}

main().catch((e) => {
  console.error('[ChatsParty] 停止失败：', e)
  process.exit(1)
})
