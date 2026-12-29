// Where the board and the session backups live, and every read and write of them.
//
// One folder under the Claude Code configuration folder, shared by every session:
//   session-todo/board.json            the cards
//   session-todo/board.prev.json       the board as a session last found it readable
//   session-todo/sessions/<id>.jsonl   a copy of each linked session's transcript

import type { EngineInterface } from 'claude-code'

import { baseName, configDirOf, cwdsIn, dirOf, EMPTY, firstPromptIn, isPastKeeping, isSessionId, joinPath, nameIn, needsBackup, parseBoard, parseLive, projectDirOf, samePath, serialize } from './core'
import type { FileFacts } from './core'
import type { BackupStats, Board, LinkedSession, LiveSession } from '../types'

const FOLDER = 'session-todo'

export const boardPath = (root: string): string => joinPath(root, 'board.json')
const previousPath = (root: string): string => joinPath(root, 'board.prev.json')
const sessionsDir = (root: string): string => joinPath(root, 'sessions')
export const backupPath = (root: string, id: string): string => joinPath(sessionsDir(root), `${id}.jsonl`)

/** The folder the board is kept in: under the configuration folder this session's own transcript lies in. */
export async function findRoot($: EngineInterface): Promise<string> {
  const configured = await $.env.get('CLAUDE_CONFIG_DIR')
  if (configured !== undefined && configured !== '') return joinPath(configured, FOLDER)
  const { transcriptPath } = await $.session.info()
  const fromTranscript = configDirOf(transcriptPath)
  if (fromTranscript !== null) return joinPath(fromTranscript, FOLDER)
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (home === undefined || home === '') throw new Error('no home folder to keep the board in')
  return joinPath(joinPath(home, '.claude'), FOLDER)
}

export async function factsOf($: EngineInterface, path: string): Promise<FileFacts> {
  if (path === '') return null
  try {
    const stat = await $.fs.stat(path)
    return stat.kind === 'file' ? { size: stat.size, mtimeMs: stat.mtimeMs } : null
  } catch {
    return null
  }
}

/** What the board file stands at, to tell whether another session wrote it since. */
export async function signatureOf($: EngineInterface, root: string): Promise<string> {
  const facts = await factsOf($, boardPath(root))
  return facts === null ? 'none' : `${facts.size}:${facts.mtimeMs}`
}

export type Loaded = { board: Board; version: number | undefined }

/**
 * Reads board.json. A missing or empty file is an empty board. A writer may be halfway through, so
 * a text that does not parse is read again a few times; one that still does not parse throws, and
 * nothing here ever writes over it.
 */
export async function loadBoard($: EngineInterface, root: string): Promise<Loaded> {
  const path = boardPath(root)
  let failure: unknown = new Error('board.json could not be read')
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!(await $.fs.exists(path))) return { board: EMPTY, version: 0 }
    try {
      const stat = await $.fs.stat(path)
      const source = await $.fs.read(path)
      if (source.trim() === '') {
        if (attempt === 3) return { board: EMPTY, version: stat.version }
        throw new Error('board.json is empty')
      }
      return { board: parseBoard(source), version: stat.version }
    } catch (err) {
      failure = err
      await $.clock.sleep(100)
    }
  }
  throw failure
}

/**
 * Applies one change to the board file and answers the board as written. The write lands only
 * while the file stands as it was read; when another session wrote first, the change is applied
 * again to what that session left. A change that returns the board it was given writes nothing.
 */
export async function mutateBoard(
  $: EngineInterface,
  root: string,
  change: (board: Board) => Board,
): Promise<Loaded & { isChanged: boolean }> {
  const path = boardPath(root)
  for (let attempt = 0; attempt < 6; attempt++) {
    const loaded = await loadBoard($, root)
    const next = change(loaded.board)
    if (next === loaded.board) return { ...loaded, isChanged: false }
    const source = serialize(next)
    if (loaded.version === undefined) {
      await $.fs.write(path, source)
      return { board: next, version: undefined, isChanged: true }
    }
    const written = await $.fs.write(path, source, { ifVersion: loaded.version })
    if (written.isSet) return { board: next, version: written.version, isChanged: true }
  }
  throw new Error('board.json kept changing under the write')
}

/** Keeps a copy of a board that read well, so a later mishap has something to go back to. */
export async function keepPrevious($: EngineInterface, root: string): Promise<void> {
  try {
    if (await $.fs.exists(boardPath(root))) await $.fs.copy(boardPath(root), previousPath(root))
  } catch {
    // best effort
  }
}

