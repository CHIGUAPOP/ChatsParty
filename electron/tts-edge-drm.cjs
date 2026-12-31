'use strict'

/**
 * Microsoft Edge「大声朗读」Sec-MS-GEC v2 令牌。
 *
 * 2026-10 起微软强制 v2：旧的一层 SHA256（v1）固定返回 403。
 * 算法来自 rany2/edge-tts 7.4.3 的 src/edge_tts/drm.py（MIT），逐位移植到 JS：
 *   - SHA-256 是修改过的常量/表（CS64 + 自定义初始化），不能用 node:crypto 代劳；
 *   - 令牌格式：[16 位 hex CS64]-[64 位 hex SHA256]，不是单纯一次 SHA256。
 * 全部乘法都用 Math.imul 取低 32 位，和 Python 的 & 0xFFFFFFFF 一致。
 */

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const WIN_EPOCH = 11644473600
const S_TO_NS_OVER_100 = 1e7
const U32_MASK = 0xffffffff

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
]
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
]
const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]
const SHA256_ADJUSTMENT = 0xc9dc06a7
const SHA256_BLOCK_CONSTANTS = SHA256_ROUND_CONSTANTS.slice()
SHA256_BLOCK_CONSTANTS[14] = SHA256_ADJUSTMENT
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0

const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf], [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb], [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
]
const CS64_FACTOR = 0x82893933
const CS64_ADJUSTMENT0 = 0xf2f90b1a
const CS64_ADJUSTMENT1 = 0x0b1a0000

const rotl = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0
const rotr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0
const rol16 = (v) => (((v << 16) | (v >>> 16)) >>> 0)
const mul = (a, b) => Math.imul(a, b) >>> 0
const u32 = (v) => v >>> 0

function sigma0(v) {
  return (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0
}
function sigma1(v) {
  return (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0
}

function wordsLe4Even(data) {
  const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])
  const words = []
  for (let i = 0; i < padded.length; i += 4) words.push(padded.readUInt32LE(i))
  if (words.length % 2) words.push(0)
  return words
}

function sha256Rounds(state, words, firstRound = 0) {
  let a = state[0], b = state[1], c = state[2], d = state[3]
  let e = state[4], f = state[5], g = state[6], h = state[7]
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS
  for (let i = firstRound; i < 64; i++) {
    const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0
    const ch = (g ^ (e & (f ^ g))) >>> 0
    const t1 = (h + S1 + ch + constants[i] + words[i]) >>> 0
    const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0
    const maj = ((a & b) | (c & (a | b))) >>> 0
    const t2 = (S0 + maj) >>> 0
    h = g; g = f; f = e; e = (d + t1) >>> 0
    d = c; c = b; b = a; a = (t1 + t2) >>> 0
  }
  return [a, b, c, d, e, f, g, h]
}

function expandSha256Schedule(words, firstWord = 16) {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2]
    const y = words[i - 15]
    const s1 = (rotr(x, 17) ^ rotr(x, 19) ^ (x >>> 10)) >>> 0
    const s0 = (rotr(y, 7) ^ rotr(y, 18) ^ (y >>> 3)) >>> 0
    words.push((s1 + words[i - 7] + s0 + words[i - 16]) >>> 0)
  }
}

function sha256Init(data) {
  const words = new Array(14).fill(0)
  words.push(data.readUIntBE(0, 3))
  words.push(data.readUIntBE(3, 4))
  for (let i = 16; i <= 29; i++) {
    let value = SHA256_SCHEDULE[i - 16]
    if (i - 2 >= 14) {
      const s1 = sigma1(words[i - 2])
      value += i === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) : s1
    }
    if (i - 7 >= 14) value += words[i - 7]
    if (i - 15 >= 14) {
      const s0 = sigma0(words[i - 15])
      value += i === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) : s0
    }
    words.push(value & U32_MASK)
  }
  words.push((sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]) & U32_MASK)
  expandSha256Schedule(words, 31)
  const working = sha256Rounds(SHA256_STATE, words, 14)
  return SHA256_INITIAL.map((v, i) => (v + working[i]) >>> 0)
}

