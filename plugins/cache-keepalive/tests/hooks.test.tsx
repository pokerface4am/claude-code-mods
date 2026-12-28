import { describe, expect, mock, test } from 'claude-code/testing'
import type { ModelForkResult, On } from 'claude-code'

const M = 60_000
const T0 = 1_000_000_000

type Fork = ModelForkResult

/**
 * How a main-thread request ends beneath the mod: `answer` a whole response; `silent` the step
 * returns with nothing from the API (no stop reason, no usage); `broken` it throws before any
 * piece; `cut` one piece of text arrives and then it throws. A retry marker cannot be played
 * here: the test kit refuses an `engine` chunk the engine did not stream.
 */
type Reply = 'answer' | 'silent' | 'broken' | 'cut'

type World = {
  reply: Reply
  /** How long after the request goes out the first piece of a `cut` reply arrives. */
  firstPieceAfterMs: number
  forks: { at: number; prompt: string }[]
  logs: string[]
  status: (string | undefined)[]
  registered: { name: string; description?: string; immediate?: true }[]
  clock: ReturnType<typeof mock.clock>
  answer: () => Fork
  env: Record<string, string | undefined>
  /** What the settings files hold, merged: the engine's own answer to settings.read. */
  settings: Record<string, unknown>
  /** The session the process holds; a swap changes it with no session.start. */
  sid: string
}

/** The language a test runs in; without either, the mod is on `auto`. */
const ZH = { options: { language: 'zh' } }
const EN = { options: { language: 'en' } }
const ZH_AUTO = { options: { language: 'zh', autoArm: true } }
const EN_KEEP_IDLE = { options: { language: 'en', disableIdleCompaction: false } }

const ZERO = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const warm = (): Fork => ({ isAnswered: true, text: '.', usage: { ...ZERO, input_tokens: 20, output_tokens: 1, cache_read_input_tokens: 100_000 } })
const cold = (): Fork => ({ isAnswered: true, text: '.', usage: { ...ZERO, output_tokens: 1, cache_creation_input_tokens: 90_000 } })
const failing = (): Fork => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded' as const, usage: ZERO })

