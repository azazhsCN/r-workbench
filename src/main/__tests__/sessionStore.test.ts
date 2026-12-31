/**
 * T106 / 会话持久化存储（src/main/sessionStore.ts）单测。
 *
 * 用真实临时目录 + 真实文件 IO（不 mock fs），覆盖：
 * roundtrip、顶层浅合并与未知字段保留、savedAt 更新、version 强制、损坏备份恢复、
 * 超限（写入拒绝 + 读取备份）、原子写（无 tmp 残留 / 失败不破坏旧文件）、clear、
 * 并发 patch 不丢更新（串行队列）、敏感字段递归剔除、输入校验与 __proto__。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { MAX_SESSION_BYTES, SESSION_FILE_NAME, type SessionSnapshot } from '../../shared/session'
import { createSessionStore, type SessionStoreOptions } from '../sessionStore'

const createdDirs: string[] = []

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rwb-session-test-'))
  createdDirs.push(dir)
  return dir
}

async function makeStore(options: SessionStoreOptions = {}) {
  const dir = await makeDir()
  const store = createSessionStore(dir, options)
  return { dir, store, file: join(dir, SESSION_FILE_NAME) }
}

/** 递增时钟：t0 = 2026-01-01T00:00:00.000Z，每次 +1 秒 */
function makeClock(): { now: () => Date; iso: (n: number) => string } {
  let n = 0
  return {
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, n++)),
    iso: (index: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()
  }
}

async function readRaw(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
}

