import { createApi, log, shutdown } from './app.js'
import { ConfigurationError, readSettings } from './config.js'

async function start() {
  const settings = readSettings()
  const app = await createApi(settings)
  await app.listen(settings.port, '127.0.0.1')
  log({ event: 'api.started' })
  let closing = false
  function stop() {
    if (closing) return
    closing = true
    log({ event: 'api.stopping' })
    shutdown(app, settings.drainMs)
      .then(() => log({ event: 'api.stopped' }))
      .catch(() => {
        log({ event: 'api.shutdown.failed' }, 'error')
        process.exitCode = 1
      })
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

start().catch((error: unknown) => {
  const field = error instanceof ConfigurationError ? error.field : undefined
  log({ event: 'api.start.failed', field, reason: field ? 'configuration' : 'internal' }, 'error')
  process.exitCode = 1
})
