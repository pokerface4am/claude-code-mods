// Everything the board does that needs no engine: the cards, their order, their sessions, paths and
// widths. No `$` here, so every rule is unit-testable.

import type { Board, Card, CardStatus, LinkedSession, LiveSession } from '../types'

export const EMPTY: Board = { shape: 1, cards: [] }

const TITLE_MAX = 200
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

// ---------------------------------------------------------------- the file

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * A note with one kind of line break. A paste into a field can bring the terminal's own (`\r`, or
 * `\r\n`), which a drawing does not break a line at as it does at `\n`: the same text then reads
 * one way in a field and another beside it.
 */
export const cleanNote = (note: string): string => note.replace(/\r\n?/g, '\n')
const time = (v: unknown, otherwise: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : otherwise)

const SESSION_KEYS = ['id', 'project', 'transcriptPath', 'linkedAt', 'name']
const CARD_KEYS = ['id', 'title', 'status', 'purpose', 'progress', 'next', 'project', 'createdAt', 'touchedAt', 'sessions']

/**
 * What a record holds beside the fields this version knows. It is kept as found and written back,
 * so a board a later version wrote to loses nothing when this one writes it.
 */
function restOf(r: Record<string, unknown>, known: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(r).filter(([key]) => !known.includes(key)))
}

function sessionOf(raw: unknown): LinkedSession | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !SESSION_ID.test(r.id)) return null
  const held: LinkedSession = {
    ...restOf(r, SESSION_KEYS),
    id: r.id,
    project: text(r.project),
    transcriptPath: text(r.transcriptPath),
    linkedAt: time(r.linkedAt, 0),
  }
  return typeof r.name === 'string' && r.name !== '' ? { ...held, name: r.name } : held
}

function cardOf(raw: unknown): Card | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || r.id === '' || typeof r.title !== 'string') return null
  const status: CardStatus = r.status === 'doing' || r.status === 'done' ? r.status : 'todo'
  const createdAt = time(r.createdAt, 0)
  const sessions = Array.isArray(r.sessions) ? r.sessions.map(sessionOf).filter((s): s is LinkedSession => s !== null) : []
  return {
    ...restOf(r, CARD_KEYS),
    id: r.id,
    title: r.title,
    status,
    purpose: cleanNote(text(r.purpose)),
    progress: cleanNote(text(r.progress)),
    next: cleanNote(text(r.next)),
    project: text(r.project),
    createdAt,
    touchedAt: time(r.touchedAt, createdAt),
    sessions,
  }
}

/** Reads board.json's text. Throws on anything that is not a board, so a broken file is never written over. */
export function parseBoard(source: string): Board {
  const raw: unknown = JSON.parse(source)
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { cards?: unknown }).cards)) {
    throw new Error('board.json holds no "cards" list')
  }
  const cards = (raw as { cards: unknown[] }).cards.map(cardOf).filter((c): c is Card => c !== null)
  return { shape: 1, cards }
}

export function serialize(board: Board): string {
  return `${JSON.stringify(board, null, 2)}\n`
}

// ---------------------------------------------------------------- paths

/** A path to compare by: one kind of slash, no trailing one, a drive path in one case. */
export function normPath(path: string): string {
  const s = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s
}

export const samePath = (a: string, b: string): boolean => a !== '' && normPath(a) === normPath(b)

export function dirOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return cut < 0 ? '' : path.slice(0, cut)
}

export function baseName(path: string): string {
  const s = path.replace(/[\\/]+$/, '')
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1)
}

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') ? '\\' : '/'
  return `${dir.replace(/[\\/]+$/, '')}${sep}${name}`
}

/** The configuration folder a transcript lies under: `<it>/projects/<project>/<session>.jsonl`. */
export function configDirOf(transcriptPath: string): string | null {
  const m = /^(.+)[\\/]projects[\\/][^\\/]+[\\/][^\\/]+$/.exec(transcriptPath)
  return m ? m[1]! : null
}