afterEach(async () => {
  await Promise.all(createdDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('基本契约 / 路径', () => {
  it('文件路径是 <dir>/session-v1.json，默认上限 100MB', async () => {
    const { dir, store } = await makeStore()
    expect(store.filePath).toBe(join(dir, 'session-v1.json'))
    expect(SESSION_FILE_NAME).toBe('session-v1.json')
    expect(MAX_SESSION_BYTES).toBe(100 * 1024 * 1024)
  })

  it('无会话时 load 返回 null（目录存在 / 目录不存在都不抛）', async () => {
    const { store } = await makeStore()
    expect(await store.load()).toBeNull()
    const missingDir = join(await makeDir(), 'not-created-yet')
    const missingStore = createSessionStore(missingDir)
    expect(await missingStore.load()).toBeNull()
  })

  it('首次 patch 自动创建目录并写入合法 JSON；roundtrip 字段完整', async () => {
    const dir = join(await makeDir(), 'nested', 'userData')
    const clock = makeClock()
    const store = createSessionStore(dir, { now: clock.now })
    const payload = {
      currentPage: 'chat',
      messages: [
        { id: 'm1', role: 'user', content: '请帮我做 t 检验' },
        { id: 'm2', role: 'assistant', content: '好的', rCode: 't.test(y ~ g, data = read.csv("data.csv"))' }
      ],
      steps: [{ id: 's1', method: 'ttest_independent', tables: [{ title: 't', headers: ['a'], rows: [['1']] }] }],
      dataset: { name: 'demo.csv', fingerprint: 'fp-abc123' },
      modelSharingPolicy: { mode: 'summary_only', previewRows: 0, rawOutput: false }
    }
    const result = await store.patch(payload)
    expect(result).toEqual({ ok: true })

    const raw = await readRaw(store.filePath)
    expect(raw.version).toBe(1)
    expect(raw.savedAt).toBe(clock.iso(0))
    expect(raw.currentPage).toBe('chat')

    const loaded = await store.load()
    expect(loaded).not.toBeNull()
    expect(loaded).toMatchObject(payload)
    expect(loaded?.version).toBe(1)
    expect(loaded?.savedAt).toBe(clock.iso(0))
    expect(loaded?.messages).toHaveLength(2)
  })

  it('load 返回的 savedAt 是可解析的 ISO 时间', async () => {
    const { store } = await makeStore()
    await store.patch({ currentPage: 'data' })
    const snap = await store.load()
    expect(typeof snap?.savedAt).toBe('string')
    expect(Number.isNaN(Date.parse(snap!.savedAt))).toBe(false)
  })
})

describe('patch 合并语义', () => {
  it('顶层浅合并：不同 patch 的字段合并保留；messages / steps 整体替换', async () => {
    const { store } = await makeStore()
    await store.patch({ currentPage: 'chat', messages: [{ id: 'm1' }] })
    await store.patch({ steps: [{ id: 's1' }], dataset: { name: 'd.csv', fingerprint: 'fp1' } })
    let snap = (await store.load()) as SessionSnapshot
    expect(snap.currentPage).toBe('chat')
    expect(snap.messages).toEqual([{ id: 'm1' }])
    expect(snap.steps).toEqual([{ id: 's1' }])
    expect(snap.dataset).toEqual({ name: 'd.csv', fingerprint: 'fp1' })

    // 整体替换（不是按 id 合并）
    await store.patch({ messages: [{ id: 'm2' }, { id: 'm3' }], steps: [{ id: 's2' }] })
    snap = (await store.load()) as SessionSnapshot
    expect(snap.messages).toEqual([{ id: 'm2' }, { id: 'm3' }])
    expect(snap.steps).toEqual([{ id: 's2' }])
    // 其它字段不受影响
    expect(snap.currentPage).toBe('chat')
    expect(snap.dataset).toEqual({ name: 'd.csv', fingerprint: 'fp1' })
  })

  it('保留未知顶层字段与未知嵌套字段（向前兼容）', async () => {
    const { store } = await makeStore()
    await store.patch({
      currentPage: 'chat',
      futureTopLevel: { nested: [1, 2, 3], flag: true },
      messages: [{ id: 'm1', futureMessageField: 'keep-me' }]
    })
    await store.patch({ steps: [{ id: 's1' }] })
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.futureTopLevel).toEqual({ nested: [1, 2, 3], flag: true })
    expect(snap.messages).toEqual([{ id: 'm1', futureMessageField: 'keep-me' }])
    expect(snap.steps).toEqual([{ id: 's1' }])
  })

  it('值为 undefined 的键视为「不修改」；null 会写入（dataset: null 清空数据标识）', async () => {
    const { store } = await makeStore()
    await store.patch({ currentPage: 'chat', messages: [{ id: 'm1' }], dataset: { name: 'd.csv', fingerprint: 'fp' } })
    await store.patch({ messages: undefined, currentPage: undefined, steps: undefined })
    let snap = (await store.load()) as SessionSnapshot
    expect(snap.messages).toEqual([{ id: 'm1' }])
    expect(snap.currentPage).toBe('chat')
    expect(snap.dataset).toEqual({ name: 'd.csv', fingerprint: 'fp' })

    await store.patch({ dataset: null })
    snap = (await store.load()) as SessionSnapshot
    expect(snap.dataset).toBeNull()
    expect(snap.messages).toEqual([{ id: 'm1' }])
  })

  it('空 patch {} 合法：只刷新 savedAt', async () => {
    const clock = makeClock()
    const { store } = await makeStore({ now: clock.now })
    await store.patch({ currentPage: 'chat' })
    expect(await store.patch({})).toEqual({ ok: true })
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.savedAt).toBe(clock.iso(1))
    expect(snap.currentPage).toBe('chat')
  })

  it('patch 里的 version / savedAt 被忽略，由 store 强制维护', async () => {
    const clock = makeClock()
    const { store, file } = await makeStore({ now: clock.now })
    await store.patch({
      version: 99,
      savedAt: '1999-01-01T00:00:00.000Z',
      currentPage: 'wizard'
    } as Record<string, unknown>)
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.version).toBe(1)
    expect(snap.savedAt).toBe(clock.iso(0))
    const raw = await readRaw(file)
    expect(raw.version).toBe(1)
    expect(raw.savedAt).toBe(clock.iso(0))
    expect(raw.currentPage).toBe('wizard')
  })

  it('每次成功 patch 都更新 savedAt（单调递增）', async () => {
    const clock = makeClock()
    const { store } = await makeStore({ now: clock.now })
    await store.patch({ currentPage: 'a' })
    const first = (await store.load()) as SessionSnapshot
    await store.patch({ currentPage: 'b' })
    const second = (await store.load()) as SessionSnapshot
    expect(first.savedAt).toBe(clock.iso(0))
    expect(second.savedAt).toBe(clock.iso(1))
    expect(Date.parse(second.savedAt)).toBeGreaterThan(Date.parse(first.savedAt))
  })

  it('非法 patch（null / 数组 / 字符串 / 数字 / Date）返回 { ok:false, error } 且不改动旧文件', async () => {
    const { store, file } = await makeStore()
    await store.patch({ currentPage: 'chat', messages: [{ id: 'm1' }] })
    const before = await readFile(file, 'utf8')
    for (const bad of [null, [], 'x', 42, true, new Date(), undefined]) {
      const res = await store.patch(bad)
      expect(res.ok, String(bad)).toBe(false)
      expect(typeof res.error, String(bad)).toBe('string')
      expect(res.error!.length).toBeGreaterThan(0)
    }
    expect(await readFile(file, 'utf8')).toBe(before)
    expect((await store.load())?.messages).toEqual([{ id: 'm1' }])
  })
})

