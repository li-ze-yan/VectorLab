module.exports = {
  getReleaseLine: async (change) => {
    if (!/[\u3400-\u9fff]/u.test(change.summary)) throw new Error('变更说明必须包含中文')
    return '- ' + change.summary.trim().replaceAll('\n', '\n  ')
  },
  getDependencyReleaseLine: async (_changes, dependencies) => {
    if (!dependencies.length) return ''
    return (
      '- 更新依赖 ' + dependencies.map(({ name, newVersion }) => name + '@' + newVersion).join('、')
    )
  },
}
