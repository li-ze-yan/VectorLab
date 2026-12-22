export default {
  '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}': [
    'eslint --fix --no-warn-ignored --max-warnings=0',
    'prettier --write',
  ],
  '*.css': ['stylelint --fix', 'prettier --write'],
  '*.{md,json,jsonc,yml,yaml,html}': 'prettier --write',
}