describe('损坏恢复', () => {
  it('损坏 JSON → load 返回 null，原文件被 rename 成 session-v1.corrupt-*.json 备份（内容保留）', async () => {
    const { store, dir, file } = await makeStore()
    const garbage = '{ this is not json'
    await writeFile(file, garbage, 'utf8')

    expect(await store.load()).toBeNull()
    const names = await readdir(dir)
    const backup = names.find((name) => name.startsWith('session-v1.corrupt-'))
    expect(backup, `备份文件应存在，实际目录: ${names.join(', ')}`).toBeTruthy()
    expect(await readFile(join(dir, backup!), 'utf8')).toBe(garbage)
    expect(names).not.toContain(SESSION_FILE_NAME)

    // 再次 load 不会抛；文件已不存在
    expect(await store.load()).toBeNull()

    // 之后 patch 可以重建全新会话
    expect(await store.patch({ currentPage: 'chat', messages: [{ id: 'm1' }] })).toEqual({ ok: true })
    expect((await store.load())?.currentPage).toBe('chat')
    // 备份仍在（不静默删除）
    expect(await readdir(dir)).toContain(backup)
  })

  it.each([
    ['JSON 数组', '[]'],
    ['JSON null', 'null'],
    ['JSON 字符串', '"hello"'],
    ['JSON 数字', '42'],
    ['JSON 布尔', 'true'],
    ['缺 savedAt', '{"version":1,"currentPage":"chat"}'],
    ['savedAt 非字符串', '{"version":1,"savedAt":123}'],
    ['不支持的 version', '{"version":2,"savedAt":"2026-01-01T00:00:00.000Z"}'],
    ['缺 version', '{"savedAt":"2026-01-01T00:00:00.000Z"}'],
    ['空文件', '']
  ])('结构不合法（%s）→ 备份后返回 null', async (_label, raw) => {
    const { store, dir, file } = await makeStore()
    await writeFile(file, raw, 'utf8')
    expect(await store.load()).toBeNull()
    const names = await readdir(dir)
    expect(names.some((name) => name.startsWith('session-v1.corrupt-'))).toBe(true)
    expect(names).not.toContain(SESSION_FILE_NAME)
  })

  it('损坏文件存在时 patch 会先备份旧文件，再写入只含本次 patch 的新快照', async () => {
    const { store, dir, file } = await makeStore()
    await writeFile(file, '{broken', 'utf8')
    const res = await store.patch({ currentPage: 'chat' })
    expect(res).toEqual({ ok: true })
    const names = await readdir(dir)
    expect(names.some((name) => name.startsWith('session-v1.corrupt-'))).toBe(true)
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.currentPage).toBe('chat')
    expect(snap.version).toBe(1)
    expect(snap.messages).toBeUndefined()
  })

  it('损坏备份文件名唯一（连续两次损坏不会互相覆盖）', async () => {
    const { store, dir, file } = await makeStore()
    await writeFile(file, '{broken-1', 'utf8')
    expect(await store.load()).toBeNull()
    await writeFile(file, '{broken-2', 'utf8')
    expect(await store.load()).toBeNull()
    const backups = (await readdir(dir)).filter((name) => name.startsWith('session-v1.corrupt-'))
    expect(backups).toHaveLength(2)
  })
})

