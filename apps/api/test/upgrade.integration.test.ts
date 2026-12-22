import { it } from 'vitest'

import { readBaseline } from '../scripts/history.js'
import { verifyUpgrade } from './migration.js'

it('外部指定的受审旧提交可升级到本次应用迁移', async () => {
  await verifyUpgrade(readBaseline(process.env.REVIEWED_CONTRACT_SHA ?? ''))
}, 90_000)
