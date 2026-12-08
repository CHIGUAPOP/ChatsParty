'use strict'
/**
 * 自报家门：应用的名字，和 Windows 认它的那个 id（AUMID）。
 *
 * 未打包时（开发模式跑的是 electron.exe）Electron 会把自己的名字露到系统那一层：
 * 托盘气泡、Windows 通知的应用名、任务栏分组 —— 用户看到的是 "electron"。
 * 两样都要换成自己的：
 *   - setName：app.getName()（菜单、对话框、默认标题读它）
 *   - setAppUserModelId：Windows 靠 AUMID 给通知找应用名和图标，不设就退回 exe 的名字
 *
 * AUMID 必须和 electron-builder 的 appId 一致 —— 不然安装版和开发版在 Windows 那边
 * 会被当成两个应用（通知、任务栏分组各归各的）。
 *
 * 单独拆出来是为了能直接测：传个假的 app 进来就能看它到底设了什么。
 */
const pkg = require('../package.json')

function claimAppName(app) {
  const name = pkg.productName || pkg.name || 'ChatsParty'
  const aumid = (pkg.build && pkg.build.appId) || 'com.chatsparty.app'
  try {
    app.setName(name)
    // 只有 Windows 认 AUMID，其它平台设了也没用
    if (process.platform === 'win32') app.setAppUserModelId(aumid)
  } catch (e) {
    // 极端情况（app 已经 ready 之类）设不上就算了 —— 主流程不该为它崩
  }
  return { name, aumid }
}

module.exports = { claimAppName }