function world(on: On, env: Record<string, string | undefined> = {}, kept: Record<string, unknown> = {}): World {
  const w: World = { reply: 'answer', firstPieceAfterMs: 0, forks: [], logs: [], status: [], registered: [], clock: undefined as unknown as ReturnType<typeof mock.clock>, answer: warm, env, settings: {}, sid: 's1' }
  w.clock = mock.clock(on, { now: T0 })
  // The store outlives the process: `kept` is what an earlier run of the mod left in it.
  mock.store(on, kept)
  on('session.id', () => ({ value: w.sid }))
  // A swap is the engine's own to make; the test moves the session and lets the mod hear of it.
  on('session.load', () => ({ skip: 'the test kit swaps no conversation' }))
  on('env.get', ($, e) => ({ value: w.env[e.name] }))
  on('settings.read', () => ({ value: w.settings }))
  on('command.register', ($, e) => (w.registered.push(e), { value: { command: e.name } }))
  on('ui.status', ($, e) => (w.status.push(e.text), { value: undefined }))
  on('ui.log', ($, e) => (w.logs.push(e.text), { value: undefined }))
  on('model.fork', ($, e) => (w.forks.push({ at: w.clock.now(), prompt: e.prompt }), { value: w.answer() }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('turn.step', async function* ($, e) {
    const nothing = { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null }
    switch (w.reply) {
      case 'silent':
        return nothing
      case 'broken':
        throw new Error('connection lost')
      case 'cut':
        if (w.firstPieceAfterMs > 0) await w.clock.advance(w.firstPieceAfterMs)
        yield { kind: 'text' as const, index: 0, text: 'The answer st' }
        throw new Error('interrupted')
      default:
        return { turnId: e.turnId, index: e.index, answer: '.', toolUses: [], stopReason: 'end_turn' as const, usage: null }
    }
  })
  return w
}

const advance = (w: World, ms: number) => w.clock.advance(ms)

async function keepalive($: any, args: string): Promise<string> {
  const r = await $.command.run({ command: 'keepalive', args, origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 120 } })
  return String(r.text ?? '')
}

let turns = 0

/**
 * A main-thread turn: one request at its start, the turn ending `lengthMs` later for `reason`.
 * A request that throws beneath (`w.reply` broken or cut) ends the reading there, as the engine's would.
 */
async function turn($: any, w: World, lengthMs = 0, agentId?: string, reason: 'answer' | 'aborted' | 'error' = 'answer'): Promise<void> {
  const turnId = `t${++turns}`
  await $.turn.start({ text: 'hi', turnId, ...(agentId ? { agentId } : {}) })
  const s = $.turn.step({ turnId, index: 0, model: 'm', messageCount: 1, ...(agentId ? { agentId } : {}) })
  try {
    let n = await s.next()
    while (!n.done) n = await s.next()
  } catch {
    // the request failed beneath; the turn ends below with the reason the test gave
  }
  if (lengthMs > 0) await advance(w, lengthMs)
  await $.turn.complete({ answer: 'ok', durationMs: lengthMs, isAborted: reason === 'aborted', turnId, reason, ...(agentId ? { agentId } : {}) })
}

/** A main-thread turn whose one request did not end in an answer: see Reply. */
async function failedTurn($: any, w: World, reply: Exclude<Reply, 'answer'>, reason: 'aborted' | 'error'): Promise<void> {
  w.reply = reply
  await turn($, w, 0, undefined, reason)
  w.reply = 'answer'
}

const start = ($: any) => $.session.start({ cwd: '/x', surface: 'terminal', isInteractive: true })

/** The conversation is swapped for another session's, as a resume or another mod's switch does it: an end, then the load. */
async function swapTo($: any, w: World, id: string): Promise<void> {
  await $.session.end({ reason: 'resume', sessionId: w.sid, resume: { id: w.sid } })
  w.sid = id
  await $.session.load({ id })
}
const last = <T,>(xs: T[]): T | undefined => xs[xs.length - 1]

describe('cache-keepalive hooks', () => {
  test('off by default: a finished turn and an hour of silence ping nothing', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    expect(w.registered.map(r => r.name)).toEqual(['keepalive'])
    expect(w.registered[0]!.immediate).toBe(true)
    await turn($, w)
    await advance(w, 70 * M)
    expect(w.forks.length).toBe(0)
    expect(last(w.status)).toBe(undefined)
  })

  test('/keepalive 2: pings at 50 and 100 minutes after the last request, then stops', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    const armed = await keepalive($, '2')
    expect(armed).toBe('keepalive 已开启 0/2 · 等第一轮结束')
    await turn($, w)
    expect(last(w.status)).toBe('keepalive 0/2 · 50m 后续命')
    await advance(w, 49 * M)
    expect(w.forks.length).toBe(0)
    expect(last(w.status)).toBe('keepalive 0/2 · 1m 后续命')
    await advance(w, 1 * M)
    expect(w.forks.length).toBe(1)
    expect(w.forks[0]!.at).toBe(T0 + 50 * M)
    expect(w.forks[0]!.prompt).toContain('single period')
    expect(last(w.logs)).toBe('keepalive 1/2：已续命，cache 命中 100k/100k tokens（100%），输出 1 tokens')
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(2)
    expect(w.forks[1]!.at).toBe(T0 + 100 * M)
    expect(last(w.status)).toBe('keepalive 2/2 · 已用完')
    await advance(w, 120 * M)
    expect(w.forks.length).toBe(2)
    expect(await keepalive($, '')).toContain('次数已用完')
  })

  test('the timer anchors on the request, not on the end of a long turn', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await turn($, w, 20 * M)
    expect(last(w.status)).toBe('keepalive 0/1 · 30m 后续命')
    await advance(w, 30 * M)
    expect(w.forks.length).toBe(1)
    expect(w.forks[0]!.at).toBe(T0 + 50 * M)
  })

  test('a real turn resets the count; a subagent turn does not', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(last(w.status)).toBe('keepalive 1/1 · 已用完')
    await turn($, w, 0, 'agent-1')
    expect(last(w.status)).toBe('keepalive 1/1 · 已用完')
    await turn($, w)
    expect(last(w.status)).toBe('keepalive 0/1 · 50m 后续命')
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(2)
  })

  test('+N raises the cap after it is spent; N sets it and keeps the count', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(await keepalive($, '+1')).toBe('keepalive 已开启 1/2 · 50m 后续命')
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(2)
    expect(await keepalive($, '5')).toBe('keepalive 已开启 2/5 · 50m 后续命')
    expect(await keepalive($, '2')).toBe('keepalive 已开启 2/2 · 已用完')
  })

  test('a turn starting cancels the pending ping; /keepalive off cancels it too', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '3')
    await turn($, w)
    await advance(w, 40 * M)
    await $.turn.start({ text: 'back', turnId: 'long' })
    expect(last(w.status)).toBe('keepalive 0/3 · 等本轮结束')
    await advance(w, 30 * M)
    expect(w.forks.length).toBe(0)
    await $.turn.complete({ answer: 'ok', durationMs: 0, isAborted: false, turnId: 'long', reason: 'answer' })
    await advance(w, 10 * M)
    expect(await keepalive($, 'off')).toBe('keepalive 已关闭')
    expect(last(w.status)).toBe(undefined)
    await advance(w, 60 * M)
    expect(w.forks.length).toBe(0)
  })

  test('armed past the TTL it does not ping a cache that is already gone', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await turn($, w)
    await advance(w, 65 * M)
    expect(await keepalive($, '2')).toBe('keepalive 已开启 0/2 · cache 已过期')
    await advance(w, 60 * M)
    expect(w.forks.length).toBe(0)
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
  })

  test('a failed ping counts, retries after 5 minutes, and a success re-anchors', ZH, async ($, on) => {
    const w = world(on)
    w.answer = failing
    await start($)
    await keepalive($, '3')
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(last(w.logs)).toContain('api-error 529')
    expect(last(w.status)).toBe('keepalive 1/3 · 5m 后续命')
    w.answer = warm
    await advance(w, 5 * M)
    expect(w.forks.length).toBe(2)
    expect(last(w.status)).toBe('keepalive 2/3 · 50m 后续命')
    await advance(w, 50 * M)
    expect(w.forks[2]!.at).toBe(T0 + 105 * M)
  })

  test('nothing to fork (after /clear) switches it off', ZH, async ($, on) => {
    const w = world(on)
    w.answer = () => ({ isAnswered: false, reason: 'nothing-to-fork' })
    await start($)
    await keepalive($, '3')
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(last(w.status)).toBe(undefined)
    expect(await keepalive($, '')).toContain('关闭中')
  })

  test('a cold ping (cache already gone) switches it off instead of re-writing the cache each time', ZH, async ($, on) => {
    const w = world(on)
    w.answer = cold
    await start($)
    await keepalive($, '3')
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(w.logs).toContain('keepalive 1/3：cache 未命中（0%），只读到 0/90k tokens；这次请求写入 90k、未走 cache 的输入 0、输出 1 tokens')
    expect(last(w.logs)).toContain('已关闭')
    expect(last(w.status)).toBe(undefined)
    await advance(w, 100 * M)
    expect(w.forks.length).toBe(1)
  })

  // The timer's anchor is the last request a response came back to. One that went out and got
  // nothing did not touch the cache, so a ping timed from it lands on a cache already gone.
  for (const [reply, reason] of [['silent', 'aborted'], ['broken', 'error']] as const) {
    test(`a request that gets nothing back (${reply}) leaves the anchor where it was`, ZH, async ($, on) => {
      const w = world(on)
      await start($)
      await keepalive($, '1')
      await turn($, w)
      await advance(w, 32 * M)
      await failedTurn($, w, reply, reason)
      expect(last(w.status)).toBe('keepalive 0/1 · 18m 后续命')
      await advance(w, 18 * M)
      expect(w.forks.length).toBe(1)
      expect(w.forks[0]!.at).toBe(T0 + 50 * M)
      expect(last(w.logs)).toContain('已续命')
    })
  }

  test('a reply cut short after it began anchors on the moment its request went out', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await turn($, w)
    await advance(w, 40 * M)
    w.firstPieceAfterMs = 2 * M
    await failedTurn($, w, 'cut', 'aborted')
    expect(last(w.status)).toBe('keepalive 0/1 · 48m 后续命')
    await advance(w, 48 * M)
    expect(w.forks.length).toBe(1)
    expect(w.forks[0]!.at).toBe(T0 + 90 * M)
  })

  test('past the TTL, a request that gets nothing back does not bring the timer back; a reply that began does', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await turn($, w)
    await advance(w, 70 * M)
    expect(await keepalive($, '2')).toBe('keepalive 已开启 0/2 · cache 已过期')
    await failedTurn($, w, 'silent', 'aborted')
    expect(last(w.status)).toBe('keepalive 0/2 · cache 已过期')
    await advance(w, 60 * M)
    expect(w.forks.length).toBe(0)
    await failedTurn($, w, 'cut', 'aborted')
    expect(last(w.status)).toBe('keepalive 0/2 · 50m 后续命')
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(w.forks[0]!.at).toBe(T0 + 180 * M)
  })

  test('a first turn that ends without an answer leaves nothing to keep alive', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await failedTurn($, w, 'silent', 'aborted')
    expect(last(w.status)).toBe('keepalive 0/1 · 等第一轮结束')
    await advance(w, 70 * M)
    expect(w.forks.length).toBe(0)
    await turn($, w)
    expect(last(w.status)).toBe('keepalive 0/1 · 50m 后续命')
  })

  test('an answered turn whose requests the mod did not see still anchors, at its end', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await $.turn.start({ text: 'hi', turnId: 'unseen' })
    await advance(w, 3 * M)
    await $.turn.complete({ answer: 'ok', durationMs: 3 * M, isAborted: false, turnId: 'unseen', reason: 'answer' })
    expect(last(w.status)).toBe('keepalive 0/1 · 50m 后续命')
    await advance(w, 50 * M)
    expect(w.forks[0]!.at).toBe(T0 + 53 * M)
  })

  test('only the latest /keepalive output row is drawn; older ones collapse; errors and other commands stay', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    const t1 = await keepalive($, '3')
    const row = (id: string, text: string, command = 'keepalive', isErrored = false) =>
      $.ui.mount({ plugin: 'cache-keepalive', surface: 'terminal', component: 'CommandOutput', requestId: id, props: { command, args: '', text, isErrored } })
    const a = await row('a', `cache-keepalive: ${t1}`)
    expect((await a.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    const t2 = await keepalive($, '+1')
    expect(t2).not.toBe(t1)
    expect(await a.drawn()).toMatchObject({ type: 'Box', props: { display: 'none' } })
    const b = await row('b', `cache-keepalive: ${t2}`)
    expect((await b.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    const err = await row('err', 'boom', 'keepalive', true)
    expect((await err.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    const other = await row('o', 'keepalive 已开启 0/3 · 等第一轮结束', 'budget')
    expect((await other.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    for (const ui of [a, b, err, other]) await ui.unmount()
    void w
  })

  test('bad arguments print the usage', ZH, async ($, on) => {
    world(on)
    await start($)
    expect(await keepalive($, 'lots')).toContain('/keepalive +N')
  })
})

describe('cache-keepalive arming by itself', () => {
  test('autoArm: a new session is armed with the default max and pings that many times', ZH_AUTO, async ($, on) => {
    const w = world(on)
    await start($)
    expect(last(w.status)).toBe('keepalive 0/3 · 等第一轮结束')
    await advance(w, 120 * M)
    expect(w.forks.length).toBe(0)
    const t0 = w.clock.now()
    await turn($, w)
    await advance(w, 400 * M)
    expect(w.forks.map(f => f.at - t0)).toEqual([50 * M, 100 * M, 150 * M])
    expect(last(w.status)).toBe('keepalive 3/3 · 已用完')
  })

  test('autoArm: a -p run is never armed', ZH_AUTO, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/x', surface: null, isInteractive: false })
    await turn($, w)
    await advance(w, 70 * M)
    expect(w.forks.length).toBe(0)
    expect(last(w.status)).toBe(undefined)
  })

  test('autoArm: off stays off when the mod is loaded again, and so does a cap set by hand', ZH_AUTO, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, 'off')
    await start($)
    await turn($, w)
    await advance(w, 70 * M)
    expect(w.forks.length).toBe(0)
    expect(last(w.status)).toBe(undefined)
    await keepalive($, '7')
    await start($)
    expect(last(w.status)).toContain('keepalive 0/7')
  })

  test('autoArm: after /clear, which fires no session.start, the next turn is kept warm too', ZH_AUTO, async ($, on) => {
    const w = world(on)
    await start($)
    await turn($, w)
    await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as any)
    await advance(w, 60 * M)
    expect(w.forks.length).toBe(0)
    await turn($, w)
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
  })
})

describe('cache-keepalive across sessions', () => {
  test('a cap set by hand is its session\'s: another session swapped in takes its own, and it is back with its session', ZH_AUTO, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '7')
    expect(last(w.status)).toContain('keepalive 0/7')
    // another session, never set: the arming by itself, not the 7 of the session left
    await swapTo($, w, 's2')
    expect(last(w.status)).toBe('keepalive 0/3 · 等第一轮结束')
    await keepalive($, 'off')
    expect(last(w.status)).toBe(undefined)
    await swapTo($, w, 's1')
    expect(last(w.status)).toBe('keepalive 0/7 · 等第一轮结束')
    // off was that session's too: coming back does not arm it again
    await swapTo($, w, 's2')
    expect(last(w.status)).toBe(undefined)
  })

  test('after a swap nothing is pinged until a turn of the conversation swapped in has run', ZH_AUTO, async ($, on) => {
    const w = world(on)
    await start($)
    await turn($, w)
    await advance(w, 30 * M)
    // 20 minutes before the ping that was due for the session left
    await swapTo($, w, 's2')
    await advance(w, 180 * M)
    expect(w.forks.length).toBe(0)
    const t0 = w.clock.now()
    await turn($, w)
    await advance(w, 60 * M)
    expect(w.forks.map(f => f.at - t0)).toEqual([50 * M])
  })

  test('a spent count is the idle stretch\'s, not the session\'s: back in a session, its cap is whole again', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '1')
    await turn($, w)
    await advance(w, 60 * M)
    expect(last(w.status)).toBe('keepalive 1/1 · 已用完')
    await swapTo($, w, 's2')
    expect(last(w.status)).toBe(undefined)
    await swapTo($, w, 's1')
    expect(last(w.status)).toBe('keepalive 0/1 · 等第一轮结束')
  })

  test('what was set for a session is still its when the process is gone and the session is resumed', ZH_AUTO, async ($, on) => {
    const w = world(on, {}, { 'plan:s1': { max: 7, updatedAt: T0 - 5 * 24 * 60 * M }, 'plan:s9': { max: 0, updatedAt: T0 - 5 * 24 * 60 * M } })
    await start($)
    expect(last(w.status)).toBe('keepalive 0/7 · 等第一轮结束')
    // a session the person switched it off for stays off, armed by itself or not
    await swapTo($, w, 's9')
    expect(last(w.status)).toBe(undefined)
  })

  test('a rewind or a refused swap leaves the same session: its plan and its anchor stand', ZH, async ($, on) => {
    const w = world(on)
    await start($)
    await keepalive($, '2')
    const t0 = w.clock.now()
    await turn($, w)
    await $.session.load({ id: 's1' })
    await advance(w, 50 * M)
    expect(w.forks.map(f => f.at - t0)).toEqual([50 * M])
  })
})