export type BackupOutcome = 'copied' | 'fresh' | 'missing' | 'failed'

/** Copies a linked session's transcript into the backups when the copy is missing or older. */
export async function backupSession($: EngineInterface, root: string, session: LinkedSession): Promise<BackupOutcome> {
  if (!isSessionId(session.id)) return 'failed'
  const original = await factsOf($, session.transcriptPath)
  if (original === null) return 'missing'
  const target = backupPath(root, session.id)
  if (!needsBackup(original, await factsOf($, target))) return 'fresh'
  try {
    await $.fs.copy(session.transcriptPath, target)
    return 'copied'
  } catch {
    // The session may be writing its transcript right now: the next pass copies it.
    return 'failed'
  }
}

export type RestoreOutcome = 'present' | 'restored' | 'lost'

/**
 * Whether the path board.json gives for a session is where the engine keeps that session's
 * transcript: `<config>/projects/<project>/<id>.jsonl`, in the configuration folder the board
 * itself lies in. A restore writes there, so a path spelled otherwise is never written to.
 */
export function isOwnTranscript(root: string, session: LinkedSession): boolean {
  if (!isSessionId(session.id)) return false
  const config = configDirOf(session.transcriptPath)
  return config !== null && samePath(joinPath(config, FOLDER), root) && baseName(session.transcriptPath) === `${session.id}.jsonl`
}

/** The path goes to PowerShell in the environment, never in the command, so no name is read as code. */
const WINDOWS_TOUCH = '[IO.File]::SetLastWriteTimeUtc($env:SESSION_TODO_FILE, [DateTime]::UtcNow)'
const TOUCH_TIMEOUT_MS = 15_000

/**
 * Dates a transcript now, best effort. The cleanup goes by a file's modification time alone, and
 * `$.fs.copy` keeps the old one: a transcript put back as it was would be taken again at the next
 * start of any session. `$.fs` has no call that sets the time, and writes 4 MiB at most, so this
 * asks the system: the one process this mod starts.
 */
async function dateNow($: EngineInterface, path: string): Promise<void> {
  try {
    const { platform } = await $.session.info()
    if (platform === 'windows') {
      const argv = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_TOUCH]
      await $.process.run(argv, { env: { SESSION_TODO_FILE: path }, timeoutMs: TOUCH_TIMEOUT_MS })
    } else {
      await $.process.run(['touch', '-c', '-m', path], { timeoutMs: TOUCH_TIMEOUT_MS })
    }
  } catch {
    // whoever needs the new date looks at the file for it
  }
}

/** Whether the cleanup would take this file at its next run. */
async function isDueForCleanup($: EngineInterface, path: string): Promise<boolean> {
  const facts = await factsOf($, path)
  if (facts === null) return true
  const days: unknown = await $.settings.read({ key: 'cleanupPeriodDays' }).catch(() => undefined)
  return isPastKeeping(facts.mtimeMs, await $.clock.now(), days)
}

/** Puts a transcript the cleanup removed back where the engine looks for it, dated now. */
export async function restoreSession($: EngineInterface, root: string, session: LinkedSession): Promise<RestoreOutcome> {
  if ((await factsOf($, session.transcriptPath)) !== null) return 'present'
  if (!isOwnTranscript(root, session)) return 'lost'
  const backup = backupPath(root, session.id)
  if ((await factsOf($, backup)) === null) return 'lost'
  await $.fs.copy(backup, session.transcriptPath)
  await dateNow($, session.transcriptPath)
  return 'restored'
}

/**
 * Stops keeping a session: its backup is removed, but never while it is the only copy. A
 * transcript the cleanup already took is put back first, so letting go of a session returns it to
 * the engine's own keeping and deletes nothing by itself. Where the transcript is still old enough
 * for the next cleanup, and cannot be dated anew, the backup stays.
 */
export async function releaseBackup($: EngineInterface, root: string, session: LinkedSession): Promise<void> {
  if (!isSessionId(session.id)) return
  const path = backupPath(root, session.id)
  try {
    if (!(await $.fs.exists(path))) return
    if ((await restoreSession($, root, session)) === 'lost') return
    if (await isDueForCleanup($, session.transcriptPath)) {
      if (isOwnTranscript(root, session)) await dateNow($, session.transcriptPath)
      if (await isDueForCleanup($, session.transcriptPath)) return
    }
    await $.fs.remove(path)
  } catch {
    // a backup left behind costs disk and nothing else
  }
}

