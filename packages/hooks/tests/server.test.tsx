import { renderToString } from 'react-dom/server'
import { expect, it } from 'vitest'
import { usePageVisibility, useViewport } from '../src/index.js'

function Preview() {
  const { frame, width, height, dpr } = useViewport()
  const visible = usePageVisibility()
  return <div ref={frame}>{[width, height, dpr, visible].join('/')}</div>
}

it('在没有浏览器对象的服务端可直接导入和渲染', () => {
  expect(renderToString(<Preview />)).toBe('<div>0/0/1/true</div>')
})
