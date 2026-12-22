import { defineConfig } from 'prisma/config'

// 生成客户端无需连接数据库，只有迁移命令需要连接配置。
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
})