describe('大小上限保护', () => {
  it('超限 patch 返回 { ok:false, error }，不写盘、旧文件保持有效、无 tmp 残留', async () => {
    const { store, dir, file } = await makeStore({ maxBytes: 400 })
    expect(await store.patch({ currentPage: 'chat', messages: [{ id: 'm1' }] })).toEqual({ ok: true })
    const before = await readFile(file, 'utf8')

    const res = await store.patch({ messages: [{ content: 'x'.repeat(2000) }] })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('过大')
    expect(res.error).toContain('本次未保存')

    expect(await readFile(file, 'utf8')).toBe(before)
    expect((await store.load())?.currentPage).toBe('chat')
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('边界：序列化后恰好/略低于上限可写；超过 1 字节即拒绝', async () => {
    const { store, file } = await makeStore({ maxBytes: 10_000 })
    await store.patch({ currentPage: 'chat' })
    const raw = await readFile(file, 'utf8')
    const bytes = Buffer.byteLength(raw, 'utf8')
    const tight = createSessionStore(join(await makeDir()), { maxBytes: bytes })
    expect((await tight.patch({ currentPage: 'chat' })).ok).toBe(true)
    const tooTight = createSessionStore(join(await makeDir()), { maxBytes: bytes - 1 })
    const rejected = await tooTight.patch({ currentPage: 'chat' })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('过大')
  })

  it('load 遇到超上限文件：备份为 session-v1.oversize-*.json 并返回 null（不整体读入）', async () => {
    const { store, dir, file } = await makeStore({ maxBytes: 200 })
    const big = JSON.stringify({
      version: 1,
      savedAt: '2026-01-01T00:00:00.000Z',
      messages: [{ content: 'x'.repeat(500) }]
    })
    expect(big.length).toBeGreaterThan(200)
    await writeFile(file, big, 'utf8')

    expect(await store.load()).toBeNull()
    const names = await readdir(dir)
    const backup = names.find((name) => name.startsWith('session-v1.oversize-'))
    expect(backup).toBeTruthy()
    expect(await readFile(join(dir, backup!), 'utf8')).toBe(big)
    expect(names).not.toContain(SESSION_FILE_NAME)
  })

  it('写失败（存储路径不可用）返回 { ok:false, error }，不抛异常', async () => {
    const base = await makeDir()
    const blocker = join(base, 'blocker')
    await writeFile(blocker, 'not a directory', 'utf8')
    const store = createSessionStore(join(blocker, 'sub'))
    const res = await store.patch({ currentPage: 'chat' })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('会话保存失败')
    // load 仍容错返回 null
    expect(await store.load()).toBeNull()
  })
})

describe('原子写 / 临时文件', () => {
  it('正常 patch 后目录中只有 session-v1.json（无 .tmp 残留）', async () => {
    const { store, dir } = await makeStore()
    for (let i = 0; i < 5; i++) {
      expect((await store.patch({ currentPage: `p${i}`, messages: [{ id: `m${i}` }] })).ok).toBe(true)
    }
    const names = await readdir(dir)
    expect(names).toEqual([SESSION_FILE_NAME])
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.currentPage).toBe('p4')
    expect(snap.messages).toEqual([{ id: 'm4' }])
  })

  it('并发 patch 期间 load 只看到完整快照（不会读到半截 JSON）', async () => {
    const { store } = await makeStore()
    await store.patch({ currentPage: 'init', messages: [{ id: 'm-init', content: 'hello' }] })
    const ops: Array<Promise<unknown>> = []
    for (let i = 0; i < 15; i++) {
      ops.push(store.patch({ currentPage: `p${i}`, messages: [{ id: `m-${i}`, content: 'x'.repeat(100) }] }))
      if (i % 3 === 0) ops.push(store.load())
    }
    const results = await Promise.all(ops)
    const loaded = results.filter((r): r is SessionSnapshot => Boolean(r) && typeof r === 'object' && 'version' in (r as object))
    for (const snap of loaded) {
      expect(snap.version).toBe(1)
      expect(typeof snap.savedAt).toBe('string')
      expect(Array.isArray(snap.messages)).toBe(true)
      expect((snap.messages as Array<{ id: string }>)[0].id).toMatch(/^m-/)
    }
    const final = (await store.load()) as SessionSnapshot
    expect(final.currentPage).toBe('p14')
  })
})

describe('并发 patch 不丢更新（串行队列）', () => {
  it('30 个并发 patch 写不同顶层键：全部保留（无队列会互相覆盖）', async () => {
    const { store } = await makeStore()
    const count = 30
    const results = await Promise.all(
      Array.from({ length: count }, (_, i) => store.patch({ [`k${i}`]: i, messages: [{ id: `m${i}` }] }))
    )
    expect(results.every((r) => r.ok)).toBe(true)
    const snap = (await store.load()) as SessionSnapshot
    for (let i = 0; i < count; i++) {
      expect(snap[`k${i}`], `k${i} 应保留`).toBe(i)
    }
    // 队列按调用顺序执行：最后一次 patch 的 messages 生效
    expect(snap.messages).toEqual([{ id: `m${count - 1}` }])
  })

  it('并发 patch + load + patch 混合：顺序一致、最终状态完整', async () => {
    const { store } = await makeStore()
    const ops: Array<Promise<unknown>> = []
    for (let i = 0; i < 20; i++) {
      ops.push(store.patch({ [`x${i}`]: i }))
      if (i === 5 || i === 12) ops.push(store.load())
    }
    await Promise.all(ops)
    const snap = (await store.load()) as SessionSnapshot
    for (let i = 0; i < 20; i++) expect(snap[`x${i}`]).toBe(i)
  })

  it('同一键并发写：后入队的值胜出（顺序确定，不出现半旧半新）', async () => {
    const { store } = await makeStore()
    await Promise.all([
      store.patch({ currentPage: 'first', messages: [{ id: 'a' }] }),
      store.patch({ currentPage: 'second', messages: [{ id: 'b' }] }),
      store.patch({ currentPage: 'third', messages: [{ id: 'c' }] })
    ])
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.currentPage).toBe('third')
    expect(snap.messages).toEqual([{ id: 'c' }])
  })
})

