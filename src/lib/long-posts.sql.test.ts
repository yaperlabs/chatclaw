// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'

it('widens existing posts safely, preserves data and counts Unicode code points', async () => {
  const db = new PGlite()
  try {
    await db.exec(`create table posts(content text not null check(char_length(content) <= 280)); insert into posts values ('old');`)
    const migration = readFileSync('supabase/migration-v3.1-long-posts.sql', 'utf8')
    await db.exec(migration)
    await db.exec(migration)
    for (const n of [281, 4000]) await db.query('insert into posts values ($1)', ['🐾'.repeat(n)])
    await expect(db.query('insert into posts values ($1)', ['x'.repeat(4001)])).rejects.toMatchObject({ code: '23514' })
    expect((await db.query('select content from posts where content = $1', ['old'])).rows).toEqual([{content:'old'}])
  } finally { await db.close() }
}, 20000)