export const isSessionId = (id: string): boolean => SESSION_ID.test(id)

// ---------------------------------------------------------------- the project a session belongs to
//
// The engine keeps a session's transcript under the folder the session was started in, or last
// sent to by `/cd`. It swaps a window only among the sessions of the folder the window belongs to.
// Where the session stands is another matter: a `cd` in its shell moves it about and moves no
// transcript. So "the session's project" is read from where its transcript lies, never from where
// the session happens to stand.

/** The name of the folder the engine keeps a project's transcripts in: its path, each character that is no letter or digit a hyphen. */
export function projectFolderOf(dir: string): string {
  return dir.replace(/[^A-Za-z0-9]/g, '-')
}

/** A folder and each folder above it, nearest first. A root keeps its slash (`D:\`, `/`), as the engine spells one. */
export function ancestorsOf(dir: string): string[] {
  const out: string[] = []
  let at = dir
  while (at !== '' && out.length < 64) {
    out.push(at)
    const trimmed = at.replace(/[\\/]+$/, '')
    const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    if (cut < 0) break
    const isRoot = cut === 0 || /^[A-Za-z]:$/.test(trimmed.slice(0, cut))
    const up = trimmed.slice(0, isRoot ? cut + 1 : cut)
    if (up === at) break
    at = up
  }
  return out
}

/** Whether a folder of transcripts is the one the engine keeps for a project. A drive path is of either case. */
export function isFolderOf(folder: string, dir: string): boolean {
  const named = projectFolderOf(dir)
  return named === folder || (/^[A-Za-z]:/.test(dir) && named.toLowerCase() === folder.toLowerCase())
}

/**
 * The folder a session belongs to: of the folders given and those above each, the first whose
 * transcripts the engine keeps where this transcript lies. Null when none of them is it. The
 * folders above count because a session mostly strays downwards, into a part of its project.
 */
export function projectDirOf(transcriptPath: string, candidates: readonly string[]): string | null {
  const folder = baseName(dirOf(transcriptPath))
  if (folder === '') return null
  for (const candidate of candidates) {
    for (const dir of ancestorsOf(candidate)) {
      if (isFolderOf(folder, dir)) return dir
    }
  }
  return null
}

/** The folders a piece of a transcript says its session stood in, each once, in the order met. */
export function cwdsIn(source: string): string[] {
  const out: string[] = []
  for (const found of source.matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) {
    try {
      const dir: unknown = JSON.parse(found[1]!)
      if (typeof dir === 'string' && dir !== '' && !out.includes(dir)) out.push(dir)
    } catch {
      // the piece ended inside this one
    }
    if (out.length >= 64) break
  }
  return out
}

/** What a person pastes into a shell to come back to a session. PowerShell, bash and zsh all read it. */
export function resumeCommand(project: string, id: string): string {
  return `cd "${project}"; claude --resume ${id}`
}

// ---------------------------------------------------------------- cards

export function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)
}

export function newCardId(now: number, random: number): string {
  return `c${now.toString(36)}${Math.floor(random * 46656).toString(36).padStart(3, '0')}`
}

export const findCard = (board: Board, id: string): Card | undefined => board.cards.find(c => c.id === id)

export const cardOfSession = (board: Board, sessionId: string): Card | undefined =>
  board.cards.find(c => c.sessions.some(s => s.id === sessionId))

/**
 * Whether a new card takes the session it was made in: only a session that has a transcript to come
 * back to (a prompt was sent) and that belongs to no card yet.
 */
export function sessionForNewCard(board: Board, here: LinkedSession | null): LinkedSession | null {
  if (here === null || cardOfSession(board, here.id) !== undefined) return null
  return here
}

