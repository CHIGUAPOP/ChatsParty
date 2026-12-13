/**
 * m3e 的下拉框在开发模式下整个不动 —— 补丁在这里。
 *
 * 怎么回事：
 * m3e-form-field（包住下拉框的那个容器）会在自己的 firstUpdated 里，
 * 给内部的控件装一个 value 拦截器：直接在控件实例上 defineProperty('value')。
 * 这个拦截器把 Lit 原型上的 value 访问器盖住了。
 *
 * Lit 的开发模式专门查这种事：发现某个响应式属性在实例上有了自己的属性，
 * 就直接抛错。于是控件的第一次更新就死了 —— 影子根是空的，选项一个都没收到，
 * 菜单永远开不了（点下去毫无反应，看着像软件坏了）。
 *
 * 编译成生产包时 Lit 不做这个检查，所以打包版看着是好的，只有开发模式炸。
 * 这个坑很容易被误判成「哪里挡着点击」或者「名单没送到」。
 *
 * 怎么修：
 * 抢在 form-field 装拦截器之前，把控件的第一次更新做完。
 * 第一次更新做完之后，Lit 就不再做那个检查了；拦截器爱装不装，随它去 ——
 * 它本来就是 m3e 自己的一部分，form field 靠它知道控件的值变了。
 *
 * 这个文件**不要** import 任何 m3e 的东西：它必须比 m3e 更早执行。
 */

/** 会被 m3e-form-field 装 value 拦截器的控件（只有它们需要这个补丁） */
const CONTROLS = new Set([
  'm3e-select',
  'm3e-option',
  'm3e-text-field',
  'm3e-checkbox',
  'm3e-switch',
  'm3e-slider',
  'm3e-radio',
])

/** 抢在拦截器装上之前把第一次更新做完 */
function flushFirstUpdate(el: any) {
  try {
    if (!el.hasUpdated && el.isUpdatePending && typeof el.performUpdate === 'function') {
      el.performUpdate()
    }
  } catch {
    /* 补不上就算了，让 Lit 自己再试一次 */
  }
}

/** 给一个自定义元素的类打补丁 */
function patchClass(Ctor: any, tag: string) {
  if (!Ctor || !Ctor.prototype) return
  if (Ctor.prototype.__cpEarlyUpdate) return
  if (!CONTROLS.has(tag)) return
  const orig = Ctor.prototype.connectedCallback
  Ctor.prototype.connectedCallback = function (...args: any[]) {
    if (typeof orig === 'function') orig.apply(this, args)
    // connectedCallback 是在元素接进文档那一刻同步触发的，
    // 比 form-field 的 firstUpdated（一个微任务之后）早得多 —— 正好抢在前面。
    flushFirstUpdate(this)
  }
  Ctor.prototype.__cpEarlyUpdate = true
}

const define = customElements.define.bind(customElements)
;(customElements as any).define = (name: string, Ctor: any, options?: any) => {
  patchClass(Ctor, String(name))
  return define(name, Ctor, options)
}

/** 给已经注册好的组件补上补丁（装这个钩子之前就定义好的那些） */
export function patchRegistered(tags: string[]) {
  for (const tag of tags) {
    const Ctor = customElements.get(tag)
    if (Ctor) patchClass(Ctor, tag)
  }
}
