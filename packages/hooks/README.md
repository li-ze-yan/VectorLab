# @vector-lab/hooks

私有 React 19 浏览器订阅。用 `const {frame, width, height, dpr} = useViewport()` 将 `frame` 绑定到持续挂载的容器。尺寸为 CSS 像素，DPR 是设备报告值。由消费方结合自己的像素预算限幅。首屏返回 0、0、1，挂载后监听实际容器、跨屏与恢复可见。独立的 `usePageVisibility()` 在 SSR 和客户端首帧返回 true，接管后使用文档可见性。

从应用迁移订阅时，保持容器稳定并移除旧监听。卸载时自动解绑，迟到的测量回调无效。
