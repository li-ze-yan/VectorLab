import { Component, useEffect, useRef, type ReactNode } from 'react'
import type { ManagedQueryClient } from '@vector-lab/query'
import { previewActivity } from '@vector-lab/query/debug'
import { TanstackQueryDevtools } from '@tanstack/query-devtools'

class DiagnosticsBoundary extends Component<{ children: ReactNode }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

function Preview({ source }: { source: ManagedQueryClient }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!host.current) return
    const isolated = previewActivity(source)
    const panel = new TanstackQueryDevtools({
      client: isolated.client,
      onlineManager: isolated.onlineManager,
      queryFlavor: 'React Query',
      version: '5',
      initialIsOpen: false,
    })
    let closed = false
    let mounted = false
    function close() {
      if (closed) return
      closed = true
      if (mounted) panel.unmount()
    }
    const stop = isolated.watch(close)
    try {
      if (!closed) {
        panel.mount(host.current)
        mounted = true
      }
    } catch {
      stop()
      close()
    }
    return () => {
      stop()
      close()
    }
  }, [source])
  return <div ref={host} />
}

export default function Diagnostics({ source }: { source: ManagedQueryClient }) {
  return (
    <DiagnosticsBoundary>
      <Preview source={source} />
    </DiagnosticsBoundary>
  )
}