export async function backupStats($: EngineInterface, root: string): Promise<BackupStats> {
  try {
    const files = (await $.fs.list(sessionsDir(root))).filter(entry => entry.kind === 'file' && entry.name.endsWith('.jsonl'))
    return { count: files.length, bytes: files.reduce((sum, entry) => sum + entry.size, 0) }
  } catch {
    return { count: 0, bytes: 0 }
  }
}

/** How much of a transcript's end, and failing that of its start, is read for the session's name. */
const TAIL_BYTES = 1024 * 1024
const HEAD_BYTES = 256 * 1024

/**
 * What a transcript says its session is called, and whether that is certain. The names the engine
 * writes again with every turn are near the file's end; a session nothing named is called by its
 * first prompt, at its start. Certain: a name was found at the end, or the whole file was read, so
 * "nothing names it" is a fact. Not certain: only the two ends of a long file were read, and a
 * name between them may have been missed.
 */
export type NameRead = { name: string | null; isCertain: boolean }

/** Reads a session's name from its transcript; null where there is no such file. */
export async function readSessionName($: EngineInterface, path: string): Promise<NameRead | null> {
  const facts = await factsOf($, path)
  if (facts === null || facts.size === 0) return null
  try {
    const length = Math.min(facts.size, TAIL_BYTES)
    const tail = await $.fs.read(path, { offset: facts.size - length, length })
    const named = nameIn(tail)
    if (named !== null) return { name: named, isCertain: true }
    if (length === facts.size) return { name: firstPromptIn(tail), isCertain: true }
    const head = await $.fs.read(path, { offset: 0, length: Math.min(facts.size, HEAD_BYTES) })
    return { name: nameIn(head) ?? firstPromptIn(head), isCertain: false }
  } catch {
    return null
  }
}

/**
 * The folder a session belongs to, found from where its transcript lies. The folders given are
 * tried first, with those above them, and cost nothing; only when none of them is it does this
 * read the transcript (or `fallback`, its backup, where the transcript is gone) for the folders
 * the session stood in: its start names the one it was started in, its end the one it was last
 * in. Null when the folder cannot be told.
 */
export async function findProjectDir(
  $: EngineInterface,
  transcriptPath: string,
  hints: readonly string[],
  fallback?: string,
): Promise<string | null> {
  if (transcriptPath === '') return null
  const hinted = projectDirOf(transcriptPath, hints)
  if (hinted !== null) return hinted
  for (const path of [transcriptPath, fallback]) {
    if (path === undefined) continue
    const facts = await factsOf($, path)
    if (facts === null || facts.size === 0) continue
    try {
      const head = await $.fs.read(path, { offset: 0, length: Math.min(facts.size, HEAD_BYTES) })
      const fromHead = projectDirOf(transcriptPath, cwdsIn(head))
      if (fromHead !== null) return fromHead
      if (facts.size <= HEAD_BYTES) return null
      const length = Math.min(facts.size, TAIL_BYTES)
      const tail = await $.fs.read(path, { offset: facts.size - length, length })
      // the latest first: where the session stood last is under the folder it belongs to now
      return projectDirOf(transcriptPath, cwdsIn(tail).reverse())
    } catch {
      // a file that cannot be read tells nothing
    }
  }
  return null
}

/**
 * The sessions open on this machine now: the engine keeps one small file per running process
 * beside the projects folder, naming the session that process has open. Read only, never written.
 *
 * Which session a process has open is what is taken from it. The `name` there is the window's,
 * not the session's: a window swapped to a session that has no title keeps calling itself what it
 * was called before, so that name must never be taken for the session's.
 */
export async function liveSessions($: EngineInterface, root: string): Promise<LiveSession[]> {
  const dir = joinPath(dirOf(root), 'sessions')
  const out: LiveSession[] = []
  try {
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind !== 'file' || !/^\d+\.json$/.test(entry.name) || entry.size > 65536) continue
      try {
        const live = parseLive(await $.fs.read(joinPath(dir, entry.name)))
        if (live !== null) out.push(live)
      } catch {
        // a process that just left took its file with it
      }
    }
  } catch {
    // no register: nothing is known to be open
  }
  return out
}

/** Writes, reads back and removes one small file in the folder: whether the board can be kept there. */
export async function probe($: EngineInterface, root: string): Promise<string | null> {
  const path = joinPath(root, '.probe')
  try {
    await $.fs.write(path, 'ok')
    const back = await $.fs.read(path)
    await $.fs.remove(path)
    return back === 'ok' ? null : 'the file read back differently'
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}
