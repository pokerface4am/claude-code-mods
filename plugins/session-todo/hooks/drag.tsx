// The grip column left of a stretch of the card list: one `::` per card. Press on a card's grip,
// drag up or down, release, and the list is told which row moved where. A list draws one column
// for each of its stretches (the cards under way, the cards done), each under its own `group`. Drawn on the surface's own thread, so
// the marks follow the pointer with no round trip to the hooks module.

import type { ClientModule } from 'claude-code'

export type DragProps = { count: number; rowHeight?: number; group?: string }

type Held = { group: string; from: number; to: number }

// The drag under way, and the column it began in. A module variable, read by the pointer listener
// at once: the instance's own state reaches the listener only at the next draw, which a quick
// release can beat. Columns may share it, so each acts on a drag of its own group alone.
let held: Held | null = null

const Drag: ClientModule<DragProps, Held | null> = (props, surface) => {
  const { Box, Text } = surface.elements
  const count = Math.max(0, props?.count ?? 0)
  // A card takes this many rows of the list; its grip is drawn on the first of them.
  const tall = Math.max(1, Math.floor(props?.rowHeight ?? 1))
  const group = props?.group ?? ''
  const rowOf = (y: number): number => Math.max(0, Math.min(count - 1, Math.floor(y / tall)))

  surface.onPointer(event => {
    if (event.type === 'down') {
      if (event.button !== 'left' || count < 2) return
      const row = rowOf(event.y)
      held = { group, from: row, to: row }
      surface.setState(held)
      return
    }
    if (held === null || held.group !== group) return
    if (event.type === 'move') {
      // A move with no button down: the release went elsewhere, so the drag is off.
      if (event.button === undefined) {
        held = null
        surface.setState(null)
        return
      }
      const to = rowOf(event.y)
      if (to !== held.to) {
        held = { group, from: held.from, to }
        surface.setState(held)
      }
      return
    }
    if (event.type === 'up') {
      const done = held
      held = null
      surface.setState(null)
      if (done.to !== done.from) surface.post({ kind: 'move', from: done.from, to: done.to })
    }
  })

  const mine = held !== null && held.group === group ? held : null
  const marks: string[] = []
  for (let row = 0; row < count; row++) {
    marks.push(mine === null ? '::' : row === mine.to ? '=>' : row === mine.from ? '..' : '  ')
    for (let rest = 1; rest < tall; rest++) marks.push('  ')
  }

  return (
    <Box flexDirection="column">
      {marks.map(mark => (
        <Text dimColor={mine === null}>{mark}</Text>
      ))}
    </Box>
  )
}

export default Drag
