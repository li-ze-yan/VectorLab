import { motion } from 'motion/react'
import { cn } from '@vector-lab/ui'
import { spring } from '@vector-lab/motion/presets'
import { usePrefersReducedMotion } from '@vector-lab/motion/react'

export function Brand() {
  return (
    <svg aria-hidden="true" viewBox="0 0 44 40" className="h-8 w-9 shrink-0 fill-accent">
      <path d="M1 4h10l12 24-5 10zM16 4h9l5 10-5 10zM33 4h10L26 38h-6z" />
    </svg>
  )
}

// Project a sequence of rotated ellipses around a tilted ring. The artwork is
// static SVG in SSR, so even the offline page is independent of the WebGL lab.
const loops = Array.from({ length: 72 }, (_, i) => {
  const angle = (i * 2 * Math.PI) / 72
  const radius = 123 + 15 * Math.cos(3 * angle)
  const x = 260 + Math.cos(angle) * radius
  const y = 216 + 92 * Math.sin(angle) + 33 * Math.sin(2 * angle)
  const r = 42 + 13 * Math.cos(angle * 3)
  // Node 和浏览器的三角函数末位可能不同，统一 SSR 与接管时的 SVG 属性。
  const turn = (i * 540) / 72 + 25
  return { x: x.toFixed(5), y: y.toFixed(5), r: r.toFixed(5), turn }
})

export function Sculpture({ fault }: { fault: boolean }) {
  const reduced = usePrefersReducedMotion()
  return (
    <motion.svg
      aria-hidden="true"
      viewBox="0 0 520 432"
      className={cn('mx-auto w-full max-w-xl fill-none', fault ? 'text-muted' : 'text-accent')}
      animate={{ rotate: reduced || !fault ? 0 : 16 }}
      transition={reduced ? { duration: 0 } : spring}
    >
      <g strokeWidth="1.2" className="stroke-line">
        <path d="M16 216h488M260 12v408" strokeDasharray="3 6" />
        <path d="M34 37h14M41 30v14M472 37h14M479 30v14M34 395h14M41 388v14M472 395h14M479 388v14" />
      </g>
      <g transform="rotate(-32 260 216)" className="stroke-current" strokeWidth="1.65">
        {loops.map(({ x, y, r, turn }) => (
          <ellipse
            key={turn}
            cx={x}
            cy={y}
            rx="89"
            ry={r}
            transform={`rotate(${turn} ${x} ${y})`}
          />
        ))}
      </g>
      <circle cx="260" cy="216" r="3.5" className="fill-current" />
    </motion.svg>
  )
}
