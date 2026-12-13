import React from 'react'
import { AppConfig, LoginInfo } from '../lib/api'
import Tour, { TourStep } from './Tour'

/**
 * 首次启动的教程：一串贴着真实控件的气泡。
 *
 * 目的很窄：让第一次打开的人**在五分钟内听到第一句弹幕**，而不是先对着八个
 * 设置页发呆。所以每一步都只说「点这里」，操作本身在真实界面上做 ——
 * 教程只负责指路，不替你点、也不挡你点。
 *
 * 走完 / 跳过都记成「看过了」，下次不自动弹；关于页还能手动重开。
 */

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  loginInfo: LoginInfo
  /** 当前页 id —— 教程要判断「用户真的切过去了」 */
  page: string
  /** 切页 */
  goto: (page: string) => void
  onDone: () => void
}

/**
 * 侧边栏的分组是收起的：目标入口在折叠的组里时，界面上根本没有那个东西，
 * 气泡指着空气。所以这一步自己把那一组点开。
 *
 * 幂等 —— 只在真的收着的时候才动手；引擎在目标消失时还会再调它。
 */
function openNavGroup(sel: string) {
  const el = document.querySelector(sel)
  const group = el?.closest('[data-group]')
  const items = group?.querySelector('.nav-group__items')
  if (!group || !items || !items.hasAttribute('hidden')) return
  ;(group.querySelector('.nav-group__head') as HTMLElement | null)?.click()
}

export default function Onboarding({ config, patch, loginInfo, page, goto, onDone }: Props) {
  /** 轮询完成条件时读最新的配置：闭包里那个 config 可能是上一次的 */
  const cfgRef = React.useRef(config)
  cfgRef.current = config

  /** 走完 / 全部跳过：都记成「看过了」，下次不自动弹 */
  const finish = React.useCallback(async () => {
    try {
      await patch({ general: { onboardingSeen: true } })
    } finally {
      onDone()
    }
  }, [patch, onDone])

  const steps: TourStep[] = React.useMemo(
    () => [
      {
        id: 'welcome',
        title: '带你把主要页面走一遍',
        text: (
          <>
            每一步都会告诉你该点哪里，<b>你点一下它就往下走</b>；没开播、没账号的步骤直接跳过就行。
            <br />
            全程不挡操作，界面照常能用。
          </>
        ),
        nextLabel: '开始',
      },
      {
        id: 'login',
        goto: 'connect',
        target: '[data-tour="login"]',
        title: '登录 B 站（可选）',
        text: (
          <>
            手机 B站 App 扫一下就好。不登录也能收弹幕，只是大约 5 分钟后昵称会被 B站 打码成{' '}
            <span className="mono">***</span>，也没法在直播间发弹幕。
          </>
        ),
        nextLabel: loginInfo.isLogin ? '下一步' : '先不登录',
      },
      {
        id: 'room',
        goto: 'connect',
        target: '[data-tour="room"]',
        title: '连一个直播间',
        text: <>开播后在这里填直播间号，点右边的「连接」。短号会自动换算成真实房间号。现在没开播就先跳过。</>,
        done: { click: true },
        waitHint: '点一下这个输入框就继续',
      },
      {
        id: 'nav-voice',
        target: '[data-nav="voice"]',
        prepare: () => openNavGroup('[data-nav="voice"]'),
        title: '先让弹幕出声',
        text: <>点这里进「朗读」页 —— 弹幕念不念、念谁的嗓子都在这一页。</>,
        done: { page: 'voice' },
        side: 'right',
        waitHint: '点一下高亮的那一项',
      },
      {
        id: 'provider',
        target: '[data-tour="provider"]',
        title: '选一家提供商',
        text: <>不想申请 Key 就选「Edge 朗读」，选中立刻就能念。要用自己的音色再接在线平台。</>,
        done: {
          until: (snap) => {
            if (!('provider' in snap)) snap.provider = cfgRef.current.tts?.provider
            return cfgRef.current.tts?.provider !== snap.provider
          },
        },
        waitHint: '选一家和现在不同的提供商就继续（不想换就点「跳过这一步」）',
      },
      {
        id: 'guide',
        target: '[data-tour="guide"]',
        title: '照着这一块做就行',
        text: <>换一家提供商，这里会写清楚要不要 Key、去哪申请、填什么、报错了怎么看。</>,
        nextLabel: '下一步',
      },
      {
        id: 'audition',
        target: '[data-tour="audition"]',
        title: '先听一句',
        text: <>点这里念一句，听听这个音色对不对；或者在下面「试一句」里写句话再点「试听」。</>,
        done: { click: true },
        waitHint: '点一下「试听这个音色」',
      },
      {
        id: 'enabled',
        target: '[data-tour="tts-enabled"]',
        title: '确认这个开关是开的',
        text: <>「启用语音播报」决定弹幕来了念不念 —— 紫色是开。关着的话上面配得再好也不出声。</>,
        nextLabel: '下一步',
      },
      {
        id: 'nav-voices',
        target: '[data-nav="voices"]',
        prepare: () => openNavGroup('[data-nav="voices"]'),
        title: '让观众自己换嗓子',
        text: <>点这里进「音色」页：搜平台上的音色，注册进库里，观众发条弹幕就能绑。</>,
        done: { page: 'voices' },
        side: 'right',
        waitHint: '点一下高亮的那一项',
      },
      {
        id: 'voice-search',
        goto: 'voices',
        target: '[data-tour="voice-search"]',
        title: '搜一个音色',
        text: <>在这里搜关键词，搜到的点「注册」加进库里；右上角「管理音色」能批量启用、停用、解绑。</>,
        nextLabel: '下一步',
      },
      {
        id: 'nav-obs',
        target: '[data-nav="obs"]',
        prepare: () => openNavGroup('[data-nav="obs"]'),
        title: '把弹幕挂到 OBS 上',
        text: <>点这里进「叠加层」页。</>,
        done: { page: 'obs' },
        side: 'right',
        waitHint: '点一下高亮的那一项',
      },
      {
        id: 'overlay-url',
        goto: 'obs',
        target: '[data-tour="overlay-url"]',
        title: '地址填进 OBS 的「浏览器」源',
        text: <>先点右上角「启动」把本地服务打开，再把这个地址复制过去，背景默认透明。</>,
        nextLabel: '下一步',
      },
      {
        id: 'nav-float',
        target: '[data-nav="float"]',
        prepare: () => openNavGroup('[data-nav="float"]'),
        title: '不想开 OBS？',
        text: <>点这里进「桌面浮窗」页 —— 弹幕可以直接弹成桌面上的小窗。</>,
        done: { page: 'float' },
        side: 'right',
        waitHint: '点一下高亮的那一项',
      },
      {
        id: 'float-danmaku',
        goto: 'float',
        target: '[data-tour="float-danmaku"]',
        title: '打开弹幕浮窗',
        text: <>把这个开关打开，弹幕就弹成桌面浮窗；拖右上角的横杠挪位置，再点一下能收回来。</>,
        done: { click: true },
        waitHint: '点一下这个开关',
      },
      {
        id: 'done',
        title: '走完了',
        text: (
          <>
            剩下的都在各个页面里慢慢逛：外观、OBS 的拆分地址、每个浮窗的透明度和字号。
            <br />
            这个教程以后想看，从左上角图标进「关于」页点「重新打开」。
          </>
        ),
        nextLabel: '开始使用',
      },
    ],
    [loginInfo.isLogin],
  )

  return <Tour steps={steps} page={page} goto={goto} onFinish={finish} />
}