/** A new card goes first: it is what the person is thinking of now. With a session it is already under way. */
export function addCard(
  board: Board,
  card: { id: string; title: string; project: string; now: number; session: LinkedSession | null },
): Board {
  const made: Card = {
    id: card.id,
    title: card.title,
    status: card.session === null ? 'todo' : 'doing',
    purpose: '',
    progress: '',
    next: '',
    project: card.project,
    createdAt: card.now,
    touchedAt: card.now,
    sessions: card.session === null ? [] : [card.session],
  }
  return { ...board, cards: [made, ...board.cards] }
}

/** Sets fields of one card. The same board comes back when nothing would change, so nothing is written. */
export function patchCard(
  board: Board,
  id: string,
  patch: Partial<Pick<Card, 'title' | 'status' | 'purpose' | 'progress' | 'next'>>,
  now: number,
): Board {
  const card = findCard(board, id)
  if (card === undefined) return board
  const keys = Object.keys(patch) as (keyof typeof patch)[]
  if (keys.every(k => patch[k] === undefined || patch[k] === card[k])) return board
  const next: Card = { ...card, ...patch, touchedAt: now }
  return { ...board, cards: board.cards.map(c => (c.id === id ? next : c)) }
}

export function removeCard(board: Board, id: string): Board {
  if (findCard(board, id) === undefined) return board
  return { ...board, cards: board.cards.filter(c => c.id !== id) }
}

/** Attaches a session to a card. A session belongs to one card at most, so it leaves any other. */
export function linkSession(board: Board, cardId: string, session: LinkedSession, now: number): Board {
  const target = findCard(board, cardId)
  if (target === undefined) return board
  if (target.sessions.some(s => s.id === session.id)) return board
  return {
    ...board,
    cards: board.cards.map(c => {
      if (c.id === cardId) return { ...c, sessions: [...c.sessions, session], touchedAt: now }
      if (c.sessions.some(s => s.id === session.id)) return { ...c, sessions: c.sessions.filter(s => s.id !== session.id) }
      return c
    }),
  }
}

export function unlinkSession(board: Board, sessionId: string, now: number): Board {
  if (cardOfSession(board, sessionId) === undefined) return board
  return {
    ...board,
    cards: board.cards.map(c =>
      c.sessions.some(s => s.id === sessionId)
        ? { ...c, sessions: c.sessions.filter(s => s.id !== sessionId), touchedAt: now }
        : c,
    ),
  }
}

/**
 * Takes up where a linked session lives now. `/cd` moves a session's transcript to the folder of
 * the project it was moved to, so what a card recorded when it linked the session can fall behind.
 */
export function relocateSession(board: Board, sessionId: string, project: string, transcriptPath: string): Board {
  const card = cardOfSession(board, sessionId)
  const held = card?.sessions.find(s => s.id === sessionId)
  if (card === undefined || held === undefined || transcriptPath === '') return board
  if (samePath(held.transcriptPath, transcriptPath) && samePath(held.project, project)) return board
  const moved: LinkedSession = { ...held, project, transcriptPath }
  return {
    ...board,
    cards: board.cards.map(c => (c.id === card.id ? { ...c, sessions: c.sessions.map(s => (s.id === sessionId ? moved : s)) } : c)),
  }
}

// ---------------------------------------------------------------- what a session is called

const NAME_MAX = 120

/**
 * The name a transcript holds for its session, from a piece of its text. The engine writes three
 * kinds of record, each again with every turn: `custom-title` (what /rename gave), `agent-name`
 * (what the interface shows) and `ai-title` (the title it made itself). The latest of the first
 * kind there is wins, so a renamed session reads as renamed.
 */
