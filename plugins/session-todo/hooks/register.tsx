import { atom, read, update } from 'claude-code'
import type { CommandPresentation, Elements, EngineInterface, Register, RenderSurface, Timer } from 'claude-code'

import {
  addCard,
  ago,
  applyDrafts,
  baseName,
  cardOfSession,
  cardsOpenElsewhere,
  cellWidth,
  cleanNote,
  cleanTitle,
  dirOf,
  draftKey,
  elementKey,
  EMPTY,
  fieldRows,
  findCard,
  insertedAt,
  firstLine,
  fit,
  fitStart,
  formatBytes,
  isBehind,
  isFolderOf,
  isSameLive,
  linkSession,
  moveWithin,
  newCardId,
  NOTE_FIELDS,
  noteFieldOf,
  noteOfElement,
  parseArgs,
  patchCard,
  projectsOf,
  relocateSession,
  removeCard,
  restKey,
  resumeCommand,
  samePath,
  sectionOf,
  sessionForNewCard,
  setSessionNames,
  setSessionProjects,
  stamp,
  unlinkSession,
  visible,
  wheelOf,
  withNewLine,
  wrappedRows,
} from './core'
import type { NoteField, Section, WheelRow } from './core'
import { fixedLang, langOfLocale, messages } from './messages'
import type { Lang, Messages } from './messages'
import {
  backupPath,
  backupSession,
  backupStats,
  boardPath,
  factsOf,
  findProjectDir,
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
/** A note field is this tall at least, so an empty one is still a place to click, and this tall at most. */
const NOTE_MIN_ROWS = 2
const NOTE_MAX_ROWS = 24
/**
 * How a note field is drawn on the terminal while it has the keys: as a field of one line, told
 * here from a number of rows.
 *
 * While a field of several rows has the keys, the terminal draws what the keys do beside its
 * first row (`  ⏎ save · \⏎ new line`) and wraps the text in the cells left of that: about half
 * of a pane's width, the other half empty under the hint. No prop takes the hint away, nothing
 * painted over it stays over it (it follows the first row's text), and a field cannot be made
 * wider than its site to push it out of sight. A field of one line draws a single mark for Enter
 * instead, wraps its text over as many rows as it needs, across the whole width, and takes a new
 * line from alt+Enter. What it lacks is done here: a backslash before Enter is taken as a new
 * line (withNewLine).
 *
 * At rest it would show one row, cut short. Nor is a note at rest a field of several rows: such
 * a field shows as many rows as it was given and no more, and how many a text needs only the
 * terminal knows (it breaks lines at spaces, and a pasted line break its own way), so a count
 * made here came out a row short and the end of the text could not be seen. At rest the terminal
 * draws a note as its text, which it wraps itself and shows whole however long; a press on the
 * text makes it the field to type in (editNote).
 */
const ONE_LINE = 0

/** The colour of what this window's own session is on, and of what another window has open. */
const HERE_COLOR = 'claude'
const ELSEWHERE_COLOR = 'success'

const NO_BOARD: BoardSnapshot = { board: EMPTY, error: null, seen: '' }
const LIST: View = { kind: 'list' }
const NO_STATS: BackupStats | null = null
const NO_NOTICE: string | null = null
const NO_LIVE: LiveSession[] = []

const snapshot = atom({ plugin: 'session-todo', key: 'snapshot' } as const, NO_BOARD, { shape: 'snapshot-2' })
const view = atom({ plugin: 'session-todo', key: 'view' } as const, LIST, { shape: 'view-2' })
const isAllProjects = atom({ plugin: 'session-todo', key: 'isAllProjects' } as const, true)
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
  /**
   * The folder this window belongs to: the one its session's transcript is kept under, which is
   * where the engine looks for the sessions it can swap in. Not where the session stands, which
   * a `cd` in its shell changes.
   */
  project: string
  /** What `project` was last worked out from: the transcript, and where the session stood. */
  projectFrom: string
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
  /**
   * The note field that has the keys, by its draft's key, as far as this mod was told (the ring
   * moved onto it, or it was typed in). It is drawn taller: its text wraps narrower while typed.
   */
  focused: string | null
  /** How each note field was last drawn, by its draft's key: its rows, or ONE_LINE. */
  drawn: Map<string, number>
  /** The cells across a note field, and whether a terminal drew it, as the card was last drawn. */
  noteWidth: number
  isTerminal: boolean
  /** The one character the last edit of a note field put in, and where: a backslash, then Enter, asks for a new line there. */
  lastInsert: { key: string; at: number; char: string } | null
  /**
   * How many times each field of a card was drawn anew, by its draft's key: after each Enter in
   * it, and each time its text is set from outside it. A field is drawn under a key that tells
   * its turn, so each time it is a new element (drawAnew).
   */
  turns: Map<string, number>
  /** Whether each note field held any text as last drawn, by its draft's key: one that does has a button that empties it. */
  filled: Map<string, boolean>
  /** The text the last note field emptied at a press held, while it can be put back: until something else is typed there, or the card is left. */
  cleared: { key: string; text: string } | null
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
  const pending = [...rt.drafts].filter(([key]) => noteFieldOf(key) !== null)
  if (pending.length === 0) return
  const now = await $.clock.now()
  await change($, rt, board => applyDrafts(board, pending, now), isQuiet)
  if (!isQuiet) for (const [key] of pending) rt.drafts.delete(key)
}

