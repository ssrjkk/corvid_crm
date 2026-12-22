import { TRPCError } from "@trpc/server"
import { hashPassword } from "better-auth/crypto"
import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { prisma } from "@/lib/prisma"
import type { Prisma, UserRole } from "@/generated/prisma/client"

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

async function createCredentialUser(
  input: {
    name: string
    email: string
    password: string
    role: UserRole
  },
  /**
   * Хук выполняется В ТОЙ ЖЕ транзакции, что и создание пользователя: аудит
   * создания не может пережить откат и не может потеряться после коммита.
   * Пароль в хук не передаётся — только безопасные поля `ManagedUser`.
   */
  onCreated?: (tx: Prisma.TransactionClient, user: ManagedUser) => Promise<void>,
): Promise<ManagedUser> {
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
      await onCreated?.(tx, user)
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
export function createManagedUser(
  input: {
    name: string
    email: string
    password: string
    role: UserRole
  },
  options: { onCreated?: (tx: Prisma.TransactionClient, user: ManagedUser) => Promise<void> } = {},
): Promise<ManagedUser> {
  return createCredentialUser(input, options.onCreated)
}

/**
 * Код установки — вторая граница мастера первого запуска.
 *
 * Пустая база сама по себе не доказывает, что перед нами владелец: на свежем
 * публичном URL мастер успевает открыть любой сканер. Поэтому в production
 * `SETUP_TOKEN` обязателен, а без него `createFirstAdmin` закрыт. В dev/test
 * пустой токен допустим (локальная установка), но если он задан — проверяется
 * всегда. Сравнение идёт по SHA-256 через timingSafeEqual: длина и первые
 * байты не утекают по времени ответа.
 */
const SETUP_TOKEN_MIN = 24

export function setupTokenRequired(): boolean {
  return Boolean(process.env.SETUP_TOKEN?.trim()) || process.env.NODE_ENV === "production"
}

function sameToken(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest()
  const b = createHash("sha256").update(expected).digest()
  return timingSafeEqual(a, b)
}

function assertSetupToken(provided: string | undefined): void {
  const expected = process.env.SETUP_TOKEN?.trim()
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Первый запуск закрыт: на сервере не задан SETUP_TOKEN. Задайте код в окружении и перезапустите приложение",
      })
    }
    return
  }
  if (expected.length < SETUP_TOKEN_MIN) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `SETUP_TOKEN слишком короткий: нужно не меньше ${SETUP_TOKEN_MIN} символов`,
    })
  }
  const token = provided?.trim()
  if (!token || !sameToken(token, expected)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Неверный код установки",
    })
  }
}

/**
 * Мастер первого запуска. Разрешён только пока в базе нет ни одного
 * пользователя; создаёт ADMIN и закрывает дальнейшую публичную регистрацию.
 * Проверка кода и вставка — в одной транзакции, чтобы два одновременных запроса
 * не создали двух «первых» администраторов.
 */
export async function bootstrapFirstAdmin(input: {
  name: string
  email: string
  password: string
  setupToken?: string
}): Promise<ManagedUser> {
  assertSetupToken(input.setupToken)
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
