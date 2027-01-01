import { describe, expect, test } from 'claude-code/testing'

import {
  addCard,
  ago,
  ancestorsOf,
  applyDrafts,
  cardOfSession,
  cardsOpenElsewhere,
  cellWidth,
  cleanNote,
  configDirOf,
  cwdsIn,
  draftKey,
  elementKey,
  EMPTY,
  fieldRows,
  firstLine,
  firstPromptIn,
  fit,
  fitStart,
  insertedAt,
  isBehind,
  isSameLive,
  linkSession,
  moveWithin,
  nameIn,
  isPastKeeping,
  needsBackup,
  noteFieldOf,
  noteOfElement,
  parseArgs,
  parseBoard,
  parseLive,
  patchCard,
  projectDirOf,
  projectFolderOf,
  projectsOf,
  relocateSession,
  removeCard,
  restKey,
  resumeCommand,
  samePath,
  sectionOf,
  serialize,
  sessionForNewCard,
  setSessionNames,
  setSessionProjects,
  unlinkSession,
  visible,
  wheelOf,
  withNewLine,
  wrappedRows,
} from '../hooks/core'
import { messages } from '../hooks/messages'
import type { Board, LinkedSession } from '../types'

const session = (id: string, project = 'D:\\work\\a'): LinkedSession => ({
  id,
  project,
  transcriptPath: `C:\\Users\\u\\.claude\\projects\\D--work-a\\${id}.jsonl`,
  linkedAt: 1,
})

/** A board of cards a, b, c, d in that order; b belongs to another project, d is done. */
function board(): Board {
  let b = EMPTY
  for (const [id, project] of [['d', 'D:\\work\\a'], ['c', 'D:\\work\\a'], ['b', 'D:\\work\\other'], ['a', 'D:\\work\\a']] as const) {
    b = addCard(b, { id, title: id.toUpperCase(), project, now: 10, session: null })
  }
  return patchCard(b, 'd', { status: 'done' }, 20)
}

const ids = (b: Board): string => b.cards.map(c => c.id).join('')

