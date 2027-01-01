// Every string a person reads, in Chinese and in English. `en` is typed as `typeof zh`, so an
// entry missing from one table fails the type check. No `$` here, so it is unit-testable.

import type { Ago } from './core'

export type Lang = 'en' | 'zh'

const zh = {
  commandDescription: '主题备忘录：/todo 打开面板，/todo add 标题 加一条',
  argumentHint: 'add 标题 | doctor | close',
  usage: [
    '/todo              打开备忘录面板，光标在输入框里，直接打字回车就加一条',
    '/todo add 标题     加一条；当前 session 还没有卡片时自动关联上',
    '/todo close        关掉面板',
    '/todo doctor       检查存放目录、备份和运行环境',
  ].join('\n'),

  paneTitle: '备忘录',
  newPlaceholder: '新主题，回车添加',
  add: '添加',

  scopeHere: (project: string) => `只看 ${project}`,
  scopeAll: '全部项目',
  empty: '还没有主题。在上面输入标题回车，或用 /todo add 标题。',
  emptyHere: '这个项目下还没有主题。选「全部项目」可以看到别的项目的。',
  doneHeading: '已完成',
  loading: '正在读取备忘录…',

  footerBackups: (count: number, size: string) => `已备份 ${count} 个 session，占 ${size}`,
  footerNoBackups: '还没有备份的 session',
  dragHint: '拖左边的 :: 调顺序',
  legendHere: '■ 这个窗口',
  legendElsewhere: '■ 别的窗口开着',

  back: '‹ 返回',
  fieldTitle: '标题',
  statusTodo: '待做',
  statusDoing: '进行中',
  statusDone: '完成',
  purposeLabel: '目的（可不填，回车保存）',
  purposeHint: '这张卡片是为了什么',
  emptyNote: '（空着，点这里写）',
  clear: '清空',
  unclear: '撤销清空',
  cleared: '已清空。点「撤销清空」可以找回。',
  restoredText: '已找回',
  noteCut: '（内容比这里放得下的多：点进去用上下键看后面的）',
  progressLabel: '做到哪了（回车保存）',
  nextLabel: '接下来做什么（回车保存）',
  save: '保存',
  sessionsLabel: 'Session',
  noSessions: '还没有关联的 session',
  here: '当前',
  openElsewhere: '别处开着',
  unnamed: (id: string) => `未命名 ${id}`,
  goConfirm: (name: string) =>
    `「${name}」正在另一个窗口里开着。两个窗口会各写各的，互相看不到对方的进展。仍要切过去，就再点一次「回到」。`,
  sessionCount: (n: number) => (n === 0 ? '还没关联 session' : `${n} 个 session`),
  projectsMore: (first: string, n: number) => `${first} 等 ${n} 个项目`,
  go: '回到',
  unlink: '解除关联',
  linkCurrent: '关联当前 session',
  fillNext: '把「接下来」填进输入框',
  moveUp: '上移',
  moveDown: '下移',
  order: (scope: string, of: number) => `顺序（${scope}，共 ${of} 张）`,
  orderBefore: (n: number) => `… 前面还有 ${n} 张`,
  orderAfter: (n: number) => `… 后面还有 ${n} 张`,
  remove: '删除',
  confirmDelete: (backups: number) =>
    backups > 0 ? `确定删除这张卡片？它关联的 ${backups} 个 session 不再受保护，会回到 30 天自动清理里。` : '确定删除这张卡片？',
  confirmYes: '确定删除',
  confirmNo: '取消',
  created: (when: string) => `创建于 ${when}`,
  touched: (when: string) => `改动于 ${when}`,
  gone: '这张卡片已经不在了（可能在另一个窗口被删掉）。',

  bandNext: '下一步',
  bandNoNext: '下一步：还没写',

  ago: (a: Ago) =>
    a.unit === 'now' ? '刚刚' : a.unit === 'minute' ? `${a.n}分钟前` : a.unit === 'hour' ? `${a.n}小时前` : `${a.n}天前`,

  // what an action came to
  added: (title: string) => `已添加「${title}」`,
  addedLinked: (title: string) => `已添加「${title}」，并关联了当前 session`,
  emptyTitle: '标题是空的，没有添加。',
  commandInField: (command: string) => `「${command}」是命令，不是主题：按 Esc 回到下面的输入框再输入。`,
  saved: '已保存',
  linked: '已关联当前 session',
  cannotLink: '当前 session 不在这台机器上保存记录，关联不了。',
  alreadyHere: '你现在就在这个 session 里。',
  lost: '这个 session 没有可以回去的记录：它还没发过消息，或者记录和备份都不在了。可以解除关联。',
  loadRefused: (why: string) => `没能切过去：${why}`,
  restored: '原记录已被清理，已从备份还原。',
  cdRefused: (why: string) => `没能把窗口换到那个项目的目录：${why}`,
  movedNotLoaded: (project: string, why: string) => `窗口已换到 ${project}，但没能切到那个 session（${why}）。输入 /resume 可以选它。`,
  copied: (command: string) => `恢复命令已复制，粘贴到终端执行：${command}`,
  copyThis: (command: string) => `在终端执行：${command}`,
  nothingToFill: '「接下来做什么」还是空的。',
  filled: '已填进输入框',
  notFilled: '没能填进输入框',
  failed: (why: string) => `出错了：${why}`,
  boardBroken: (why: string) => `board.json 读不出来，没有改动它：${why}`,

  // the board as text, where no pane can be drawn
  textHeading: '备忘录',
  textEmpty: '备忘录是空的。/todo add 标题 加一条。',

  doctor: {
    root: '存放目录',
    board: 'board.json',
    boardMissing: '还没有（加第一条时创建）',
    boardCards: (cards: number, sessions: number) => `${cards} 张卡片，关联 ${sessions} 个 session`,
    probe: '读写测试',
    probeOk: '通过',
    backups: '备份',
    session: '当前 session',
    transcript: '记录文件',
    exists: '存在',
    missing: '不存在',
    turns: (n: number) => `已发 ${n} 条消息`,
    cwd: '所在目录',
    project: '所属项目',
    platform: '系统',
    layout: '界面',
    fullscreen: (columns: number) => `全屏布局，${columns} 列（面板停在对话旁边）`,
    mainScreen: (columns: number) => `主屏布局，${columns} 列（面板显示在输入框上方）`,
    cleanup: '自动清理',
    cleanupDays: (days: string) => `${days} 天后删除旧 session（绑定的由本插件备份）`,
  },
}

