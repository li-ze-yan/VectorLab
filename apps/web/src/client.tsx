import { StrictMode, startTransition } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { StartClient } from '@tanstack/react-start/client'

// React 默认会把边界捕获的原始异常写到控制台。此处仅报告故障发生的阶段。
startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <StartClient />
    </StrictMode>,
    {
      onCaughtError: () => console.error('页面局部渲染异常'),
      onUncaughtError: () => {
        window.vectorLoading?.fail()
        console.error('页面渲染异常')
      },
      onRecoverableError: () => console.error('页面已恢复渲染'),
    },
  )
})
