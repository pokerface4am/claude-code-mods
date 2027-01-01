# session-todo

[中文说明](README.zh-CN.md)

A board of topics beside the chat. Each topic holds the sessions that worked on it, where it stands, what comes next, and its place in an order you set. `/todo` opens it.

Claude Code's unit is the session. The unit of work is a topic, and a topic runs over several days and several sessions. Nothing in between says which sessions belong to which topic, how far it got, or which one to pick up first. The usual stand-in is a todo file: one more thing to open, whose entries do not say which session they came from. `/rename` gives a session one name, which stops helping once there are many.

Everything on the board is what you typed. The mod never calls the model and sends nothing anywhere, so it costs no usage.

## Install

At the prompt of a terminal session:

```
/plugin install session-todo --marketplace pokerface4am/claude-code-mods
```

From a shell:

```
claude plugin install session-todo --marketplace pokerface4am/claude-code-mods
```

Answer `y` to add the marketplace, pick a scope, and choose a language on the settings screen. If you installed from a shell while a session was open, run `/reload-plugins` in that session.

Needs Claude Code 2.1.358 or later in the terminal: that is the version it was built and tested on, and the one its `plugin.json` asks for. It hooks an event, `session.load`, that older builds do not have (2.1.310 is one that lacks it), and a build refuses a whole mod that names an event it does not know. To check that mods can load at all: run `claude plugin test` in any folder that holds no mod; `no hooks module to load` means they can.

## Usage

```
/todo               open the board with the cursor in its field: type a title and press Enter
/todo add <title>   add a topic; this session is linked to it when it has no card yet
/todo close         close the board
/todo doctor        check the storage folder, the backups and the environment
```

`/todo` can be typed while Claude is answering.

Once a session is linked to a topic, two lines stay above its prompt: the topic's title, and the first line of what comes next. Press the title to open the board: it opens on the list, with that topic's row brought into view; press it again to close it.

## The board

The list is one order for all your projects, and shows `All projects` until you choose `Only <project>`: the topics of the project this window belongs to.

- **Colours.** The card this window's session belongs to is drawn bold in the accent colour; a card with a session open in another window is drawn bold in a second colour, kept up to date about every 5 seconds. A line under the list says which is which. Done cards keep their dim look.
- **Add.** Type a title in the field at the top and press Enter. A topic made in a session that belongs to no topic yet takes that session and starts as `Doing`; any other starts as `To do` with no session. A session Claude has not answered in yet is not taken by itself: a window opened to note a few topics down is not where any of them is worked on. To attach a session you have just opened, open the card and press `Link this session`.
- **Reorder.** Drag the `::` at a card's left. In `Only <project>` the cards of other projects are not on screen but keep their places: only the card you drag moves, and it lands against the card you dragged it past. Done cards, once unfolded, have a column of `::` of their own and are reordered among themselves. The order changes only when: a new topic goes to the top; you drag, or press `Up` or `Down` in a card; a topic is marked done (it folds into the done ones) or brought back (to the place it had); a card is deleted. Nothing is ever sorted by itself.
- **Done.** Topics marked `Done` fold into a `[+] Done N` line under the list. They are not deleted.

The footer says how many sessions are backed up and how much room they take.

## A card

Press a card to open it.

- **Status**: `To do`, `Doing`, `Done`.
- **Purpose**, **Where it stands** and **What comes next**: three fields of free text. The first says what the card is for, and may stay empty. A field that holds text has a `Clear` beside its name; pressed by mistake, `Undo clear` in the same place brings the text back (until you type something else there or leave the card). Enter saves, a backslash and then Enter (or alt+Enter) starts a new line; what you type is also saved by itself a moment after you stop. While you are not typing in one, each of the three is drawn as its text, whole however long, and a long card scrolls; a press on the text makes it the field to type in. While typed in, a field takes a third of the pane's height at most and a longer text scrolls inside it with the cursor (the terminal's rule for a field in a pane). The line breaks a paste brings are kept as one kind.
- **Sessions**: every session linked to the topic, by name, with its project's folder and when it was linked. A session's project is the folder Claude Code keeps its transcript under (the one it was started in, or last sent to with `/cd`), not a folder its shell later went into with `cd`. The name is the one `/rename` gave it, else the title Claude Code gave it, else its first prompt. The session this window is in is marked `here`; one that another window has open is marked `open elsewhere`.
- **Link this session** attaches the session you are in. A session belongs to one topic at most, so it leaves any other. A session just opened, with nothing sent in it yet, can be linked too: to have the card show its name, `/rename` it first (a later name is picked up when the card is opened). One neither sent to nor renamed has no transcript yet, so no other window can go to it until its first prompt is sent.
- **Put "next" in the prompt** copies what comes next into the prompt, for a new session that carries on.
- **Order**: the stretch of the list around this card, two cards on each side, with `Up` and `Down`. The two buttons stay where they are while the list turns under them. A done card moves among the done ones.
- **Delete** asks first.

A session made by `/clear` or a fork has a new id and is not linked by itself: press `Link this session` in it.

## Going back to a session

`Go` on a session swaps the conversation in this window for that session's.

