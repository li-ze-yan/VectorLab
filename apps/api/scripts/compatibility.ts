import { isDeepStrictEqual } from 'node:util'

import type { OpenAPIObject } from '@nestjs/swagger'

/** 首版保守比较探测接口。允许追加接口和独立定义，既有操作的结构性变化需评审。 */
export function assertCompatible(previous: OpenAPIObject, candidate: OpenAPIObject) {
  if (
    !previous.info?.version ||
    !previous.paths?.['/api/health/live']?.get?.responses?.['200'] ||
    !previous.paths?.['/api/health/ready']?.get?.responses?.['200'] ||
    !previous.paths['/api/health/ready'].get.responses['503']
  ) {
    throw new Error('缺少可信契约基准')
  }
  const major = previous.info.version.split('.')[0]
  if (candidate.info.version.split('.')[0] !== major)
    throw new Error('接口主版本变化，须单独评审兼容期')
  if (
    previous.openapi !== candidate.openapi ||
    !isDeepStrictEqual(previous.security, candidate.security) ||
    !isDeepStrictEqual(previous.servers, candidate.servers)
  )
    throw new Error('全局接口声明变化，请复核兼容性')
  for (const [key, value] of Object.entries(previous.paths)) {
    if (!isDeepStrictEqual(candidate.paths[key], value)) {
      throw new Error('已有接口声明变化，请复核输入、响应和错误兼容性')
    }
  }
  // 路径中的引用即使保持不变，其复用的参数、请求体、响应头等定义仍可能收紧。
  for (const [group, definitions] of Object.entries(previous.components ?? {})) {
    const next = candidate.components?.[group as keyof typeof candidate.components]
    for (const [key, value] of Object.entries(definitions)) {
      if (!isDeepStrictEqual(next?.[key], value))
        throw new Error('已有复用定义发生变化，请复核兼容性')
    }
  }
}
