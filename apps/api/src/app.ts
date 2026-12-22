import 'reflect-metadata'
import type { Server } from 'node:http'

import { Module, type DynamicModule, type Type } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'

import { SETTINGS, settingNames, type Settings } from './config.js'
import { DATABASE, Database, type ProbeDatabase } from './database.js'
import { HealthController } from './health/controller.js'
import { HealthService } from './health/service.js'
import { installHttp } from '@vector-lab/nest-http'
import { createLogger, consoleSink } from '@vector-lab/logger'
import { classifyRoute, failure, reasons } from './http.js'
import { classify, TrafficLimiter, type Caller } from './traffic.js'

export const log = createLogger(
  {
    events: [
      'http.request',
      'api.started',
      'api.stopping',
      'api.stopped',
      'api.start.failed',
      'api.shutdown.failed',
      'db.pool.error',
      'db.probe.unknown',
      'db.recovery.failed',
      'db.recovery.complete',
    ],
    sources: ['monitor', 'ssr', 'public'],
    routes: ['api', 'ready', 'live'],
    reasons,
    fields: settingNames,
  },
  consoleSink,
)

@Module({})
class ApiModule {
  static configure(
    settings: Settings,
    database?: ProbeDatabase,
    controllers: Type[] = [],
  ): DynamicModule {
    return {
      module: ApiModule,
      controllers: [HealthController, ...controllers],
      providers: [
        { provide: SETTINGS, useValue: settings },
        database
          ? { provide: DATABASE, useValue: database }
          : {
              provide: DATABASE,
              useFactory: () => new Database(settings, (event) => log({ event }, 'warn')),
            },
        HealthService,
      ],
    }
  }
}

export async function createApi(
  settings: Settings,
  database?: ProbeDatabase,
  controllers?: Type[],
) {
  const app = await NestFactory.create<NestExpressApplication>(
    ApiModule.configure(settings, database, controllers),
    { bodyParser: false, logger: false, abortOnError: false },
  )
  const health = app.get(HealthService)
  const limiter = new TrafficLimiter(settings)
  installHttp<Caller>(app, {
    prefix: 'api',
    deadline: settings.deadline,
    bodyBytes: settings.bodyBytes,
    identify: (request) => classify(request, settings),
    source: (caller) => caller.source,
    acceptId: (caller) => caller.source !== 'public',
    consume: (caller) => limiter.consume(caller),
    classify: classifyRoute,
    draining: () => health.draining,
    failure,
    record: (entry) => log({ event: 'http.request', ...entry }),
  })
  return app
}

export function shutdown(app: NestExpressApplication, drainMs: number) {
  app.get(HealthService).draining = true
  const server: Server = app.getHttpServer()
  // 先关闭监听，保留在途处理。Nest 销毁数据库提供者前须等待 HTTP 排空。
  return new Promise<void>((resolve) => {
    const timeout = setTimeout(() => server.closeAllConnections(), drainMs)
    server.close(() => {
      clearTimeout(timeout)
      resolve()
    })
  }).then(() => app.close())
}
