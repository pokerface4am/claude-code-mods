import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { parseBoard } from '../hooks/core'
import type { Board } from '../types'

const T0 = 1_700_000_000_000
const HOME = '/home/u/.claude'
const ROOT = `${HOME}/session-todo`
const BOARD = `${ROOT}/board.json`

type File = { text: string; mtimeMs: number; version: number }

/** One spelling per path: the test kit hands a hook the path as this machine resolves it (a drive, backslashes). */
const norm = (path: string): string => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

/** The machine beneath the mod: files in memory, one session at a time, and what the mod asked of the engine. */
type World = {
  files: Map<string, File>
  clock: ReturnType<typeof mock.clock>
  sessionId: string
  /** Turns the model answered in this session. */
  turns: number
  /** Slash commands run in this session: each counts as a prompt sent, and leaves no answer. */
  commands: number
  cwd: string
  opened: { id: string; focus?: true }[]
  /** Whether the board's pane is open now, as the engine records it. */
  isUp: boolean
  closes: number
  /** Whether the engine has a /cd command, and the folders it was asked to move the window to. */
  hasCd: boolean
  cds: string[]
  loads: string[]
  copies: string[]
  platform: 'linux' | 'windows'
  /** Every command the mod ran, and whether running one does what it is for. */
  runs: string[][]
  isTouchWorking: boolean
  /** False: no surface places panes, as in a headless run. */
  isPaneDrawn: boolean
  put: (path: string, text: string) => void
  get: (path: string) => File | undefined
  drop: (path: string) => void
}

const ZH = { options: { language: 'zh' } }

