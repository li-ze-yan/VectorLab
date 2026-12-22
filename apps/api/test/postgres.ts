import { temporaryPostgres as create } from '@vector-lab/test-postgres'

export function temporaryPostgres(signal?: AbortSignal) {
  return create({ bin: process.env.PG_BIN, path: process.env.PATH, signal })
}
