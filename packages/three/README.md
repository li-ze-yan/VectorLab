# @vector-lab/three

私有 React 19 三维适配，宿主提供同一份 React、React DOM、Three.js、React Three Fiber 和 Drei。入口不初始化浏览器资源。挂载后执行 `const Model = await loadModel()`，将独立相机与选择状态、可取消的 `read(signal)`、高亮色、容器类名和就绪、错误回调传给 `Model`。宿主只提供已审核的自包含 GLB，加载器不允许额外网络资源。方向量以弧度表示，`rotate` 与 `zoom` 限制相机范围。

容器需要明确定高。渲染器静止时按需绘制。每次挂载独占模型，超时或卸载取消读取，解析迟到时释放模型，几何、材质、纹理与位图在模型内部去重释放。失败时宿主保留状态与替代界面，重新挂载即重试。该包不读取应用地址、路由或持久偏好。
