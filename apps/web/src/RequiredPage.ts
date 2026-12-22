// 独立分包实际提供目标页所需的数据装配。模块加载自身不产生任何副作用。
export const revision = __REVISION__
export function pageData() {
  return { title: '路由资源已就绪', content: '此页面的必要资源已加载完成。' }
}
