import React from 'react'
import { AppConfig, LoginInfo, api } from '../lib/api'
import { providerPatch } from '../lib/tts-preset'
import Tour, { TourStep } from './Tour'

/**
 * 首次启动的教程：一串贴着真实控件的气泡。
 *
 * 目的很窄：让第一次打开的人**在五分钟内听到第一句弹幕**，
 * 而不是先对着八个设置页发呆。
 *
 * 三条规矩：
 *  1. 页面自己切 —— 不用让人去侧边栏里翻入口。
 *  2. 配置自己配 —— 没密钥就顺手切到 Edge 朗读（云端嗓子）并把播报开关打开；
 *     走完这一遍，弹幕就能念了。指了一路却什么都没配，不算带着走了一遍。
 *  3. 只让人做真正非他不可的：填直播间号、点一下试听。
 *
 * 文案一条规矩：**说人话**。
 * 第一次打开的人不知道「云端嗓子」「申请 Key」「配好能用的平台」是什么，
 * 每一句都要指着他眼前这个控件说，而不是讲配置体系。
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
 * 现在这套配置能不能直接念出声。
 *
 * 免密钥的（Edge 朗读 / 系统语音）当然行；填了 Key 的平台也行；
 * 自定义的要地址和 Key 都填了才算。
 */
function usableNow(t: any) {
  if (!t) return false
  if (t.provider === 'edge' || t.provider === 'system') return true
  if (t.provider === 'custom') {
    return Boolean(String(t.baseUrl || '').trim() && String(t.apiKey || '').trim())
  }
  return Boolean(String(t.apiKey || '').trim())
}

