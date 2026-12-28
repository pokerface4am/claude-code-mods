import { atom, read, update } from 'claude-code'
import type { CommandPresentation, Elements, EngineInterface, Register, RenderSurface, Timer } from 'claude-code'

import {
  addCard,
  ago,
  applyDrafts,
  baseName,
  cardOfSession,
  cellWidth,
  cleanTitle,
  dirOf,
  draftKey,
  EMPTY,
  findCard,
  firstLine,
  fit,
  fitStart,
  formatBytes,
  isBehind,
  linkSession,
  moveWithin,
  newCardId,
  parseArgs,
  patchCard,
  projectsOf,
  relocateSession,
  removeCard,
  resumeCommand,
  samePath,
  sessionForNewCard,
  setSessionNames,
  stamp,
  unlinkSession,
  visible,
  wheelOf,
} from './core'
import type { WheelRow } from './core'
import { fixedLang, langOfLocale, messages } from './messages'
import type { Lang, Messages } from './messages'
import {
  backupPath,
  backupSession,
  backupStats,
  boardPath,
  factsOf,
  findRoot,
  keepPrevious,
  liveSessions,
  loadBoard,
  mutateBoard,
  probe,
  readSessionName,
  releaseBackup,
  restoreSession,
  signatureOf,
} from './storage'
import type { BackupStats, Board, BoardSnapshot, Card, CardStatus, LinkedSession, LiveSession, View } from '../types'

const PANE = 'session-todo'
/** The draft of the "new topic" field. */
const NEW = 'new'
const POLL_MS = 5000
/** How wide the press target above the prompt is, in cells. */
const BAND_COLUMNS = 48
/** Rows a card takes in the list: its title, and under it where it is and how it stands. */
const CARD_ROWS = 2
const FLUSH_MS = 2000
/** After a command the engine holds the conversation for a moment: how often, and how long, a swap is tried. */
const SWAP_TRIES = 20
/** How many cards the order shows on each side of the open one. */
const WHEEL_REACH = 2
const SWAP_WAIT_MS = 200

const NO_BOARD: BoardSnapshot = { board: EMPTY, error: null, seen: '' }
const LIST: View = { kind: 'list' }
const NO_STATS: BackupStats | null = null
const NO_NOTICE: string | null = null
const NO_LIVE: LiveSession[] = []

const snapshot = atom({ plugin: 'session-todo', key: 'snapshot' } as const, NO_BOARD, { shape: 'snapshot-2' })
const view = atom({ plugin: 'session-todo', key: 'view' } as const, LIST, { shape: 'view-2' })
const isAllProjects = atom({ plugin: 'session-todo', key: 'isAllProjects' } as const, false)
const isDoneShown = atom({ plugin: 'session-todo', key: 'isDoneShown' } as const, false)
const tick = atom({ plugin: 'session-todo', key: 'tick' } as const, 0)
const backups = atom({ plugin: 'session-todo', key: 'backups' } as const, NO_STATS)
const notice = atom({ plugin: 'session-todo', key: 'notice' } as const, NO_NOTICE)
const live = atom({ plugin: 'session-todo', key: 'live' } as const, NO_LIVE)

/** What the module keeps between dispatches; lost on a reload, rebuilt by `session.start`. */
type Runtime = {
  t: Messages
  /** The folder the board is kept in, once found. */
  root: string | null
  /** The folder this session runs in. */
  cwd: string
  /** Text typed in a field and not saved yet, by field. A drawing hands it back as the field's value. */
  drafts: Map<string, string>
  flush: Timer | null
  poll: Timer | null
  /**
   * The board file as a quiet save of this session left it. The snapshot is not told of such a
   * save, so that the field being typed in is not drawn again; this keeps the poll from taking it
   * for another session's write.
   */
  quietSeen: string
}

type Table = Elements['terminal']

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The `language` option when it names a language; under `auto`, the locale's (LC_ALL, LC_MESSAGES, LANG). */
async function pickLang($: EngineInterface, option: unknown): Promise<Lang> {
  return fixedLang(option) ?? langOfLocale([await $.env.get('LC_ALL'), await $.env.get('LC_MESSAGES'), await $.env.get('LANG')])
}

async function rootOf($: EngineInterface, rt: Runtime): Promise<string> {
  if (rt.root === null) rt.root = await findRoot($)
  return rt.root
}

async function say($: EngineInterface, line: string | null): Promise<void> {
  await update($, notice, () => line)
}

async function bump($: EngineInterface): Promise<void> {
  await update($, tick, n => n + 1)
}

/** Reads the board file into the snapshot the drawings read. */
async function refresh($: EngineInterface, rt: Runtime): Promise<void> {
  try {
    const root = await rootOf($, rt)
    const seen = await signatureOf($, root)
    const loaded = await loadBoard($, root)
    await update($, snapshot, () => ({ board: loaded.board, error: null, seen }))
  } catch (err) {
    const error = messageOf(err)
    await update($, snapshot, held => ({ board: held.board, error, seen: held.seen }))
  }
}

/** Applies one change to the board file, then to the snapshot unless `isQuiet`, which redraws nothing. */
async function change($: EngineInterface, rt: Runtime, fn: (board: Board) => Board, isQuiet = false): Promise<Board> {
  const root = await rootOf($, rt)
  const done = await mutateBoard($, root, fn)
  const seen = await signatureOf($, root)
  if (isQuiet) rt.quietSeen = seen
  else await update($, snapshot, () => ({ board: done.board, error: null, seen }))
  return done.board
}

async function refreshStats($: EngineInterface, rt: Runtime): Promise<void> {
  try {
    const stats = await backupStats($, await rootOf($, rt))
    await update($, backups, () => stats)
  } catch {
    // the footer keeps what it had
  }
}

/**
 * Saves the `progress` and `next` texts typed since the last save. Quiet, the file alone is
 * written, so the field being typed in is not drawn again under the caret; otherwise the snapshot
 * takes them too and the drafts are done with.
 */
