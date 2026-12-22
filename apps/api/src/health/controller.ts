import { Controller, Get, Inject, Res } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse } from '@nestjs/swagger'
import type { Response } from 'express'

import { HealthService } from './service.js'

const headers = {
  'X-Request-ID': {
    required: true,
    schema: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' },
  },
  'Cache-Control': { required: true, schema: { type: 'string', enum: ['no-store'] } },
}

function probeResponse(status: 'ok' | 'unavailable') {
  return {
    description: status === 'ok' ? '探测成功' : '服务暂不可用',
    headers,
    schema: {
      type: 'object',
      required: ['status'],
      additionalProperties: false,
      properties: { status: { type: 'string', enum: [status] }, version: { type: 'string' } },
    },
  }
}

@Controller('health')
export class HealthController {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  @Get('live')
  @ApiOperation({ operationId: 'getLiveness' })
  @ApiOkResponse(probeResponse('ok'))
  live() {
    return { status: 'ok' as const }
  }

  @Get('ready')
  @ApiOperation({ operationId: 'getReadiness' })
  @ApiOkResponse(probeResponse('ok'))
  @ApiServiceUnavailableResponse(probeResponse('unavailable'))
  async ready(@Res({ passthrough: true }) response: Response) {
    await this.health.verify(
      response.locals.source === 'monitor',
      response.locals.signal,
      response.locals.deadlineAt,
    )
    return { status: 'ok' as const }
  }
}
