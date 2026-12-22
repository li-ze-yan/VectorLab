export type Health = { state: 'ready' | 'unavailable' | 'offline'; requestId?: string }
export type AppContext = {
  navigation: ReturnType<typeof import('@vector-lab/router').createNavigation>
  checkHealth: (signal?: AbortSignal) => Promise<Health>
}
