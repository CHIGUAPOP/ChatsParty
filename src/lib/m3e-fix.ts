/**
 * m3e 的组件（下拉框那套）在开发模式下整个不动 —— 根因修在这里。
 *
 * 详细原因见 m3e-define-hook 里的说明：一句话版是
 * 「m3e-form-field 给控件装的 value 拦截器盖住了 Lit 的访问器，
 *   Lit 开发模式一查就抛错，控件第一次更新就废了，菜单永远开不了」。
 *
 * 装补丁的时机：必须在 m3e 的组件注册之前把 customElements.define 拦下来。
 * 所以这个文件 import 的顺序有讲究，不能动。
 */

// 顺序有讲究：钩子必须先装上，m3e 的组件才会是带着补丁注册的
import { patchRegistered } from './m3e-define-hook'
import '@m3e/web/select'
import '@m3e/web/option'

// 上面两行把 m3e 的组件注册进来了，钩子在它们之前就装好了。
// 这里再补一遍已注册的，防止别的入口先加载了 m3e。
patchRegistered([
  'm3e-select',
  'm3e-option',
  'm3e-optgroup',
  'm3e-option-panel',
  'm3e-form-field',
  'm3e-expansion-panel',
])
