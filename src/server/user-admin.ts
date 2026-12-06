import { TRPCError } from "@trpc/server"
import { hashPassword } from "better-auth/crypto"
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/prisma"
import type { UserRole } from "@/generated/prisma/client"

/**
 * Аккаунты сотрудников (V39 «Доступ»).
 *
 * better-auth отвечает за вход и хеширование пароля, но публичный sign-up
 * закрыт: иначе любой посетитель получал бы доступ ко всей CRM. Аккаунты
 * создаёт ADMIN в Настройках, а самого первого администратора — мастер
 * первого запуска. Формат credential-аккаунта тот же, что у seed-demo:
 * providerId=credential, accountId=userId, пароль — hashPassword().
 */

export type ManagedUser = {
  id: string
  name: string
  email: string
  role: UserRole
  createdAt: Date
}

const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
} as const

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

async function createCredentialUser(input: {
  name: string
  email: string
  password: string
  role: UserRole
}): Promise<ManagedUser> {
  const email = normalizeEmail(input.email)
  const passwordHash = await hashPassword(input.password)
  const id = randomUUID()

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          id,
          name: input.name.trim(),
          email,
          role: input.role,
          emailVerified: true,
        },
        select: userSelect,
      })
      await tx.account.create({
        data: {
          id: randomUUID(),
          accountId: id,
          providerId: "credential",
          userId: id,
          password: passwordHash,
        },
      })
      return user
    })
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002"
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "Пользователь с таким email уже есть",
      })
    }
    throw error
  }
}

/** Создание сотрудника админом (роль выбирается явно). */
export function createManagedUser(input: {
  name: string
  email: string
  password: string
  role: UserRole
}): Promise<ManagedUser> {
  return createCredentialUser(input)
}

/**
 * Мастер первого запуска. Разрешён только пока в базе нет ни одного
 * пользователя; создаёт ADMIN и закрывает дальнейшую публичную регистрацию.
 * Проверка и вставка — в одной транзакции, чтобы два одновременных запроса
 * не создали двух «первых» администраторов.
 */
export async function bootstrapFirstAdmin(input: {
  name: string
  email: string
  password: string
}): Promise<ManagedUser> {
  const email = normalizeEmail(input.email)
  const passwordHash = await hashPassword(input.password)
  const id = randomUUID()

  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.count()
    if (existing > 0) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Первый администратор уже создан — войдите в аккаунт",
      })
    }
    const user = await tx.user.create({
      data: {
        id,
        name: input.name.trim(),
        email,
        role: "ADMIN",
        emailVerified: true,
      },
      select: userSelect,
    })
    await tx.account.create({
      data: {
        id: randomUUID(),
        accountId: id,
        providerId: "credential",
        userId: id,
        password: passwordHash,
      },
    })
    return user
  })
}
