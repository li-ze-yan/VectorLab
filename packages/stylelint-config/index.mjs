import { fileURLToPath } from 'node:url'
const standard = fileURLToPath(import.meta.resolve('stylelint-config-standard'))
import tailwind from '@dreamsicle.io/stylelint-config-tailwindcss'
export default {
  extends: [standard, tailwind],
  rules: {
    'at-rule-disallowed-list': ['keyframes', '-webkit-keyframes'],
    'property-disallowed-list': ['/^(?:animation|transition)(?:-|$)/'],
    'selector-class-pattern': '^$',
    'selector-max-id': 0,
    'at-rule-empty-line-before': null,
    'value-keyword-case': ['lower', { ignoreProperties: ['--font-sans', '--font-mono'] }],
  },
}
