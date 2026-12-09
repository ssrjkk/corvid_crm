import { beforeAll, describe, expect, it, vi } from "vitest"

/**
 * Волна G, пункты аудита 230 и 238: «у Task нет индекса под текущую
 * сортировку/выборку по статусу и сроку» и «EXPLAIN-проверка измеряет отдельно
 * переписанные запросы, а не вызовы роутеров».
 *
 * Поэтому план меряется у ТОГО SQL, который роутер действительно отправил:
 * синглтон prisma подменяется клиентом с событием `query`, вызывается
 * `tasks.getAll`, а в `EXPLAIN QUERY PLAN` уходит записанный текст с его же
 * параметрами. Подстановка своего SQL превращала бы проверку в мерку другой
 * формы запроса — ровно за это аудит и ругал предыдущую версию.
 */

const emitted = vi.hoisted(() => [] as { sql: string; params: unknown[] }[])

vi.mock("@/lib/prisma", async () => {
  const { PrismaClient } = await import("@/generated/prisma/client")
  const { PrismaBetterSqlite3 } = await import("@prisma/adapter-better-sqlite3")
  const client = new PrismaClient({
    adapter: new PrismaBetterSqlite3({
      url: process.env.DATABASE_URL ?? "file:./test.db",
    }),
    log: [{ emit: "event", level: "query" }],
  })
  client.$on("query", (event) => {
    emitted.push({
      sql: event.query,
      params: JSON.parse((event.params as string) || "[]") as unknown[],
    })
  })
  return { prisma: client }
})

import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor } from "../helpers"

const TASKS = 3000

/** Полный скан без индекса — та же формулировка, что в `scale-measure`. */
function fullScanLines(lines: string[]): string[] {
  return lines.filter(
    (line) => /SCAN (?:main\.)?Task\b/.test(line) && !/USING (?:COVERING )?INDEX/.test(line),
  )
}

function tempSortLines(lines: string[]): string[] {
  // Не только «FOR ORDER BY»: на паре (status, dueDate) SQLite писал
  // «USE TEMP B-TREE FOR LAST TERM OF ORDER BY», и проверка на точную строку
  // пропустила бы досортировку третьей части порядка.
  return lines.filter((line) => /USE TEMP B-TREE/.test(line))
}

beforeAll(async () => {
  await resetDb()
  await seedAuthor()
  const now = new Date("2026-12-07T10:00:00.000Z")
  const statuses = ["TODO", "IN_PROGRESS", "DONE"] as const
  await prisma.task.createMany({
    data: Array.from({ length: TASKS }, (_, index) => ({
      title: `Задача ${index}`,
      status: statuses[index % statuses.length],
      dueDate: new Date(now.getTime() + (index % 400) * 86_400_000),
    })),
  })
  expect(await prisma.task.count()).toBe(TASKS)
}, 120_000)

describe("план запроса списка задач", () => {
  it("страница читается индексом статуса и срока, без временного дерева сортировки", async () => {
    emitted.length = 0
    const caller = makeCaller("ADMIN")
    const page = await caller.tasks.getAll({ status: "TODO", take: 20, skip: 0 })
    expect(page.items.length).toBe(20)
    expect(page.total).toBeGreaterThan(500)

    // Из мерки убираем запросы `include` (Prisma добирает сделки, проекты и
    // исполнителей отдельными SELECT'ами) и `count`: у них своей вины по
    // индексу задач нет, и проверка начинала бы врать на чужом плане.
    const paged = emitted.filter(
      (entry) => /\bLIMIT\b/i.test(entry.sql) && /FROM `main`\.`Task`/i.test(entry.sql),
    )
    expect(
      paged.length,
      `роутер не записал ни одного запроса страницей по задачам (всего: ${emitted.length})`,
    ).toBeGreaterThanOrEqual(1)

    for (const entry of paged) {
      const rows = (await prisma.$queryRawUnsafe(
        `EXPLAIN QUERY PLAN ${entry.sql}`,
        ...entry.params,
      )) as Array<{ detail: string }>
      const lines = rows.map((row) => row.detail)
      console.info(`план: ${entry.sql.slice(0, 90)}…\n  ${lines.join("\n  ")}`)
      expect(fullScanLines(lines), `страница читается полным сканом: ${lines.join(" | ")}`).toEqual([])
      expect(
        tempSortLines(lines),
        `сортировка идёт через временное дерево: ${lines.join(" | ")}`,
      ).toEqual([])
      expect(
        lines.some((line) => /Task_status_dueDate_id_idx/.test(line)),
        `индекс статуса+срока не используется: ${lines.join(" | ")}`,
      ).toBe(true)
    }
  })

  it("детектор не молчит: запрос без индекса называет скан и временное дерево", async () => {
    // Живой контроль на том же соединении: `completedAt` не проиндексирован, и
    // если плановая проверка выше ничего не ловит, она ничего не стоит.
    const rows = (await prisma.$queryRawUnsafe(
      "EXPLAIN QUERY PLAN SELECT id FROM Task ORDER BY completedAt LIMIT 20",
    )) as Array<{ detail: string }>
    const lines = rows.map((row) => row.detail)
    console.info(`план контроль (без индекса): ${lines.join(" | ")}`)
    expect(fullScanLines(lines).length, `скан не назван: ${lines.join(" | ")}`).toBeGreaterThan(0)
    expect(tempSortLines(lines).length, `временное дерево не названо: ${lines.join(" | ")}`).toBeGreaterThan(0)
  })
})