async function saveDrafts($: EngineInterface, rt: Runtime, isQuiet: boolean): Promise<void> {
  rt.flush?.cancel()
  rt.flush = null
  const pending = [...rt.drafts].filter(([key]) => key.endsWith(':progress') || key.endsWith(':next'))
  if (pending.length === 0) return
  const now = await $.clock.now()
  await change($, rt, board => applyDrafts(board, pending, now), isQuiet)
  if (!isQuiet) for (const [key] of pending) rt.drafts.delete(key)
}

function typed($: EngineInterface, rt: Runtime, key: string, value: string): void {
  rt.drafts.set(key, value)
  if (key === NEW || key.endsWith(':title')) return
  rt.flush?.cancel()
  rt.flush = $.clock.after(FLUSH_MS, () => void saveDrafts($, rt, true).catch(() => undefined))
}

/** Runs a press or a submit, and says in the pane what went wrong when it throws. */
async function guarded($: EngineInterface, rt: Runtime, work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch (err) {
    await say($, rt.t.failed(messageOf(err))).catch(() => undefined)
  }
}

/**
 * Whether the model has answered in this session: what makes it one to come back to. A slash
 * command counts as a prompt sent, so `$.session.turns()` alone would take a session that has only
 * run `/todo add` for a conversation.
 */
async function hasConversation($: EngineInterface): Promise<boolean> {
  if ((await $.session.turns()) === 0) return false
  try {
    const rows = await $.session.messages({ last: 40 })
    return Array.isArray(rows) ? rows.some(row => row.role === 'assistant') : true
  } catch {
    return true
  }
}

/** Reads which sessions are open on this machine now into the state the card view draws from. */
async function refreshLive($: EngineInterface, rt: Runtime): Promise<LiveSession[]> {
  const open = await liveSessions($, await rootOf($, rt))
  await update($, live, () => open)
  return open
}

/**
 * What a session is called, as its transcript says, or the backup of it where the transcript is
 * gone. Null: nothing new to take up. Only the transcript is asked: the engine's register names
 * the window, which goes on under its old name when it is swapped to a session with no title.
 *
 * What was read for certain replaces the name a card holds, a wrong one too. What was read from
 * only the ends of a long file is taken where the card holds no name yet, and no further.
 */
async function nameOf($: EngineInterface, rt: Runtime, session: LinkedSession): Promise<string | null> {
  const written =
    (await readSessionName($, session.transcriptPath)) ?? (await readSessionName($, backupPath(await rootOf($, rt), session.id)))
  if (written === null || written.name === null) return null
  return written.isCertain || session.name === undefined ? written.name : null
}

/** Reads what a card's sessions are called, and which are open now, when the card is shown. */
async function refreshCardInfo($: EngineInterface, rt: Runtime, cardId: string): Promise<void> {
  await refreshLive($, rt)
  const held = await read($, snapshot)
  const card = findCard(held.board, cardId)
  if (card === undefined) return
  const names = new Map<string, string>()
  for (const session of card.sessions) {
    const name = await nameOf($, rt, session)
    if (name !== null) names.set(session.id, name)
  }
  if (setSessionNames(held.board, names) !== held.board) await change($, rt, board => setSessionNames(board, names))
}

/** This session as a card would link it, or null while it holds no conversation to come back to. */
async function hereSession($: EngineInterface, rt: Runtime): Promise<LinkedSession | null> {
  const { transcriptPath } = await $.session.info()
  if (transcriptPath === '' || !(await hasConversation($))) return null
  const session: LinkedSession = { id: await $.session.id(), project: await $.session.cwd(), transcriptPath, linkedAt: await $.clock.now() }
  try {
    const name = await nameOf($, rt, session)
    return name === null ? session : { ...session, name }
  } catch {
    return session
  }
}

async function backupNow($: EngineInterface, rt: Runtime, session: LinkedSession): Promise<void> {
  await backupSession($, await rootOf($, rt), session)
  await refreshStats($, rt)
}

/** Copies this session's transcript once more if a card holds it: what a swap to another session calls first. */
async function backupHere($: EngineInterface, rt: Runtime, sessionId: string): Promise<void> {
  const held = await read($, snapshot)
  const session = cardOfSession(held.board, sessionId)?.sessions.find(s => s.id === sessionId)
  if (session !== undefined) await backupSession($, await rootOf($, rt), session)
}

/** Adds a topic and answers the line that says so. */
async function addTopic($: EngineInterface, rt: Runtime, rawTitle: string): Promise<string> {
  const title = cleanTitle(rawTitle)
  if (title === '') return rt.t.emptyTitle
  const now = await $.clock.now()
  const here = await hereSession($, rt)
  const id = newCardId(now, Math.random())
  let linked: LinkedSession | null = null
  await change($, rt, board => {
    linked = sessionForNewCard(board, here)
    return addCard(board, { id, title, project: rt.cwd, now, session: linked })
  })
  if (linked === null) return rt.t.added(title)
  await backupNow($, rt, linked)
  return rt.t.addedLinked(title)
}

/**
 * What the pane's own field takes, and the line that says what became of it. While the pane holds
 * the keys, a `/todo …` line a person means for the prompt lands in this field: it is taken as
 * that command, never kept as a topic named after it. A title that only opens with the command's
 * name ("/todo 开发") is still a title.
 */
async function typedInField($: EngineInterface, rt: Runtime, value: string): Promise<string | null> {
  const typed = /^\/todo(?:\s+([\s\S]*))?$/.exec(value.trim())
  if (typed === null) return addTopic($, rt, value)
  const command = parseArgs(typed[1] ?? '')
  switch (command.kind) {
    case 'add':
      return addTopic($, rt, command.title)
    case 'open':
      return null
    case 'close':
      await closePane($, rt)
      return null
    case 'doctor':
      return rt.t.commandInField(value.trim())
    default:
      return addTopic($, rt, value)
  }
}