export function nameIn(source: string): string | null {
  let agent: string | null = null
  let ai: string | null = null
  const lines = source.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    const isCustom = line.includes('"custom-title"')
    const isAgent = !isCustom && agent === null && line.includes('"agent-name"')
    const isAi = !isCustom && !isAgent && ai === null && line.includes('"ai-title"')
    if (!isCustom && !isAgent && !isAi) continue
    let record: Record<string, unknown>
    try {
      record = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue // the piece began or ended inside this line
    }
    if (record.type === 'custom-title' && typeof record.customTitle === 'string' && record.customTitle.trim() !== '') {
      return record.customTitle.trim().slice(0, NAME_MAX)
    }
    if (record.type === 'agent-name' && typeof record.agentName === 'string' && record.agentName.trim() !== '') {
      agent = record.agentName.trim().slice(0, NAME_MAX)
    }
    if (record.type === 'ai-title' && typeof record.aiTitle === 'string' && record.aiTitle.trim() !== '') {
      ai = record.aiTitle.trim().slice(0, NAME_MAX)
    }
  }
  return agent ?? ai
}

/** The first thing the person typed, for a session nothing named: what the engine's own list shows for it. */
export function firstPromptIn(source: string): string | null {
  for (const line of source.split('\n')) {
    if (!line.includes('"type":"user"')) continue
    let record: { type?: unknown; message?: { content?: unknown } }
    try {
      record = JSON.parse(line) as typeof record
    } catch {
      continue
    }
    if (record.type !== 'user') continue
    const content = record.message?.content
    const texts: unknown[] = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map(block => (block as { text?: unknown })?.text) : []
    for (const candidate of texts) {
      // a command's record and the engine's own notes open with a tag
      if (typeof candidate !== 'string' || candidate.trim() === '' || candidate.trimStart().startsWith('<')) continue
      return firstLine(candidate).slice(0, NAME_MAX)
    }
  }
  return null
}

/** One entry of the engine's register of open sessions (`sessions/<pid>.json`). */
export function parseLive(source: string): LiveSession | null {
  try {
    const record = JSON.parse(source) as Record<string, unknown>
    if (typeof record.sessionId !== 'string' || record.sessionId === '') return null
    const name = typeof record.name === 'string' && record.name.trim() !== '' ? record.name.trim().slice(0, NAME_MAX) : null
    return { sessionId: record.sessionId, name, cwd: text(record.cwd) }
  } catch {
    return null
  }
}

/** Changes the sessions `change` answers anew. The same board comes back when it answers none anew. */
function mapSessions(board: Board, change: (session: LinkedSession) => LinkedSession): Board {
  let isChanged = false
  const cards = board.cards.map(card => {
    const sessions = card.sessions.map(change)
    if (sessions.every((session, k) => session === card.sessions[k])) return card
    isChanged = true
    return { ...card, sessions }
  })
  return isChanged ? { ...board, cards } : board
}

/** Takes up the names read for a card's sessions. The same board comes back when none is new. */
export function setSessionNames(board: Board, names: ReadonlyMap<string, string>): Board {
  return mapSessions(board, s => (names.has(s.id) && names.get(s.id) !== s.name ? { ...s, name: names.get(s.id)! } : s))
}

/**
 * Takes up the folders found for sessions a card recorded another folder for (where the session
 * stood when it was linked, say). The same board comes back when none is new.
 */
export function setSessionProjects(board: Board, projects: ReadonlyMap<string, string>): Board {
  return mapSessions(board, s => {
    const found = projects.get(s.id)
    return found === undefined || found === '' || samePath(found, s.project) ? s : { ...s, project: found }
  })
}

/**
 * The folders a card's work is in: those of its sessions, each once, in the order linked. A card
 * with no session yet is where it was made. One card can span several projects, so the folder it
 * was made in alone would name only one of them.
 */
export function projectsOf(card: Card): string[] {
  const out: string[] = []
  for (const session of card.sessions) {
    if (session.project !== '' && !out.some(held => samePath(held, session.project))) out.push(session.project)
  }
  return out.length > 0 || card.project === '' ? out : [card.project]
}

/**
 * The cards some other window is at work on now: those with a session that is open and is not
 * this window's own. `openIds` are the sessions the engine's register says are open.
 */
export function cardsOpenElsewhere(board: Board, openIds: readonly string[], hereSessionId: string): string[] {
  return board.cards.filter(card => card.sessions.some(s => s.id !== hereSessionId && openIds.includes(s.id))).map(card => card.id)
}

