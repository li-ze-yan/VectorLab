import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: 'schema.prisma',
  migrations: { path: process.env.FIXTURE_MIGRATIONS ?? 'migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
})