async function showList($: EngineInterface, rt: Runtime): Promise<void> {
  await saveDrafts($, rt, false)
  await update($, view, () => LIST)
}

async function showCard($: EngineInterface, rt: Runtime, id: string): Promise<void> {
  await say($, null)
  await update($, view, (): View => ({ kind: 'card', id, isConfirmingDelete: false }))
  await refreshCardInfo($, rt, id).catch(() => undefined)
}

/** Whether the board's pane is open, by the engine's own record: it outlives a reload of this module. */
async function isPaneUp($: EngineInterface): Promise<boolean> {
  try {
    return (await $.ui.panes()).some(pane => pane.id === PANE)
  } catch {
    return false
  }
}

async function closePane($: EngineInterface, rt: Runtime): Promise<void> {
  await saveDrafts($, rt, false).catch(() => undefined)
  await $.ui.close({ id: PANE })
  await bump($)
}

/** The press on the line above the prompt: opens the pane on this session's card, and closes the pane when it is up. */
async function togglePane($: EngineInterface, rt: Runtime, cardId: string): Promise<void> {
  if (await isPaneUp($)) {
    await closePane($, rt)
    return
  }
  await showCard($, rt, cardId)
  await refresh($, rt)
  void refreshStats($, rt)
  await $.ui.open({ id: PANE, title: rt.t.paneTitle, columns: 48, rows: 16 })
  await bump($)
}

async function setStatus($: EngineInterface, rt: Runtime, id: string, status: CardStatus): Promise<void> {
  const now = await $.clock.now()
  await change($, rt, board => patchCard(board, id, { status }, now))
}

async function rename($: EngineInterface, rt: Runtime, id: string, raw: string): Promise<void> {
  const title = cleanTitle(raw)
  rt.drafts.delete(draftKey(id, 'title'))
  if (title === '') {
    await say($, rt.t.emptyTitle)
    await bump($)
    return
  }
  const now = await $.clock.now()
  await change($, rt, board => patchCard(board, id, { title }, now))
  await say($, rt.t.saved)
}

async function linkHere($: EngineInterface, rt: Runtime, cardId: string): Promise<void> {
  const here = await hereSession($, rt)
  if (here === null) {
    await say($, rt.t.cannotLinkEmpty)
    return
  }
  await change($, rt, board => linkSession(board, cardId, here, here.linkedAt))
  await backupNow($, rt, here)
  await say($, rt.t.linked)
}

/** Lets a session go: the card no longer holds it, and it is the engine's to keep or clean up again. */
async function unlink($: EngineInterface, rt: Runtime, session: LinkedSession): Promise<void> {
  const now = await $.clock.now()
  await change($, rt, board => unlinkSession(board, session.id, now))
  await releaseBackup($, await rootOf($, rt), session)
  await refreshStats($, rt)
}

async function deleteCard($: EngineInterface, rt: Runtime, card: Card): Promise<void> {
  await change($, rt, board => removeCard(board, card.id))
  const root = await rootOf($, rt)
  for (const session of card.sessions) await releaseBackup($, root, session)
  for (const field of ['title', 'progress', 'next'] as const) rt.drafts.delete(draftKey(card.id, field))
  await update($, view, () => LIST)
  await refreshStats($, rt)
}

/** The ids the list shows above its done cards, in the order it shows them. */
async function shownIds($: EngineInterface, rt: Runtime): Promise<string[]> {
  const held = await read($, snapshot)
  const isAll = await read($, isAllProjects)
  return visible(held.board, isAll ? null : rt.cwd).active.map(c => c.id)
}

async function moveShown($: EngineInterface, rt: Runtime, from: number, to: number): Promise<void> {
  const ids = await shownIds($, rt)
  await change($, rt, board => moveWithin(board, ids, from, to))
}

async function moveStep($: EngineInterface, rt: Runtime, cardId: string, delta: number): Promise<void> {
  const ids = await shownIds($, rt)
  const from = ids.indexOf(cardId)
  if (from < 0) return
  await change($, rt, board => moveWithin(board, ids, from, from + delta))
}

async function offerCommand($: EngineInterface, rt: Runtime, session: LinkedSession, surface: RenderSurface): Promise<void> {
  const command = resumeCommand(session.project, session.id)
  const copy = await $.ui.copy({ text: command, surface })
  await say($, copy.isCopied ? rt.t.copied(command) : rt.t.copyThis(command))
}

/** Swaps the conversation for a session's, trying again while the engine still holds it. Null: swapped; else why not. */
async function swapWhenFree($: EngineInterface, id: string): Promise<string | null> {
  let why = ''
  for (let attempt = 0; attempt < SWAP_TRIES; attempt++) {
    try {
      const swapped = await $.session.load({ id })
      return swapped.skip ?? null
    } catch (err) {
      why = messageOf(err)
      await $.clock.sleep(SWAP_WAIT_MS)
    }
  }
  return why
}

/**
 * Removes the transcript of the blank conversation a move to another project went through. Only
 * ever that one file: named by the blank session's own id, which never held a turn.
 */
async function dropBlank($: EngineInterface, blankId: string, path: string): Promise<void> {
  if (path === '' || baseName(path) !== `${blankId}.jsonl`) return
  try {
    if (await $.fs.exists(path)) await $.fs.remove(path)
  } catch {
    // a few kilobytes left behind, and the cleanup takes them in time
  }
}

/**
 * Comes back to a session of another project in this very window. The engine swaps only among the
 * sessions of the project the window is in, and `/cd` moves the window to another project, taking
 * the conversation it holds along (its transcript goes to that project's folder). So the session
 * being left must not be the one moved: the window first takes a blank conversation, that blank
 * one is moved with `/cd`, the session asked for is swapped in, and the blank one's file is
 * removed. The session left stays where it was, whole.
 */
