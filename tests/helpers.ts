import { prisma } from "@/lib/prisma"
import { createCallerFactory, type Context } from "@/server/trpc"
import { appRouter } from "@/server/routers/_app"
import type { UserRole } from "@/generated/prisma/client"

/** Очищает бизнес-таблицы в порядке, безопасном по внешним ключам. */
export async function resetDb() {
  await prisma.auditLog.deleteMany()
  await prisma.invoiceItem.deleteMany()
  await prisma.invoice.deleteMany()
  await prisma.invoiceSequence.deleteMany()
  await prisma.activity.deleteMany()
  await prisma.task.deleteMany()
  await prisma.project.deleteMany()
  // V32/V33: значения кастомных полей гибнут вместе со сделками/компаниями/
  // контактами (FK-каскад), но сбрасываем явно — определения полей не должны
  // течь между тестами.
  await prisma.dealFieldValue.deleteMany()
  await prisma.companyFieldValue.deleteMany()
  await prisma.contactFieldValue.deleteMany()
  await prisma.customField.deleteMany()
  await prisma.deal.deleteMany()
  await prisma.pipelineStage.deleteMany()
  await prisma.contact.deleteMany()
  await prisma.company.deleteMany()
  // Аккаунты тоже не должны протекать между файлами: мастер первого запуска
  // и управление ролями опираются на количество пользователей в базе.
  await prisma.session.deleteMany()
  await prisma.account.deleteMany()
  await prisma.user.deleteMany()
}

/** Стандартные этапы воронки, как в рабочей базе. */
export async function seedStages() {
  const stages = [
    { name: "Новая", kind: "OPEN" },
    { name: "Переговоры", kind: "OPEN" },
    { name: "Договор", kind: "OPEN" },
    { name: "Выиграна", kind: "WON" },
    { name: "Проиграна", kind: "LOST" },
  ] as const
  for (const [index, stage] of stages.entries()) {
    await prisma.pipelineStage.create({
      data: { name: stage.name, kind: stage.kind, order: index, color: "#94a3b8" },
    })
  }
  return prisma.pipelineStage.findMany({ orderBy: { order: "asc" } })
}

export async function seedCompany() {
  return prisma.company.create({
    data: { name: "ООО Тест", email: "test@example.com" },
  })
}

/**
 * Автор записей. `makeCaller` выдаёт сессию с `baseUser.id`, и пока этого
 * пользователя нет в таблице, любая строка с автором падает на внешний ключ
 * (в живой установке сессия всегда указывает на существующего пользователя —
 * здесь воспроизводим то же инвариантное состояние, а не обходим проверку).
 */
export async function seedAuthor() {
  return prisma.user.upsert({
    where: { id: baseUser.id },
    update: {},
    create: { ...baseUser },
  })
}

const baseUser = {
  id: "test-user",
  name: "Тест Пользователь",
  email: "user@test.local",
  emailVerified: false,
  image: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

/**
 * Вызывает роутер от имени пользователя с заданной ролью.
 * Контент-то же самое, что выдаёт createContext для живой сессии.
 *
 * `sessionId` нужен личным действиям аккаунта: смена пароля и «выйти везде»
 * обязаны сохранить текущую сессию и отозвать остальные. Без него (как в
 * остальных тестах) резолвер видит контекст без сессии и отзывает все.
 */
export function makeCaller(
  role: UserRole | "ANON" = "ADMIN",
  options: { sessionId?: string } = {},
) {
  const factory = createCallerFactory(appRouter)
  if (role === "ANON") return factory({ user: null } as unknown as Context)
  return factory({
    user: { ...baseUser, role },
    session: options.sessionId
      ? ({ session: { id: options.sessionId }, user: { ...baseUser, role } } as unknown)
      : null,
  } as unknown as Context)
}