export default function Onboarding({ config, patch, loginInfo, page, goto, onDone }: Props) {
  /** 轮询完成条件时读最新的配置：闭包里那个 config 可能是上一次的 */
  const cfgRef = React.useRef(config)
  cfgRef.current = config

  /**
   * 教程会不会改用户的提供方 —— **只定一次**。
   *
   * 定完就不能再变：改了配置之后再看一次，就会得出「它自己就是 Edge，不用改」，
   * 于是刚换好的那一栏，配的文案就翻成「我没动它」。
   */
  const willSwitch = React.useRef<boolean | null>(null)
  if (willSwitch.current === null) willSwitch.current = !usableNow(config.tts)

  /** 走完 / 全部跳过：都记成「看过了」，下次不自动弹 */
  const finish = React.useCallback(async () => {
    try {
      await patch({ general: { onboardingSeen: true } })
    } finally {
      onDone()
    }
  }, [patch, onDone])

  /**
   * 教程替你把提供方配好。
   *
   * 现在这套念不出声（要 Key 却没有 Key）就换成 Edge 朗读 ——
   * 微软的云端嗓子，不用注册账号、不用填密钥，选完就能念。
   * 已经能念的就不动：用户自己配好的东西不该被教程抢走。
   */
  const applyCloudProvider = React.useCallback(async () => {
    const t = (cfgRef.current.tts || {}) as any
    if (usableNow(t) || t.provider === 'edge') return
    const presets = (await api.tts.providers().catch(() => ({}))) as Record<string, any>
    const edge = presets.edge
    if (!edge) return
    await patch({
      tts: providerPatch(edge, { baseUrl: t.baseUrl, model: t.model, voice: t.voice, format: t.format }),
    })
  }, [patch])

  /** 把「启用语音播报」打开 —— 走完教程就该听得见 */
  const applyEnableTts = React.useCallback(async () => {
    const t = (cfgRef.current.tts || {}) as any
    if (t.enabled === true) return
    await patch({ tts: { enabled: true } })
  }, [patch])

  const steps: TourStep[] = React.useMemo(
    () => [
      {
        id: 'welcome',
        title: '带你把设置走一遍',
        text: (
          <>
            接下来这几步，页面和设置都会自动弄好，你跟着看就行 ——
            <br />
            走完这一遍，弹幕来了就会自动念出来。需要你自己动手的地方，会用气泡指给你。
            <br />
            全程不挡你操作，随时能自己点。
          </>
        ),
        nextLabel: '开始',
      },
      {
        id: 'login',
        goto: 'connect',
        target: '[data-tour="login"]',
        title: '登录 B 站（可以跳过）',
        text: (
          <>
            用手机 B站 App 扫一下右边的二维码就能登录。
            <br />
            不登录也能收弹幕，只是看不到你的昵称（会被打码成 <span className="mono">***</span>），
            而且没法在直播间发弹幕。
          </>
        ),
        nextLabel: loginInfo.isLogin ? '下一步' : '先不登录',
      },
      {
        id: 'room',
        goto: 'connect',
        target: '[data-tour="room"]',
        title: '连一个直播间',
        text: (
          <>
            开播之后，把你的直播间号填进这个框，点右边的「连接」就能开始收弹幕。
            <br />
            现在还没开播？直接点「下一步」，等播了再回来填。
          </>
        ),
        nextLabel: '下一步',
        waitHint: '想现在连就填一下 —— 不填也能往下走',
      },
      {
        id: 'provider',
        goto: 'voice',
        target: '[data-tour="provider"]',
        title: willSwitch.current ? '朗读方式已经给你选好了' : '你现在这套就能直接念',
        text: willSwitch.current ? (
          <>
            这个框已经帮你改成「Edge 朗读」了：微软的云端嗓子，不用注册账号、不用填密钥，
            选完就能念。
            <br />
            下面「音色」里有三百多种声音，随便挑。
          </>
        ) : (
          <>
            你现在这套已经能念了，所以没动它。
            <br />
            想换别的，点这个框自己选就行。
          </>
        ),
        nextLabel: '下一步',
        apply: applyCloudProvider,
      },
      {
        id: 'guide',
        target: '[data-tour="guide"]',
        title: '这一块写着怎么用',
        text: (
          <>
            你选了哪一家，这里就写哪一家的用法：要不要填密钥、密钥去哪弄、
            <br />
            填错了会怎么报错，都在这儿。
          </>
        ),
        nextLabel: '下一步',
      },
      {
        id: 'audition',
        target: '[data-tour="audition"]',
        title: '先听一句',
        text: (
          <>
            点这个按钮，它会照现在的设置念一句给你听。
            <br />
            想试自己的句子，在下面「试一句」里写一句，再点「试听」。
          </>
        ),
        done: { click: true },
        waitHint: '点一下「试听这个音色」',
      },
      {
        id: 'enabled',
        target: '[data-tour="tts-enabled"]',
        title: '语音开关已经打开',
        text: (
          <>
            这个开关决定弹幕来了念不念，已经帮你打开了。
            <br />
            自己关掉的话，上面配得再好也不会出声。
          </>
        ),
        nextLabel: '下一步',
        apply: applyEnableTts,
      },
      {
        id: 'voices',
        goto: 'voices',
        target: '[data-tour="voice-search"]',
        title: '观众也能自己挑嗓子',
        text: (
          <>
            在这个框里搜想要的音色，搜到之后点「注册」收进库里。
            <br />
            之后观众发条弹幕就能指定用哪个音色。
          </>
        ),
        nextLabel: '下一步',
      },
      {
        id: 'obs',
        goto: 'obs',
        target: '[data-tour="overlay-url"]',
        title: '把弹幕挂到 OBS 上',
        text: (
          <>
            先点右上角「启动」把这串地址跑起来，再把它复制到 OBS 的
            <br />
            「浏览器」源里，背景默认是透明的。
          </>
        ),
        nextLabel: '下一步',
      },
      {
        id: 'float',
        goto: 'float',
        target: '[data-tour="float-danmaku"]',
        title: '不想开 OBS？',
        text: (
          <>
            这个开关打开，弹幕就会弹成桌面上的小窗。
            <br />
            拖右上角的横杆能挪位置，点一下横杆能收起来。
          </>
        ),
        nextLabel: '下一步',
      },
      {
        id: 'done',
        title: '走完了',
        text: (
          <>
            现在语音是开着的，弹幕来了会自动念出来。
            <br />
            剩下的自己在各个页面里看：外观、OBS 的其它挂法、每个浮窗的透明度和字号。
            <br />
            想再看一遍，从左上角图标进「关于」页点「重新打开」。
          </>
        ),
        nextLabel: '开始使用',
      },
    ],
    [loginInfo.isLogin, applyCloudProvider, applyEnableTts],
  )

  return <Tour steps={steps} page={page} goto={goto} onFinish={finish} />
}
