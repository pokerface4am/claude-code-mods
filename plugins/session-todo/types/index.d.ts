/** A session attached to a card. Its id is the name of its transcript file. */
export type LinkedSession = {
  id: string
  /**
   * The folder the session belongs to: the one the engine keeps its transcript under, and so where
   * `claude --resume` has to start. Not always where the session stands: a `cd` in its shell moves
   * it about, and its transcript stays under the folder it was started in or last sent to by `/cd`.
   */
  project: string
  /** The transcript file, as the engine named it when the session was linked. */
  transcriptPath: string
  linkedAt: number
  /**
   * What the session is called, as its card last read it: the name /rename gave it, else the
   * title the engine made for it, else its first prompt. Absent until read.
   */
  name?: string
}

/** A session some Claude Code process on this machine has open now, by the engine's own register. */
export type LiveSession = { sessionId: string; name: string | null; cwd: string }

export type CardStatus = 'todo' | 'doing' | 'done'

/** One topic: what it is, what it is for, where it stands, what comes next, and the sessions it was worked on in. */
export type Card = {
  id: string
  title: string
  status: CardStatus
  /** What the card is for, in the person's own words. Empty until they say. */
  purpose: string
  /** Where the work got to, in the person's own words. */
  progress: string
  /** What to do next, in the person's own words. */
  next: string
  /** The folder the card was made in. */
  project: string
  createdAt: number
  touchedAt: number
  sessions: LinkedSession[]
}

/** The whole board as board.json holds it. The order of `cards` is the order the person gave them. */
export type Board = { shape: 1; cards: Card[] }

/**
 * The board as this session last read it, and why a read failed when one did. `seen` is what the
 * board file stood at when it was read, empty while nothing was read yet: the snapshot itself says
 * whether it is behind the file, so a snapshot the engine starts afresh (the conversation swapped
 * for another session's) is found out and read again.
 */
export type BoardSnapshot = { board: Board; error: string | null; seen: string }

/** What the pane shows: every card, or one card's details. */
export type View =
  | { kind: 'list' }
  | {
      kind: 'card'
      id: string
      isConfirmingDelete: boolean
      /** The session a press on Go was held back for, open in another window: a second press goes. */
      goConfirm?: string
    }

export type BackupStats = { count: number; bytes: number }

declare module 'claude-code' {
  interface PluginState {
    'session-todo': {
      snapshot: Shaped<BoardSnapshot>
      view: Shaped<View>
      /** False: only the cards of the project this session belongs to. Every project's until the person says. */
      isAllProjects: boolean
      isDoneShown: boolean
      /** Bumped when the session this process runs changes, so the drawings read its id again. */
      tick: number
      backups: BackupStats | null
      /** The sessions open on this machine now, as last read while a card was shown. */
      live: LiveSession[]
      /** One line the pane shows under its header: what the last action came to. */
      notice: string | null
    }
  }
}
