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

  /**
   * 教程替你把提供方配好。
   *
   * 已经有一套能用的云端配置（比如填了 Key 的平台）就别动用户的设置；
   * 其余情况切到 Edge 朗读 —— 微软的云端嗓子，免密钥、免地址，选中就能念。
   */
  const applyCloudProvider = React.useCallback(async () => {
    const t = (cfgRef.current.tts || {}) as any
    const presets = (await api.tts.providers().catch(() => ({}))) as Record<string, any>
    const cur = presets[t.provider]
    if (cur && cur.needsKey === true && String(t.apiKey || '').trim()) return
    if (t.provider === 'edge') return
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
        title: '带你把主要页面走一遍',
        text: (
          <>
            页面我帮你切，该配的我也帮你配 —— 一路走完，弹幕就能用云端的嗓子念出来了。
            <br />
            真正要你自己动手的只有两处：填直播间号、点一下试听。全程不挡你操作。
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
        text: <>开播后在这里填直播间号，点右边的「连接」。现在没开播就先跳过这一步。</>,
        nextLabel: '下一步',
        waitHint: '想现在连就填一下 —— 不填也能往下走',
      },
      {
        id: 'provider',
        goto: 'voice',
        target: '[data-tour="provider"]',
        title: '云端嗓子给你选好了',
        text: (
          <>
            上面那一栏我改成了「Edge 朗读」：微软的云端嗓子，不用申请 Key、不用填地址，
            300 多个音色直接可选。你自己已经配好能用的平台了，那就还是你的，不用管我改的。
          </>
        ),
        nextLabel: '下一步',
        apply: applyCloudProvider,
      },
      {
        id: 'guide',
        target: '[data-tour="guide"]',
        title: '这一块写着怎么用',
        text: <>跟着选中的提供方换：要 Key 的、去哪申请、填什么、报错了怎么看，都写在这儿。</>,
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
        title: '播报开关我给你打开了',
        text: <>「启用语音播报」决定弹幕来了念不念 —— 紫色是开。关着的话上面配得再好也不出声。</>,
        nextLabel: '下一步',
        apply: applyEnableTts,
      },
      {
        id: 'voices',
        goto: 'voices',
        target: '[data-tour="voice-search"]',
        title: '让观众自己换嗓子',
        text: <>「音色」页能搜平台上的音色，搜到点「注册」加进库里，观众发条弹幕就能绑。</>,
        nextLabel: '下一步',
      },
      {
        id: 'obs',
        goto: 'obs',
        target: '[data-tour="overlay-url"]',
        title: '把弹幕挂到 OBS 上',
        text: <>先点右上角「启动」把本地服务打开，再把这个地址复制到 OBS 的「浏览器」源里，背景默认透明。</>,
        nextLabel: '下一步',
      },
      {
        id: 'float',
        goto: 'float',
        target: '[data-tour="float-danmaku"]',
        title: '不想开 OBS？',
        text: <>「桌面浮窗」页：弹幕可以直接弹成桌面上的小窗，拖右上角的横杆挪位置，点一下能收回来。</>,
        nextLabel: '下一步',
      },
      {
        id: 'done',
        title: '走完了',
        text: (
          <>
            现在朗读已经开着，弹幕来了会用云端的嗓子念。
            <br />
            剩下的自己逛：外观、OBS 的拆分地址、每个浮窗的透明度和字号。
            这个教程以后想看，从左上角图标进「关于」页点「重新打开」。
          </>
        ),
        nextLabel: '开始使用',
      },
    ],
    [loginInfo.isLogin, applyCloudProvider, applyEnableTts],
  )

  return <Tour steps={steps} page={page} goto={goto} onFinish={finish} />
}
