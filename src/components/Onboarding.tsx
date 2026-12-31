import React from 'react'
import { AppConfig, LoginInfo, api } from '../lib/api'
import { providerPatch } from '../lib/tts-preset'
import { providersOrFallback } from '../lib/tts-providers'
import Tour, { TourStep } from './Tour'

/**
 * 首次启动的教程：一串贴着真实控件的气泡。
 *
 * 目的很窄：让第一次打开的人**在五分钟内听到第一句弹幕**，
 * 而不是先对着八个设置页发呆。
 *
 * 四条规矩：
 *  1. 页面自己切 —— 不用让人去侧边栏里翻入口。
 *  2. 配置自己配 —— 换成一个模型级的提供方（小米 MiMo），并把播报开关打开。
 *  3. **别给机器味的声音** —— Edge 朗读虽然一点配置都不用，但那是合成器的直声，
 *     不是人声模型。要真好听就得配一个 TTS 模型，教程带着把密钥也配上。
 *  4. 文案说人话 —— 第一次打开的人不知道「申请 Key」「配好能用的平台」是什么，
 *     每一句都要指着他眼前这个控件说。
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
 * 现在这套是不是「模型 + 密钥」都能用。
 *
 * Edge 朗读和系统语音不算 —— 它们不配也能出声，但那是合成器的直声，机器味。
 * 自定义的（本地 CosyVoice 之类）只要填了地址就算，密钥可以没有。
 */
function hasModelKey(t: any, cfg?: any) {
  if (!t) return false
  if (t.provider === 'edge' || t.provider === 'system') return false
  if (t.provider === 'custom') return Boolean(String(t.baseUrl || '').trim())
  // Fish / OpenAI 的 Key 存在 platformKeys，老配置才回退 tts.apiKey；只看后者会把
  // 已经配好 Fish 的用户误判成「没配」，教程一上来就把提供方换成 MiMo。
  if (t.provider === 'fish') return Boolean(String(cfg?.platformKeys?.fish || t.apiKey || '').trim())
  if (t.provider === 'openai') return Boolean(String(cfg?.platformKeys?.openai || t.apiKey || '').trim())
  return Boolean(String(t.apiKey || '').trim())
}

export default function Onboarding({ config, patch, loginInfo, page, goto, onDone }: Props) {
  /** 轮询完成条件时读最新的配置：闭包里那个 config 可能是上一次的 */
  const cfgRef = React.useRef(config)
  cfgRef.current = config

  /**
   * 教程打不打算动用户的提供方 —— **只定一次**。
   *
   * 定完就不能再变：改了配置之后再看一次，就会得出「它自己就是模型，不用改」，
   * 于是刚换好的那一栏，配的文案就翻成「我没动它」。
   */
  const plan = React.useRef<{ keep: boolean; wasFree: boolean } | null>(null)
  if (plan.current === null) {
    const t = config.tts
    const keep = hasModelKey(t, config)
    plan.current = {
      keep,
      wasFree: !keep && (t?.provider === 'edge' || t?.provider === 'system'),
    }
  }

  /** 走完 / 全部跳过：都记成「看过了」，下次不自动弹 */
  const finish = React.useCallback(async () => {
    try {
      await patch({ general: { onboardingSeen: true } })
    } finally {
      onDone()
    }
  }, [patch, onDone])

  /**
   * 教程替你把提供方换成模型级的（默认小米 MiMo，账号有免费额度）。
   *
   * 已经是「模型 + 密钥」的就别动：用户自己配好的东西不该被教程抢走。
   */
  const applyModelProvider = React.useCallback(async () => {
    const t = (cfgRef.current.tts || {}) as any
    if (hasModelKey(t, cfgRef.current)) return
    // 名单读不到就用内置的顶着：教程照样能把提供方换好，别卡在这一步
    const list = await api.tts.providers().catch(() => null)
    const { providers: presets } = providersOrFallback(list)
    const mimo = presets.mimo
    if (!mimo) return
    await patch({
      tts: providerPatch(mimo, { baseUrl: t.baseUrl, model: t.model, voice: t.voice, format: t.format }),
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
            接下来这几步，页面和设置都会自动弄好，你跟着看就行。
            <br />
            我会带你把一个 TTS 模型配上 —— 走完这一遍，弹幕就用这个模型的声音念出来了。
            <br />
            需要你自己动手的地方，会用气泡指给你。全程不挡你操作。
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
        title: plan.current?.keep ? '你现在用的就是模型' : '换成模型级的朗读',
        text: plan.current?.keep ? (
          <>
            你已经配好一个能用的模型了，所以没动它。
            <br />
            想换别的，点这个框自己选就行。
          </>
        ) : plan.current?.wasFree ? (
          <>
            「Edge 朗读」虽然一点配置都不用，但那是合成器的直声 —— 机器味。
            <br />
            这个框已经给你换成「小米 MiMo」了：小米的大模型，账号有免费额度，
            <br />
            声音自然得多。接下来带你把密钥配上。
          </>
        ) : (
          <>
            这个框已经给你选了「小米 MiMo」：小米的大模型，账号有免费额度。
            <br />
            接下来带你把密钥配上，配完就能出声。
          </>
        ),
        nextLabel: '下一步',
        apply: applyModelProvider,
      },
      {
        id: 'guide',
        target: '[data-tour="guide"]',
        title: '这一块写着怎么用',
        text: (
          <>
            你选了哪一家，这里就写哪一家的用法：密钥去哪拿、模型怎么选、报错了怎么看。点开折叠就能看。
            <br />
            右上角那个「去申请 Key」直接打开它的开发者页面。
          </>
        ),
        nextLabel: '下一步',
      },
      {
        id: 'apikey',
        target: '[data-tour="apikey"]',
        title: plan.current?.keep ? '密钥你已经填好了' : '把密钥粘进来',
        text: plan.current?.keep ? (
          <>
            你已经有能用的密钥了，这里显示的是已保存状态，不用再动。
            <br />
            想换一把，去「音色」页的「平台接入」重新填写 / 校验。
          </>
        ) : (
          <>
            在上面的开发者页面拿到密钥后，整段粘进这个框（Ctrl+V）。
            <br />
            粘好这一步就自动过去了 —— 有了它，弹幕才会出声。
          </>
        ),
        nextLabel: '下一步',
        waitHint: plan.current?.keep ? undefined : '粘好密钥这一步就自动过去；还没拿到就点「跳过这一步」',
        done: plan.current?.keep
          ? undefined
          : {
              until: (snap) => {
                const now = String(cfgRef.current.tts?.apiKey || '').trim()
                if (!('key' in snap)) snap.key = now
                return now.length > 0 && now !== snap.key
              },
            },
      },
      {
        id: 'audition',
        target: '[data-tour="audition"]',
        title: '先听一句',
        text: (
          <>
            点这个按钮，它会照现在的设置念一句给你听。
            <br />
            想试自己的句子，在上面的「试听文本」里写一句，再点「试听」。
          </>
        ),
        done: { click: true },
        waitHint: '点一下「试听」',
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
            语音开关开着，弹幕来了会用这个模型的声音念。
            <br />
            密钥还没填的话，去 platform.xiaomimimo.com 注册拿一个，
            <br />
            粘到朗读页的「API Key」框里就能出声。
            <br />
            剩下的自己在各个页面里看：外观、OBS 的其它挂法、每个浮窗的透明度和字号。
          </>
        ),
        nextLabel: '开始使用',
      },
    ],
    [loginInfo.isLogin, applyModelProvider, applyEnableTts],
  )

  return <Tour steps={steps} page={page} goto={goto} onFinish={finish} />
}
