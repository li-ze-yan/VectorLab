import { createHash } from 'node:crypto'
import { messages } from './policy.mjs'
import { roles } from './roles.mjs'

const legacyFields = ['file', 'line', 'id', 'digest', 'owner', 'reason', 'expires', 'removeWhen']
const exceptionSchema = {
  type: 'object',
  required: legacyFields,
  additionalProperties: false,
  properties: {
    ...Object.fromEntries(legacyFields.map((key) => [key, { type: 'string', minLength: 1 }])),
    line: { type: 'integer', minimum: 1 },
    endLine: { type: 'integer', minimum: 1 },
    id: { enum: Object.keys(messages) },
    digest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    expires: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
  },
}

export const meta = {
  type: 'problem',
  messages,
  schema: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        role: { enum: Object.keys(roles) },
        exceptions: { type: 'array', items: exceptionSchema },
      },
    },
  ],
}

export function diagnostics(context, file, role) {
  const code = context.sourceCode
  const config = context.options[0] ?? {}
  const exceptions = config.exceptions?.filter(
    (e) => e.file === file && Date.parse(e.expires) > Date.now(),
  )
  const reported = new Set()
  function report(node, id) {
    if (!id) return
    const line = node.loc.start.line
    if (
      exceptions?.some(
        (e) =>
          e.id === id &&
          e.line === line &&
          (e.endLine == null || (e.endLine >= line && e.endLine <= code.lines.length)) &&
          createHash('sha256')
            .update(code.lines.slice(line - 1, e.endLine ?? line).join('\n'))
            .digest('hex') === e.digest,
      )
    )
      return
    const key = id + ':' + node.range[0]
    if (reported.has(key)) return
    reported.add(key)
    context.report({ node, messageId: id })
  }

  function Program(node) {
    if (!role) report(node, 'role')
    for (const comment of code.getAllComments()) {
      if (
        /^\s*eslint(?:-disable(?:-next-line|-line)?)?\b/.test(comment.value) &&
        (comment.value.includes('layered-access') ||
          /^\s*eslint-disable(?:-next-line|-line)?\s*(?:--|$)/.test(comment.value))
      )
        report(node, 'disable')
    }
  }
  return { report, Program }
}
