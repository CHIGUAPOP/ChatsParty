'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { UA } = require('./lib/http.cjs')

/**
 * 头像解析器。
 *
 * B站图床（i0/i1/i2.hdslb.com）有防盗链：请求来源不是 bilibili 系域名时返回 403。
 * 我们的界面在生产模式是 file:// 加载的，OBS 叠加层是 127.0.0.1，两种情况都过不了校验，
 * 所以头像必须自己带 Referer 抓回来，转成 data: 地址再交给界面显示。
 *
 * 顺带用 B站图床的裁剪参数把头像压到 96×96 的 webp（约 2.7KB，比原图 50KB 小一个数量级）。
 *
 * 缓存有两层：
 *   - 内存里的 Map（这个进程内复用，不重复打网络）；
 *   - 落盘的那一份（userData/faces-cache.json），**跨进程**。
 * 落盘那份是「重启后先把旧头像顶上去」用的：重新启动会再抓一次新的，
 * 但新的还没到之前，界面显示的就是上次缓存的那张 —— 不再是一片首字母占位。
 */

const THUMB = '@96w_96h_1c.webp'
const TIMEOUT = 12000
const MAX_BYTES = 1024 * 1024
const CONCURRENCY = 4
/** 最多留多少张（96×96 webp 约 3KB，500 张也就 1.5MB） */
const MAX_ENTRIES = 500
/** 落盘防抖：连着来一堆头像时合并成一次写 */
const SAVE_DELAY = 4000

function normalize(raw) {
  let u = String(raw || '').trim()
  if (!u) return ''
  if (u.startsWith('//')) u = 'https:' + u
  if (!/^https?:\/\//i.test(u)) return ''
  // 已有裁剪参数或带鉴权查询串的不要再加后缀，会破坏签名
  if (u.includes('@') || u.includes('?')) return u
  return u + THUMB
}

class FaceResolver {
  constructor(opts = {}) {
    this.cache = new Map() // 原 URL -> data URL
    this.pending = new Map() // 原 URL -> Promise
    this.failed = new Set()
    this.queue = []
    this.busy = 0
    this.cacheFile = opts.cacheFile || ''
    this.saveTimer = null
    if (this.cacheFile) this.load()
  }

  /**
   * 取一个可以直接塞进 <img src> 的地址。
   * 已经解析过的同步返回；没解析过的返回原值（渲染方可以先占个位）。
   */
  cached(raw) {
    return raw ? this.cache.get(raw) || '' : ''
  }

  /**
   * 异步解析。重复请求同一个 URL 会复用同一个 Promise，不会重复打网络。
   * @returns {Promise<string>} data URL，失败返回 ''
   */
  resolve(raw) {
    if (!raw) return Promise.resolve('')
    const hit = this.cache.get(raw)
    if (hit) return Promise.resolve(hit)
    if (this.failed.has(raw)) return Promise.resolve('')

    const inflight = this.pending.get(raw)
    if (inflight) return inflight

    const task = this.enqueue(raw)
    this.pending.set(raw, task)
    return task
  }

  /**
   * 强制重新抓一次 —— 只在「重新启动后」才会用到：先把旧缓存顶给界面，
   * 再去刷新的。抓失败不会把旧缓存删掉（继续用旧的顶着）。
   */
  refresh(raw) {
    if (!raw) return Promise.resolve('')
    return this.fetchOne(raw).then((dataUrl) => {
      if (dataUrl) this.remember(raw, dataUrl)
      return dataUrl
    })
  }

  /** 读上次落盘的缓存。文件不存在 / 坏了都当没有（第一次跑就是这样） */
  load() {
    try {
      const raw = fs.readFileSync(this.cacheFile, 'utf8')
      const j = JSON.parse(raw)
      const faces = j && typeof j.faces === 'object' && j.faces ? j.faces : {}
      for (const [src, data] of Object.entries(faces)) {
        if (typeof src === 'string' && typeof data === 'string' && src && data) this.cache.set(src, data)
      }
    } catch {
      /* 没有缓存文件是正常的 */
    }
  }

  /** 记下一张新头像，顺手把缓存条数控制住 */
  remember(raw, dataUrl) {
    if (!raw || !dataUrl) return
    this.cache.set(raw, dataUrl)
    while (this.cache.size > MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
    this.scheduleSave()
  }

  /** 防抖落盘：连着来一堆头像时合并成一次写 */
  scheduleSave() {
    if (!this.cacheFile || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.save()
    }, SAVE_DELAY)
    if (this.saveTimer && typeof this.saveTimer.unref === 'function') this.saveTimer.unref()
  }

  /**
   * 原子写：先写临时文件再 rename。
   * 直接 writeFileSync 的话，进程在写入过程中被杀掉会留下截断的文件，
   * 下次启动 JSON 解析失败 → 缓存整个作废（顶多退回「每张都重抓」，不至于崩）。
   */
  save() {
    if (!this.cacheFile) return
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true })
      const tmp = this.cacheFile + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, faces: Object.fromEntries(this.cache) }))
      fs.renameSync(tmp, this.cacheFile)
    } catch {
      /* 缓存写不进去不影响主流程 */
    }
  }

  enqueue(raw) {
    return new Promise((resolveInner) => {
      this.queue.push({ raw, resolveInner })
      this.pump()
    })
  }

  pump() {
    while (this.busy < CONCURRENCY && this.queue.length) {
      const job = this.queue.shift()
      this.busy++
      this.fetchOne(job.raw)
        .then((dataUrl) => {
          if (dataUrl) this.remember(job.raw, dataUrl)
          else this.failed.add(job.raw)
          this.pending.delete(job.raw)
          job.resolveInner(dataUrl)
        })
        .finally(() => {
          this.busy--
          this.pump()
        })
    }
  }

  async fetchOne(raw) {
    const url = normalize(raw)
    if (!url) return ''
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT)
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          // 防盗链就看这两个头
          Referer: 'https://www.bilibili.com/',
          'User-Agent': UA,
          Accept: 'image/webp,image/*,*/*;q=0.8',
        },
      })
      if (!res.ok) return ''
      const mime = String(res.headers.get('content-type') || '').split(';')[0].trim()
      if (!mime.startsWith('image/')) return ''
      const buf = Buffer.from(await res.arrayBuffer())
      if (!buf.length || buf.length > MAX_BYTES) return ''
      return `data:${mime};base64,${buf.toString('base64')}`
    } catch {
      return ''
    } finally {
      clearTimeout(timer)
    }
  }
}

module.exports = { FaceResolver, normalize, MAX_ENTRIES }
