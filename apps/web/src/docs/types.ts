export type Chapter = { id: string; title: string; level: number }
export type Summary = {
  slug: string
  title: string
  description: string
  chapters: Chapter[]
  digest: string
}
export type Article = Summary & { html: string }
