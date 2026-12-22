import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import { prisma } from "@/lib/prisma"
import { createCallerFactory, type Context } from "@/server/trpc"
import { appRouter } from "@/server/routers/_app"
import { makeCaller, resetDb, seedAuthor } from "../helpers"
import { resetRateLimits } from "@/lib/rate-limit"

beforeAll(async () => {
  await resetDb()
})

describe("users.me (источник роли для UI-гейтов)", () => {
  it("возвращает роль из контекста", async () => {
    const me = await makeCaller("MANAGER").users.me()
    expect(me.role).toBe("MANAGER")
  })

  it("роль отсутствует в контексте — fail-safe фолбэк VIEWER", async () => {
    const factory = createCallerFactory(appRouter)
    const caller = factory({
      user: { id: "u1", name: "Без роли", email: "norole@test.local" },
    } as unknown as Context)
    const me = await caller.users.me()
    expect(me.role).toBe("VIEWER")
  })

  it("без сессии — UNAUTHORIZED", async () => {
    await expect(makeCaller("ANON").users.me()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    })
  })
})

describe("первый запуск (V39)", () => {
  it("на пустой базе мастер открыт", async () => {
    const status = await makeCaller("ANON").onboarding.status()
    expect(status).toEqual({ needsSetup: true, setupTokenRequired: false })
  })

  it("слабый пароль отклоняется до создания ADMIN", async () => {
    await expect(
      makeCaller("ANON").onboarding.createFirstAdmin({
        name: "Админ",
        email: "admin@example.com",
        password: "password1",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("распространённый"),
    })
    expect(await prisma.user.count()).toBe(0)
  })

  it("создаёт ADMIN и закрывает мастер навсегда", async () => {
    const created = await makeCaller("ANON").onboarding.createFirstAdmin({
      name: "Первый Админ",
      email: "First@Example.com",
      password: "StrongPass123",
    })
    expect(created.role).toBe("ADMIN")
    expect(created.email).toBe("first@example.com")

    const status = await makeCaller("ANON").onboarding.status()
    expect(status).toEqual({ needsSetup: false, setupTokenRequired: false })

    await expect(
      makeCaller("ANON").onboarding.createFirstAdmin({
        name: "Второй Админ",
        email: "second@example.com",
        password: "StrongPass123",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(await prisma.user.count()).toBe(1)
  })

  it("пароль сохранён в формате better-auth и подходит для входа", async () => {
    const account = await prisma.account.findFirstOrThrow({
      where: { providerId: "credential" },
    })
    expect(account.password).toBeTruthy()
    expect(await verifyPassword({ hash: account.password!, password: "StrongPass123" })).toBe(true)
    expect(await verifyPassword({ hash: account.password!, password: "wrong-password" })).toBe(false)
  })
})

describe("users: управление доступом (V39)", () => {
  beforeAll(async () => {
    await seedAuthor()
  })

  it("список и создание — только ADMIN", async () => {
    const admin = makeCaller("ADMIN")
    expect(await admin.users.list()).toHaveLength(2)

    await expect(makeCaller("MANAGER").users.list()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(makeCaller("VIEWER").users.list()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      makeCaller("MANAGER").users.create({
        name: "Менеджерский",
        email: "manager-made@example.com",
        password: "StrongPass123",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("admin создаёт сотрудника с выбранной ролью, по умолчанию VIEWER", async () => {
    const admin = makeCaller("ADMIN")
    const viewer = await admin.users.create({
      name: "Наблюдатель",
      email: "viewer-made@example.com",
      password: "StrongPass123",
    })
    expect(viewer.role).toBe("VIEWER")

    const manager = await admin.users.create({
      name: "Менеджер",
      email: "manager-made@example.com",
      password: "StrongPass123",
      role: "MANAGER",
    })
    expect(manager.role).toBe("MANAGER")
    expect(await prisma.user.count()).toBe(4)
  })

  it("дубликат email — понятный CONFLICT", async () => {
    await expect(
      makeCaller("ADMIN").users.create({
        name: "Дубль",
        email: "VIEWER-MADE@example.com",
        password: "StrongPass123",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("политика пароля: частый пароль и пароль с email отклоняются", async () => {
    const admin = makeCaller("ADMIN")
    await expect(
      admin.users.create({ name: "Иван", email: "ivan@example.com", password: "password1" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("распространённый"),
    })
    await expect(
      admin.users.create({ name: "Иван", email: "ivan@example.com", password: "IvanStrong123" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Пароль не должен содержать email" })
    expect(await prisma.user.count({ where: { email: "ivan@example.com" } })).toBe(0)
  })

  it("нельзя оставить систему без администратора", async () => {
    const admin = makeCaller("ADMIN")
    const first = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } })
    await expect(
      admin.users.setRole({ id: first.id, role: "MANAGER" })
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect((await prisma.user.findUniqueOrThrow({ where: { id: first.id } })).role).toBe("ADMIN")
  })

  it("роль меняется, когда администраторов больше одного", async () => {
    const admin = makeCaller("ADMIN")
    const second = await admin.users.create({
      name: "Второй администратор",
      email: "second-admin@example.com",
      password: "StrongPass123",
      role: "ADMIN",
    })
    const first = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN", id: { not: second.id } } })

    const demoted = await admin.users.setRole({ id: first.id, role: "MANAGER" })
    expect(demoted.role).toBe("MANAGER")
    expect((await admin.users.list()).filter((user) => user.role === "ADMIN")).toHaveLength(1)
  })

  it("несуществующий пользователь — NOT_FOUND", async () => {
    await expect(
      makeCaller("ADMIN").users.setRole({ id: "ghost", role: "VIEWER" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})

/**
 * Код установки (P0): пустая база не доказывает, что запрос пришёл от
 * владельца. В production без SETUP_TOKEN мастер обязан быть закрыт, а
 * заданный код — проверяться до создания пользователя.
 */
describe("код установки первого администратора", () => {
  const originalToken = process.env.SETUP_TOKEN
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    if (originalToken === undefined) delete process.env.SETUP_TOKEN
    else process.env.SETUP_TOKEN = originalToken
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeEnv
  })

  it("в production без SETUP_TOKEN мастер закрыт и ничего не создаёт", async () => {
    await resetDb()
    delete process.env.SETUP_TOKEN
    process.env.NODE_ENV = "production"

    await expect(makeCaller("ANON").onboarding.status()).resolves.toEqual({
      needsSetup: true,
      setupTokenRequired: true,
    })
    await expect(
      makeCaller("ANON").onboarding.createFirstAdmin({
        name: "Самозванец",
        email: "intruder@example.com",
        password: "StrongPass123",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("SETUP_TOKEN"),
    })
    expect(await prisma.user.count()).toBe(0)
  })

  it("короткий и неверный код отклоняются, верный создаёт ADMIN", async () => {
    await resetDb()
    process.env.NODE_ENV = "test"
    process.env.SETUP_TOKEN = "short-code"

    await expect(
      makeCaller("ANON").onboarding.createFirstAdmin({
        name: "Короткий код",
        email: "short@example.com",
        password: "StrongPass123",
        setupToken: "short-code",
      })
    ).rejects.toMatchObject({ message: expect.stringContaining("слишком короткий") })

    process.env.SETUP_TOKEN = "setup-token-0123456789-abcdef"
    await expect(
      makeCaller("ANON").onboarding.createFirstAdmin({
        name: "Чужой код",
        email: "wrong@example.com",
        password: "StrongPass123",
        setupToken: "setup-token-ffffffffffff-ffffff",
      })
    ).rejects.toMatchObject({ message: expect.stringContaining("Неверный код") })
    await expect(
      makeCaller("ANON").onboarding.createFirstAdmin({
        name: "Без кода",
        email: "missing@example.com",
        password: "StrongPass123",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(await prisma.user.count()).toBe(0)

    const created = await makeCaller("ANON").onboarding.createFirstAdmin({
      name: "Владелец",
      email: "owner@example.com",
      password: "StrongPass123",
      setupToken: "setup-token-0123456789-abcdef",
    })
    expect(created.role).toBe("ADMIN")
    expect(await prisma.user.count()).toBe(1)
  })
})

/**
 * Пароли и сессии (P0): смена своего пароля, сброс администратором и «выйти
 * везде». Семь дней жизни cookie означают, что смена пароля без отзыва сессий
 * не защищает: украденная вкладка продолжила бы работать со старым входом.
 */
describe("пароли и сессии", () => {
  const CURRENT_SESSION = "session-current"
  const OTHER_SESSION = "session-other"
  const PASSWORD = "StrongPass123"
  let targetId: string

  beforeAll(async () => {
    await resetDb()
    await seedAuthor()
    await prisma.account.create({
      data: {
        id: "account-test-user",
        accountId: "test-user",
        providerId: "credential",
        userId: "test-user",
        password: await hashPassword(PASSWORD),
      },
    })
    await prisma.session.createMany({
      data: [
        {
          id: CURRENT_SESSION,
          token: "token-current",
          userId: "test-user",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
        {
          id: OTHER_SESSION,
          token: "token-other",
          userId: "test-user",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      ],
    })
    const target = await makeCaller("ADMIN").users.create({
      name: "Сотрудник",
      email: "target@example.com",
      password: PASSWORD,
    })
    targetId = target.id
  })

  it("VIEWER меняет собственный пароль; неверный текущий отклоняется", async () => {
    const viewer = makeCaller("VIEWER", { sessionId: CURRENT_SESSION })
    await expect(
      viewer.users.changePassword({
        currentPassword: "wrong-password",
        newPassword: "NewStrong456",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Текущий пароль неверен" })

    const account = await prisma.account.findFirstOrThrow({
      where: { userId: "test-user", providerId: "credential" },
    })
    expect(await verifyPassword({ hash: account.password!, password: PASSWORD })).toBe(true)

    const result = await viewer.users.changePassword({
      currentPassword: PASSWORD,
      newPassword: "NewStrong456",
    })

    // Текущая сессия жива, чужая — отозвана: иначе смена пароля не выкидывает
    // того, кто уже вошёл со старым.
    expect(result.sessionsRevoked).toBe(1)
    expect(await prisma.session.findUnique({ where: { id: CURRENT_SESSION } })).not.toBeNull()
    expect(await prisma.session.findUnique({ where: { id: OTHER_SESSION } })).toBeNull()

    const updated = await prisma.account.findFirstOrThrow({
      where: { userId: "test-user", providerId: "credential" },
    })
    expect(await verifyPassword({ hash: updated.password!, password: "NewStrong456" })).toBe(true)
    expect(await verifyPassword({ hash: updated.password!, password: PASSWORD })).toBe(false)
  })

  it("совпадающий новый пароль отклоняется без записи", async () => {
    await expect(
      makeCaller("VIEWER", { sessionId: CURRENT_SESSION }).users.changePassword({
        currentPassword: "NewStrong456",
        newPassword: "NewStrong456",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  it("перебор текущего пароля упирается в окно по пользователю", async () => {
    resetRateLimits()
    const viewer = makeCaller("VIEWER", { sessionId: CURRENT_SESSION })
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(
        viewer.users.changePassword({
          currentPassword: `wrong-${attempt}`,
          newPassword: "AnotherPass789",
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    }
    // Даже верный текущий пароль не обходит исчерпанное окно.
    await expect(
      viewer.users.changePassword({
        currentPassword: "NewStrong456",
        newPassword: "AnotherPass789",
      })
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" })

    resetRateLimits()
    // После сброса окна успешная смена проходит; возвращаем пароль обратно.
    await expect(
      viewer.users.changePassword({
        currentPassword: "NewStrong456",
        newPassword: "AnotherPass789",
      })
    ).resolves.toMatchObject({ sessionsRevoked: expect.any(Number) })
    await expect(
      viewer.users.changePassword({
        currentPassword: "AnotherPass789",
        newPassword: "NewStrong456",
      })
    ).resolves.toBeTruthy()
  })

  it("политика: пароль с именем владельца отклоняется", async () => {
    resetRateLimits()
    await expect(
      makeCaller("VIEWER", { sessionId: CURRENT_SESSION }).users.changePassword({
        currentPassword: "NewStrong456",
        newPassword: "Тестовый123",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Пароль не должен содержать имя" })
  })

  it("сброс: пароль с email цели отклоняется без записи", async () => {
    await expect(
      makeCaller("ADMIN").users.resetPassword({ id: targetId, password: "TargetStrong123" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Пароль не должен содержать email" })
  })

  it("«выйти везде» доступно VIEWER и сохраняет текущую сессию", async () => {
    await prisma.session.create({
      data: {
        id: "session-third",
        token: "token-third",
        userId: "test-user",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    })
    const result = await makeCaller("VIEWER", { sessionId: CURRENT_SESSION }).users.revokeSessions()
    expect(result.sessionsRevoked).toBe(1)
    expect(await prisma.session.findUnique({ where: { id: CURRENT_SESSION } })).not.toBeNull()
    expect(await prisma.session.count({ where: { userId: "test-user" } })).toBe(1)

    await expect(
      makeCaller("ANON").users.revokeSessions()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("сброс пароля — только ADMIN и не для себя", async () => {
    await prisma.session.createMany({
      data: [
        {
          id: "target-session-1",
          token: "token-target-1",
          userId: targetId,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
        {
          id: "target-session-2",
          token: "token-target-2",
          userId: targetId,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      ],
    })

    await expect(
      makeCaller("VIEWER").users.resetPassword({ id: targetId, password: "ResetPass789" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      makeCaller("ADMIN").users.resetPassword({ id: "test-user", password: "ResetPass789" })
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      makeCaller("ADMIN").users.resetPassword({ id: "ghost", password: "ResetPass789" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" })

    const result = await makeCaller("ADMIN").users.resetPassword({
      id: targetId,
      password: "ResetPass789",
    })
    expect(result).toMatchObject({ id: targetId, email: "target@example.com", sessionsRevoked: 2 })
    expect(await prisma.session.count({ where: { userId: targetId } })).toBe(0)

    const account = await prisma.account.findFirstOrThrow({
      where: { userId: targetId, providerId: "credential" },
    })
    expect(await verifyPassword({ hash: account.password!, password: "ResetPass789" })).toBe(true)
    expect(await verifyPassword({ hash: account.password!, password: PASSWORD })).toBe(false)
  })
})