async function goElsewhere(
  $: EngineInterface,
  rt: Runtime,
  session: LinkedSession,
  here: string,
  state: 'present' | 'restored',
  surface: RenderSurface,
): Promise<void> {
  const t = rt.t
  let hasCd = false
  try {
    hasCd = (await $.command.list()).some(command => command.name === 'cd')
  } catch {
    hasCd = false
  }
  // An engine with no /cd cannot move a window: the command to paste does it by hand.
  if (!hasCd) {
    await offerCommand($, rt, session, surface)
    return
  }
  await saveDrafts($, rt, false)
  await backupHere($, rt, here)

  let blank = ''
  try {
    const cleared = await $.session.load({ messages: [] })
    if (cleared.skip !== undefined) {
      await say($, t.loadRefused(cleared.skip))
      return
    }
    blank = cleared.id
  } catch (err) {
    await say($, t.loadRefused(messageOf(err)))
    return
  }

  let refusal: string | null = null
  try {
    await $.command.run({ command: 'cd', args: session.project })
    if (!samePath(await $.session.cwd(), session.project)) refusal = session.project
  } catch (err) {
    refusal = messageOf(err)
  }
  if (refusal !== null) {
    // The window did not move: back to the session it left, which is of the project it is still in.
    await swapWhenFree($, here)
    await afterSwap($, rt)
    await say($, t.cdRefused(refusal))
    return
  }

  const blankPath = (await $.session.info()).transcriptPath
  const failure = await swapWhenFree($, session.id)
  await afterSwap($, rt)
  if (failure !== null) {
    await say($, t.movedNotLoaded(baseName(session.project), failure))
    return
  }
  await dropBlank($, blank, blankPath)
  await say($, state === 'restored' ? t.restored : null)
}

/**
 * Comes back to a linked session, in this window. Its transcript is restored first when the
 * cleanup took it. A session of this project takes the window's conversation as /resume does;
 * one of another project has the window moved to its project first (goElsewhere).
 */
async function goSession(
  $: EngineInterface,
  rt: Runtime,
  session: LinkedSession,
  surface: RenderSurface,
): Promise<void> {
  const t = rt.t
  const here = await $.session.id()
  if (session.id === here) {
    await say($, t.alreadyHere)
    return
  }
  // Two windows on one session each go on from what they loaded and write the same transcript,
  // neither seeing the other's work. The engine says so once it has happened; this says so before.
  const open = await refreshLive($, rt).catch(() => NO_LIVE)
  const shown = await read($, view)
  const isConfirmed = shown.kind === 'card' && shown.goConfirm === session.id
  if (open.some(one => one.sessionId === session.id) && !isConfirmed) {
    await update($, view, (held): View => (held.kind === 'card' ? { ...held, goConfirm: session.id } : held))
    await say($, t.goConfirm(session.name ?? t.unnamed(session.id.slice(0, 8))))
    return
  }
  const state = await restoreSession($, await rootOf($, rt), session)
  if (state === 'lost') {
    await say($, t.lost)
    return
  }
  const info = await $.session.info()
  const isThisProject = info.transcriptPath !== '' && samePath(dirOf(info.transcriptPath), dirOf(session.transcriptPath))
  if (isThisProject) {
    await saveDrafts($, rt, false)
    await backupHere($, rt, here)
    try {
      const swapped = await $.session.load({ id: session.id })
      if (swapped.skip === undefined) {
        await afterSwap($, rt)
        await say($, state === 'restored' ? t.restored : null)
        return
      }
      await say($, t.loadRefused(swapped.skip))
    } catch (err) {
      await say($, t.loadRefused(messageOf(err)))
    }
    return
  }
  await goElsewhere($, rt, session, here, state, surface)
}

async function fillNext($: EngineInterface, rt: Runtime, card: Card): Promise<void> {
  const text = (rt.drafts.get(draftKey(card.id, 'next')) ?? card.next).trim()
  if (text === '') {
    await say($, rt.t.nothingToFill)
    return
  }
  const filled = await $.prompt.fill({ text, mode: 'insert' })
  await say($, filled.isFilled ? rt.t.filled : rt.t.notFilled)
}

/** The board as lines of text: what `/todo` answers where no pane can be drawn. */
function boardText(t: Messages, board: Board, now: number): string {
  const { active, done } = visible(board, null)
  if (active.length + done.length === 0) return t.textEmpty
  const line = (card: Card): string => {
    const mark = card.status === 'done' ? 'x' : card.status === 'doing' ? '>' : '-'
    const next = firstLine(card.next)
    return `${mark} ${card.title} · ${t.ago(ago(card.touchedAt, now))}${next === '' ? '' : ` · ${t.bandNext}: ${next}`}`
  }
  return [t.textHeading, ...active.map(line), ...done.map(line)].join('\n')
}

/** What `/todo doctor` answers: where the board is kept, whether it can be written, and what the session is. */
async function doctor($: EngineInterface, rt: Runtime, presentation: CommandPresentation): Promise<string> {
  const t = rt.t
  const d = t.doctor
  const root = await rootOf($, rt)
  const lines: string[] = []
  lines.push(`${d.root}: ${root}`)
  try {
    const isThere = await $.fs.exists(boardPath(root))
    const { board } = await loadBoard($, root)
    const sessions = board.cards.reduce((sum, card) => sum + card.sessions.length, 0)
    lines.push(`${d.board}: ${isThere ? d.boardCards(board.cards.length, sessions) : d.boardMissing}`)
  } catch (err) {
    lines.push(`${d.board}: ${t.boardBroken(messageOf(err))}`)
  }
  lines.push(`${d.probe}: ${(await probe($, root)) ?? d.probeOk}`)
  const stats = await backupStats($, root)
  lines.push(`${d.backups}: ${stats.count === 0 ? t.footerNoBackups : t.footerBackups(stats.count, formatBytes(stats.bytes))}`)
  const info = await $.session.info()
  lines.push(`${d.session}: ${await $.session.id()} · ${d.turns(await $.session.turns())}`)
  const hasTranscript = (await factsOf($, info.transcriptPath)) !== null
  lines.push(`${d.transcript}: ${info.transcriptPath === '' ? '-' : info.transcriptPath} · ${hasTranscript ? d.exists : d.missing}`)
  lines.push(`${d.cwd}: ${await $.session.cwd()}`)
  lines.push(`${d.platform}: ${info.platform ?? 'unknown'}`)
  lines.push(`${d.layout}: ${presentation.isFullscreen ? d.fullscreen(presentation.columns) : d.mainScreen(presentation.columns)}`)
  const days: unknown = await $.settings.read({ key: 'cleanupPeriodDays' })
  lines.push(`${d.cleanup}: ${d.cleanupDays(typeof days === 'number' ? String(days) : '30')}`)
  return lines.join('\n')
}

