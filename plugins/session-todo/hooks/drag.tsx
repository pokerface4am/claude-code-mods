// The grip column left of the card list: one `::` per card. Press on a card's grip, drag up or
// down, release, and the list is told which row moved where. Drawn on the surface's own thread, so
// the marks follow the pointer with no round trip to the hooks module.

import type { ClientModule } from 'claude-code'

export type DragProps = { count: number; rowHeight?: number }

type Held = { from: number; to: number }

// The drag under way. A module variable, read by the pointer listener at once: the instance's own
// state reaches the listener only at the next draw, which a quick release can beat.
let held: Held | null = null

const Drag: ClientModule<DragProps, Held | null> = (props, surface) => {
  const { Box, Text } = surface.elements
  const count = Math.max(0, props?.count ?? 0)
  // A card takes this many rows of the list; its grip is drawn on the first of them.
  const tall = Math.max(1, Math.floor(props?.rowHeight ?? 1))
  const rowOf = (y: number): number => Math.max(0, Math.min(count - 1, Math.floor(y / tall)))

  surface.onPointer(event => {
    if (event.type === 'down') {
      if (event.button !== 'left' || count < 2) return
      const row = rowOf(event.y)
      held = { from: row, to: row }
      surface.setState(held)
      return
    }
    if (held === null) return
    if (event.type === 'move') {
      // A move with no button down: the release went elsewhere, so the drag is off.
      if (event.button === undefined) {
        held = null
        surface.setState(null)
        return
      }
      const to = rowOf(event.y)
      if (to !== held.to) {
        held = { from: held.from, to }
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

  const marks: string[] = []
  for (let row = 0; row < count; row++) {
    marks.push(held === null ? '::' : row === held.to ? '=>' : row === held.from ? '..' : '  ')
    for (let rest = 1; rest < tall; rest++) marks.push('  ')
  }

  return (
    <Box flexDirection="column">
      {marks.map(mark => (
        <Text dimColor={held === null}>{mark}</Text>
      ))}
    </Box>
  )
}

export default Drag