/** Whether two readings of the engine's register name the same sessions as open. */
export function isSameLive(a: readonly LiveSession[], b: readonly LiveSession[]): boolean {
  const ids = (list: readonly LiveSession[]): string => list.map(one => one.sessionId).sort().join('\n')
  return ids(a) === ids(b)
}

/** Text typed in a card's fields and not saved yet, as `[cardId:field, text]`. */
export type Draft = readonly [key: string, value: string]

/** The fields of a card that hold several lines, in the order a card shows them. */
export const NOTE_FIELDS = ['purpose', 'progress', 'next'] as const
export type NoteField = (typeof NOTE_FIELDS)[number]

export const draftKey = (cardId: string, field: 'title' | NoteField): string => `${cardId}:${field}`

/** The note field a draft's key names, or null for a title's or the new topic's. */
export function noteFieldOf(key: string): NoteField | null {
  const field = key.slice(key.lastIndexOf(':') + 1)
  return key.includes(':') && (NOTE_FIELDS as readonly string[]).includes(field) ? (field as NoteField) : null
}

/** Saves the typed `purpose`, `progress` and `next` texts. A title is saved only when its field is submitted. */
export function applyDrafts(board: Board, drafts: readonly Draft[], now: number): Board {
  let out = board
  for (const [key, value] of drafts) {
    const field = noteFieldOf(key)
    if (field === null) continue
    out = patchCard(out, key.slice(0, key.lastIndexOf(':')), { [field]: cleanNote(value) }, now)
  }
  return out
}

// ---------------------------------------------------------------- what the list shows, and its order

export const isInProject = (card: Card, project: string): boolean =>
  samePath(card.project, project) || card.sessions.some(s => samePath(s.project, project))

/** The cards a list shows, in the board's order: those under way or waiting, then those done. */
export function visible(board: Board, project: string | null): { active: Card[]; done: Card[] } {
  const shown = project === null ? board.cards : board.cards.filter(c => isInProject(c, project))
  return { active: shown.filter(c => c.status !== 'done'), done: shown.filter(c => c.status === 'done') }
}

/** The two stretches of a list: the cards under way or waiting, and those done. Each has an order of its own to change. */
export type Section = 'active' | 'done'

export const sectionOf = (card: Card): Section => (card.status === 'done' ? 'done' : 'active')

/**
 * Moves the card at `from` of the shown list to `to`, in the whole board's one order. Only that
 * card moves: every other card, shown or not, keeps its place among the rest. It lands against
 * the shown card it was moved past last: just under it when it went down, just over it when it
 * went up. So a card of another project that sits between two shown ones stays between them.
 */
export function moveWithin(board: Board, shownIds: readonly string[], from: number, to: number): Board {
  const count = shownIds.length
  if (from === to || from < 0 || to < 0 || from >= count || to >= count) return board
  // The list was drawn from an older board: a card is gone, or the order changed under it.
  const present = board.cards.filter(c => shownIds.includes(c.id)).map(c => c.id)
  if (present.length !== count || present.some((id, k) => id !== shownIds[k])) return board
  const order = [...shownIds]
  const [id] = order.splice(from, 1)
  order.splice(to, 0, id!)
  const moved = board.cards.find(c => c.id === id)!
  const cards = board.cards.filter(c => c.id !== id)
  const isDown = to > from
  const neighbour = cards.findIndex(c => c.id === order[isDown ? to - 1 : to + 1])
  cards.splice(isDown ? neighbour + 1 : neighbour, 0, moved)
  return { ...board, cards }
}

export type WheelRow = { at: number; card: Card; isCurrent: boolean }
export type Wheel = { at: number; of: number; rows: WheelRow[]; before: number; after: number }

/**
 * The stretch of a shown list around one card, as a wheel stopped on it: the card, up to `reach`
 * cards on each side in the list's order, and how many more lie beyond each end. Places count from 1.
 */
