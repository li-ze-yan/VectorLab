import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import { gridPreferences } from '../modules/grid/store'

const GridContext = createContext<ReturnType<typeof gridPreferences> | null>(null)

export function GridProvider({ children }: { children: ReactNode }) {
  const [scope] = useState(gridPreferences)
  useEffect(() => scope.mount(), [scope])
  return createElement(GridContext.Provider, { value: scope }, children)
}

export function useGrid() {
  const scope = useContext(GridContext)
  if (!scope) throw new Error('网格组件需要独立的画布作用域')
  return scope.usePreference()
}
