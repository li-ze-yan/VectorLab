# Vector Lab UI

面向 React 19 的轻量组件和样式工具，按 ES 模块导入。入口提供 `Button`、`ButtonProps`、`cn`、共享过渡参数 `spring` 和 `usePrefersReducedMotion`，不注入全局样式。该 Hook 在服务端和接管首帧返回 `true`，随后跟随系统减动设置变化。

宿主提供兼容的 React、React DOM 和 Motion。在 Tailwind CSS 4 的主题入口用 `@source` 指向消费项目中本包的 `dist` 目录，路径按样式入口相对位置确定。按钮光标和页面主题由宿主统一管理。

按钮默认类型为 `button`，默认最小尺寸为 2.75 rem × 2.75 rem。可选 `solid` 与 `outline` 两种外观，`className` 支持覆盖基础工具类。自定义悬停和按下样式须仅在可用时传入。原生 `disabled` 沿用浏览器焦点行为，`aria-disabled` 与 `busy` 保留焦点并阻止激活。图标按钮需提供可访问名称。
