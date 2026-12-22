const { types, scopes } = require('./ops/commit-types.json')

module.exports = {
  types: types.map((name) => ({ name, value: name })),
  scopes: [{ name: '省略范围', value: false }, ...scopes.map((name) => ({ name }))],
  subjectSeparator: '：',
  footerPrefix: '关联事项：',
  breakingPrefix: '不兼容变更：',
  allowBreakingChanges: types,
  messages: {
    type: '选择变更类型',
    scope: '选择影响范围',
    subject: '填写中文摘要',
    body: '可选中文正文，使用 | 换行',
    breaking: '可选中文迁移说明',
    footer: '可选关联事项',
    confirmCommit: '确认提交吗？',
  },
}