/**
 * How a note field is drawn: on the terminal, while it has the keys, as a field of one line
 * (ONE_LINE); else with the rows its text wraps onto across the field, and one more to go on
 * typing in while it has the keys.
 */
function noteLook(isTyped: boolean, isTerminal: boolean, value: string, width: number): number {
  if (isTyped && isTerminal) return ONE_LINE
  return fieldRows(value, width, isTyped ? 1 : 0, NOTE_MIN_ROWS, NOTE_MAX_ROWS)
}

/** Takes up what was typed in a field. `before` is the field's text as drawn, for the first edit of it. */
function typed($: EngineInterface, rt: Runtime, key: string, value: string, before?: string): void {
  const was = rt.drafts.get(key) ?? before
  rt.drafts.set(key, value)
  if (noteFieldOf(key) === null) return
  const put = was === undefined ? null : insertedAt(was, value)
  rt.lastInsert = put === null ? null : { key, at: put.at, char: put.char }
  rt.flush?.cancel()
  rt.flush = $.clock.after(FLUSH_MS, () => void saveDrafts($, rt, true).catch(() => undefined))
  // A field typed in has the keys. Once it should be drawn another way than it was (as a field
  // to type in, or taller), the card is drawn again. The engine keeps the caret where it is.
  rt.focused = key
  const drawn = rt.drawn.get(key)
  const isLookStale = drawn !== undefined && noteLook(true, rt.isTerminal, value, rt.noteWidth) !== drawn
  // The button beside the field's name empties a field that holds text, and puts back what it
  // emptied while the field is still empty: typing changes which of the two it is.
  const isButtonStale = rt.filled.get(key) !== undefined && rt.filled.get(key) !== (value !== '')
  if (rt.cleared !== null && rt.cleared.key === key && value !== '') rt.cleared = null
  if (isLookStale || isButtonStale) void bump($).catch(() => undefined)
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

/**
 * The folder this window belongs to, found from where its session's transcript lies. Worked out
 * again only when the session stands elsewhere or has another transcript. Where it cannot be
 * told (a transcript kept under a name this mod does not expect), where the session stands.
 */
async function projectHere($: EngineInterface, rt: Runtime): Promise<string> {
  const cwd = await $.session.cwd()
  const { transcriptPath } = await $.session.info()
  const from = `${transcriptPath}\n${cwd}`
  if (from !== rt.projectFrom) {
    rt.project = (await findProjectDir($, transcriptPath, [cwd]).catch(() => null)) ?? cwd
    rt.projectFrom = from
  }
  return rt.project
}

/**
 * Sets right the folder a card recorded for each of these sessions, where it is not the folder
 * the session belongs to. A card that linked a session used to record where the session stood,
 * which a `cd` in its shell may have made a part of its project: a window sent there finds no
 * such session. Only a record that does not fit where its transcript lies is looked into.
 */
async function mendProjects($: EngineInterface, rt: Runtime, sessions: readonly LinkedSession[]): Promise<void> {
  const root = await rootOf($, rt)
  const found = new Map<string, string>()
  for (const session of sessions) {
    if (session.transcriptPath === '' || isFolderOf(baseName(dirOf(session.transcriptPath)), session.project)) continue
    const project = await findProjectDir($, session.transcriptPath, [session.project], backupPath(root, session.id)).catch(() => null)
    if (project !== null) found.set(session.id, project)
  }
  if (found.size > 0) await change($, rt, board => setSessionProjects(board, found))
}

/**
 * Reads which sessions are open on this machine now into the state the list and the card view
 * draw from. Only a change is taken up, so a reading that says what the last one said draws
 * nothing again.
 */
async function refreshLive($: EngineInterface, rt: Runtime): Promise<LiveSession[]> {
  const open = await liveSessions($, await rootOf($, rt))
  if (!isSameLive(open, await read($, live))) await update($, live, () => open)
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
  await mendProjects($, rt, card.sessions)
}

/**
 * This session as a card would link it. Null for a session that keeps no transcript on this
 * machine, and, unless `isEmptyTaken`, for one the model has not answered in yet.
 *
 * A card a person makes takes the session it was made in only once there is a conversation in
 * it: a window opened to note a few topics down is not the place any of them is worked on. A
 * person who presses "link this session" has said which session they mean, so that press takes
 * an empty one too: a session just opened for the card's work, named with /rename or not yet.
 * The engine writes such a session's transcript with its first record (a /rename is one), and
 * until then there is nothing to copy or to come back to, which the backup and Go both allow for.
 */
async function hereSession($: EngineInterface, rt: Runtime, isEmptyTaken = false): Promise<LinkedSession | null> {
  const { transcriptPath } = await $.session.info()
  if (transcriptPath === '') return null
  if (!isEmptyTaken && !(await hasConversation($))) return null
  const session: LinkedSession = { id: await $.session.id(), project: await projectHere($, rt), transcriptPath, linkedAt: await $.clock.now() }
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
    return addCard(board, { id, title, project: rt.project, now, session: linked })
  })
  if (linked === null) return rt.t.added(title)
  await backupNow($, rt, linked)
  return rt.t.addedLinked(title)
}