const en: typeof zh = {
  commandDescription: 'Topic board: /todo opens it, /todo add <title> adds a topic',
  argumentHint: 'add <title> | doctor | close',
  usage: [
    '/todo              open the board with the cursor in its field: type a title and press Enter',
    '/todo add <title>  add a topic; this session is linked to it when it has no card yet',
    '/todo close        close the board',
    '/todo doctor       check the storage folder, the backups and the environment',
  ].join('\n'),

  paneTitle: 'Todo',
  newPlaceholder: 'New topic, Enter to add',
  add: 'add',

  scopeHere: (project: string) => `Only ${project}`,
  scopeAll: 'All projects',
  empty: 'No topics yet. Type a title above, or use /todo add <title>.',
  emptyHere: 'No topics in this project. Choose "All projects" to see the others.',
  doneHeading: 'Done',
  loading: 'Reading the board…',

  footerBackups: (count: number, size: string) => `${count} sessions backed up, ${size}`,
  footerNoBackups: 'No session backed up yet',
  dragHint: 'drag the :: to reorder',
  legendHere: '■ this window',
  legendElsewhere: '■ open in another window',

  back: '‹ Back',
  fieldTitle: 'Title',
  statusTodo: 'To do',
  statusDoing: 'Doing',
  statusDone: 'Done',
  purposeLabel: 'Purpose (optional, Enter saves)',
  purposeHint: 'what this card is for',
  emptyNote: '(empty: press here to write)',
  clear: 'Clear',
  unclear: 'Undo clear',
  cleared: 'Cleared. "Undo clear" brings it back.',
  restoredText: 'Brought back',
  noteCut: '(more than fits here: click in and use the arrows to read on)',
  progressLabel: 'Where it stands (Enter saves)',
  nextLabel: 'What comes next (Enter saves)',
  save: 'save',
  sessionsLabel: 'Sessions',
  noSessions: 'No session linked yet',
  here: 'here',
  openElsewhere: 'open elsewhere',
  unnamed: (id: string) => `unnamed ${id}`,
  goConfirm: (name: string) =>
    `"${name}" is open in another window. The two would each write their own way and not see each other's work. Press Go again to switch anyway.`,
  sessionCount: (n: number) => (n === 0 ? 'no session yet' : n === 1 ? '1 session' : `${n} sessions`),
  projectsMore: (first: string, n: number) => `${first} +${n - 1}`,
  go: 'Go',
  unlink: 'Unlink',
  linkCurrent: 'Link this session',
  fillNext: 'Put "next" in the prompt',
  moveUp: 'Up',
  moveDown: 'Down',
  order: (scope: string, of: number) => `Order (${scope}, ${of} in all)`,
  orderBefore: (n: number) => `… ${n} more above`,
  orderAfter: (n: number) => `… ${n} more below`,
  remove: 'Delete',
  confirmDelete: (backups: number) =>
    backups > 0 ? `Delete this card? Its ${backups} sessions are no longer kept: the 30-day cleanup takes them again.` : 'Delete this card?',
  confirmYes: 'Delete it',
  confirmNo: 'Cancel',
  created: (when: string) => `Created ${when}`,
  touched: (when: string) => `changed ${when}`,
  gone: 'This card is gone (deleted in another window, perhaps).',

  bandNext: 'next',
  bandNoNext: 'next: not written yet',

  ago: (a: Ago) =>
    a.unit === 'now' ? 'now' : a.unit === 'minute' ? `${a.n}m ago` : a.unit === 'hour' ? `${a.n}h ago` : `${a.n}d ago`,

  added: (title: string) => `Added "${title}"`,
  addedLinked: (title: string) => `Added "${title}" and linked this session`,
  emptyTitle: 'The title is empty: nothing added.',
  commandInField: (command: string) => `"${command}" is a command, not a topic: press Esc to return to the prompt, then type it.`,
  saved: 'Saved',
  linked: 'This session is linked',
  cannotLink: 'This session keeps no transcript on this machine: it cannot be linked.',
  alreadyHere: 'You are in this session now.',
  lost: 'There is no transcript to go back to: nothing was sent in it yet, or the transcript and its backup are both gone. You can unlink it.',
  loadRefused: (why: string) => `Could not switch: ${why}`,
  restored: 'The transcript had been cleaned up: restored from its backup.',
  cdRefused: (why: string) => `Could not move this window to that project's folder: ${why}`,
  movedNotLoaded: (project: string, why: string) => `This window is in ${project} now, but the session could not be swapped in (${why}). /resume lists it.`,
  copied: (command: string) => `The resume command is copied; paste it in a terminal: ${command}`,
  copyThis: (command: string) => `Run this in a terminal: ${command}`,
  nothingToFill: '"What comes next" is still empty.',
  filled: 'Put in the prompt',
  notFilled: 'Could not put it in the prompt',
  failed: (why: string) => `Failed: ${why}`,
  boardBroken: (why: string) => `board.json cannot be read, and was left as it is: ${why}`,

  textHeading: 'Todo',
  textEmpty: 'The board is empty. /todo add <title> adds a topic.',

  doctor: {
    root: 'Folder',
    board: 'board.json',
    boardMissing: 'not there yet (made with the first topic)',
    boardCards: (cards: number, sessions: number) => `${cards} cards, ${sessions} sessions linked`,
    probe: 'Read and write',
    probeOk: 'ok',
    backups: 'Backups',
    session: 'This session',
    transcript: 'Transcript',
    exists: 'there',
    missing: 'missing',
    turns: (n: number) => `${n} prompts sent`,
    cwd: 'Directory',
    project: 'Project',
    platform: 'System',
    layout: 'Layout',
    fullscreen: (columns: number) => `fullscreen, ${columns} columns (the board docks beside the chat)`,
    mainScreen: (columns: number) => `main screen, ${columns} columns (the board shows above the prompt)`,
    cleanup: 'Cleanup',
    cleanupDays: (days: string) => `old sessions are deleted after ${days} days (linked ones are backed up here)`,
  },
}

export type Messages = typeof zh

export const messages = (lang: Lang): Messages => (lang === 'zh' ? zh : en)

/** The `language` option when it names a language; undefined for `auto` or anything else. */
export function fixedLang(option: unknown): Lang | undefined {
  return option === 'zh' || option === 'en' ? option : undefined
}

/** The language of the first locale value that is set (LC_ALL, LC_MESSAGES, LANG, in that order); English otherwise. */
export function langOfLocale(values: readonly (string | undefined)[]): Lang {
  const first = values.find(v => v !== undefined && v !== '')
  return first !== undefined && /^zh/i.test(first) ? 'zh' : 'en'
}