/**
 * The conversation was swapped for another session's. What `$.state` held may have started
 * afresh with it, so the board and the backup figures are read from disk again, and the drawings
 * read which session this is anew.
 */
async function afterSwap($: EngineInterface, rt: Runtime): Promise<void> {
  await refresh($, rt)
  await followHere($, rt).catch(() => undefined)
  await refreshStats($, rt)
  await bump($)
}

/**
 * Keeps up with where this window and its session are: the folder the window is in (a `/cd` or a
 * swap may have changed it), and, for a session a card holds, the transcript's place after a
 * `/cd` moved it, so its backup and its way back go on working.
 */
async function followHere($: EngineInterface, rt: Runtime): Promise<void> {
  const cwd = await $.session.cwd()
  const isMoved = !samePath(cwd, rt.cwd)
  rt.cwd = cwd
  const held = await read($, snapshot)
  const id = await $.session.id()
  const { transcriptPath } = await $.session.info()
  if (relocateSession(held.board, id, cwd, transcriptPath) !== held.board) {
    await change($, rt, board => relocateSession(board, id, cwd, transcriptPath))
  } else if (isMoved) {
    await bump($)
  }
}

/**
 * Takes up what another session wrote to the board since this one last looked, and a snapshot
 * that is behind the file for any other reason (never read, or started afresh by a swap).
 */
async function pollOnce($: EngineInterface, rt: Runtime): Promise<void> {
  try {
    const held = await read($, snapshot)
    const stands = await signatureOf($, await rootOf($, rt))
    if (isBehind(held.seen, stands, rt.quietSeen)) await refresh($, rt)
    await followHere($, rt)
    if ((await read($, view)).kind === 'card') await refreshLive($, rt)
    if ((await read($, backups)) === null) await refreshStats($, rt)
  } catch {
    // the next tick looks again
  }
}

/**
 * Brings every linked session's backup up to date: what covers a session that ended with no
 * `session.end` (a crash, a closed window) or ran while this mod was not loaded.
 */
async function sweep($: EngineInterface, rt: Runtime): Promise<void> {
  try {
    const held = await read($, snapshot)
    if (held.error !== null) return
    const root = await rootOf($, rt)
    const sessions = held.board.cards.flatMap(card => card.sessions)
    if (held.board.cards.length > 0) await keepPrevious($, root)
    for (const session of sessions) await backupSession($, root, session)
    await refreshStats($, rt)
  } catch {
    // the next session's start sweeps again
  }
}

// ---------------------------------------------------------------- drawing

type Drawn = {
  board: Board
  /** False until the board file has been read into the snapshot: an empty list then says nothing yet. */
  isRead: boolean
  now: number
  columns: number
  /** The card this session is linked to, if any. */
  hereCardId: string | null
  hereSessionId: string
  /** The sessions some window has open now. */
  live: readonly LiveSession[]
  line: string | null
  error: string | null
}