/**
 * What the pane's own field takes, and the line that says what became of it. While the pane holds
 * the keys, a `/todo …` line a person means for the prompt lands in this field: it is taken as
 * that command, never kept as a topic named after it. A title that only opens with the command's
 * name ("/todo 改版") is still a title.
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

/**
 * Brings a card's row to the middle of the list's window, its neighbours on both sides. The
 * list starts at its top each time the pane opens on it or comes back to it from a card (the
 * terminal keeps no place in a drawing it is not showing), and a person then has to look for
 * the place they were at: the card they are on, or came from, says where that is. A list that
 * fits its window does not move, and a card the list does not draw (a done one, folded away)
 * leaves it where it is.
 */
async function reveal($: EngineInterface, cardId: string | null | undefined): Promise<void> {
  if (cardId === null || cardId === undefined) return
  try {
    await $.ui.scroll({ in: PANE, to: { key: `card:${cardId}` }, block: 'center' })
  } catch {
    // no such row, or no pane up: the list stays as it is
  }
}

/** Shows the list, with the row of `from`, the card the person comes back from, in its window. */
async function showList($: EngineInterface, rt: Runtime, from?: string): Promise<void> {
  rt.focused = null
  rt.cleared = null
  await saveDrafts($, rt, false)
  // what the last press in a card came to is said in that card, not over the list
  await say($, null)
  await update($, view, () => LIST)
  void refreshLive($, rt).catch(() => undefined)
  await reveal($, from)
}

async function showCard($: EngineInterface, rt: Runtime, id: string): Promise<void> {
  rt.focused = null
  rt.cleared = null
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
  rt.focused = null
  await saveDrafts($, rt, false).catch(() => undefined)
  await $.ui.close({ id: PANE })
  await bump($)
}

/**
 * The press on the line above the prompt: opens the pane on the list, this session's card in its
 * window, and closes the pane when it is up. The list, not the card: the line above the prompt
 * already says what the card says, and the list is where a person sees what else there is to do.
 */
async function togglePane($: EngineInterface, rt: Runtime, cardId: string): Promise<void> {
  if (await isPaneUp($)) {
    await closePane($, rt)
    return
  }
  await showList($, rt).catch(() => undefined)
  await refresh($, rt)
  void refreshStats($, rt)
  await $.ui.open({ id: PANE, title: rt.t.paneTitle, columns: 48, rows: 16 })
  await bump($)
  await reveal($, cardId)
}

