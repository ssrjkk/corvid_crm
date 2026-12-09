import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { verifyPassword } from "better-auth/crypto"
import { prisma } from "@/lib/prisma"
import { createCallerFactory, type Context } from "@/server/trpc"
import { appRouter } from "@/server/routers/_app"
import { makeCaller, resetDb } from "../helpers"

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
  it("список и создание — только ADMIN", async () => {
    const admin = makeCaller("ADMIN")
    expect(await admin.users.list()).toHaveLength(1)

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
    expect(await prisma.user.count()).toBe(3)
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
