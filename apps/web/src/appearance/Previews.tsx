import type { ParticleMode } from '../modules/particles'

export const modes: Record<ParticleMode, string> = {
  stardust: '星尘',
  grid: '点阵',
  paper: '纸雪',
}

const icons = {
  appearance: 'M12 3a9 9 0 1 0 .01 0M12 3v18m3-17v16m3-14v12',
  dark: 'M20.8 14.2A9 9 0 0 1 9.8 3.2a9 9 0 1 0 11 11Z',
  light:
    'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0',
  pause: 'M8.5 5v14m7-14v14',
  resume: 'M7 5v14l11-7Z',
  view: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  return: 'M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5',
  pulse: 'M12 5v14m-7-7h14M7 7l10 10M7 17 17 7',
  chevron: 'm6 9 6 6 6-6',
} as const

export function SymbolIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-[1.125rem] shrink-0 fill-none stroke-current"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={name === 'pause' ? 3 : 1.8}
    >
      <path d={icons[name]} />
    </svg>
  )
}

// Fixed samples keep the thumbnails identical in SSR and the hydrated panel.
const positions = Array.from({ length: 60 }, (_, i) => ({
  x: 2 + ((i * 157 + i * i * 3) % 419) / 5,
  y: 2 + ((i * 131 + i * i * 7) % 213) / 5,
  opacity: 0.4 + (i % 5) * 0.14,
}))

export function Preview({ mode }: { mode: ParticleMode }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 88 48" className="w-full rounded-lg bg-surface">
      {mode === 'grid' ? (
        <g className="fill-teal-500">
          {Array.from({ length: 91 }, (_, i) => (
            <circle
              key={i}
              cx={5 + (i % 13) * 6.5}
              cy={4 + Math.floor(i / 13) * 6.5}
              r={i % 4 === 0 ? 1.2 : 0.86}
            />
          ))}
        </g>
      ) : mode === 'paper' ? (
        positions
          .slice(0, 23)
          .map(({ x, y, opacity }, i) => (
            <rect
              key={i}
              width={(i % 3) + 1}
              height={(i % 2) + 3}
              rx=".4"
              transform={`translate(${x} ${y}) rotate(${i * 59})`}
              opacity={opacity}
              className={i % 3 === 0 ? 'fill-orange-500' : 'fill-amber-600'}
            />
          ))
      ) : (
        <>
          {positions.map(({ x, y, opacity }, i) => (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={i % 6 ? 0.6 : 1}
              opacity={opacity}
              className="fill-indigo-400"
            />
          ))}
          <g className="fill-ink">
            {[
              [13, 31],
              [61, 10],
              [75, 36],
            ].map(([x, y]) => (
              <path
                key={x}
                transform={`translate(${x} ${y})`}
                d="M0-4 1-1 4 0 1 1 0 4-1 1-4 0-1-1Z"
              />
            ))}
          </g>
        </>
      )}
    </svg>
  )
}