export function wheelOf(shown: readonly Card[], id: string, reach: number): Wheel | null {
  const index = shown.findIndex(c => c.id === id)
  if (index < 0) return null
  const first = Math.max(0, index - reach)
  const last = Math.min(shown.length - 1, index + reach)
  const rows = shown.slice(first, last + 1).map((card, k) => ({ at: first + k + 1, card, isCurrent: first + k === index }))
  return { at: index + 1, of: shown.length, rows, before: first, after: shown.length - 1 - last }
}

// ---------------------------------------------------------------- backups

export type FileFacts = { size: number; mtimeMs: number } | null

/** A copy keeps its source's modification time, so a copy that is as long and as new is whole. */
export function needsBackup(original: FileFacts, copy: FileFacts): boolean {
  if (original === null) return false
  if (copy === null) return true
  return copy.size !== original.size || original.mtimeMs - copy.mtimeMs > 1000
}

const DAY_MS = 86_400_000
/** What the engine keeps transcripts for where `cleanupPeriodDays` is not set. */
export const DEFAULT_KEEP_DAYS = 30

/** Whether a file of this date is older than the engine keeps; `days` is the setting as read. */
export function isPastKeeping(mtimeMs: number, now: number, days: unknown): boolean {
  const kept = typeof days === 'number' && days > 0 ? days : DEFAULT_KEEP_DAYS
  return now - mtimeMs >= kept * DAY_MS
}

/**
 * Whether the snapshot a session draws from is behind the board file: the file stands at something
 * other than what the snapshot was read from (`seen`, empty while nothing was read, as after the
 * engine started the session's state afresh), and it was not this session's own quiet save.
 */
export function isBehind(seen: string, stands: string, quietSeen: string): boolean {
  return stands !== seen && stands !== quietSeen
}

// ---------------------------------------------------------------- text

export function firstLine(s: string): string {
  return (
    s
      .split(/\r\n?|\n/)
      .map(line => line.trim())
      .find(line => line !== '') ?? ''
  )
}

const isWide = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe4f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x1f300 && cp <= 0x1faff) ||
  (cp >= 0x20000 && cp <= 0x3fffd)

/** Cells a text takes on a terminal: two for a CJK character or an emoji. */
export function cellWidth(s: string): number {
  let n = 0
  for (const ch of s) n += isWide(ch.codePointAt(0)!) ? 2 : 1
  return n
}

/** Rows a text takes wrapped at `width` cells: each of its lines one at least, a wide character never split. */
export function wrappedRows(s: string, width: number): number {
  const room = Math.max(2, width)
  let rows = 0
  for (const line of s.split(/\r\n?|\n/)) {
    let used = 0
    rows += 1
    for (const ch of line) {
      const w = isWide(ch.codePointAt(0)!) ? 2 : 1
      if (used + w > room) {
        rows += 1
        used = 0
      }
      used += w
    }
  }
  return rows
}

/**
 * How tall a field is drawn for its text: the rows the text wraps onto at `width` and `spare`
 * more (a row to go on typing in), between `min` and `max`. A field shows only its first rows
 * once the keys have left it, so one drawn shorter than its text hides the end of what was typed.
 */
export function fieldRows(s: string, width: number, spare: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, wrappedRows(s, width) + spare))
}

/** The one character an edit put into a text, and where; null for any other edit. */
export function insertedAt(before: string, after: string): { at: number; char: string } | null {
  if (after.length !== before.length + 1) return null
  let at = 0
  while (at < before.length && before[at] === after[at]) at++
  return after.slice(at + 1) === before.slice(at) ? { at, char: after[at]! } : null
}

/**
 * A text submitted with a backslash typed just before Enter, as the text with a new line in the
 * backslash's place: what a field of several rows makes of those two keys by itself, done here
 * for a field that takes Enter as submit whatever stands before it. `last` is the last edit when
 * it put one character in; without it, a backslash at the text's end counts. Null: a plain Enter.
 */