async function setStatus($: EngineInterface, rt: Runtime, id: string, status: CardStatus): Promise<void> {
  const now = await $.clock.now()
  await change($, rt, board => patchCard(board, id, { status }, now))
}

/**
 * Draws a card's field as a new element, and puts the keys in it: once Enter was pressed in it,
 * and when its text was set from outside it (emptied at a press, or put back).
 *
 * The engine empties a field as it submits it, and does not fill it again from a hook that draws
 * the text it drew before: a field keeps what the person did to it "until the hook draws
 * another". So Enter in a field whose text had not changed since it was drawn left the field
 * blank, the text saved and out of sight. A new key makes it an element the engine has not seen,
 * which takes its `value` as given; the ring, left on nothing by that, is sent to it.
 */
async function drawAnew($: EngineInterface, rt: Runtime, cardId: string, field: 'title' | NoteField): Promise<void> {
  const key = draftKey(cardId, field)
  const turn = (rt.turns.get(key) ?? 0) + 1
  rt.turns.set(key, turn)
  // A note is a field only while it is the one typed in (at rest the terminal draws its text),
  // so it is made that one before it is drawn: the ring can be sent only to what is on screen.
  if (field !== 'title') rt.focused = key
  await bump($)
  let isIn = false
  try {
    isIn = (await $.ui.focus({ requestId: PANE, key: elementKey(cardId, field, turn) })).deny === undefined
  } catch {
    // the pane gave the keys up meanwhile
  }
  if (field === 'title') return
  // without the keys it is drawn at rest, its text in it
  if (!isIn && rt.focused === key) rt.focused = null
  await bump($)
}

/**
 * Makes a note the field to type in, at a press on its text. The pane takes the keyboard first
 * when it does not hold it: a press reaches a button in a pane without the keys, and the ring
 * can be sent only within a pane that has them.
 */
async function editNote($: EngineInterface, rt: Runtime, cardId: string, name: NoteField): Promise<void> {
  const key = draftKey(cardId, name)
  const hasKeys = (await $.ui.panes()).some(pane => pane.id === PANE && pane.isFocused)
  if (!hasKeys) await $.ui.open({ id: PANE, title: rt.t.paneTitle, focus: true, columns: 48, rows: 16 })
  rt.focused = key
  await bump($)
  let isIn = false
  try {
    isIn = (await $.ui.focus({ requestId: PANE, key: elementKey(cardId, name, rt.turns.get(key) ?? 0) })).deny === undefined
  } catch {
    // no keys to be had (no surface takes them): the note stays as its text
  }
  if (!isIn && rt.focused === key) {
    rt.focused = null
    await bump($)
  }
}

/**
 * Empties a note field at one press. What it held is kept for as long as the field stays empty
 * and the card stays open: the same button, in the same place, puts it back, so a press that
 * was not meant costs one more press and nothing else.
 */
async function clearNote($: EngineInterface, rt: Runtime, cardId: string, name: NoteField): Promise<void> {
  const key = draftKey(cardId, name)
  const text = rt.drafts.get(key) ?? findCard((await read($, snapshot)).board, cardId)?.[name] ?? ''
  if (text === '') return
  rt.cleared = { key, text }
  rt.lastInsert = null
  rt.drafts.set(key, '')
  await saveDrafts($, rt, false)
  await say($, rt.t.cleared)
  await drawAnew($, rt, cardId, name)
}

/** Puts back what the last press of a field's Clear emptied it of. */
async function restoreNote($: EngineInterface, rt: Runtime, cardId: string, name: NoteField): Promise<void> {
  const key = draftKey(cardId, name)
  const back = rt.cleared
  if (back === null || back.key !== key) return
  rt.cleared = null
  rt.drafts.set(key, back.text)
  await saveDrafts($, rt, false)
  await say($, rt.t.restoredText)
  await drawAnew($, rt, cardId, name)
}