describe('cache-keepalive language', () => {
  test('English: arming, the status line, a ping and the exhausted state', EN, async ($, on) => {
    const w = world(on)
    await start($)
    expect(w.registered[0]!.description).toBe('Keep the prompt cache warm while away: /keepalive N, +N, off')
    expect(await keepalive($, '1')).toBe('keepalive on 0/1 · waiting for the first turn')
    await turn($, w)
    expect(last(w.status)).toBe('keepalive 0/1 · next ping in 50m')
    await advance(w, 50 * M)
    expect(w.forks.length).toBe(1)
    expect(last(w.logs)).toBe('keepalive 1/1: cache kept warm, 100k/100k tokens read from cache (100%), 1 output token')
    expect(last(w.status)).toBe('keepalive 1/1 · used up')
    expect(await keepalive($, '')).toContain('All pings are used')
    expect(await keepalive($, 'lots')).toContain(`Can't read "lots"`)
    expect(await keepalive($, 'off')).toBe('keepalive off')
  })

  test('English: a cold ping and a failed ping say so', EN, async ($, on) => {
    const w = world(on)
    w.answer = failing
    await start($)
    await keepalive($, '3')
    await turn($, w)
    await advance(w, 50 * M)
    expect(last(w.logs)).toBe('keepalive 1/3: ping failed (api-error 529 overloaded), retrying in 5 min')
    w.answer = cold
    await advance(w, 5 * M)
    expect(w.logs.some(l => l.includes('cache miss (0%)'))).toBe(true)
    expect(last(w.logs)).toContain('the cache was already gone, so keepalive is off')
    expect(last(w.status)).toBe(undefined)
  })

  test('auto: a zh locale gives Chinese', async ($, on) => {
    const w = world(on, { LANG: 'zh_CN.UTF-8' })
    await start($)
    expect(w.registered[0]!.description).toContain('离开时')
    expect(await keepalive($, '2')).toBe('keepalive 已开启 0/2 · 等第一轮结束')
  })

  test('auto: no locale at all (Windows) gives English', async ($, on) => {
    world(on)
    await start($)
    expect(await keepalive($, '2')).toBe('keepalive on 0/2 · waiting for the first turn')
  })
})

