export type Point = { x: number; y: number }
export type View = { scale: number; offset: Point }
export type Drawing = { selected: boolean; location: Point; view: View }

export function local(p: Point, view: View): Point {
  return { x: (p.x - view.offset.x) / view.scale, y: (p.y - view.offset.y) / view.scale }
}

export function zoomAt(view: View, from: Point, to: Point, factor: number): View {
  const scale = Math.min(4, Math.max(0.35, view.scale * factor))
  const source = local(from, view)
  return { scale, offset: { x: to.x - source.x * scale, y: to.y - source.y * scale } }
}

export function pinch([a, b]: Point[]) {
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  }
}

export function move(state: Drawing, x: number, y: number): Drawing {
  return {
    ...state,
    selected: true,
    location: { x: state.location.x + x, y: state.location.y + y },
  }
}

export function center(state: Drawing): Drawing {
  const { x, y } = state.location
  return { ...state, view: { scale: 1, offset: { x: -x, y: -y } } }
}

export function zoom(state: Drawing, factor: number): Drawing {
  const origin = { x: 0, y: 0 }
  return { ...state, view: zoomAt(state.view, origin, origin, factor) }
}