describe('敏感字段剔除（API Key 不入会话文件）', () => {
  it('patch 中顶层 / 嵌套 / 数组内对象的敏感键全部剔除，安全字段保留', async () => {
    const { store, file } = await makeStore()
    const res = await store.patch({
      currentPage: 'chat',
      apiKey: 'sk-top-secret',
      api_key: 'sk-underscore-secret',
      APIKEY: 'sk-upper-secret',
      secret: 'top-secret-value',
      password: 'p@ssw0rd',
      clientSecret: 'client-secret-value',
      accessToken: 'access-token-value',
      refresh_token: 'refresh-token-value',
      authorization: 'Bearer abc.def.ghi',
      privateKey: 'private-key-value',
      nested: {
        apiKey: 'sk-nested-secret',
        keep: 1,
        deeper: [{ password: 'nested-password', keep: true }, 'plain-string']
      },
      messages: [
        {
          id: 'm1',
          content: 'hello',
          metadata: { apiKey: 'sk-in-message', safeMeta: 'ok' },
          token: 'keep-me-token'
        }
      ],
      // 合法字段名里含 "sensitive" 不应被误删（正则只匹配 secret，不匹配 sensitive）
      modelSharingPolicy: { mode: 'summary_only', previewRows: 0, sensitiveColumns: ['name', 'phone'] },
      sensitiveColumns: ['name'],
      monkey: 'keep-me'
    })
    expect(res).toEqual({ ok: true })

    const rawText = await readFile(file, 'utf8')
    for (const leaked of [
      'sk-top-secret',
      'sk-underscore-secret',
      'sk-upper-secret',
      'top-secret-value',
      'p@ssw0rd',
      'client-secret-value',
      'access-token-value',
      'refresh-token-value',
      'Bearer abc.def.ghi',
      'private-key-value',
      'sk-nested-secret',
      'nested-password',
      'sk-in-message',
      '"apiKey"',
      '"api_key"',
      '"APIKEY"',
      '"password"',
      '"secret"',
      '"authorization"'
    ]) {
      expect(rawText, `不应写入/残留：${leaked}`).not.toContain(leaked)
    }

    const snap = (await store.load()) as SessionSnapshot & Record<string, unknown>
    expect(snap).not.toHaveProperty('apiKey')
    expect(snap).not.toHaveProperty('api_key')
    expect(snap).not.toHaveProperty('APIKEY')
    expect(snap).not.toHaveProperty('secret')
    expect(snap).not.toHaveProperty('password')
    expect(snap).not.toHaveProperty('clientSecret')
    expect(snap).not.toHaveProperty('accessToken')
    expect(snap).not.toHaveProperty('refresh_token')
    expect(snap).not.toHaveProperty('authorization')
    expect(snap).not.toHaveProperty('privateKey')

    // 安全字段保留
    expect(snap.currentPage).toBe('chat')
    expect(snap.nested).toEqual({ keep: 1, deeper: [{ keep: true }, 'plain-string'] })
    expect(snap.messages).toEqual([
      { id: 'm1', content: 'hello', metadata: { safeMeta: 'ok' }, token: 'keep-me-token' }
    ])
    expect(snap.modelSharingPolicy).toEqual({
      mode: 'summary_only',
      previewRows: 0,
      sensitiveColumns: ['name', 'phone']
    })
    expect(snap.sensitiveColumns).toEqual(['name'])
    expect(snap.monkey).toBe('keep-me')
  })

  it('旧文件里已含敏感字段：load 时剔除（只读不改文件）；下一次 patch 后磁盘上也不再保留', async () => {
    const { store, file } = await makeStore()
    const legacy = {
      version: 1,
      savedAt: '2026-01-01T00:00:00.000Z',
      currentPage: 'chat',
      apiKey: 'sk-existing-top',
      api_key: 'sk-existing-top-2',
      messages: [
        {
          id: 'm1',
          content: 'hi',
          apiKey: 'sk-existing-message',
          meta: { password: 'existing-password', ok: true }
        }
      ],
      dataset: { name: 'd.csv', fingerprint: 'fp' }
    }
    await writeFile(file, JSON.stringify(legacy), 'utf8')

    const snap = await store.load()
    expect(snap).not.toBeNull()
    expect(snap).not.toHaveProperty('apiKey')
    expect(snap).not.toHaveProperty('api_key')
    expect(snap?.messages).toEqual([{ id: 'm1', content: 'hi', meta: { ok: true } }])
    expect(snap?.currentPage).toBe('chat')
    expect(snap?.dataset).toEqual({ name: 'd.csv', fingerprint: 'fp' })
    // load 是只读：原文件（含敏感字段）此时尚未被改写
    expect(await readFile(file, 'utf8')).toContain('sk-existing-top')

    // 下一次 patch：以剔除后的快照为基线重写 → 旧密钥不再落盘
    expect(await store.patch({ currentPage: 'wizard' })).toEqual({ ok: true })
    const after = await readFile(file, 'utf8')
    expect(after).not.toContain('sk-existing-top')
    expect(after).not.toContain('sk-existing-message')
    expect(after).not.toContain('existing-password')
    expect((await store.load())?.currentPage).toBe('wizard')
  })

  it('__proto__ 键被丢弃，不污染原型', async () => {
    const { store, file } = await makeStore()
    // JSON.parse 会创建自有属性 __proto__（对象字面量则不会）
    const patch = JSON.parse('{"currentPage":"chat","__proto__":{"polluted":true},"ok":1}') as Record<string, unknown>
    expect(await store.patch(patch)).toEqual({ ok: true })
    const rawText = await readFile(file, 'utf8')
    expect(rawText).not.toContain('__proto__')
    expect(rawText).not.toContain('polluted')
    const snap = (await store.load()) as SessionSnapshot
    expect(snap.currentPage).toBe('chat')
    expect(snap.ok).toBe(1)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(snap, '__proto__')).toBe(false)
  })
})