/** 仅给移植校验用：返回初始化块里的 64 个计划字。 */
function sha256ScheduleForTest(data) {
  const words = new Array(14).fill(0)
  words.push(data.readUIntBE(0, 3))
  words.push(data.readUIntBE(3, 4))
  for (let i = 16; i <= 29; i++) {
    let value = SHA256_SCHEDULE[i - 16]
    if (i - 2 >= 14) {
      const s1 = sigma1(words[i - 2])
      value += i === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) : s1
    }
    if (i - 7 >= 14) value += words[i - 7]
    if (i - 15 >= 14) {
      const s0 = sigma0(words[i - 15])
      value += i === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) : s0
    }
    words.push(value & U32_MASK)
  }
  words.push((sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]) & U32_MASK)
  expandSha256Schedule(words, 31)
  return words
}

function sha256Digest(data) {
  if (data.length < 7) throw new Error('Token salt must contain at least seven bytes')
  const mask = U32_MASK
  const length = 57 + data.length
  const padZeros = ((55 - length) % 64 + 64) % 64
  const lenBuf = Buffer.alloc(8)
  lenBuf.writeBigUInt64BE(BigInt(length) * 8n)
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(padZeros), lenBuf])
  let state = sha256Init(data.subarray(0, 7))
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = []
    for (let j = 0; j < 16; j++) words.push(padded.readUInt32BE(offset + j * 4))
    expandSha256Schedule(words, 16)
    const working = sha256Rounds(state, words, 0)
    state = state.map((v, i) => (v + working[i]) & mask)
  }
  const out = Buffer.alloc(32)
  state.forEach((v, i) => out.writeUInt32BE(v >>> 0, i * 4))
  return out
}

function cs64Digest(data, digest) {
  const mask = U32_MASK
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0
  const factors = [mul(keyA, CS64_FACTOR), mul(keyB, CS64_FACTOR)]
  const terms = CS64_COEFFICIENTS.map(([coeff], i) => mul(coeff, factors[i % 2]))
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset >>> 0)
  const words = wordsLe4Even(Buffer.concat([Buffer.from([0]), data]))
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    let term = mul(word, i % 2 === 0 ? keyA : keyB)
    let offset = mul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db)
    if (i === 0) {
      term = (term + mul(CS64_ADJUSTMENT0, factors[0])) >>> 0
      offset = (offset + CS64_ADJUSTMENT1) >>> 0
    }
    terms.push(term >>> 0)
    offsets.push(offset >>> 0)
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1]
    let t = rol16((offsets[i] + x) >>> 0)
    let q = mul(t, 0x76f50f34)
    swapAcc = (swapAcc + ((mul(rol16(q), 0xc3efea97) + q) & mask)) >>> 0
    t = rol16((offsets[i + 1] + y) >>> 0)
    q = mul(t, 0x1881ce3c)
    swapLast = (mul(rol16(q), 0x35bd1ec9) + q) & mask
    swapAcc = (swapAcc + swapLast) >>> 0
    state = (mul(state, keyA) + x) & mask
    state = mul(rol16(state), 0xcf98b111)
    state = mul(rol16(state), 0x87085b9f)
    state = mul(rol16(state), 0x12ceb96d)
    state = mul(rol16(state), 0x257e1d83)
    acc = (acc + state) >>> 0
    t = (mul(state, keyB) + y) & mask
    t = mul(rol16(t), 0xa27416f5)
    t = mul(rol16(t), 0xd38396ff)
    state = mul(rol16(mul(rol16(t), 0x7c932b89)), 0xbfa49f69)
    acc = (acc + state) >>> 0
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0]
}

function tokenHash(data) {
  const digest = sha256Digest(data)
  const [w0, w1] = cs64Digest(data, digest)
  const cs = Buffer.alloc(8)
  cs.writeUInt32LE(w0, 0)
  cs.writeUInt32LE(w1, 4)
  return `${cs.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}`
}

/**
 * 生成 Sec-MS-GEC v2 令牌。`unixTimestamp` 可注入（测试用）。
 * @param {number} [unixTimestamp] 秒（可带小数）；默认用当前时间 + 校时偏移
 */
function generateSecMsGecV2(unixTimestamp) {
  let ticks = unixTimestamp == null ? Date.now() / 1000 : Number(unixTimestamp)
  ticks += WIN_EPOCH
  ticks -= ticks % 300
  ticks *= S_TO_NS_OVER_100
  const data = Buffer.from(`${ticks.toFixed(0)}${TRUSTED_CLIENT_TOKEN}`, 'ascii')
  return tokenHash(data)
}

module.exports = {
  generateSecMsGecV2,
  _internal: { sha256Init, sha256ScheduleForTest, sha256Rounds, sha256Digest, cs64Digest, tokenHash, TRUSTED_CLIENT_TOKEN },
}
