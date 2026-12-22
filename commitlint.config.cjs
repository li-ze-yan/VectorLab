const cz = require('./.cz-config.cjs')
const config = require('commitlint-config-cz/lib/config').get({
  ...cz,
  scopes: cz.scopes.filter((scope) => scope.value !== false),
})

module.exports = {
  defaultIgnores: false,
  parserPreset: {
    parserOpts: {
      headerPattern: /^(\p{Script=Han}+)(?:\((\p{Script=Han}+)\))?：((?=.*\p{Script=Han})\S.*)$/u,
      headerCorrespondence: ['type', 'scope', 'subject'],
    },
  },
  rules: {
    ...config.rules,
    'type-empty': [2, 'never'],
    'subject-empty': [2, 'never'],
  },
}
