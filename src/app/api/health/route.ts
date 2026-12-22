import { connection, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

/**
 * Health-проба для деплоя (P3): отвечает, жива ли база, а не только процесс.
 * Без сессии и без данных CRM: наружу уходит только up/down, поэтому роут
 * остаётся безопасным на публичном URL (proxy к /api не применяется).
 * 503 при недоступной базе, чтобы балансировщик не отдавал трафик.
 *
 * `connection()` — способ Next 16 с cacheComponents отложить ответ до запроса:
 * `export const dynamic` там запрещён, а синхронный better-sqlite3 сборка
 * иначе попыталась бы выполнить на этапе prerender.
 */
export async function GET() {
  await connection()
  try {
    await prisma.$queryRaw`SELECT 1`
    return NextResponse.json({ ok: true, db: "up" })
  } catch {
    return NextResponse.json({ ok: false, db: "down" }, { status: 503 })
  }
}