function drawList(
  $: EngineInterface,
  rt: Runtime,
  ui: Table,
  d: Drawn & { isAll: boolean; isDoneShown: boolean; stats: BackupStats | null; hasClient: boolean },
) {
  const { Box, Button, Client, Input, Text } = ui
  const t = rt.t
  const { active, done } = visible(d.board, d.isAll ? null : rt.cwd)
  // The grip and its gap at the left, the scrollbar's room at the right.
  const room = Math.max(12, d.columns - 3 - 3)

  // Under a card's title: the projects its sessions are in, how many sessions, when it last changed.
  // The projects are the sessions' own, since one card can hold sessions of several; the one this
  // window is in goes unsaid while the list shows that project alone.
  const under = (card: Card): string => {
    const projects = projectsOf(card)
    const isOnlyHere = !d.isAll && projects.length === 1 && samePath(projects[0]!, rt.cwd)
    const where =
      projects.length === 0 || isOnlyHere
        ? ''
        : projects.length === 1
          ? baseName(projects[0]!)
          : t.projectsMore(baseName(projects[0]!), projects.length)
    return [where, t.sessionCount(card.sessions.length), t.ago(ago(card.touchedAt, d.now))].filter(part => part !== '').join(' · ')
  }

  // One column of the row is the card's own bar, where the focus and the pointer show.
  const width = Math.max(10, room - 1)
  const row = (card: Card) => {
    const mark = card.status === 'done' ? 'x' : card.status === 'doing' ? '>' : '-'
    const title = fit(`${mark} ${card.title}`, width)
    return (
      <Button key={`card:${card.id}`} label={card.title} plain onPress={() => guarded($, rt, () => showCard($, rt, card.id))}>
        <Box flexDirection="column" width={width}>
          {card.status === 'done' ? (
            <Text dimColor>{title}</Text>
          ) : card.id === d.hereCardId ? (
            <Text color="claude" weight="bold">
              {title}
            </Text>
          ) : (
            <Text>{title}</Text>
          )}
          <Text dimColor>{fit(`  ${under(card)}`, width)}</Text>
        </Box>
      </Button>
    )
  }

  const footer = [
    d.stats === null || d.stats.count === 0 ? t.footerNoBackups : t.footerBackups(d.stats.count, formatBytes(d.stats.bytes)),
    d.hasClient && active.length > 1 ? t.dragHint : '',
  ]
    .filter(part => part !== '')
    .join(' · ')

  // Both scopes are always drawn, the one in force marked, so the row says what is shown now and
  // what a press would change it to. One label that flips reads as either.
  const scope = (isAllOption: boolean, label: string) =>
    d.isAll === isAllOption ? (
      <Button key={isAllOption ? 'scope:all' : 'scope:here'} plain onPress={() => undefined}>
        <Text weight="bold">{`(*) ${label}`}</Text>
      </Button>
    ) : (
      <Button
        key={isAllOption ? 'scope:all' : 'scope:here'}
        plain
        dimColor
        onPress={() => guarded($, rt, async () => void (await update($, isAllProjects, () => isAllOption)))}
      >
        {`( ) ${label}`}
      </Button>
    )

  return (
    <Box flexDirection="column">
      <Input
        key="new"
        placeholder={t.newPlaceholder}
        value={rt.drafts.get(NEW) ?? ''}
        submitLabel={t.add}
        autoFocus
        onInput={value => typed($, rt, NEW, value)}
        onSubmit={value =>
          guarded($, rt, async () => {
            rt.drafts.delete(NEW)
            await say($, await typedInField($, rt, value))
          })
        }
      />
      <Box flexDirection="row" gap={2} flexWrap="wrap">
        {scope(false, t.scopeHere(fit(baseName(rt.cwd), 16)))}
        {scope(true, t.scopeAll)}
      </Box>
      {d.error !== null && <Text color="error">{t.boardBroken(d.error)}</Text>}
      {d.line !== null && <Text color="warning">{d.line}</Text>}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
        {active.length === 0 && (
          <Text dimColor>{!d.isRead ? t.loading : d.isAll || d.board.cards.length === 0 ? t.empty : t.emptyHere}</Text>
        )}
        <Box flexDirection="row" gap={1}>
          {d.hasClient && active.length > 1 && (
            <Client
              key="drag"
              module="./drag.tsx"
              props={{ count: active.length, rowHeight: CARD_ROWS }}
              width={2}
              height={active.length * CARD_ROWS}
            />
          )}
          <Box flexDirection="column" flexGrow={1}>
            {active.map(row)}
          </Box>
        </Box>
        {done.length > 0 && (
          <Button key="done" plain dimColor onPress={() => guarded($, rt, async () => void (await update($, isDoneShown, on => !on)))}>
            {`${d.isDoneShown ? '[-]' : '[+]'} ${t.doneHeading} ${done.length}`}
          </Button>
        )}
        {d.isDoneShown && done.map(row)}
      </Box>
      <Text dimColor>{footer}</Text>
    </Box>
  )
}