export function withNewLine(value: string, last: { at: number; char: string } | null): string | null {
  const at = last !== null && last.char === '\\' && value[last.at] === '\\' ? last.at : value.endsWith('\\') ? value.length - 1 : -1
  return at < 0 ? null : `${value.slice(0, at)}\n${value.slice(at + 1)}`
}

/**
 * The key a card's field is drawn under: its field, its card, and from the first Enter in it on,
 * which drawing of it this is (`progress:<card>`, then `progress:<card>~1`). A field is drawn as a
 * new element after each Enter, see `turn` in the hooks.
 */
export function elementKey(cardId: string, field: 'title' | NoteField, turn: number): string {
  return turn > 0 ? `${field}:${cardId}~${turn}` : `${field}:${cardId}`
}

/**
 * The key a card's note is drawn under while nobody types in it: on the terminal it is then no
 * field but its text, whole, with a press on it as the way in (`show:progress:<card>`).
 */
export function restKey(cardId: string, field: NoteField): string {
  return `show:${field}:${cardId}`
}

/** The draft a pane element's key names when it is a card's note field, whichever drawing of it; else null. */
export function noteOfElement(element: string): string | null {
  const cut = element.indexOf(':')
  const field = element.slice(0, Math.max(0, cut))
  if (!(NOTE_FIELDS as readonly string[]).includes(field)) return null
  return draftKey(element.slice(cut + 1).replace(/~\d+$/, ''), field as NoteField)
}

/** The text cut to `max` cells, an ellipsis in its last one when it was cut. */
export function fit(s: string, max: number): string {
  if (max <= 0) return ''
  if (cellWidth(s) <= max) return s
  let out = ''
  let n = 0
  for (const ch of s) {
    const w = isWide(ch.codePointAt(0)!) ? 2 : 1
    if (n + w > max - 1) break
    out += ch
    n += w
  }
  return `${out}…`
}

/** The text cut to its last `max` cells, an ellipsis in its first one when it was cut: a path keeps its end. */
export function fitStart(s: string, max: number): string {
  if (max <= 0) return ''
  if (cellWidth(s) <= max) return s
  const chars = [...s]
  let out = ''
  let n = 0
  for (let i = chars.length - 1; i >= 0; i--) {
    const w = isWide(chars[i]!.codePointAt(0)!) ? 2 : 1
    if (n + w > max - 1) break
    out = chars[i]! + out
    n += w
  }
  return `…${out}`
}

export type Ago = { unit: 'now' | 'minute' | 'hour' | 'day'; n: number }

export function ago(then: number, now: number): Ago {
  const minutes = Math.floor(Math.max(0, now - then) / 60_000)
  if (minutes < 1) return { unit: 'now', n: 0 }
  if (minutes < 60) return { unit: 'minute', n: minutes }
  if (minutes < 60 * 24) return { unit: 'hour', n: Math.floor(minutes / 60) }
  return { unit: 'day', n: Math.floor(minutes / (60 * 24)) }
}

const two = (n: number): string => String(n).padStart(2, '0')

/** `12-28 14:05`, in the machine's own time zone. */
export function stamp(at: number): string {
  const d = new Date(at)
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

// ---------------------------------------------------------------- the command

export type Command =
  | { kind: 'open' }
  | { kind: 'add'; title: string }
  | { kind: 'doctor' }
  | { kind: 'close' }
  | { kind: 'help' }

export function parseArgs(args: string): Command {
  const s = args.trim()
  if (s === '') return { kind: 'open' }
  const m = /^(\S+)\s*([\s\S]*)$/.exec(s)!
  const verb = m[1]!.toLowerCase()
  const rest = cleanTitle(m[2]!)
  if (verb === 'add') return rest === '' ? { kind: 'help' } : { kind: 'add', title: rest }
  if (verb === 'doctor' && rest === '') return { kind: 'doctor' }
  if (verb === 'close' && rest === '') return { kind: 'close' }
  return { kind: 'help' }
}