async function rename($: EngineInterface, rt: Runtime, id: string, raw: string): Promise<void> {
  const title = cleanTitle(raw)
  rt.drafts.delete(draftKey(id, 'title'))
  if (title === '') {
    await say($, rt.t.emptyTitle)
    await drawAnew($, rt, id, 'title')
    return
  }
  const now = await $.clock.now()
  await change($, rt, board => patchCard(board, id, { title }, now))
  await say($, rt.t.saved)
  await drawAnew($, rt, id, 'title')
}

async function linkHere($: EngineInterface, rt: Runtime, cardId: string): Promise<void> {
  const here = await hereSession($, rt, true)
  if (here === null) {
    await say($, rt.t.cannotLink)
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
  for (const field of ['title', ...NOTE_FIELDS] as const) rt.drafts.delete(draftKey(card.id, field))
  await update($, view, () => LIST)
  await refreshStats($, rt)
}

/** The ids one stretch of the list shows (the cards under way, or those done), in the order it shows them. */
async function shownIds($: EngineInterface, rt: Runtime, section: Section): Promise<string[]> {
  const held = await read($, snapshot)
  const isAll = await read($, isAllProjects)
  return visible(held.board, isAll ? null : rt.project)[section].map(c => c.id)
}

async function moveShown($: EngineInterface, rt: Runtime, section: Section, from: number, to: number): Promise<void> {
  const ids = await shownIds($, rt, section)
  await change($, rt, board => moveWithin(board, ids, from, to))
}

/** Moves a card one place among the cards of its own stretch: a done card among the done ones. */
async function moveStep($: EngineInterface, rt: Runtime, cardId: string, delta: number): Promise<void> {
  const card = findCard((await read($, snapshot)).board, cardId)
  if (card === undefined) return
  const ids = await shownIds($, rt, sectionOf(card))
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
  linked: LinkedSession,
  surface: RenderSurface,
): Promise<void> {
  const t = rt.t
  const here = await $.session.id()
  if (linked.id === here) {
    await say($, t.alreadyHere)
    return
  }
  // Two windows on one session each go on from what they loaded and write the same transcript,
  // neither seeing the other's work. The engine says so once it has happened; this says so before.
  const open = await refreshLive($, rt).catch(() => NO_LIVE)
  const shown = await read($, view)
  const isConfirmed = shown.kind === 'card' && shown.goConfirm === linked.id
  if (open.some(one => one.sessionId === linked.id) && !isConfirmed) {
    await update($, view, (held): View => (held.kind === 'card' ? { ...held, goConfirm: linked.id } : held))
    await say($, t.goConfirm(linked.name ?? t.unnamed(linked.id.slice(0, 8))))
    return
  }
  // The folder the window is sent to must be the one the session belongs to: what the card holds
  // for it is set right first, and the session is taken as the board has it now, not as it was
  // when the button was drawn.
  await mendProjects($, rt, [linked]).catch(() => undefined)
  const session = cardOfSession((await read($, snapshot)).board, linked.id)?.sessions.find(s => s.id === linked.id) ?? linked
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
  lines.push(`${d.project}: ${await projectHere($, rt)}`)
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
  // The view started afresh too, so the pane is on the list, at its top: the card of the session
  // the window is in now is brought into its window.
  if ((await read($, view)).kind === 'list') {
    await reveal($, cardOfSession((await read($, snapshot)).board, await $.session.id())?.id)
  }
}

/**
 * Keeps up with where this window and its session are: the folder the window belongs to (a `/cd`
 * or a swap may have changed it; a `cd` in the session's shell does not), and, for a session a
 * card holds, the transcript's place after a `/cd` moved it, so its backup and its way back go
 * on working.
 */
async function followHere($: EngineInterface, rt: Runtime): Promise<void> {
  const was = rt.project
  const project = await projectHere($, rt)
  const isMoved = !samePath(project, was)
  const held = await read($, snapshot)
  const id = await $.session.id()
  const { transcriptPath } = await $.session.info()
  if (relocateSession(held.board, id, project, transcriptPath) !== held.board) {
    await change($, rt, board => relocateSession(board, id, project, transcriptPath))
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
    if (await isPaneUp($)) await refreshLive($, rt)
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
    await mendProjects($, rt, sessions).catch(() => undefined)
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
  /** Whether the pane has the keyboard. Esc hands the keys back to the prompt and leaves the ring where it was. */
  hasKeys: boolean
  /** Whether a terminal draws this: its fields draw a hint of their own beside them. */
  isTerminal: boolean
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
  const { active, done } = visible(d.board, d.isAll ? null : rt.project)
  // The grip and its gap at the left, the scrollbar's room at the right.
  const room = Math.max(12, d.columns - 3 - 3)

  // Under a card's title: the projects its sessions are in, how many sessions, when it last changed.
  // The projects are the sessions' own, since one card can hold sessions of several; the one this
  // window is in goes unsaid while the list shows that project alone.
  const under = (card: Card): string => {
    const projects = projectsOf(card)
    const isOnlyHere = !d.isAll && projects.length === 1 && samePath(projects[0]!, rt.project)
    const where =
      projects.length === 0 || isOnlyHere
        ? ''
        : projects.length === 1
          ? baseName(projects[0]!)
          : t.projectsMore(baseName(projects[0]!), projects.length)
    return [where, t.sessionCount(card.sessions.length), t.ago(ago(card.touchedAt, d.now))].filter(part => part !== '').join(' · ')
  }

  // What is at work now stands out of the list by its colour: the card this window's session
  // belongs to, and, in another colour, each card some other window has a session of open. A done
  // card stays dim whichever window is on it: the list is read for what is still to do.
  const elsewhere = cardsOpenElsewhere(d.board, d.live.map(one => one.sessionId), d.hereSessionId)
  const isHere = (card: Card): boolean => card.status !== 'done' && card.id === d.hereCardId
  const isElsewhere = (card: Card): boolean => card.status !== 'done' && !isHere(card) && elsewhere.includes(card.id)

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
          ) : isHere(card) ? (
            <Text color={HERE_COLOR} weight="bold">
              {title}
            </Text>
          ) : isElsewhere(card) ? (
            <Text color={ELSEWHERE_COLOR} weight="bold">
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

  // A stretch of the list with its grip column: the cards under way, or those done. Each has
  // an order of its own, so each has grips of its own.
  const stretch = (cards: Card[], section: Section) => (
    <Box flexDirection="row" gap={1}>
      {d.hasClient && cards.length > 1 && (
        <Client
          key={section === 'done' ? 'drag-done' : 'drag'}
          module="./drag.tsx"
          props={{ count: cards.length, rowHeight: CARD_ROWS, group: section }}
          width={2}
          height={cards.length * CARD_ROWS}
        />
      )}
      <Box flexDirection="column" flexGrow={1}>
        {cards.map(row)}
      </Box>
    </Box>
  )
  const hasHere = active.some(isHere)
  const hasElsewhere = active.some(isElsewhere)

  const footer = [
    d.stats === null || d.stats.count === 0 ? t.footerNoBackups : t.footerBackups(d.stats.count, formatBytes(d.stats.bytes)),
    d.hasClient && (active.length > 1 || (d.isDoneShown && done.length > 1)) ? t.dragHint : '',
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
        {scope(true, t.scopeAll)}
        {scope(false, t.scopeHere(fit(baseName(rt.project), 16)))}
      </Box>
      {d.error !== null && <Text color="error">{t.boardBroken(d.error)}</Text>}
      {d.line !== null && <Text color="warning">{d.line}</Text>}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
        {active.length === 0 && (
          <Text dimColor>{!d.isRead ? t.loading : d.isAll || d.board.cards.length === 0 ? t.empty : t.emptyHere}</Text>
        )}
        {stretch(active, 'active')}
        {done.length > 0 && (
          <Button key="done" plain dimColor onPress={() => guarded($, rt, async () => void (await update($, isDoneShown, on => !on)))}>
            {`${d.isDoneShown ? '[-]' : '[+]'} ${t.doneHeading} ${done.length}`}
          </Button>
        )}
        {d.isDoneShown && stretch(done, 'done')}
      </Box>
      {/* What the two colours say, once either is in the list. */}
      {(hasHere || hasElsewhere) && (
        <Box flexDirection="row" gap={2}>
          {hasHere && (
            <Text color={HERE_COLOR} weight="bold">
              {t.legendHere}
            </Text>
          )}
          {hasElsewhere && (
            <Text color={ELSEWHERE_COLOR} weight="bold">
              {t.legendElsewhere}
            </Text>
          )}
        </Box>
      )}
      <Text dimColor>{footer}</Text>
    </Box>
  )
}

function drawCard($: EngineInterface, rt: Runtime, ui: Table, d: Drawn & { card: Card | undefined; isConfirmingDelete: boolean; isAll: boolean }) {
  const { Box, Button, Input, Text } = ui
  const t = rt.t
  // Back to the list, with this card's row in its window: the person is where they came from.
  const back = (
    <Button key="back" onPress={() => guarded($, rt, () => showList($, rt, d.card?.id))}>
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

  // The scrolling Box under the title keeps three cells at its right for the scrollbar.
  const noteWidth = Math.max(12, d.columns - 3)
  rt.noteWidth = noteWidth
  rt.isTerminal = d.isTerminal
  // Esc hands the keys back to the prompt and tells no one: a pane without the keys has no field
  // typed in, whatever it had.
  if (!d.hasKeys) rt.focused = null
  // A note is drawn one of two ways. While it is typed in, it is a field: on the terminal one of
  // one line (see ONE_LINE), which grows by itself. At rest the terminal draws its text, whole,
  // as a button whose press makes it that field; any other surface draws a field of several rows
  // either way, as tall as the text.
  const field = (name: NoteField, label: string, placeholder?: string) => {
    const key = draftKey(card.id, name)
    const value = rt.drafts.get(key) ?? card[name]
    const isTyped = d.hasKeys && rt.focused === key
    const isText = d.isTerminal && !isTyped
    const look = noteLook(isTyped, d.isTerminal, value, noteWidth)
    if (isText) rt.drawn.delete(key)
    else rt.drawn.set(key, look)
    const isFilled = value !== ''
    rt.filled.set(key, isFilled)
    const canPutBack = !isFilled && rt.cleared !== null && rt.cleared.key === key
    const hint = placeholder ?? t.emptyNote
    return (
      <Box flexDirection="column">
        {/* One button, in one place, for both: a press that emptied the field by mistake is
            undone by a second press with the pointer left where it is.

            It is always drawn, dimmed and idle beside an empty field. A button that came with
            the first character typed would be a new stop in the pane's ring, drawn while the
            field has the keys: the ring lets go of the field for it, and what is typed next
            lands in the prompt (Claude Code 2.1.358). */}
        <Box flexDirection="row" gap={1}>
          <Text dimColor>{label}</Text>
          {canPutBack ? (
            <Button key={`clear:${name}:${card.id}`} onPress={() => guarded($, rt, () => restoreNote($, rt, card.id, name))}>
              {t.unclear}
            </Button>
          ) : (
            <Button key={`clear:${name}:${card.id}`} dimColor={!isFilled} onPress={() => guarded($, rt, () => clearNote($, rt, card.id, name))}>
              {t.clear}
            </Button>
          )}
        </Box>
        {isText ? (
          // One column of the button is its own bar, where the focus and the pointer show.
          <Button key={restKey(card.id, name)} label={label} plain onPress={() => guarded($, rt, () => editNote($, rt, card.id, name))}>
            <Box flexDirection="column" width={noteWidth - 1}>
              {isFilled ? <Text>{cleanNote(value)}</Text> : <Text dimColor>{hint}</Text>}
            </Box>
          </Button>
        ) : (
          // The Box of a set width is not for looks. Inside a Box that scrolls, a field of
          // several rows that has the keys and no such Box around it draws one row of its text,
          // cut short, and nothing of the rest (Claude Code 2.1.358).
          <Box flexDirection="column" width={noteWidth}>
            <Input
              key={elementKey(card.id, name, rt.turns.get(key) ?? 0)}
              {...(look === ONE_LINE ? {} : { rows: look })}
              placeholder={hint}
              value={value}
              submitLabel={d.isTerminal ? '' : t.save}
              onInput={typedValue => typed($, rt, key, typedValue, value)}
              onSubmit={typedValue =>
                guarded($, rt, async () => {
                  // On the terminal the field typed in takes Enter as submit whatever stands
                  // before it: a backslash just typed there asks for a new line, not for a save.
                  const last = rt.lastInsert !== null && rt.lastInsert.key === key ? rt.lastInsert : null
                  const broken = d.isTerminal ? withNewLine(typedValue, last) : null
                  if (broken !== null) {
                    typed($, rt, key, broken)
                    await drawAnew($, rt, card.id, name)
                    return
                  }
                  rt.lastInsert = null
                  rt.drafts.set(key, typedValue)
                  await saveDrafts($, rt, false)
                  await say($, t.saved)
                  await drawAnew($, rt, card.id, name)
                })
              }
            />
          </Box>
        )}
        {!isText && look !== ONE_LINE && wrappedRows(value, noteWidth) > NOTE_MAX_ROWS && <Text dimColor>{t.noteCut}</Text>}
      </Box>
    )
  }

  const titleKey = draftKey(card.id, 'title')
  const isLinkedHere = card.sessions.some(s => s.id === d.hereSessionId)
  // Up and Down move the card in the list this view was opened from, which is not on screen here.
  // So the stretch of that list around the card is drawn under them, the card marked in it: a
  // press turns the list past the card, and the person sees where it went. A done card moves
  // among the done ones, which the list keeps in an order of their own.
  const section = sectionOf(card)
  const wheel = wheelOf(visible(d.board, d.isAll ? null : rt.project)[section], card.id, WHEEL_REACH)
  const scopeName = d.isAll ? t.scopeAll : t.scopeHere(baseName(rt.project))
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
            <Text color={HERE_COLOR} inverse>{` ${t.here} `}</Text>
            <Text color={HERE_COLOR} weight="bold">{` ${name}`}</Text>
          </Text>
        ) : isElsewhere ? (
          <Text maxLines={2}>
            <Text color={ELSEWHERE_COLOR} weight="bold">
              {name}
            </Text>
            <Text color={ELSEWHERE_COLOR}>{`  ${t.openElsewhere}`}</Text>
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
        key={elementKey(card.id, 'title', rt.turns.get(titleKey) ?? 0)}
        label={t.fieldTitle}
        value={rt.drafts.get(titleKey) ?? card.title}
        submitLabel={t.save}
        onInput={value => typed($, rt, titleKey, value)}
        onSubmit={value => guarded($, rt, () => rename($, rt, card.id, value))}
      />
      {/* A card with several sessions is taller than a pane: the buttons and the title stay put
          and the rest scrolls, as the list does. */}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
      {field('purpose', t.purposeLabel, t.purposeHint)}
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
              <Text>{fit(t.order(section === 'done' ? `${scopeName} · ${t.doneHeading}` : scopeName, wheel.of), wide)}</Text>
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
    project: '',
    projectFrom: '',
    drafts: new Map(),
    flush: null,
    poll: null,
    quietSeen: '',
    focused: null,
    drawn: new Map(),
    noteWidth: 40,
    isTerminal: true,
    lastInsert: null,
    turns: new Map(),
    filled: new Map(),
    cleared: null,
  }

  on('session.start', async ($, e, next) => {
    rt.t = messages(await pickLang($, rawOptions?.language))
    rt.project = e.cwd
    rt.projectFrom = ''
    await projectHere($, rt).catch(() => undefined)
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
          const held = await read($, snapshot)
          if (opened.isPlaced) {
            await reveal($, cardOfSession(held.board, await $.session.id())?.id)
            return {}
          }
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

  // The ring moved in the pane. The note field it landed on is drawn for typing, taller, and the
  // one it left as its text reads at rest. The move itself is never held up.
  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    if (moved.deny === undefined) {
      const onto = e.element === undefined ? null : noteOfElement(e.element)
      if (onto !== rt.focused) {
        rt.focused = onto
        await bump($).catch(() => undefined)
      }
    }
    return moved
  }).catch(($, e, next) => next(e))

  // A grip column posts the row it moved and where to: the one beside the cards under way, or the one beside those done.
  on('ui.message', async ($, e, next) => {
    const data = e.data as { kind?: unknown; from?: unknown; to?: unknown } | null
    const section: Section | null = e.element === 'drag' ? 'active' : e.element === 'drag-done' ? 'done' : null
    if (section !== null && data !== null && typeof data === 'object' && data.kind === 'move') {
      const { from, to } = data
      if (typeof from === 'number' && typeof to === 'number') await guarded($, rt, () => moveShown($, rt, section, from, to))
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
      hasKeys: e.props.isFocused,
      isTerminal: e.surface === 'terminal',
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