describe('clear', () => {
  it('清空后文件删除、load 返回 null；重复 clear 仍返回 ok；目录中无残留', async () => {
    const { store, dir, file } = await makeStore()
    await store.patch({ currentPage: 'chat', messages: [{ id: 'm1' }] })
    expect(await store.clear()).toEqual({ ok: true })
    expect(await store.load()).toBeNull()
    expect(await readdir(dir)).toEqual([])
    // 再次 clear（ENOENT）幂等
    expect(await store.clear()).toEqual({ ok: true })
    // 不存在的目录
    const missingStore = createSessionStore(join(await makeDir(), 'never-created'))
    expect(await missingStore.clear()).toEqual({ ok: true })
    // 确认文件路径确实不存在
    await expect(readFile(file, 'utf8')).rejects.toThrow()
  })

  it('clear 只删主文件，不删损坏备份 / 不删其它文件', async () => {
    const { store, dir, file } = await makeStore()
    await writeFile(join(dir, 'other.txt'), 'keep', 'utf8')
    await writeFile(file, '{broken', 'utf8')
    expect(await store.load()).toBeNull() // 产生 corrupt 备份
    await store.patch({ currentPage: 'chat' })
    expect(await store.clear()).toEqual({ ok: true })
    const names = await readdir(dir)
    expect(names).toContain('other.txt')
    expect(names.some((name) => name.startsWith('session-v1.corrupt-'))).toBe(true)
    expect(names).not.toContain(SESSION_FILE_NAME)
  })
})