- **Same project**: it is swapped in directly.
- **Another project**: the window starts an empty conversation, runs the built-in `/cd` to the folder of that session's project, swaps the session in, and removes the empty conversation's file. The empty conversation is there because `/cd` takes the conversation it is run in along to the new folder: this way the session you were in stays where it was. Where `/cd` does not exist, the resume command is copied to the clipboard instead.
- **Open in another window**: Claude Code does not stop two windows from holding one session. Each writes to the same transcript and neither sees the other's turns. So `Go` asks a second time before it switches to a session marked `open elsewhere`.
- **While Claude is answering**, the swap is refused. Wait for the turn to end.

## Linked sessions are kept

Claude Code deletes a session's transcript once it is older than `cleanupPeriodDays` (30 days unless you changed it). A mod cannot stop that: there is no event before the cleanup. So the mod keeps its own copy of every linked session's transcript and leaves the cleanup alone.

- **When a copy is taken**: when a session is linked, when a linked session ends, and at the start of any session, for every linked session whose transcript is longer or newer than its copy. The last one covers a window that crashed.
- **When it is put back**: `Go` on a session whose transcript is gone puts the copy back where Claude Code keeps it, dates the file now, then swaps it in. The cleanup goes by the modification time alone: with its old date the file would be deleted again at the next cleanup.
- **When it is let go**: unlinking a session or deleting its card removes the copy. If the cleanup already took the original, the copy is put back first, dated now in the same way, so it is kept for another full period. If the date cannot be set, the copy stays.

Only the main transcript is copied. A session restored from that file alone resumes with its whole conversation; this was checked with the original, its file history and its session folder all deleted.

## What this mod touches

A mod is code that runs with your permissions, so here is everything this one touches. `claude plugin validate` prints the same list from the source.

- **No network request, no model request.**
- **One kind of process**: it sets the modification time of a transcript it put back to now, with `powershell.exe` on Windows and `touch` elsewhere. It runs only when a transcript the cleanup took is restored, or a session already due for cleanup is let go, because a mod's file calls cannot set that time.
- **Its own folder**, `session-todo/` in the Claude Code configuration folder (`~/.claude` unless you moved it): `board.json`, the board; `board.prev.json`, the last board that read well; `sessions/<id>.jsonl`, the copies of linked sessions' transcripts. `board.json` is plain JSON you can read and back up. If it cannot be parsed, the board says so and the mod never writes over it.
- **Transcripts of linked sessions**, under `projects/` in the same folder. It reads their ends to find a session's name and copies them whole into its folder. It writes one only to put back a transcript the cleanup removed, and only at the path Claude Code itself uses for that session.
- **Claude Code's list of running sessions**, the small files under `sessions/` in the same folder. Read only, to mark in the list and in a card the sessions other windows have open.
- **One file it deletes that it made**: the empty conversation's transcript from going to another folder.
- **The conversation in your window**, when you press `Go`: it is swapped (`$.session.load`), and for another folder the built-in `/cd` is run.
- **Your prompt**, when you press `Put "next" in the prompt`. **Your clipboard**, when a resume command is copied.
- **One setting, read only**: `cleanupPeriodDays`, shown by `/todo doctor` and used to tell whether a transcript is due for cleanup.
- **Environment variables, read only**: `CLAUDE_CONFIG_DIR`, `USERPROFILE`, `HOME`, to find the folder; `LANG`, `LC_ALL`, `LC_MESSAGES`, for the language.

Uninstalling the mod leaves `session-todo/` as it is. The copies in `sessions/` are ordinary transcripts: one put back under `projects/<project>/` resumes as before.

## Known limits

- **A crash, then a month of nothing.** A window that crashes fires no end event, so the turns since the last copy are copied at the next start of any session. If no session starts on the machine until the cleanup has run, those last turns are lost.
- **Only the main transcript is kept.** Subagents' transcripts and tool output that Claude Code keeps in side files are not copied.
- **Copies are not removed by themselves**, for `Done` topics either. Unlink the session or delete the card to free the room.
- **Two windows.** A change made in one window shows in the others within about 5 seconds. Two windows writing at once do not overwrite each other: a write lands only while the file stands as it was read, and is applied again otherwise.
- **A session's name is read from the ends of its transcript** (the last 1 MiB, then the first 256 KiB). A name written only in the middle of a longer file is missed until the next turn writes it again.
- **A session's project is told from the folder its transcript lies in.** The folder it stands in and each folder above it are tried first, then the folders its transcript says it stood in. Where none fits (a path so long that Claude Code shortened the folder's name, say), the folder recorded when it was linked stays, and `Go` may not find the session: use `/resume` then.
- **Windows left open across an upgrade.** A version before 0.1.2 does not know "Purpose" and drops it when it saves the board. After upgrading, run `/reload-plugins` in every window still open.
- **Where the board is drawn.** In the fullscreen interface it sits beside the conversation; in the classic one it is drawn above the prompt. `/todo doctor` says which you have.
- **If dragging does nothing in your terminal**, a card's `Up` and `Down` do the same.
- **Built and used on Windows 11 in Windows Terminal.** macOS, Linux and other terminals have not been run. The path handling for them is covered by unit tests only. Reports are welcome.

## Settings

`language` (in `/config`, or on the settings screen at install): `auto`, `en` or `zh`. `auto` follows `LC_ALL` / `LC_MESSAGES` / `LANG` and falls back to English, which is what Windows gets.

## Development

```
claude plugin validate .
claude plugin test .
claude --plugin-dir .      # try it without installing
```

Unofficial; not affiliated with Anthropic. MIT license.
