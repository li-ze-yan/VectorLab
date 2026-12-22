# @vector-lab/konva

私有 React 19.3 二维适配，宿主提供同一份 React、React DOM、Konva 与 react-konva。入口仅提供纯坐标变换和加载函数，挂载后再调用 `const Canvas = await loadCanvas()`。将用户的多边形列表、容器类名、主题色、网格布尔和视图状态传给 `Canvas`。状态保留选择、对象位置与独立的视角。通过 `move`、`zoom` 和 `center` 响应外部控件，方向量是场景单位，恢复取景不移动对象。

容器需要明确定高。场景监听自身区域内的指针和滚轮，按实际容器与 DPR 计算分辨率。组件释放输入监听，声明式 Stage 由 react-konva 在卸载时销毁。就绪前禁用外部操作，加载失败和 `onFailure` 由宿主在局部处理。该包不持有偏好或工具栏。
