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
  /**
   * The folder the session belongs to, when that is not where it stands: its transcript is kept
   * under this one. Null: it stands in the folder it belongs to.
   */
  home: string | null
  opened: { id: string; focus?: true }[]
  /** The elements the mod sent the ring to, by key. */
  rings: string[]
  /** Whether the board's pane is open now, as the engine records it, and whether it holds the keyboard. */
  isUp: boolean
  hasKeys: boolean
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
    home: null,
    opened: [],
    rings: [],
    isUp: false,
    hasKeys: false,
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
  on('session.info', () => ({ value: { transcriptPath: transcriptOf(w.home ?? w.cwd, w.sessionId), platform: w.platform, isHosted: false } }))
  // The ring lands where it is sent. The mod's own `$.ui.focus` carries the mod's name, so this
  // hears every plugin's.
  on('ui.focus', { plugin: '*' }, ($, e) => {
    if (typeof e.element === 'string') w.rings.push(e.element)
    return {}
  })
  on('ui.open', ($, e) => {
    w.opened.push(e)
    w.isUp = w.isPaneDrawn
    if (e.focus === true) w.hasKeys = w.isPaneDrawn
    return { value: w.isPaneDrawn ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'no-surface' } }
  })
  on('ui.close', () => {
    w.isUp = false
    w.hasKeys = false
    w.closes += 1
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: w.isUp ? [{ id: 'session-todo', title: '备忘录', isShown: true, isFocused: w.hasKeys, isPlaced: true }] : [],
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

/**
 * The key a card's field is drawn under now. A field is drawn as a new element after each Enter
 * in it (`next:<card>`, then `next:<card>~1`), so a test asks for the key before it types again.
 */
async function fieldKey(ui: { findAll: (query: { type: string }) => Promise<{ key?: unknown }[]> }, name: string, id: string): Promise<string> {
  const keys = (await ui.findAll({ type: 'Input' })).map(input => String(input.key))
  return keys.find(key => key === `${name}:${id}` || key.startsWith(`${name}:${id}~`)) ?? ''
}

/**
 * Presses a note's text, which makes it the field to type in, and answers that field's key. At
 * rest the terminal draws a note as its text, whole, and no field.
 */
async function into(
  ui: { press: (target: { key: string }) => Promise<unknown>; findAll: (query: { type: string }) => Promise<{ key?: unknown }[]> },
  name: string,
  id: string,
): Promise<string> {
  await ui.press({ key: `show:${name}:${id}` })
  return fieldKey(ui, name, id)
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
  w.home = null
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

    await ui.input({ key: await into(ui, 'next', id), text: '先写提纲\n再补例子' })
    expect(boardOf(w).cards[0]!.next).toBe('先写提纲\n再补例子')

    // typed and left there: two seconds later the file has it
    await ui.input({ key: await into(ui, 'progress', id), text: '初稿写完了', kind: 'change' })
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
    // (the pane is up: a press on a note had it take the keyboard)
    expect((await band.find({ key: 'open' }))?.text).toContain('▾ 新标题')
    expect((await band.find({ type: 'Text', text: /下一步/ }))?.text).toBe('  下一步: 先写提纲')
    await band.unmount()
  })

  test('what a card is for is written on the card, and is empty until then', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    expect(boardOf(w).cards[0]!.purpose).toBe('')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    // the notes come as a card is read: what it is, what for, where it stands, what next
    expect((await ui.findAll({ type: 'Input' })).map(found => found.key)).toEqual([`title:${id}`])
    const notes = (await ui.findAll({ type: 'Button' })).map(found => String(found.key)).filter(key => key.startsWith('show:'))
    expect(notes).toEqual([`show:purpose:${id}`, `show:progress:${id}`, `show:next:${id}`])
    // an empty one says what it is for, and a press on that makes it the field
    expect((await ui.find({ key: `show:purpose:${id}` }))?.text).toBe('这张卡片是为了什么')
    expect(await into(ui, 'purpose', id)).toBe(`purpose:${id}`)
    expect((await ui.find({ key: `purpose:${id}` }))?.props.value).toBe('')

    await ui.input({ key: `purpose:${id}`, text: '给下个月的分享准备材料' })
    expect(boardOf(w).cards[0]!.purpose).toBe('给下个月的分享准备材料')
    // typed and left there, it is saved as the other notes are
    await ui.input({ key: await fieldKey(ui, 'purpose', id), text: '改了主意', kind: 'change' })
    expect(boardOf(w).cards[0]!.purpose).toBe('给下个月的分享准备材料')
    await w.clock.advance(2000)
    expect(boardOf(w).cards[0]!.purpose).toBe('改了主意')
    await ui.unmount()
  })

  test('a note at rest is its text, whole; a press on it makes it the terminal\'s field of one line; elsewhere it is a field of several rows', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    const shown = async (name: string) => await ui.find({ key: `show:${name}:${id}` })
    const props = async (name: string) => (await ui.find({ key: await fieldKey(ui, name, id) }))?.props ?? {}
    // The ring moves as it does on a click or a Tab: the event names the element taking it. (The
    // kit raises `ui.focus` with the call's own arguments, which name it `key`.)
    const ring = (key: string) => $.ui.focus({ requestId: 'session-todo', key, element: key } as never)

    // empty and at rest: no field, a line to press
    expect((await shown('progress'))?.text).toBe('（空着，点这里写）')
    expect(await fieldKey(ui, 'progress', id)).toBe('')

    // A press on it. The pane did not hold the keyboard: it takes it first, since a press reaches
    // a button in a pane without the keys and the ring can be sent only within one that has them.
    expect(w.hasKeys).toBe(false)
    await ui.press({ key: `show:progress:${id}` })
    expect(w.opened.at(-1)).toMatchObject({ id: 'session-todo', focus: true })
    expect(w.rings.at(-1)).toBe(`progress:${id}`)
    // Now it is a field of one line: no rows are set, it wraps and grows by itself, and beside it
    // the terminal draws one mark for Enter and no word (not the long hint of a field of several
    // rows, which takes half the width).
    expect(await shown('progress')).toBeUndefined()
    expect('rows' in (await props('progress'))).toBe(false)
    expect((await props('progress')).submitLabel).toBe('')
    // The pane is 44 cells across, 41 of them a field's, in a Box of that width.
    const holders = (await ui.findAll({ type: 'Box' })).filter(box => box.props?.width === 41 && (box.children?.[0] as { type?: unknown } | undefined)?.type === 'Input')
    expect(holders).toHaveLength(1)
    const long = '这是一段用来测试换行的文字它要足够长才能占满好几行所以多写些'
    await ui.input({ key: `progress:${id}`, text: long, kind: 'change' })
    expect((await props('progress')).value).toBe(long)

    // A press on another note, in a pane that holds the keyboard: nothing more is asked of the
    // pane, and the note left is its text again.
    const opens = w.opened.length
    await ui.press({ key: `show:next:${id}` })
    expect(w.opened).toHaveLength(opens)
    expect((await shown('progress'))?.text).toBe(long)
    expect(await fieldKey(ui, 'progress', id)).toBe('')

    // However long a note is, and however its lines were broken, at rest all of it is drawn: the
    // terminal wraps the text itself, and no count of rows made here can come out short. A paste
    // brings the terminal's own line breaks, which are kept as one kind.
    const pasted = `第一段 with some words\r\r第二段\r\n第三段${'很长'.repeat(400)}结尾`
    const kept = `第一段 with some words\n\n第二段\n第三段${'很长'.repeat(400)}结尾`
    await ui.input({ key: `next:${id}`, text: pasted, kind: 'change' })
    await ring('back')
    expect((await shown('next'))?.text).toBe(kept)
    expect(await ui.find({ type: 'Text', text: /内容比这里放得下的多/ })).toBeUndefined()
    await w.clock.advance(2000)
    expect(boardOf(w).cards[0]!.next).toBe(kept)

    // Esc hands the keys back to the prompt and the ring stays where it was: the note is at rest all the same
    await ui.press({ key: `show:progress:${id}` })
    expect('rows' in (await props('progress'))).toBe(false)
    await ui.unmount()
    const idle = await $.ui.mount({ ...PANE, props: { ...PANE.props, isFocused: false } })
    expect((await idle.find({ key: `show:progress:${id}` }))?.text).toBe(long)
    expect(await fieldKey(idle, 'progress', id)).toBe('')
    await idle.unmount()
    // and with the keys given back to the pane, it is still at rest until it is pressed
    const back = await $.ui.mount(PANE)
    expect(await fieldKey(back, 'progress', id)).toBe('')
    await back.unmount()

    // another surface draws a field of its own either way: several rows, as tall as the text, and its word for Enter
    const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await desktop.find({ key: `progress:${id}` }))?.props.rows).toBe(2)
    expect((await desktop.find({ key: `progress:${id}` }))?.props.submitLabel).toBe('保存')
    expect(await desktop.find({ key: `show:progress:${id}` })).toBeUndefined()
    await desktop.unmount()
  })

  test('in a field typed in, a backslash and then Enter is a new line; Enter alone saves', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await into(ui, 'progress', id)
    const key = () => fieldKey(ui, 'progress', id)
    const value = async (): Promise<unknown> => (await ui.find({ key: await key() }))?.props.value

    // at the end of the text
    await ui.input({ key: await key(), text: '第一行', kind: 'change' })
    await ui.input({ key: await key(), text: '第一行\\', kind: 'change' })
    await ui.input({ key: await key(), text: '第一行\\' })
    expect(await value()).toBe('第一行\n')
    expect(boardOf(w).cards[0]!.progress).toBe('')
    expect(await ui.find({ type: 'Text', text: /已保存/ })).toBeUndefined()

    // in the middle of it: the backslash just typed is the one, wherever it stands
    await ui.input({ key: await key(), text: '第一行\n第二行第三行', kind: 'change' })
    await ui.input({ key: await key(), text: '第一行\n第二行\\第三行', kind: 'change' })
    await ui.input({ key: await key(), text: '第一行\n第二行\\第三行' })
    expect(await value()).toBe('第一行\n第二行\n第三行')

    // what was typed is saved by itself a moment later, and Enter alone saves at once
    await w.clock.advance(2000)
    expect(boardOf(w).cards[0]!.progress).toBe('第一行\n第二行\n第三行')
    await ui.input({ key: await key(), text: '第一行\n第二行\n第三行，完', kind: 'change' })
    await ui.input({ key: await key(), text: '第一行\n第二行\n第三行，完' })
    expect(boardOf(w).cards[0]!.progress).toBe('第一行\n第二行\n第三行，完')
    expect(await ui.find({ type: 'Text', text: /已保存/ })).toBeDefined()
    await ui.unmount()

    // another surface's field takes those keys its own way: there the text is saved as typed
    const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await desktop.input({ key: await fieldKey(desktop, 'progress', id), text: 'C:\\', kind: 'change' })
    await desktop.input({ key: await fieldKey(desktop, 'progress', id), text: 'C:\\' })
    expect(boardOf(w).cards[0]!.progress).toBe('C:\\')
    await desktop.unmount()
  })

  test('Enter in a field leaves its text in it: the field is drawn as a new element, and the keys stay in it', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    const field = async (name: string) => await ui.find({ key: await fieldKey(ui, name, id) })
    await into(ui, 'next', id)

    // Written, left, come back to: the field is drawn holding that text. The engine empties a
    // field as it submits it, and a hook that draws the text it drew before does not fill it
    // again; so Enter there used to leave the field blank, the text saved and out of sight.
    await ui.input({ key: `next:${id}`, text: '写好的一段话', kind: 'change' })
    await w.clock.advance(2000)
    expect((await field('next'))?.props.value).toBe('写好的一段话')
    expect(await fieldKey(ui, 'next', id)).toBe(`next:${id}`)

    await ui.input({ key: `next:${id}`, text: '写好的一段话' })
    expect(boardOf(w).cards[0]!.next).toBe('写好的一段话')
    // a new element, which takes the text as given, and the ring is sent to it
    expect(await fieldKey(ui, 'next', id)).toBe(`next:${id}~1`)
    expect((await field('next'))?.props.value).toBe('写好的一段话')
    expect(w.rings.at(-1)).toBe(`next:${id}~1`)
    // with the keys still in it, it is still the field to type in
    expect('rows' in ((await field('next'))?.props ?? {})).toBe(false)

    // and again, with nothing changed in between
    await ui.input({ key: `next:${id}~1`, text: '写好的一段话' })
    expect(await fieldKey(ui, 'next', id)).toBe(`next:${id}~2`)
    expect((await field('next'))?.props.value).toBe('写好的一段话')

    // the title's field is one of these too
    await ui.input({ key: `title:${id}`, text: '主题' })
    expect(await fieldKey(ui, 'title', id)).toBe(`title:${id}~1`)
    expect((await field('title'))?.props.value).toBe('主题')
    expect(w.rings.at(-1)).toBe(`title:${id}~1`)
    // an emptied title is refused, and the field shows the title again
    await ui.input({ key: `title:${id}~1`, text: '   ' })
    expect(boardOf(w).cards[0]!.title).toBe('主题')
    expect((await field('title'))?.props.value).toBe('主题')
    await ui.unmount()
  })

  test('a field is emptied at one press, and a second press in the same place puts the text back', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    const button = `clear:next:${id}`
    const label = async (): Promise<string> => String((await ui.find({ key: button }))?.text ?? '')
    // An empty field has nothing to empty: its button is there, dimmed, and does nothing. (It is
    // not left out: a button that came with the first character typed would take the ring.)
    expect((await ui.find({ key: button }))?.props.dimColor).toBe(true)
    await ui.press({ key: button })
    expect(await ui.find({ key: `show:next:${id}` })).toBeDefined()
    expect(await fieldKey(ui, 'next', id)).toBe('')
    expect(await ui.find({ type: 'Text', text: /已清空/ })).toBeUndefined()

    // typed in, the button is there, before anything is saved
    await ui.input({ key: await into(ui, 'next', id), text: '很长的一段话', kind: 'change' })
    expect(await label()).toContain('清空')
    expect((await label()).includes('撤销')).toBe(false)
    expect((await ui.find({ key: button }))?.props.dimColor).not.toBe(true)

    // Emptied, and saved so at once. The field is drawn as a new element: one that had its text
    // typed into it would go on showing it, whatever the hook draws.
    await ui.press({ key: button })
    expect(boardOf(w).cards[0]!.next).toBe('')
    expect(await fieldKey(ui, 'next', id)).toBe(`next:${id}~1`)
    expect((await ui.find({ key: `next:${id}~1` }))?.props.value).toBe('')
    expect(w.rings.at(-1)).toBe(`next:${id}~1`)

    // the same button, in the same place, now puts the text back
    expect(await label()).toContain('撤销清空')
    await ui.press({ key: button })
    expect(boardOf(w).cards[0]!.next).toBe('很长的一段话')
    expect((await ui.find({ key: `next:${id}~2` }))?.props.value).toBe('很长的一段话')
    expect((await label()).includes('撤销')).toBe(false)

    // emptied again, then something else typed there: what was emptied is let go of, and the
    // button is the one that empties what is there now
    await ui.press({ key: button })
    await ui.input({ key: await fieldKey(ui, 'next', id), text: '新写的', kind: 'change' })
    expect(await label()).toContain('清空')
    expect((await label()).includes('撤销')).toBe(false)

    // emptied, and the card left: on the way back there is nothing to put back
    await ui.press({ key: button })
    expect(await label()).toContain('撤销清空')
    await ui.press({ key: 'back' })
    await ui.press({ key: `card:${id}` })
    expect((await label()).includes('撤销')).toBe(false)
    expect((await ui.find({ key: button }))?.props.dimColor).toBe(true)
    expect(boardOf(w).cards[0]!.next).toBe('')

    // what a card is for says so in its empty note, not in a name too long to leave room for the button
    expect((await ui.find({ key: `show:purpose:${id}` }))?.text).toBe('这张卡片是为了什么')
    expect((await ui.find({ key: await into(ui, 'purpose', id) }))?.props.placeholder).toBe('这张卡片是为了什么')
    await ui.unmount()
  })

  test('a session belongs to the folder its transcript is kept under, not to where its shell stands', ZH, async ($, on) => {
    const w = world(on)
    // started in /work/a; a `cd` in its shell took it into a part of the project
    w.home = '/work/a'
    w.cwd = '/work/a/packages/core'
    await start($, w)
    await todo($, 'add 主题')
    expect(boardOf(w).cards[0]!.project).toBe('/work/a')
    expect(boardOf(w).cards[0]!.sessions[0]!.project).toBe('/work/a')
    const ui = await $.ui.mount(PANE)
    expect((await ui.find({ key: 'scope:here' }))?.text).toBe('( ) 只看 a')
    await ui.unmount()

    // it strays on, out of the project too: the card goes on naming the folder the session belongs to
    w.cwd = '/work/a/tools'
    await w.clock.advance(5000)
    expect(boardOf(w).cards[0]!.sessions[0]!.project).toBe('/work/a')
    w.put(transcriptOf('/work/a', 's1'), '{"type":"user","cwd":"/work/a","message":{"content":"hi"}}')
    w.cwd = '/tmp/elsewhere'
    await w.clock.advance(5000)
    expect(boardOf(w).cards[0]!.sessions[0]!.project).toBe('/work/a')
    expect(await todo($, 'doctor')).toContain('所属项目: /work/a')
  })

  test('a card that recorded where a session stood is set right, so the way back leads to the session\'s own folder', ZH, async ($, on) => {
    const w = world(on)
    // As an earlier version wrote them. sb stood in a part of its project when it was linked; sc
    // stood outside its project, and its transcript says where it was started; of sd nothing tells.
    w.put(transcriptOf('/work/b', 'sb'), 'transcript of sb')
    w.put(transcriptOf('/work/c', 'sc'), ['{"type":"user","cwd":"/work/c","message":{"content":"hi"}}', '{"type":"assistant","cwd":"/tmp/x"}'].join('\n'))
    w.put(transcriptOf('/work/d', 'sd'), 'transcript of sd')
    const linked = (id: string, home: string, project: string) => ({ id, project, transcriptPath: transcriptOf(home, id), linkedAt: T0 })
    const card = {
      id: 'c1',
      title: '旧卡片',
      status: 'doing',
      progress: '',
      next: '',
      project: '/work/b/packages/core',
      createdAt: T0,
      touchedAt: T0,
      sessions: [linked('sb', '/work/b', '/work/b/packages/core'), linked('sc', '/work/c', '/tmp/x'), linked('sd', '/work/d', '/tmp/y')],
    }
    w.put(BOARD, JSON.stringify({ shape: 1, cards: [card] }))

    // any session's start looks every record over
    become(w, 's2', '/work/a')
    await start($, w)
    await w.clock.advance(0)
    expect(boardOf(w).cards[0]!.sessions.map(s => s.project)).toEqual(['/work/b', '/work/c', '/tmp/y'])

    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'card:c1' })
    await ui.press({ key: 'go:sb' })
    expect(w.copies).toEqual(['cd "/work/b"; claude --resume sb'])

    // a window of the earlier version writes where the session stands again: the next look at the card sets it right
    w.put(BOARD, JSON.stringify({ shape: 1, cards: [card] }))
    await ui.press({ key: 'back' })
    await w.clock.advance(5000)
    await ui.press({ key: 'card:c1' })
    expect(boardOf(w).cards[0]!.sessions.map(s => s.project)).toEqual(['/work/b', '/work/c', '/tmp/y'])
    await ui.unmount()
  })

  test('a press on the line above the prompt opens the pane on the list, this session\'s card in its window, and a second press closes it', ZH, async ($, on) => {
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
    // The list, not the card: the line above the prompt already says what the card says, and the
    // list is where a person sees what else there is. (The card's row is brought into its window
    // with `$.ui.scroll`, which the kit gives a mod no answer to: that is checked on a terminal.)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ key: 'new' })).toBeDefined()
    expect(await ui.find({ key: `card:${id}` })).toBeDefined()
    expect(await ui.find({ key: `show:next:${id}` })).toBeUndefined()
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
    expect(await wheel()).toEqual(['顺序（全部项目，共 3 张）', '   1  B', '   2  C', ' ▸ 3  A '])
    // at the end there is nowhere down to go: the button stays in its place and does nothing
    expect(await ui.find({ key: 'down' })).toBeDefined()
    await ui.press({ key: 'down' })
    expect(titles(w)).toBe('B,C,A')
    await ui.press({ key: 'up' })
    expect(titles(w)).toBe('B,A,C')
    expect(await wheel()).toEqual(['顺序（全部项目，共 3 张）', '   1  B', ' ▸ 2  A ', '   3  C'])
    await ui.press({ key: 'up' })
    expect(titles(w)).toBe('A,B,C')
    expect(await wheel()).toEqual(['顺序（全部项目，共 3 张）', ' ▸ 1  A ', '   2  B', '   3  C'])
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
    // the list shows every project's cards, until asked for this project's only
    expect(await ui.find({ key: `card:${id}` })).toBeDefined()
    expect((await ui.find({ key: 'scope:all' }))?.text).toBe('(*) 全部项目')
    expect((await ui.find({ key: 'scope:here' }))?.text).toBe('( ) 只看 a')
    await ui.press({ key: 'scope:here' })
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

  test('the list sets apart what is at work now: this window\'s card, and in another colour the cards open in other windows', ZH, async ($, on) => {
    const w = world(on)
    await start($, w)
    // four topics, each worked on in a session of its own
    await todo($, 'add 这个窗口的')
    for (const [id, title] of [['s2', '别的窗口的'], ['s3', '没人开着的'], ['s4', '做完了的']] as const) {
      become(w, id)
      await todo($, `add ${title}`)
    }
    const [done, idle, other, mine] = boardOf(w).cards.map(card => card.id)
    become(w, 's1')
    // the engine's register: this window has s1 open, others have s2 and s4
    const open = (pid: number, sessionId: string) => w.put(`${HOME}/sessions/${pid}.json`, JSON.stringify({ pid, sessionId, cwd: '/work/a' }))
    open(100, 's1')
    open(200, 's2')
    open(400, 's4')
    await todo($, '')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${done}` })
    await ui.press({ key: 'status:done' })
    await ui.press({ key: 'back' })
    await ui.press({ key: 'done' })

    // how a card's title is drawn in the list
    const look = async (id: string): Promise<string> => {
      const row = await ui.find({ key: `card:${id}` })
      const box = row?.children?.[0] as { children?: { props?: { color?: unknown; dimColor?: unknown } }[] } | undefined
      const title = box?.children?.[0]?.props ?? {}
      return typeof title.color === 'string' ? title.color : title.dimColor === true ? 'dim' : 'plain'
    }
    const legend = async (): Promise<string[]> => (await ui.findAll({ type: 'Text', text: /^■/ })).map(found => found.text)
    expect(await look(mine!)).toBe('claude')
    expect(await look(other!)).toBe('success')
    expect(await look(idle!)).toBe('plain')
    // a done card stays dim whichever window is on it: the list is read for what is still to do
    expect(await look(done!)).toBe('dim')
    expect(await legend()).toEqual(['■ 这个窗口', '■ 别的窗口开着'])

    // the list keeps up by itself: that window closes, and another opens the third topic's session
    w.drop(`${HOME}/sessions/200.json`)
    open(300, 's3')
    await w.clock.advance(5000)
    expect(await look(other!)).toBe('plain')
    expect(await look(idle!)).toBe('success')
    w.drop(`${HOME}/sessions/300.json`)
    await w.clock.advance(5000)
    expect(await look(idle!)).toBe('plain')
    expect(await legend()).toEqual(['■ 这个窗口'])

    // in a card, a session another window has open is drawn in the list's colour for it
    open(200, 's2')
    await ui.press({ key: `card:${other}` })
    const marked = (await ui.findAll({ type: 'Text' })).find(found => found.text.includes('别处开着'))
    expect(JSON.stringify(marked?.children)).toContain('"color":"success"')
    await ui.unmount()
  })

  test('done cards keep an order of their own: their grips move them among themselves, and so do Up and Down from a done card', ZH, async ($, on) => {
    const w = world(on)
    become(w, 's0', '/work/a', 0)
    await start($, w)
    for (const title of ['活2', '活1', 'Z', 'Y', 'X']) await todo($, `add ${title}`)
    const ui = await $.ui.mount(PANE)
    for (const card of boardOf(w).cards.slice(0, 3)) {
      await ui.press({ key: `card:${card.id}` })
      await ui.press({ key: 'status:done' })
      await ui.press({ key: 'back' })
    }
    expect(titles(w)).toBe('X,Y,Z,活1,活2')
    // folded away, the done cards have no grips; shown, they have a column of their own
    expect(await ui.find({ key: 'drag-done' })).toBeUndefined()
    await ui.press({ key: 'done' })
    expect(await ui.find({ key: 'drag-done' })).toBeDefined()

    // X to the end of the done cards: the cards under way are as they were
    await ui.pointer({ type: 'down', x: 0, y: 0, button: 'left', in: 'drag-done' })
    await ui.pointer({ type: 'move', x: 0, y: 5, button: 'left', in: 'drag-done' })
    await ui.pointer({ type: 'up', x: 0, y: 5, button: 'left', in: 'drag-done' })
    expect(titles(w)).toBe('Y,Z,X,活1,活2')
    // and the grips of the cards under way move those alone
    await ui.pointer({ type: 'down', x: 0, y: 0, button: 'left', in: 'drag' })
    await ui.pointer({ type: 'move', x: 0, y: 3, button: 'left', in: 'drag' })
    await ui.pointer({ type: 'up', x: 0, y: 3, button: 'left', in: 'drag' })
    expect(titles(w)).toBe('Y,Z,X,活2,活1')

    // from a done card, the stretch drawn around it is of the done cards, and Up moves it among them
    const x = boardOf(w).cards.find(card => card.title === 'X')!.id
    await ui.press({ key: `card:${x}` })
    const wheel = async () => {
      const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      const from = texts.findIndex(text => text.startsWith('顺序（'))
      return texts.slice(from, from + 4)
    }
    expect(await wheel()).toEqual(['顺序（全部项目 · 已完成，共 3 张）', '   1  Y', '   2  Z', ' ▸ 3  X '])
    await ui.press({ key: 'up' })
    expect(titles(w)).toBe('Y,X,Z,活2,活1')
    expect(await wheel()).toEqual(['顺序（全部项目 · 已完成，共 3 张）', '   1  Y', ' ▸ 2  X ', '   3  Z'])
    await ui.press({ key: 'down' })
    await ui.press({ key: 'down' })
    expect(titles(w)).toBe('Y,Z,X,活2,活1')
    await ui.unmount()
  })

  test('a session nothing was sent in yet is linked at a press, under the name /rename gave it; a new card still does not take it', ZH, async ($, on) => {
    const w = world(on)
    become(w, 's0', '/work/a', 0)
    await start($, w)
    // a window opened to note a topic down: the card does not take the empty session by itself
    await todo($, 'add 主题')
    const id = boardOf(w).cards[0]!.id
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(0)

    // The person names the new session with /rename: the engine writes its transcript then, a
    // title and no conversation. A press on "link this session" takes it as it is.
    w.put(transcriptOf('/work/a', 's0'), ['{"type":"custom-title","customTitle":"新开的"}', '{"type":"agent-name","agentName":"新开的"}'].join('\n'))
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'link' })
    expect(boardOf(w).cards[0]!.sessions).toHaveLength(1)
    expect(boardOf(w).cards[0]!.sessions[0]).toMatchObject({ id: 's0', name: '新开的', project: '/work/a' })
    expect(w.get(`${ROOT}/sessions/s0.jsonl`)).toBeDefined()
    expect((await ui.findAll({ type: 'Text' })).some(found => found.text.includes('已关联当前 session'))).toBe(true)
    // the line above the prompt is there from now on
    const band = await $.ui.mount(BAND)
    expect((await band.find({ key: 'open' }))?.text).toContain('主题')
    await band.unmount()

    // One not named either has no transcript at all yet. It is linked by its id, and there is
    // nothing to copy until it has one.
    become(w, 's9', '/work/a', 0)
    await ui.press({ key: 'back' })
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'link' })
    expect(boardOf(w).cards[0]!.sessions.map(s => s.id)).toEqual(['s0', 's9'])
    expect(boardOf(w).cards[0]!.sessions[1]!.name).toBeUndefined()
    expect(w.get(`${ROOT}/sessions/s9.jsonl`)).toBeUndefined()
    // once something was sent in it, the copy is made when it ends
    w.put(transcriptOf('/work/a', 's9'), '{"type":"user","message":{"content":"第一句"}}')
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 's9', resume: { id: 's9' } })
    expect(w.get(`${ROOT}/sessions/s9.jsonl`)).toBeDefined()

    // From another window, a session nothing was ever sent in has nothing to go back to, and says so.
    become(w, 's8', '/work/a', 0)
    await ui.press({ key: 'back' })
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'link' })
    become(w, 's1')
    await ui.press({ key: 'back' })
    await ui.press({ key: `card:${id}` })
    await ui.press({ key: 'go:s8' })
    expect(w.loads).toEqual([])
    expect((await ui.findAll({ type: 'Text' })).some(found => found.text.includes('没有可以回去的记录'))).toBe(true)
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
