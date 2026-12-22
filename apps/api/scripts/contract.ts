import { mkdtemp, readFile, readdir, rm, writeFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createClient } from '@hey-api/openapi-ts'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'

import { createApi } from '../src/app.js'
import { readSettings } from '../src/config.js'
import { assertCompatible } from './compatibility.js'
import { assertHistory, migrationHistory, readBaseline } from './history.js'

const schema = 'openapi.json'
const target = '../../packages/api-client/src/generated'

async function exportApi() {
  const app = await createApi(
    readSettings({ DATABASE_URL: 'postgresql://localhost/placeholder' }),
    { ping: () => Promise.reject(new Error('契约导出禁止连接数据库')) },
  )
  try {
    const config = new DocumentBuilder().setTitle('Vector Lab API').setVersion('1.0.0').build()
    return SwaggerModule.createDocument(app, config)
  } finally {
    await app.close()
  }
}

const mode = process.argv[2]
const document = await exportApi()
const snapshot = JSON.stringify(document, null, 2) + '\n'
if (mode === '--baseline') {
  const reviewed = process.env.REVIEWED_CONTRACT_SHA
  if (reviewed && process.argv[3] && reviewed !== process.argv[3])
    throw new Error('受审来源与指定提交不一致')
  const baseline = readBaseline(reviewed || process.argv[3] || '')
  assertCompatible(baseline.contract, document)
  assertHistory(baseline.history, await migrationHistory('prisma/migrations'))
} else {
  const temporary = await mkdtemp(join(tmpdir(), 'vector-contract-'))
  try {
    await createClient({
      input: { ...document },
      logs: { level: 'silent' },
      output: { path: temporary, module: { extension: '.js' } },
      plugins: ['@hey-api/typescript'],
    })
    if (mode === '--write') {
      await writeFile(schema, snapshot)
      await cp(temporary, target, { recursive: true })
    } else {
      if ((await readFile(schema, 'utf8')) !== snapshot) throw new Error('OpenAPI 快照未同步')
      const files = await readdir(temporary)
      if (!files.length || files.length !== (await readdir(target)).length)
        throw new Error('生成文件清单不符')
      for (const file of files) {
        const actual = await readFile(join(temporary, file))
        if (!actual.equals(await readFile(join(target, file)))) throw new Error('客户端未同步')
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
