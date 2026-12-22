import { ChunkTimeout, waitForChunk } from '@vector-lab/router'

// 局部视图与页面分包独立计时。数据查询和场景初始化不使用此时限。
export const chunkDeadline = 10000
export async function loadChunk<T>(load: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await waitForChunk(load, signal, chunkDeadline)
  } catch (error) {
    if (error instanceof ChunkTimeout) throw new Error('视图加载超时')
    throw error
  }
}