function drawCard($: EngineInterface, rt: Runtime, ui: Table, d: Drawn & { card: Card | undefined; isConfirmingDelete: boolean; isAll: boolean }) {
  const { Box, Button, Input, Text } = ui
  const t = rt.t
  const back = (
    <Button key="back" onPress={() => guarded($, rt, () => showList($, rt))}>
      {t.back}
    </Button>
  )
  const card = d.card
  if (card === undefined) {
    return (
      <Box flexDirection="column">
        {back}
        <Text dimColor>{t.gone}</Text>
      </Box>
    )
  }

  const status = (value: CardStatus, label: string) =>
    card.status === value ? (
      <Button key={`status:${value}`} variant="primary" onPress={() => undefined}>
        {label}
      </Button>
    ) : (
      <Button key={`status:${value}`} onPress={() => guarded($, rt, () => setStatus($, rt, card.id, value))}>
        {label}
      </Button>
    )

  const field = (name: 'progress' | 'next', label: string) => {
    const key = draftKey(card.id, name)
    return (
      <Box flexDirection="column">
        <Text dimColor>{label}</Text>
        <Input
          key={`${name}:${card.id}`}
          rows={4}
          value={rt.drafts.get(key) ?? card[name]}
          submitLabel={t.save}
          onInput={value => typed($, rt, key, value)}
          onSubmit={value =>
            guarded($, rt, async () => {
              rt.drafts.set(key, value)
              await saveDrafts($, rt, false)
              await say($, t.saved)
            })
          }
        />
      </Box>
    )
  }

  const titleKey = draftKey(card.id, 'title')
  const isLinkedHere = card.sessions.some(s => s.id === d.hereSessionId)
  // Up and Down move the card in the list this view was opened from, which is not on screen here.
  // So the stretch of that list around the card is drawn under them, the card marked in it: a
  // press turns the list past the card, and the person sees where it went.
  const wheel = wheelOf(visible(d.board, d.isAll ? null : rt.cwd).active, card.id, WHEEL_REACH)
  // what is under the title scrolls, and its Box keeps three cells at the right for the scrollbar
  const wide = Math.max(12, d.columns - 2 - 3)
  const digits = wheel === null ? 1 : String(wheel.of).length
  // a row is: a marker's three cells, the place, two spaces, the title, and the band's closing space
  const wheelRow = (row: WheelRow): string => `${String(row.at).padStart(digits)}  ${fit(row.card.title, wide - digits - 6)}`

  // A session reads as its name, up to two rows of it, and under that the folder it is in (its
  // end kept when it is long: that is the part that tells folders apart) and when it was linked.
  // The one this window is in is set apart by a mark and the accent color, not by a word after it.
  const sessionBlock = (session: LinkedSession) => {
    const isHere = session.id === d.hereSessionId
    const isElsewhere = !isHere && d.live.some(one => one.sessionId === session.id)
    const name = session.name ?? t.unnamed(session.id.slice(0, 8))
    const linked = stamp(session.linkedAt)
    const where = `${fitStart(session.project, Math.max(8, d.columns - cellWidth(linked) - 4 - 3))} · ${linked}`
    return (
      <Box flexDirection="column">
        {isHere ? (
          <Text maxLines={2}>
            <Text color="claude" inverse>{` ${t.here} `}</Text>
            <Text color="claude" weight="bold">{` ${name}`}</Text>
          </Text>
        ) : isElsewhere ? (
          <Text maxLines={2}>
            {name}
            <Text color="warning">{`  ${t.openElsewhere}`}</Text>
          </Text>
        ) : (
          <Text maxLines={2}>{name}</Text>
        )}
        <Text dimColor>{where}</Text>
        <Box flexDirection="row" gap={1}>
          {!isHere && (
            <Button key={`go:${session.id}`} onPress={press => guarded($, rt, () => goSession($, rt, session, press.surface))}>
              {t.go}
            </Button>
          )}
          <Button key={`unlink:${session.id}`} onPress={() => guarded($, rt, () => unlink($, rt, session))}>
            {t.unlink}
          </Button>
        </Box>
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {back}
        {status('todo', t.statusTodo)}
        {status('doing', t.statusDoing)}
        {status('done', t.statusDone)}
      </Box>
      {d.error !== null && <Text color="error">{t.boardBroken(d.error)}</Text>}
      {d.line !== null && <Text color="warning">{d.line}</Text>}
      <Input
        key={`title:${card.id}`}
        label={t.fieldTitle}
        value={rt.drafts.get(titleKey) ?? card.title}
        submitLabel={t.save}
        onInput={value => typed($, rt, titleKey, value)}
        onSubmit={value => guarded($, rt, () => rename($, rt, card.id, value))}
      />
      {/* A card with several sessions is taller than a pane: the buttons and the title stay put
          and the rest scrolls, as the list does. */}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
      {field('progress', t.progressLabel)}
      {field('next', t.nextLabel)}
      <Text dimColor>{t.sessionsLabel}</Text>
      {card.sessions.length === 0 && <Text dimColor>{t.noSessions}</Text>}
      <Box flexDirection="column" gap={1}>
        {card.sessions.map(session => sessionBlock(session))}
      </Box>
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {!isLinkedHere && (
          <Button key="link" onPress={() => guarded($, rt, () => linkHere($, rt, card.id))}>
            {t.linkCurrent}
          </Button>
        )}
        <Button key="fill" onPress={() => guarded($, rt, () => fillNext($, rt, card))}>
          {t.fillNext}
        </Button>
      </Box>
      {d.isConfirmingDelete ? (
        <Box flexDirection="column">
          <Text color="warning">{t.confirmDelete(card.sessions.length)}</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="delete-yes" onPress={() => guarded($, rt, () => deleteCard($, rt, card))}>
              {t.confirmYes}
            </Button>
            <Button
              key="delete-no"
              onPress={() => guarded($, rt, async () => void (await update($, view, (): View => ({ kind: 'card', id: card.id, isConfirmingDelete: false }))))}
            >
              {t.confirmNo}
            </Button>
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column">
          {wheel !== null && (
            <Box flexDirection="column" marginTop={1}>
              <Text>{fit(t.order(d.isAll ? t.scopeAll : t.scopeHere(baseName(rt.cwd)), wheel.of), wide)}</Text>
              {/* Both stay where they are, over the rows, which come and go: at an end of the list
                  the one with nowhere to go is dimmed and does nothing, and the other has not moved
                  under the pointer of a person pressing again and again. */}
              <Box flexDirection="row" gap={1}>
                <Button key="up" dimColor={wheel.at === 1} onPress={() => guarded($, rt, async () => void (wheel.at > 1 && (await moveStep($, rt, card.id, -1))))}>
                  {t.moveUp}
                </Button>
                <Button key="down" dimColor={wheel.at === wheel.of} onPress={() => guarded($, rt, async () => void (wheel.at < wheel.of && (await moveStep($, rt, card.id, 1))))}>
                  {t.moveDown}
                </Button>
              </Box>
              {wheel.before > 0 && <Text dimColor>{`   ${t.orderBefore(wheel.before)}`}</Text>}
              {wheel.rows.map(row =>
                row.isCurrent ? (
                  <Text key={`wheel:${row.card.id}`} bold inverse>{` ▸ ${wheelRow(row)} `}</Text>
                ) : (
                  <Text key={`wheel:${row.card.id}`}>{`   ${wheelRow(row)}`}</Text>
                ),
              )}
              {wheel.after > 0 && <Text dimColor>{`   ${t.orderAfter(wheel.after)}`}</Text>}
            </Box>
          )}
          <Box flexDirection="row" marginTop={1}>
            <Button
              key="delete"
              onPress={() => guarded($, rt, async () => void (await update($, view, (): View => ({ kind: 'card', id: card.id, isConfirmingDelete: true }))))}
            >
              {t.remove}
            </Button>
          </Box>
        </Box>
      )}
      <Text dimColor>{`${t.created(stamp(card.createdAt))} · ${t.touched(t.ago(ago(card.touchedAt, d.now)))}`}</Text>
      </Box>
    </Box>
  )
}

// ---------------------------------------------------------------- the hooks

export const register: Register = (on, rawOptions) => {
  const rt: Runtime = {
    t: messages('en'),
    root: null,
    cwd: '',
    drafts: new Map(),
    flush: null,
    poll: null,
    quietSeen: '',
  }

  on('session.start', async ($, e, next) => {
    rt.t = messages(await pickLang($, rawOptions?.language))
    rt.cwd = e.cwd
    await $.command.register({
      name: 'todo',
      description: rt.t.commandDescription,
      argumentHint: rt.t.argumentHint,
      immediate: true,
    })
    await refresh($, rt)
    rt.poll?.cancel()
    rt.poll = null
    if (e.isInteractive) {
      rt.poll = $.clock.every(POLL_MS, () => void pollOnce($, rt))
      void sweep($, rt)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    try {
      await saveDrafts($, rt, true)
      await backupHere($, rt, e.sessionId)
    } catch {
      // the next session's sweep copies what this one could not
    }
    if (e.reason === 'clear' || e.reason === 'resume') {
      // The process goes on under another session: the band and the pane read its id anew.
      await bump($).catch(() => undefined)
    } else {
      rt.poll?.cancel()
      rt.poll = null
      rt.flush?.cancel()
      rt.flush = null
    }
    return next(e)
  })

  // A resume, a clear, a branch or a rewind: once the conversation is swapped, another session is "this one".
  // This mod never stands in a swap's way: should the hook fail, the swap goes on as asked.
  on('session.load', async ($, e, next) => {
    const swapped = await next(e)
    await afterSwap($, rt).catch(() => undefined)
    return swapped
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'todo' }, async ($, e) => {
    const t = rt.t
    const command = parseArgs(e.args)
    try {
      switch (command.kind) {
        case 'open': {
          await showList($, rt).catch(() => undefined)
          await refresh($, rt)
          void refreshStats($, rt)
          const opened = await $.ui.open({ id: PANE, title: t.paneTitle, focus: true, columns: 48, rows: 16 })
          await bump($)
          if (opened.isPlaced) return {}
          const held = await read($, snapshot)
          return { text: boardText(t, held.board, await $.clock.now()), isTextDisplayOnly: true as const }
        }
        case 'add':
          return { text: await addTopic($, rt, command.title), isTextDisplayOnly: true as const }
        case 'doctor':
          return { text: await doctor($, rt, e.presentation), isTextDisplayOnly: true as const }
        case 'close':
          await closePane($, rt)
          return {}
        default:
          return { text: t.usage, isTextDisplayOnly: true as const }
      }
    } catch (err) {
      return { text: t.failed(messageOf(err)), isTextDisplayOnly: true as const }
    }
  })

  // The person closed the pane (its mark, ctrl+x x): what was typed is saved, and the line above the
  // prompt draws its mark as closed. The close itself is never held up.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) await saveDrafts($, rt, true).catch(() => undefined)
    const closed = await next(e)
    if (e.id === PANE) await bump($).catch(() => undefined)
    return closed
  }).catch(($, e, next) => next(e))

  // The grip column posts the row it moved and where to.
  on('ui.message', async ($, e, next) => {
    const data = e.data as { kind?: unknown; from?: unknown; to?: unknown } | null
    if (e.element === 'drag' && data !== null && typeof data === 'object' && data.kind === 'move') {
      const { from, to } = data
      if (typeof from === 'number' && typeof to === 'number') await guarded($, rt, () => moveShown($, rt, from, to))
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e) as Table
    const held = await read($, snapshot)
    const shown = await read($, view)
    const isAll = await read($, isAllProjects)
    const showsDone = await read($, isDoneShown)
    const line = await read($, notice)
    const stats = await read($, backups)
    const open = await read($, live)
    await read($, tick)
    const hereSessionId = await $.session.id()
    const drawn: Drawn = {
      board: held.board,
      isRead: held.seen !== '',
      now: await $.clock.now(),
      columns: e.props.bodyColumns,
      hereCardId: cardOfSession(held.board, hereSessionId)?.id ?? null,
      hereSessionId,
      live: open,
      line,
      error: held.error,
    }
    if (shown.kind === 'card') {
      return drawCard($, rt, ui, { ...drawn, card: findCard(held.board, shown.id), isConfirmingDelete: shown.isConfirmingDelete, isAll })
    }
    const hasClient = e.surface === 'terminal' || e.surface === 'desktop'
    return drawList($, rt, ui, { ...drawn, isAll, isDoneShown: showsDone, stats, hasClient })
  })

  // Two rows above the prompt while this session belongs to a card: the topic, and what comes next.
  // A press on the topic opens the pane on its card; a press while the pane is up closes it.
  //
  // The press must work twice with the pointer left where it is. Opening the pane narrows the
  // chat's column, and what the engine draws between the band and the prompt can then take one
  // row more (a /buddy pet goes from beside the prompt to a row of its own), which lifts the band
  // one row. So the target is the topic's row while the pane is closed and both rows while it is
  // open, each as wide as the other: the cell under a press on the topic is the target again
  // after the pane opened, whether the band stayed or rose a row, and again after it closed.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const held = await read($, snapshot)
    await read($, tick)
    const card = cardOfSession(held.board, await $.session.id())
    if (card === undefined) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const upcoming = firstLine(rt.drafts.get(draftKey(card.id, 'next')) ?? card.next)
    const isUp = await isPaneUp($)
    // The same width whichever way the pane is, so the target does not change under the pointer.
    const width = Math.max(12, Math.min(BAND_COLUMNS, e.props.bodyColumns - 2))
    const topic = `${isUp ? '▾' : '▸'} ${fit(card.title, width - 2)}`
    const coming = `  ${fit(upcoming === '' ? rt.t.bandNoNext : `${rt.t.bandNext}: ${upcoming}`, width - 2)}`
    const toggle = () => guarded($, rt, () => togglePane($, rt, card.id))
    if (isUp) {
      return (
        <Button key="open" label={topic} plain onPress={toggle}>
          <Box flexDirection="column" width={width}>
            <Text>{topic}</Text>
            <Text dimColor>{coming}</Text>
          </Box>
        </Button>
      )
    }
    return (
      <Box flexDirection="column">
        <Button key="open" label={topic} plain onPress={toggle}>
          <Box flexDirection="column" width={width}>
            <Text>{topic}</Text>
          </Box>
        </Button>
        <Box paddingLeft={1}>
          <Text dimColor>{coming}</Text>
        </Box>
      </Box>
    )
  })
}