describe('session-todo core', () => {
  test('a new card goes first; with a session it is already under way', () => {
    const b = addCard(board(), { id: 'n', title: 'New', project: 'D:\\work\\a', now: 30, session: session('s1') })
    expect(ids(b)).toBe('nabcd')
    expect(b.cards[0]!.status).toBe('doing')
    expect(board().cards[0]!.status).toBe('todo')
  })

  test('a new card takes the session only when the session has a transcript and no card yet', () => {
    const here = session('s1')
    expect(sessionForNewCard(board(), null)).toBeNull()
    expect(sessionForNewCard(board(), here)).toBe(here)
    const linked = linkSession(board(), 'a', here, 30)
    expect(sessionForNewCard(linked, here)).toBeNull()
  })

  test('a session belongs to one card: linking it to another moves it', () => {
    const one = linkSession(board(), 'a', session('s1'), 30)
    const two = linkSession(one, 'c', session('s1'), 40)
    expect(cardOfSession(two, 's1')?.id).toBe('c')
    expect(two.cards.find(c => c.id === 'a')!.sessions).toHaveLength(0)
    expect(linkSession(two, 'c', session('s1'), 50)).toBe(two)
    expect(cardOfSession(unlinkSession(two, 's1', 60), 's1')).toBeUndefined()
  })

  test('a linked session that /cd moved to another project is followed there', () => {
    const b = linkSession(board(), 'a', session('s1'), 30)
    const there = 'C:\\Users\\u\\.claude\\projects\\D--work-other\\s1.jsonl'
    const moved = relocateSession(b, 's1', 'D:\\work\\other', there)
    expect(moved.cards[0]!.sessions[0]).toEqual({ ...session('s1'), project: 'D:\\work\\other', transcriptPath: there })
    // already there, a session no card holds, or no transcript to point at: nothing to write
    expect(relocateSession(moved, 's1', 'd:/work/other/', there)).toBe(moved)
    expect(relocateSession(b, 'unknown', 'D:\\work\\other', there)).toBe(b)
    expect(relocateSession(b, 's1', 'D:\\work\\other', '')).toBe(b)
  })

  test('a session is called what /rename gave it, else what the interface shows, else the engine\'s own title', () => {
    const ai = '{"type":"ai-title","aiTitle":"读书笔记的目录结构","sessionId":"s"}'
    const agent = '{"type":"agent-name","agentName":"周报","sessionId":"s"}'
    const custom = '{"type":"custom-title","customTitle":"周报","sessionId":"s"}'
    const row = '{"type":"assistant","message":{"content":[{"type":"text","text":"about \\"custom-title\\" records"}]}}'
    expect(nameIn([ai, row, ai].join('\n'))).toBe('读书笔记的目录结构')
    expect(nameIn([ai, agent].join('\n'))).toBe('周报')
    // renamed since: the latest custom title wins over an older one and over the title the engine made
    expect(nameIn([custom, ai, '{"type":"custom-title","customTitle":"改过的名字"}', ai, row].join('\n'))).toBe('改过的名字')
    // a piece of a file may begin and end inside a line
    expect(nameIn(`itle","aiTitle":"cut"}\n${ai}\n{"type":"custom-title","customTi`)).toBe('读书笔记的目录结构')
    expect(nameIn(row)).toBeNull()
  })

  test('a session nothing named is called by its first prompt, not by a command or a note of the engine\'s', () => {
    const command = '{"type":"user","message":{"role":"user","content":"<command-name>/todo</command-name>"}}'
    const typed = '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"\\n这个报错是什么意思？\\n第二行"}]}}'
    expect(firstPromptIn([command, typed].join('\n'))).toBe('这个报错是什么意思？')
    expect(firstPromptIn(command)).toBeNull()
    expect(firstPromptIn('{"type":"user","message":{"content":"hi"}}')).toBe('hi')
  })

  test('names read for sessions are taken up, and the same board comes back when none is new', () => {
    const b = linkSession(linkSession(board(), 'a', session('s1'), 30), 'a', session('s2'), 31)
    const named = setSessionNames(b, new Map([['s1', '第一个'], ['unknown', 'x']]))
    expect(named.cards[0]!.sessions.map(s => s.name)).toEqual(['第一个', undefined])
    expect(setSessionNames(named, new Map([['s1', '第一个']]))).toBe(named)
    expect(parseBoard(serialize(named))).toEqual(named)
  })

  test('a card is in the projects of its sessions, each once; with none yet, where it was made', () => {
    expect(projectsOf(board().cards[0]!)).toEqual(['D:\\work\\a'])
    let b = linkSession(board(), 'a', session('s1', 'D:\\work\\x'), 30)
    b = linkSession(b, 'a', session('s2', 'D:\\work\\y'), 31)
    b = linkSession(b, 'a', session('s3', 'd:/work/x/'), 32)
    // the folder the card was made in is not among them unless a session is there
    expect(projectsOf(b.cards[0]!)).toEqual(['D:\\work\\x', 'D:\\work\\y'])
  })

  test('the engine\'s register of open sessions', () => {
    expect(parseLive('{"pid":1234,"sessionId":"s1","cwd":"D:\\\\work\\\\a","name":"读论文的笔记整理","status":"idle"}')).toEqual({
      sessionId: 's1',
      name: '读论文的笔记整理',
      cwd: 'D:\\work\\a',
    })
    expect(parseLive('{"pid":1,"sessionId":"s2"}')).toEqual({ sessionId: 's2', name: null, cwd: '' })
    expect(parseLive('{"pid":1}')).toBeNull()
    expect(parseLive('{"pid"')).toBeNull()
  })

  test('a patch that changes nothing returns the same board, so nothing is written', () => {
    const b = board()
    expect(patchCard(b, 'a', { title: 'A' }, 99)).toBe(b)
    expect(patchCard(b, 'missing', { title: 'x' }, 99)).toBe(b)
    expect(removeCard(b, 'missing')).toBe(b)
    const changed = patchCard(b, 'a', { next: 'write the tests' }, 99)
    expect(changed.cards[0]!.touchedAt).toBe(99)
  })

  test('typed purpose, progress and next are saved; a typed title is not', () => {
    const drafts = [
      [draftKey('a', 'purpose'), 'what for'],
      [draftKey('a', 'progress'), 'half way'],
      [draftKey('a', 'next'), 'the rest'],
      [draftKey('a', 'title'), 'not this'],
      ['new', 'nor this'],
    ] as const
    const saved = applyDrafts(board(), drafts, 77).cards[0]!
    expect([saved.purpose, saved.progress, saved.next, saved.title]).toEqual(['what for', 'half way', 'the rest', 'A'])
    expect(noteFieldOf(draftKey('c1', 'purpose'))).toBe('purpose')
    expect(noteFieldOf(draftKey('c1', 'title'))).toBeNull()
    expect(noteFieldOf('new')).toBeNull()
    // a pane element's key names its field first, a draft's its card first
    expect(noteOfElement('progress:c1')).toBe(draftKey('c1', 'progress'))
    expect(noteOfElement('title:c1')).toBeNull()
    expect(noteOfElement('new')).toBeNull()
    // after each Enter a field is drawn under a key that tells its turn: the draft is the same one
    expect(elementKey('c1', 'next', 0)).toBe('next:c1')
    expect(elementKey('c1', 'next', 3)).toBe('next:c1~3')
    expect(noteOfElement(elementKey('c1', 'next', 3))).toBe(draftKey('c1', 'next'))
    expect(noteOfElement(elementKey('c1', 'title', 2))).toBeNull()
  })

  test('a field is as tall as its text wrapped, with a row to spare while it is typed in', () => {
    expect(wrappedRows('', 10)).toBe(1)
    expect(wrappedRows('abcdefghij', 10)).toBe(1)
    expect(wrappedRows('abcdefghijk', 10)).toBe(2)
    // a wide character is never split over two rows
    expect(wrappedRows('备忘录备忘录', 5)).toBe(3)
    expect(wrappedRows('a\n\nb', 10)).toBe(3)
    expect(fieldRows('', 10, 0, 2, 24)).toBe(2)
    expect(fieldRows('abcdefghijk', 10, 0, 2, 24)).toBe(2)
    expect(fieldRows('abcdefghijk', 10, 1, 2, 24)).toBe(3)
    expect(fieldRows('x\n'.repeat(40), 10, 1, 2, 24)).toBe(24)
  })

  test('the list shows this project, done cards apart', () => {
    const all = visible(board(), null)
    expect(all.active.map(c => c.id).join('')).toBe('abc')
    expect(all.done.map(c => c.id).join('')).toBe('d')
    const here = visible(board(), 'd:/work/a/')
    expect(here.active.map(c => c.id).join('')).toBe('ac')
    // a card made elsewhere shows here once a session of this project is linked to it
    const linked = linkSession(board(), 'b', session('s1', 'D:\\work\\a'), 30)
    expect(visible(linked, 'D:\\work\\a').active.map(c => c.id).join('')).toBe('abc')
  })

  test('moving within a filtered list leaves the cards it does not show where they are', () => {
    const b = board()
    // the list of project a shows a, c; card b, of another project, sits between them in the whole board.
    // a goes under c, and nothing else moves: b is still over c
    expect(ids(moveWithin(b, ['a', 'c'], 0, 1))).toBe('bcad')
    // c goes over a: b, which was under a, still is
    expect(ids(moveWithin(b, ['a', 'c'], 1, 0))).toBe('cabd')
    expect(ids(moveWithin(b, ['a', 'b', 'c'], 2, 0))).toBe('cabd')
    expect(moveWithin(b, ['a', 'c'], 0, 0)).toBe(b)
    expect(moveWithin(b, ['a', 'c'], 0, 2)).toBe(b)
    // a list drawn from an older board: the move is dropped
    expect(moveWithin(b, ['c', 'a'], 0, 1)).toBe(b)
    expect(moveWithin(b, ['a', 'gone'], 0, 1)).toBe(b)
  })

  test('only the dragged card moves: the others keep their order, hidden ones too', () => {
    // a list of five; the view shows v1 v2 v3, with h1 and h2 of other projects between them
    let b = EMPTY
    for (const id of ['v3', 'h2', 'v2', 'h1', 'v1']) b = addCard(b, { id, title: id, project: id.startsWith('v') ? 'D:\\work\\a' : 'D:\\work\\z', now: 1, session: null })
    const order = (x: Board): string => x.cards.map(c => c.id).join(' ')
    expect(order(b)).toBe('v1 h1 v2 h2 v3')
    const shown = ['v1', 'v2', 'v3']
    // v3 to the top: it lands just over v1; v1 h1 v2 h2 are as they were
    expect(order(moveWithin(b, shown, 2, 0))).toBe('v3 v1 h1 v2 h2')
    // v1 to the bottom: just under v3
    expect(order(moveWithin(b, shown, 0, 2))).toBe('h1 v2 h2 v3 v1')
    // v1 one down: just under v2, the card it was moved past
    expect(order(moveWithin(b, shown, 0, 1))).toBe('h1 v2 v1 h2 v3')
    // v3 one up: just over v2
    expect(order(moveWithin(b, shown, 2, 1))).toBe('v1 h1 v3 v2 h2')
  })

  test('the stretch of the list around a card: two on each side, and how many lie beyond', () => {
    let b = EMPTY
    for (const id of ['g', 'f', 'e', 'd', 'c', 'b', 'a']) b = addCard(b, { id, title: id, project: 'D:\\work\\a', now: 1, session: null })
    const shown = visible(b, null).active
    const drawn = (id: string): string => {
      const w = wheelOf(shown, id, 2)!
      return `${w.before}< ${w.rows.map(r => (r.isCurrent ? `[${r.at}${r.card.id}]` : `${r.at}${r.card.id}`)).join(' ')} >${w.after}`
    }
    // in the middle: two each side, the rest counted
    expect(drawn('d')).toBe('1< 2b 3c [4d] 5e 6f >1')
    // at an end there is nothing on that side, and no rows are borrowed for the other
    expect(drawn('a')).toBe('0< [1a] 2b 3c >4')
    expect(drawn('g')).toBe('4< 5e 6f [7g] >0')
    expect(drawn('b')).toBe('0< 1a [2b] 3c 4d >3')
    expect(wheelOf(shown, 'd', 2)).toMatchObject({ at: 4, of: 7 })
    // a card the list does not show is in no order: a done one, or one of another project
    expect(wheelOf(visible(board(), null).active, 'd', 2)).toBeNull()
    // a list of one is the card alone
    expect(wheelOf(shown.slice(0, 1), 'a', 2)).toMatchObject({ at: 1, of: 1, before: 0, after: 0 })
  })

  test('a backup is taken when the copy is missing, shorter or older', () => {
    expect(needsBackup(null, null)).toBe(false)
    expect(needsBackup({ size: 10, mtimeMs: 5000 }, null)).toBe(true)
    expect(needsBackup({ size: 10, mtimeMs: 5000 }, { size: 10, mtimeMs: 5000 })).toBe(false)
    expect(needsBackup({ size: 12, mtimeMs: 5000 }, { size: 10, mtimeMs: 5000 })).toBe(true)
    expect(needsBackup({ size: 10, mtimeMs: 9000 }, { size: 10, mtimeMs: 5000 })).toBe(true)
  })

  test('a file is past keeping by its date and the setting, 30 days where that is not a number of days', () => {
    const DAY = 86_400_000
    expect(isPastKeeping(0, 29 * DAY, undefined)).toBe(false)
    expect(isPastKeeping(0, 30 * DAY, undefined)).toBe(true)
    expect(isPastKeeping(0, 31 * DAY, 3650)).toBe(false)
    expect(isPastKeeping(0, 2 * DAY, 1)).toBe(true)
    expect(isPastKeeping(0, 2 * DAY, 0)).toBe(false)
    expect(isPastKeeping(0, 31 * DAY, {})).toBe(true)
  })

  test('a snapshot is behind the file when it was read from another state of it, or never read', () => {
    // read from this very state of the file
    expect(isBehind('120:5000', '120:5000', '')).toBe(false)
    // another session wrote since
    expect(isBehind('120:5000', '140:9000', '')).toBe(true)
    // this session's own quiet save: the field being typed in is not drawn again for it
    expect(isBehind('120:5000', '140:9000', '140:9000')).toBe(false)
    // the engine started the session's state afresh (a swap): nothing was read, whatever the file holds
    expect(isBehind('', '120:5000', '')).toBe(true)
    expect(isBehind('', 'none', '')).toBe(true)
    // and after that, a quiet save from before the swap no longer hides it
    expect(isBehind('', '140:9000', '120:5000')).toBe(true)
  })

  test('board.json round-trips, and a file that is not a board throws', () => {
    const b = linkSession(board(), 'a', session('s1'), 30)
    expect(parseBoard(serialize(b))).toEqual(b)
    expect(() => parseBoard('{"cards": 3}')).toThrow()
    expect(() => parseBoard('{"car')).toThrow()
    // an entry that is no card, and a session whose id could not name a file, are left out
    const odd = parseBoard('{"cards":[{"id":"x","title":"X","sessions":[{"id":"../evil"},{"id":"ok"}]},{"title":"no id"}]}')
    expect(odd.cards).toHaveLength(1)
    expect(odd.cards[0]!.sessions.map(s => s.id)).toEqual(['ok'])
    expect(odd.cards[0]!.status).toBe('todo')
  })

  test('a backslash typed just before Enter is a new line, where it was typed', () => {
    expect(insertedAt('ab', 'a\\b')).toEqual({ at: 1, char: '\\' })
    expect(insertedAt('ab', 'ab\\')).toEqual({ at: 2, char: '\\' })
    expect(insertedAt('', 'x')).toEqual({ at: 0, char: 'x' })
    // two characters at once, one taken out, another text altogether: not one character put in
    expect(insertedAt('ab', 'abcd')).toBeNull()
    expect(insertedAt('abc', 'ab')).toBeNull()
    expect(insertedAt('abc', 'xbcd')).toBeNull()

    expect(withNewLine('a\\b', { at: 1, char: '\\' })).toBe('a\nb')
    expect(withNewLine('ab\\', { at: 2, char: '\\' })).toBe('ab\n')
    // with no edit to go by, a backslash at the end counts; one elsewhere is a backslash
    expect(withNewLine('ab\\', null)).toBe('ab\n')
    expect(withNewLine('a\\b', null)).toBeNull()
    expect(withNewLine('a\\b', { at: 2, char: 'b' })).toBeNull()
    expect(withNewLine('ab', { at: 1, char: 'b' })).toBeNull()
  })

  test('what a later version wrote beside the fields known here is kept, and a card of before has no purpose yet', () => {
    const source =
      '{"shape":1,"cards":[{"id":"x","title":"X","later":{"a":1},"sessions":[{"id":"s","project":"/p","transcriptPath":"/t/s.jsonl","linkedAt":1,"pinned":true}]}]}'
    const read = parseBoard(source)
    expect(read.cards[0]!.purpose).toBe('')
    const written = JSON.parse(serialize(patchCard(read, 'x', { purpose: '为了什么' }, 5))) as { cards: Record<string, unknown>[] }
    expect(written.cards[0]!.later).toEqual({ a: 1 })
    expect(written.cards[0]!.purpose).toBe('为了什么')
    expect((written.cards[0]!.sessions as Record<string, unknown>[])[0]!.pinned).toBe(true)
  })

  test('the folder a session belongs to is told from where its transcript lies', () => {
    expect(projectFolderOf('D:\\work\\my_app\\.wt')).toBe('D--work-my-app--wt')
    expect(projectFolderOf('/work/a')).toBe('-work-a')
    expect(ancestorsOf('D:\\work\\a\\sub')).toEqual(['D:\\work\\a\\sub', 'D:\\work\\a', 'D:\\work', 'D:\\'])
    expect(ancestorsOf('/work/a')).toEqual(['/work/a', '/work', '/'])
    expect(ancestorsOf('')).toEqual([])

    const transcript = 'C:\\Users\\u\\.claude\\projects\\D--work-a\\s1.jsonl'
    // the session stands in a part of its project: the folder above that fits is the one
    expect(projectDirOf(transcript, ['D:\\work\\a\\packages\\core'])).toBe('D:\\work\\a')
    expect(projectDirOf(transcript, ['D:\\work\\a'])).toBe('D:\\work\\a')
    expect(projectDirOf(transcript, ['d:\\work\\a\\x'])).toBe('d:\\work\\a')
    // it stands outside its project: that folder is not it, and one given after it may be
    expect(projectDirOf(transcript, ['D:\\other\\place'])).toBeNull()
    expect(projectDirOf(transcript, ['D:\\other\\place', 'D:\\work\\a'])).toBe('D:\\work\\a')
    expect(projectDirOf('', ['D:\\work\\a'])).toBeNull()
    expect(projectDirOf('/home/u/.claude/projects/-work-a/s1.jsonl', ['/work/a/deep/er'])).toBe('/work/a')
    // a path is told from the case of its letters where there is no drive
    expect(projectDirOf('/home/u/.claude/projects/-work-a/s1.jsonl', ['/Work/a'])).toBeNull()
  })

  test('the folders a transcript says its session stood in, each once, a quoted one never', () => {
    const source = [
      JSON.stringify({ type: 'user', cwd: 'D:\\work\\a', message: { content: 'it said "cwd":"D:\\fake" to me' } }),
      JSON.stringify({ type: 'assistant', cwd: 'D:\\work\\a\\sub' }),
      JSON.stringify({ type: 'assistant', cwd: 'D:\\work\\a' }),
      '{"type":"user","cwd":"D:\\\\wor',
    ].join('\n')
    expect(cwdsIn(source)).toEqual(['D:\\work\\a', 'D:\\work\\a\\sub'])
    expect(cwdsIn('')).toEqual([])
  })

  test('folders found for sessions are taken up, and the same board comes back when none is new', () => {
    const b = linkSession(board(), 'a', session('s1', 'D:\\work\\a\\sub'), 30)
    const mended = setSessionProjects(b, new Map([['s1', 'D:\\work\\a']]))
    expect(mended.cards[0]!.sessions[0]!.project).toBe('D:\\work\\a')
    expect(setSessionProjects(mended, new Map([['s1', 'd:/work/a']]))).toBe(mended)
    expect(setSessionProjects(mended, new Map([['other', 'D:\\x']]))).toBe(mended)
  })

  test('paths', () => {
    expect(samePath('D:\\Work\\A\\', 'd:/work/a')).toBe(true)
    expect(samePath('/Work/a', '/work/a')).toBe(false)
    expect(samePath('', '')).toBe(false)
    expect(configDirOf('C:\\Users\\u\\.claude\\projects\\D--work-a\\abc.jsonl')).toBe('C:\\Users\\u\\.claude')
    expect(configDirOf('/home/u/.claude/projects/-work-a/abc.jsonl')).toBe('/home/u/.claude')
    expect(configDirOf('')).toBeNull()
    expect(resumeCommand('D:\\work\\a', 'abc')).toBe('cd "D:\\work\\a"; claude --resume abc')
  })

  test('text widths count a CJK character as two cells', () => {
    expect(cellWidth('ab')).toBe(2)
    expect(cellWidth('备忘')).toBe(4)
    expect(fit('备忘录面板', 7)).toBe('备忘录…')
    expect(cellWidth(fit('备忘录面板', 7)) <= 7).toBe(true)
    expect(fit('short', 10)).toBe('short')
    // a path keeps its end, the part that tells two folders apart
    expect(fitStart('D:\\work\\projects\\some-long-named-repo', 22)).toBe('…\\some-long-named-repo')
    expect(fitStart('D:\\a', 22)).toBe('D:\\a')
    expect(cellWidth(fitStart('目录/很长的中文路径/项目', 12)) <= 12).toBe(true)
    expect(firstLine('\n  \n  first \nsecond')).toBe('first')
  })

  test('ages', () => {
    const zh = messages('zh')
    const M = 60_000
    expect(zh.ago(ago(0, 30_000))).toBe('刚刚')
    expect(zh.ago(ago(0, 5 * M))).toBe('5分钟前')
    expect(zh.ago(ago(0, 3 * 60 * M))).toBe('3小时前')
    expect(zh.ago(ago(0, 49 * 60 * M))).toBe('2天前')
    expect(messages('en').ago(ago(0, 49 * 60 * M))).toBe('2d ago')
  })

  test('the cards another window is at work on: those with a session open that is not this window\'s', () => {
    let b = board()
    b = linkSession(b, 'a', session('s1'), 5)
    b = linkSession(b, 'c', session('s2'), 5)
    b = linkSession(b, 'c', session('s3'), 5)
    expect(cardsOpenElsewhere(b, ['s1', 's3', 'unlinked'], 's1')).toEqual(['c'])
    expect(cardsOpenElsewhere(b, ['s1'], 's1')).toEqual([])
    // this window is on none of them: the card another window is on is one of those
    expect(cardsOpenElsewhere(b, ['s1'], 'elsewhere')).toEqual(['a'])
    // two readings of the register say the same when they name the same sessions, in any order
    const live = (sessionId: string) => ({ sessionId, name: null, cwd: '' })
    expect(isSameLive([live('a'), live('b')], [live('b'), live('a')])).toBe(true)
    expect(isSameLive([live('a')], [live('a'), live('b')])).toBe(false)
    expect(isSameLive([], [])).toBe(true)
  })

  test('a note is kept with one kind of line break, whatever a paste brought', () => {
    expect(cleanNote('a\r\rb\r\nc\nd')).toBe('a\n\nb\nc\nd')
    // read from a board written before
    const old = parseBoard(JSON.stringify({ cards: [{ id: 'x', title: 'X', next: '一\r\r二', progress: 'p\r\nq', purpose: 'u\rv' }] }))
    expect([old.cards[0]!.next, old.cards[0]!.progress, old.cards[0]!.purpose]).toEqual(['一\n\n二', 'p\nq', 'u\nv'])
    // and saved so
    const saved = applyDrafts(board(), [[draftKey('a', 'next'), '一\r二']], 30)
    expect(saved.cards.find(c => c.id === 'a')!.next).toBe('一\n二')
    // the line above the prompt takes the first line, and a count of rows takes each break
    expect(firstLine('一\r二')).toBe('一')
    expect(wrappedRows('一\r\r二', 10)).toBe(3)
  })

  test('a note at rest is drawn under a key of its own, which names no field; a card is in one of two stretches', () => {
    expect(restKey('c1', 'next')).toBe('show:next:c1')
    expect(noteOfElement(restKey('c1', 'next'))).toBe(null)
    const b = board()
    expect(b.cards.map(sectionOf).join(' ')).toBe('active active active done')
    // each stretch has an order of its own: a done card moves among the done ones
    let two = patchCard(b, 'b', { status: 'done' }, 30)
    const done = visible(two, null).done.map(c => c.id)
    expect(done).toEqual(['b', 'd'])
    two = moveWithin(two, done, 0, 1)
    expect(ids(two)).toBe('acdb')
    expect(visible(two, null).active.map(c => c.id)).toEqual(['a', 'c'])
  })

  test('/todo arguments', () => {
    expect(parseArgs('')).toEqual({ kind: 'open' })
    expect(parseArgs('  add   重构  parser ')).toEqual({ kind: 'add', title: '重构 parser' })
    expect(parseArgs('add')).toEqual({ kind: 'help' })
    expect(parseArgs('doctor')).toEqual({ kind: 'doctor' })
    expect(parseArgs('close')).toEqual({ kind: 'close' })
    expect(parseArgs('something else')).toEqual({ kind: 'help' })
  })
})
