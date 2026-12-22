# @vector-lab/motion

纯参数入口 `@vector-lab/motion/presets` 提供 spring 和 gestureFeedback。根入口同样不依赖浏览器。React 使用 `@vector-lab/motion/react` 的 usePrefersReducedMotion，首屏默认静态，接管后响应系统切换。交互反馈复用已有 Motion 动画实例，禁用或减动时移除悬停和按下目标并即时结束。仅向 UI 内联上述两个明确入口。