const slug = (cwd: string): string => cwd.replace(/\//g, '-')
const transcriptOf = (cwd: string, id: string): string => `${HOME}/projects/${slug(cwd)}/${id}.jsonl`

function world(on: On): World {
  let version = 1
  const w: World = {
    files: new Map(),
    clock: undefined as unknown as ReturnType<typeof mock.clock>,
    sessionId: 's1',
    turns: 1,
    commands: 0,
    cwd: '/work/a',
    opened: [],
    isUp: false,
    closes: 0,
    hasCd: false,
    cds: [],
    loads: [],
    copies: [],
    platform: 'linux',
    runs: [],
    isTouchWorking: true,
    isPaneDrawn: true,
    put: (path, text) => void w.files.set(norm(path), { text, mtimeMs: w.clock.now(), version: ++version }),
    get: path => w.files.get(norm(path)),
    drop: path => void w.files.delete(norm(path)),
  }
  w.clock = mock.clock(on, { now: T0 })
  w.put(transcriptOf('/work/a', 's1'), 'transcript of s1')

  on('env.get', () => ({ value: undefined }))
  on('settings.read', () => ({ value: {} }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  // A swap is the engine's own to make: a test can watch one asked for and decline it, never
  // answer `{ id }`. The session the process runs is moved here, as the swap would move it.
  on('session.load', ($, e) => {
    w.loads.push(e.id ?? '')
    w.sessionId = e.id ?? w.sessionId
    return { skip: 'the test kit swaps no conversation' }
  })
  on('command.list', () => ({ value: w.hasCd ? [{ name: 'cd', description: 'Move to another folder', source: 'builtin' as const }] : [] }))
  on('command.run', { command: 'cd' }, ($, e) => {
    w.cds.push(e.args)
    w.cwd = e.args
    return { text: `Moved to ${e.args}` }
  })
  on('session.id', () => ({ value: w.sessionId }))
  on('session.turns', () => ({ value: w.turns + w.commands }))
  // A slash command is a user row and a prompt sent; only a real turn leaves an assistant row.
  on('session.messages', () => ({
    value: [
      ...Array.from({ length: w.commands }, () => ({ role: 'user' as const, text: '<command-name>/todo</command-name>', toolUses: [] })),
      ...Array.from({ length: w.turns }, () => ({ role: 'assistant' as const, text: 'ok', toolUses: [] })),
    ],
  }))
  on('session.cwd', () => ({ value: w.cwd }))
  on('session.info', () => ({ value: { transcriptPath: transcriptOf(w.cwd, w.sessionId), platform: w.platform, isHosted: false } }))
  on('ui.open', ($, e) => {
    w.opened.push(e)
    w.isUp = w.isPaneDrawn
    return { value: w.isPaneDrawn ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'no-surface' } }
  })
  on('ui.close', () => {
    w.isUp = false
    w.closes += 1
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: w.isUp ? [{ id: 'session-todo', title: '备忘录', isShown: true, isFocused: false, isPlaced: true }] : [],
  }))
  on('ui.copy', ($, e) => (w.copies.push(e.text), { value: { isCopied: true as const } }))

  on('fs.exists', ($, e) => ({ value: w.get(e.path) !== undefined }))
  on('fs.stat', ($, e) => {
    const file = w.get(e.path)
    if (file === undefined) throw new Error(`stat ${e.path} failed: ENOENT`)
    return { value: { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false, version: file.version } }
  })
  on('fs.read', ($, e) => {
    const file = w.get(e.path)
    if (file === undefined) throw new Error(`read ${e.path} failed: ENOENT`)
    return { value: file.text }
  })
  on('fs.write', ($, e) => {
    if (e.ifVersion === undefined) {
      w.put(e.path, e.text)
      return { value: undefined }
    }
    const stands = w.get(e.path)?.version ?? 0
    if (stands !== e.ifVersion) return { value: { isSet: false, version: stands } }
    w.put(e.path, e.text)
    return { value: { isSet: true, version: w.get(e.path)!.version } }
  })
  on('fs.remove', ($, e) => {
    w.drop(e.path)
    return { value: undefined }
  })
  // A copy keeps its source's modification time.
  on('fs.copy', ($, e) => {
    const file = w.get(e.from)
    if (file === undefined) throw new Error(`copy ${e.from} failed: ENOENT`)
    w.files.set(norm(e.to), { ...file, version: ++version })
    return { value: undefined }
  })
  // the one command the mod runs: a file dated now, named last on Linux, in the environment on Windows
  on('process.run', ($, e) => {
    w.runs.push([...e.argv])
    const file = w.get(e.init?.env?.SESSION_TODO_FILE ?? e.argv.at(-1)!)
    if (w.isTouchWorking && file !== undefined) file.mtimeMs = w.clock.now()
    return { value: { exitCode: w.isTouchWorking ? 0 : 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.list', ($, e) => {
    const dir = `${norm(e.path)}/`
    return {
      value: [...w.files]
        .filter(([path]) => path.startsWith(dir))
        .map(([path, file]) => ({ name: path.slice(dir.length), kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false })),
    }
  })
  return w
}

const start = ($: any, w: World) => $.session.start({ cwd: w.cwd, surface: 'terminal', isInteractive: true })

async function todo($: any, args: string): Promise<string> {
  const r = await $.command.run({ command: 'todo', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  return String(r.text ?? '')
}

const MONTH_MS = 31 * 86_400_000

/** A month on: the cleanup has taken a session's transcript, and its backup is as old as that was. */
function cleanUp(w: World, id: string): void {
  w.get(`${ROOT}/sessions/${id}.jsonl`)!.mtimeMs = w.clock.now() - MONTH_MS
  w.drop(transcriptOf('/work/a', id))
}

const boardOf = (w: World): Board => parseBoard(w.get(BOARD)!.text)
const titles = (w: World): string => boardOf(w).cards.map(c => c.title).join(',')

const PANE = {
  plugin: 'session-todo',
  component: 'Pane',
  requestId: 'session-todo',
  surface: 'terminal',
  props: { title: '备忘录', isFocused: true, bodyColumns: 44, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const BAND = {
  plugin: 'session-todo',
  component: 'AbovePrompt',
  requestId: 'band',
  surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

/** Another session of the same machine starts working: this process becomes it. */
function become(w: World, id: string, cwd = w.cwd, turns = 1): void {
  w.sessionId = id
  w.cwd = cwd
  w.turns = turns
  w.commands = 0
  if (turns > 0) w.put(transcriptOf(cwd, id), `transcript of ${id}`)
}

describe('session-todo hooks', () => {
  test('/todo add links the session it is typed in, once, and backs its transcript up', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    expect(await todo($, 'add 重构解析器')).toBe('已添加「重构解析器」，并关联了当前 session')
    const first = boardOf(w).cards[0]!
    expect(first.status).toBe('doing')
    expect(first.project).toBe('/work/a')
    expect(first.sessions.map(s => s.id)).toEqual(['s1'])
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)?.text).toBe('transcript of s1')

    // working on that topic, another one comes to mind: it takes no session
    expect(await todo($, 'add 周报 模板')).toBe('已添加「周报 模板」')
    expect(titles(w)).toBe('周报 模板,重构解析器')
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)
    expect(boardOf(w).cards[0]!.status).toBe('todo')
  })

  test('a session that has sent nothing yet is not linked: it has no transcript to come back to', ZH, async ($, on) => {
    const w = world(on)
    become(w, 's0', '/work/a', 0)
    await start($, w)
    expect(await todo($, 'add 一个想法')).toBe('已添加「一个想法」')
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)
    // that command was a prompt sent, and still no conversation: a second idea is not linked either
    w.commands = 1
    expect(await todo($, 'add 又一个想法')).toBe('已添加「又一个想法」')
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)
    expect(await todo($, 'add')).toContain('/todo add 标题')
  })

  test('/todo opens the pane on its field; typing a title there adds a card', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    expect(await todo($, '')).toBe('')
    expect(w.opened[0]).toMatchObject({ id: 'session-todo', focus: true })

    const ui = await $.ui.mount(PANE)
    expect((await ui.find({ key: 'new' }))?.props.autoFocus).toBe(true)
    await ui.input({ key: 'new', text: '博客 草稿' })
    const card = boardOf(w).cards[0]!
    expect(card.title).toBe('博客 草稿')
    expect((await ui.find({ key: `card:${card.id}` }))?.text).toContain('博客 草稿')
    expect((await ui.find({ key: 'new' }))?.props.value).toBe('')
    await ui.unmount()
  })

  test('a /todo line typed in the pane\'s field is taken as the command, not kept as a topic of that name', ZH, async ($, on) => {
    const w = world(on)
    become(w, 's0', '/work/a', 0)
    await start($, w)
    await todo($, '')
    const ui = await $.ui.mount(PANE)
    await ui.input({ key: 'new', text: '/todo add 真正的标题' })
    expect(titles(w)).toBe('真正的标题')
    await ui.input({ key: 'new', text: '/todo doctor' })
    await ui.input({ key: 'new', text: '/todo' })
    expect(titles(w)).toBe('真正的标题')
    // a title that only opens with the command's name is a title
    await ui.input({ key: 'new', text: '/todo 改版' })
    expect(titles(w)).toBe('/todo 改版,真正的标题')
    await ui.input({ key: 'new', text: '/todo close' })
    expect(w.closes).toBe(1)
    expect(titles(w)).toBe('/todo 改版,真正的标题')
    await ui.unmount()
  })

  test('a card opens to its details; what is typed there is saved on Enter, and quietly while typing', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })

    await ui.input({ key: `next:${id}`, text: '先写提纲\n再补例子' })
    expect(boardOf(w).cards[0]!.next).toBe('先写提纲\n再补例子')

    // typed and left there: two seconds later the file has it
    await ui.input({ key: `progress:${id}`, text: '初稿写完了', kind: 'change' })
    expect(boardOf(w).cards[0]!.progress).toBe('')
    await w.clock.advance(2000)
    expect(boardOf(w).cards[0]!.progress).toBe('初稿写完了')

    await ui.press({ key: 'status:done' })
    expect(boardOf(w).cards[0]!.status).toBe('done')
    // a done card leaves the list for a section that opens on a press
    await ui.press({ key: 'back' })
    expect((await ui.find({ key: 'done' }))?.text).toBe('[+] 已完成 1')
    expect(await ui.find({ key: `card:${id}` })).toBeUndefined()
    await ui.press({ key: 'done' })
    expect((await ui.find({ key: 'done' }))?.text).toBe('[-] 已完成 1')
    await ui.press({ key: `card:${id}` })
    await ui.input({ key: `title:${id}`, text: '  新标题  ' })
    expect(boardOf(w).cards[0]!.title).toBe('新标题')
    await ui.unmount()

    // the line above the prompt names the topic and its next step
    const band = await $.ui.mount(BAND)
    expect((await band.find({ key: 'open' }))?.text).toBe('▸ 新标题')
    expect((await band.find({ type: 'Text', text: /下一步/ }))?.text).toBe('  下一步: 先写提纲')
    await band.unmount()
  })

  test('a press on the line above the prompt opens the pane on the card, and a second press closes it', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const band = await $.ui.mount(BAND)
    // closed: the topic's row alone is the target, what comes next is plain text under it
    const closed = await band.find({ key: 'open' })
    expect(closed?.text).toBe('▸ 主题')
    expect((await band.find({ type: 'Text', text: /下一步/ }))?.text).toBe('  下一步：还没写')

    await band.press({ key: 'open' })
    expect(w.opened).toHaveLength(1)
    // open: both rows are the target, so a pointer left on the topic's old row still presses it
    // after the band rose a row; and it is as wide as before
    const open = await band.find({ key: 'open' })
    expect(open?.text).toContain('▾ 主题')
    expect(open?.text).toContain('下一步：还没写')
    expect(JSON.stringify(open?.children)).toContain('"width":48')
    expect(JSON.stringify(closed?.children)).toContain('"width":48')
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ key: `next:${id}` })).toBeDefined()
    await ui.unmount()

    await band.press({ key: 'open' })
    expect(w.closes).toBe(1)
    expect((await band.find({ key: 'open' }))?.text).toBe('▸ 主题')

    // opened by /todo, it closes the same way
    await todo($, '')
    expect((await band.find({ key: 'open' }))?.text).toContain('▾ 主题')
    await band.press({ key: 'open' })
    expect(w.closes).toBe(2)
    await band.unmount()
  })

  test('dragging a grip reorders the list, and Up and Down do the same from a card', ZH, async ($, on) => {
    const w = world(on)
    become(w, 's0', '/work/a', 0)
    await start($, w)
    for (const title of ['C', 'B', 'A']) await todo($, `add ${title}`)
    expect(titles(w)).toBe('A,B,C')

    const ui = await $.ui.mount(PANE)
    // a card is two rows tall: the third card's rows are 4 and 5
    await ui.pointer({ type: 'down', x: 0, y: 0, button: 'left' })
    await ui.pointer({ type: 'move', x: 0, y: 3, button: 'left' })
    await ui.pointer({ type: 'move', x: 0, y: 5, button: 'left' })
    await ui.pointer({ type: 'up', x: 0, y: 5, button: 'left' })
    expect(titles(w)).toBe('B,C,A')

    // a press and release within one card's two rows moves nothing
    await ui.pointer({ type: 'down', x: 0, y: 2, button: 'left' })
    await ui.pointer({ type: 'move', x: 0, y: 3, button: 'left' })
    await ui.pointer({ type: 'up', x: 0, y: 3, button: 'left' })
    expect(titles(w)).toBe('B,C,A')

    // From a card the list is not on screen: the card draws the stretch of it around itself.
    const a = boardOf(w).cards[2]!.id
    await ui.press({ key: `card:${a}` })
    const wheel = async () => {
      const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      const from = texts.findIndex(text => text.startsWith('顺序（'))
      return texts.slice(from, from + 4)
    }
    expect(await wheel()).toEqual(['顺序（只看 a，共 3 张）', '   1  B', '   2  C', ' ▸ 3  A '])
    // at the end there is nowhere down to go: the button stays in its place and does nothing
    expect(await ui.find({ key: 'down' })).toBeDefined()
    await ui.press({ key: 'down' })
    expect(titles(w)).toBe('B,C,A')
    await ui.press({ key: 'up' })
    expect(titles(w)).toBe('B,A,C')
    expect(await wheel()).toEqual(['顺序（只看 a，共 3 张）', '   1  B', ' ▸ 2  A ', '   3  C'])
    await ui.press({ key: 'up' })
    expect(titles(w)).toBe('A,B,C')
    expect(await wheel()).toEqual(['顺序（只看 a，共 3 张）', ' ▸ 1  A ', '   2  B', '   3  C'])
    await ui.press({ key: 'up' })
    expect(titles(w)).toBe('A,B,C')
    await ui.press({ key: 'down' })
    await ui.press({ key: 'down' })
    expect(titles(w)).toBe('B,C,A')
    await ui.unmount()
  })

  test('Go swaps to a session of this project, restoring its transcript when the cleanup took it', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id

    // a month later, in a new session: the engine has deleted s1's transcript
    become(w, 's2')
    w.drop(transcriptOf('/work/a', 's1'))
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    expect(await ui.find({ key: 'link' })).toBeDefined()
    await ui.press({ key: 'go:s1' })
    expect(w.get(transcriptOf('/work/a', 's1'))?.text).toBe('transcript of s1')
    expect(w.loads).toEqual(['s1'])
    // now in s1 itself: nothing to go to, and no need to link
    expect(await ui.find({ key: 'go:s1' })).toBeUndefined()
    expect(await ui.find({ key: 'link' })).toBeUndefined()
    await ui.unmount()
  })

  test('a session of another project is not swapped to: its resume command is copied', ZH, async ($, on) => {
    const w = world(on)
    become(w, 'sb', '/work/b')
    await start($, w)
    await todo($, 'add 别的项目的主题')
    const id = boardOf(w).cards[0]!.id

    // another window, started in another project
    become(w, 's2', '/work/a')
    await start($, w)
    const ui = await $.ui.mount(PANE)
    // the list shows this project's cards only, until asked for all
    expect(await ui.find({ key: `card:${id}` })).toBeUndefined()
    expect((await ui.find({ key: 'scope:here' }))?.text).toBe('(*) 只看 a')
    expect((await ui.find({ key: 'scope:all' }))?.text).toBe('( ) 全部项目')
    await ui.press({ key: 'scope:all' })
    expect((await ui.find({ key: 'scope:all' }))?.text).toBe('(*) 全部项目')
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'go:sb' })
    expect(w.loads).toEqual([])
    expect(w.copies).toEqual(['cd "/work/b"; claude --resume sb'])
    await ui.unmount()
  })

  test('with /cd, a session of another project is come back to in this window: a blank conversation first, so the one left is not moved', ZH, async ($, on) => {
    const w = world(on)
    w.hasCd = true
    become(w, 'sb', '/work/b')
    await start($, w)
    await todo($, 'add 别的项目的主题')
    const id = boardOf(w).cards[0]!.id

    become(w, 's2', '/work/a')
    await start($, w)
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'scope:all' })
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'go:sb' })
    // The kit swaps no conversation, so this stops at the first step, which is what is checked:
    // the blank conversation is asked for before any /cd, and nothing is moved when it is refused.
    expect(w.loads).toEqual([''])
    expect(w.cds).toEqual([])
    expect(w.copies).toEqual([])
    expect((await ui.find({ type: 'Text', text: /没能切过去/ }))?.text).toContain('没能切过去')
    await ui.unmount()
  })

  test('a linked session the person moved with /cd is followed: the card points at its new place', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    expect(boardOf(w).cards[0]!.sessions[0]!.project).toBe('/work/a')

    // /cd moves the window, and the transcript with it, to another project's folder
    w.cwd = '/work/c'
    w.put(transcriptOf('/work/c', 's1'), 'transcript of s1, moved')
    w.drop(transcriptOf('/work/a', 's1'))
    await w.clock.advance(5000)
    const moved = boardOf(w).cards[0]!.sessions[0]!
    expect(moved.project).toBe('/work/c')
    expect(norm(moved.transcriptPath)).toBe(transcriptOf('/work/c', 's1'))
  })

  test('a card shows its sessions by name, with their folders, the one this window is in set apart', ZH, async ($, on) => {
    const w = world(on)
    w.put(transcriptOf('/work/a', 's1'), ['{"type":"user","message":{"content":"第一句话"}}', '{"type":"ai-title","aiTitle":"自动起的标题"}'].join('\n'))
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    // linked with the name it had then
    expect(boardOf(w).cards[0]!.sessions[0]!.name).toBe('自动起的标题')

    // a second session of another project joins the card; the first is renamed meanwhile
    become(w, 's2', '/work/long/path/to/some-long-named-repo')
    w.put(transcriptOf('/work/long/path/to/some-long-named-repo', 's2'), '{"type":"user","message":{"content":"hi"}}')
    w.put(transcriptOf('/work/a', 's1'), ['{"type":"ai-title","aiTitle":"自动起的标题"}', '{"type":"custom-title","customTitle":"我改的名字"}'].join('\n'))
    await start($, w)
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'scope:all' })
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'link' })
    const [first, second] = boardOf(w).cards[0]!.sessions
    expect(first!.name).toBe('我改的名字')
    expect(second!.name).toBe('hi')

    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text)
    expect(texts).toContain('我改的名字')
    expect(texts.some(text => text.startsWith('/work/a · '))).toBe(true)
    // this window's session: a mark before its name, and the end of its long folder kept
    expect(texts.some(text => text.includes(' 当前 ') && text.includes('hi'))).toBe(true)
    expect(texts.some(text => text.startsWith('…') && text.includes('some-long-named-repo · '))).toBe(true)
    await ui.press({ key: 'back' })

    // in the list the card says how many projects it spans, not just the one it was made in
    expect((await ui.find({ key: `card:${id}` }))?.text).toContain('a 等 2 个项目 · 2 个 session')
    await ui.unmount()
  })

  test('a window\'s name is never taken for the session\'s: one with no title is called by its first prompt', ZH, async ($, on) => {
    const w = world(on)
    // s1 has a title of its own; s2 has none, only what was typed in it
    w.put(transcriptOf('/work/a', 's1'), ['{"type":"user","message":{"content":"第一句"}}', '{"type":"ai-title","aiTitle":"有名字的那个"}'].join('\n'))
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    become(w, 's2')
    w.put(transcriptOf('/work/a', 's2'), '{"type":"user","message":{"content":"hi"}}')
    // The window was swapped from s1 to s2 and goes on calling itself what it was called: that is
    // what the engine's register says of the process that now has s2 open.
    w.put(`${HOME}/sessions/777.json`, JSON.stringify({ pid: 777, sessionId: 's2', cwd: '/work/a', name: '有名字的那个', nameSource: 'auto' }))
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'link' })
    expect(boardOf(w).cards[0]!.sessions.map(s => s.name)).toEqual(['有名字的那个', 'hi'])

    // a wrong name a card already holds for it is put right the next time the card is opened
    const wrong = boardOf(w)
    wrong.cards[0]!.sessions[1]!.name = '有名字的那个'
    await w.clock.advance(1000)
    w.put(BOARD, JSON.stringify(wrong))
    await w.clock.advance(5000)
    await ui.press({ key: 'back' })
    await ui.press({ key: `card:${id}` })
    expect(boardOf(w).cards[0]!.sessions.map(s => s.name)).toEqual(['有名字的那个', 'hi'])
    // and once it is renamed, that is its name
    w.put(transcriptOf('/work/a', 's2'), ['{"type":"user","message":{"content":"hi"}}', '{"type":"custom-title","customTitle":"named"}'].join('\n'))
    await ui.press({ key: 'back' })
    await ui.press({ key: `card:${id}` })
    expect(boardOf(w).cards[0]!.sessions[1]!.name).toBe('named')
    await ui.unmount()
  })

  test('a session open in another window is gone to only on a second press', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    become(w, 's2')
    // the engine's register: another process has s1 open
    w.put(`${HOME}/sessions/4242.json`, JSON.stringify({ pid: 4242, sessionId: 's1', cwd: '/work/a', name: '那个窗口的名字' }))
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    expect((await ui.findAll({ type: 'Text' })).some(found => found.text.includes('别处开着'))).toBe(true)

    await ui.press({ key: 'go:s1' })
    expect(w.loads).toEqual([])
    expect((await ui.findAll({ type: 'Text' })).some(found => found.text.includes('正在另一个窗口里开着'))).toBe(true)
    await ui.press({ key: 'go:s1' })
    expect(w.loads).toEqual(['s1'])
    await ui.unmount()
  })

  test('linking, unlinking and deleting keep the backups in step', ZH, async ($, on) => {
    const w = world(on)
    become(w, 's0', '/work/a', 0)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })

    // nothing to link while the session has sent nothing
    await ui.press({ key: 'link' })
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)

    become(w, 's3')
    await ui.press({ key: 'link' })
    expect(boardOf(w).cards[0]!.sessions.map(s => s.id)).toEqual(['s3'])
    expect((w.get(`${ROOT}/sessions/s3.jsonl`) !== undefined)).toBe(true)

    await ui.press({ key: 'unlink:s3' })
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)
    expect((w.get(`${ROOT}/sessions/s3.jsonl`) !== undefined)).toBe(false)

    await ui.press({ key: 'link' })
    await ui.press({ key: 'delete' })
    expect(boardOf(w).cards).toHaveLength(1)
    await ui.press({ key: 'delete-no' })
    await ui.press({ key: 'delete' })
    await ui.press({ key: 'delete-yes' })
    expect(boardOf(w).cards).toHaveLength(0)
    expect((w.get(`${ROOT}/sessions/s3.jsonl`) !== undefined)).toBe(false)
    await ui.unmount()
  })

  test('letting go of a session the cleanup already took puts its transcript back first', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    become(w, 's2')
    w.drop(transcriptOf('/work/a', 's1'))
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'unlink:s1' })
    // the only copy was the backup: it is back where the engine keeps transcripts, not gone
    expect(w.get(transcriptOf('/work/a', 's1'))?.text).toBe('transcript of s1')
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)).toBeUndefined()
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)
    await ui.unmount()
  })

  for (const platform of ['linux', 'windows'] as const) {
    test(`a transcript put back is dated now, so the next cleanup leaves it (${platform})`, ZH, async ($, on) => {
      const w = world(on)
      w.platform = platform
      await start($, w)
      await todo($, 'add 主题')
      const id = boardOf(w).cards[0]!.id
      become(w, 's2')
      cleanUp(w, 's1')
      const ui = await $.ui.mount(PANE)
      await ui.press({ key: `card:${id}` })
      await ui.press({ key: 'unlink:s1' })
      expect(w.get(transcriptOf('/work/a', 's1'))?.mtimeMs).toBe(w.clock.now())
      expect(w.get(`${ROOT}/sessions/s1.jsonl`)).toBeUndefined()
      expect(w.runs).toHaveLength(1)
      expect(w.runs[0]![0]).toBe(platform === 'windows' ? 'powershell.exe' : 'touch')
      await ui.unmount()
    })
  }

  test('where a transcript cannot be dated anew, letting go keeps the backup', ZH, async ($, on) => {
    const w = world(on)
    w.isTouchWorking = false
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    become(w, 's2')
    cleanUp(w, 's1')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'delete' })
    await ui.press({ key: 'delete-yes' })
    expect(boardOf(w).cards).toHaveLength(0)
    expect(w.get(transcriptOf('/work/a', 's1'))?.text).toBe('transcript of s1')
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)?.text).toBe('transcript of s1')
    await ui.unmount()
  })

  test('going back to a session the cleanup took dates its transcript now', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    become(w, 's2')
    cleanUp(w, 's1')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'go:s1' })
    expect(w.get(transcriptOf('/work/a', 's1'))?.mtimeMs).toBe(w.clock.now())
    expect(w.loads).toEqual(['s1'])
    await ui.unmount()
  })

  test('letting go of a session whose transcript stands runs no command', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'unlink:s1' })
    expect(w.runs).toEqual([])
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)).toBeUndefined()
    await ui.unmount()
  })

  test('a transcript path that is not the engine\'s own is never restored to', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const edited = boardOf(w)
    edited.cards[0]!.sessions[0]!.transcriptPath = '/somewhere/else/s1.jsonl'
    // from another session: the one a card names is corrected while the window is in it
    become(w, 's2')
    await w.clock.advance(1000)
    w.put(BOARD, JSON.stringify(edited))
    await w.clock.advance(5000)
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${edited.cards[0]!.id}` })
    await ui.press({ key: 'go:s1' })
    expect(w.get('/somewhere/else/s1.jsonl')).toBeUndefined()
    expect(w.loads).toEqual([])
    // nor is an old file standing there dated anew when the session is let go
    w.put('/somewhere/else/s1.jsonl', 'not a transcript')
    w.get('/somewhere/else/s1.jsonl')!.mtimeMs = w.clock.now() - MONTH_MS
    await ui.press({ key: 'unlink:s1' })
    expect(w.runs).toEqual([])
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)?.text).toBe('transcript of s1')
    await ui.unmount()
  })

  test('a linked session is copied again when it ends, and when any session starts after it grew', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    await w.clock.advance(60_000)
    w.put(transcriptOf('/work/a', 's1'), 'transcript of s1, longer')
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)?.text).toBe('transcript of s1, longer')

    // it grew again and the window was closed with no end: the next session's start catches up
    await w.clock.advance(60_000)
    w.put(transcriptOf('/work/a', 's1'), 'transcript of s1, longer still')
    become(w, 's2')
    await start($, w)
    await w.clock.advance(0)
    expect(w.get(`${ROOT}/sessions/s1.jsonl`)?.text).toBe('transcript of s1, longer still')
  })

  test('what another session writes to the board shows here within a few seconds', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 这边加的')
    const ui = await $.ui.mount(PANE)

    const theirs = boardOf(w)
    theirs.cards.unshift({ ...theirs.cards[0]!, id: 'theirs', title: '另一个窗口加的', sessions: [] })
    await w.clock.advance(1000)
    w.put(BOARD, JSON.stringify(theirs))
    expect(await ui.find({ key: 'card:theirs' })).toBeUndefined()
    await w.clock.advance(5000)
    expect((await ui.find({ key: 'card:theirs' }))?.text).toContain('另一个窗口加的')

    // and a write here is made on top of theirs, not over it
    await todo($, 'add 这边又加的')
    expect(titles(w)).toBe('这边又加的,另一个窗口加的,这边加的')
    await ui.unmount()
  })

  test('after the conversation is swapped for another session the board is read from disk again', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const ui = await $.ui.mount(PANE)

    // the person resumes another session in this window; meanwhile the file holds one card more
    const theirs = boardOf(w)
    theirs.cards.unshift({ ...theirs.cards[0]!, id: 'theirs', title: '切换前别处加的', sessions: [] })
    await w.clock.advance(1000)
    w.put(BOARD, JSON.stringify(theirs))
    become(w, 's2')
    await $.session.load({ id: 's2' })
    // no wait for the poll: the swap itself reads the file
    expect((await ui.find({ key: 'card:theirs' }))?.text).toContain('切换前别处加的')
    await ui.unmount()
  })

  test('a board.json that cannot be read is left as it is', ZH, async ($, on) => {
    const w = world(on)
    w.put(BOARD, '{"cards": [ {"id": "a", "title": "half writ')
    const started = start($, w)
    await w.clock.advance(1000)
    await started
    const adding = todo($, 'add 主题')
    await w.clock.advance(1000)
    expect(await adding).toContain('出错了')
    expect(w.get(BOARD)!.text).toBe('{"cards": [ {"id": "a", "title": "half writ')
  })

  test('with no pane to draw, /todo answers the board as text', ZH, async ($, on) => {
    const w = world(on)
    w.isPaneDrawn = false
    await start($, w)
    expect(await todo($, '')).toBe('备忘录是空的。/todo add 标题 加一条。')
    await todo($, 'add 主题')
    expect(await todo($, '')).toBe('备忘录\n> 主题 · 刚刚')
  })
})