/**
 * A plugin loaded above the one under test (the builtin tier sits above the user tier), standing
 * for any other reader of the settings: its reads pass down through the mod's settings.read hook. `/probe` answers the merged settings as
 * JSON, `/probe user` one source as loaded.
 */
const PROBE = {
  name: 'probe',
  tier: 'builtin' as const,
  register(on: On) {
    on('command.run', { command: 'probe' }, async ($, e) => ({
      text: JSON.stringify(e.args === '' ? await $.settings.read() : await $.settings.read({ source: 'user' })),
    }))
  },
}

async function probe($: any, args = ''): Promise<Record<string, unknown>> {
  const r = await $.command.run({ command: 'probe', args, origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 120 } })
  return JSON.parse(String(r.text))
}

describe('cache-keepalive and idle compaction', () => {
  test('by default every other reader sees idle compaction as off, and no file is written', { ...EN, plugins: [PROBE] }, async ($, on) => {
    const w = world(on)
    w.settings = { model: 'opus' }
    await start($)
    expect(await probe($)).toEqual({ model: 'opus', idleCompaction: false })
    // The engine's own answer still holds no such key: the mod rewrote the read, not the file.
    expect(w.settings).toEqual({ model: 'opus' })
  })

  test('a read of one source, as loaded, is left alone', { ...EN, plugins: [PROBE] }, async ($, on) => {
    const w = world(on)
    w.settings = { model: 'opus' }
    await start($)
    expect(await probe($, 'user')).toEqual({ model: 'opus' })
  })

  test('with disableIdleCompaction off the settings stand', { ...EN_KEEP_IDLE, plugins: [PROBE] }, async ($, on) => {
    const w = world(on)
    w.settings = { model: 'opus' }
    await start($)
    expect(await probe($)).toEqual({ model: 'opus' })
  })

  test('/keepalive ends with how idle compaction reads: off by default', EN, async ($, on) => {
    world(on)
    await start($)
    expect((await keepalive($, '')).split('\n').at(-1)).toBe('Idle compaction is off: an idle conversation is not replaced by a summary.')
    expect((await keepalive($, '2')).includes('Idle compaction')).toBe(false)
  })

  test('/keepalive warns when idle compaction is on: the option is off, or a settings file says true', EN_KEEP_IDLE, async ($, on) => {
    world(on)
    await start($)
    expect((await keepalive($, '')).split('\n').at(-1)).toContain('Idle compaction is on')
  })

  test('a value written in the settings wins over the default', EN, async ($, on) => {
    const w = world(on)
    w.settings = { idleCompaction: true }
    await start($)
    expect((await keepalive($, '')).split('\n').at(-1)).toContain('Idle compaction is on')
    w.settings = { idleCompaction: false }
    expect((await keepalive($, '')).split('\n').at(-1)).toContain('Idle compaction is off')
  })

  test('Chinese: the same last line', ZH, async ($, on) => {
    world(on)
    await start($)
    expect((await keepalive($, '')).split('\n').at(-1)).toBe('idle compaction 已关闭：对话闲置时不会被压成摘要。')
  })
})
