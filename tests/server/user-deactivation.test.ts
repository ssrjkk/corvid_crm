import { beforeAll, beforeEach, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { createContext } from "@/server/context"
import { createCallerFactory, type Context } from "@/server/trpc"
import { appRouter } from "@/server/routers/_app"
import { ruAuthError } from "@/lib/auth-errors"
import { DISABLED_ACCOUNT_MESSAGE } from "@/lib/auth"
import { resetRateLimits } from "@/lib/rate-limit"
import { makeCaller, resetDb, seedAuthor } from "../helpers"

/**
 * Волна D «Отключение сотрудника» (V39 «Доступ»).
 *
 * Три слоя отказа проверяются здесь настоящими ответами, а не моками: отзыв
 * строк сессий в `users.setActive`, отказ на входе в `databaseHooks.session`
 * и проверка `disabledAt` в `createContext`. Последний слой — тот, что ломается
 * молча: если однажды строка сессии переживёт отключение (кэш сессий, сбой
 * транзакции), открытая вкладка обязана потерять доступ всё равно.
 */

const PASSWORD = "StrongPass123"
const AUTH_URL = "http://localhost:3000/api/auth"

/** Реальный вход через обработчик better-auth: возвращает заголовки с куками. */
async function signIn(email: string, password = PASSWORD) {
  const response = await auth.handler(
    new Request(`${AUTH_URL}/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: AUTH_URL },
      body: JSON.stringify({ email, password }),
    })
  )
  const cookies = response.headers.getSetCookie()
  const headers = new Headers({ origin: AUTH_URL })
  if (cookies.length) headers.set("cookie", cookies.map((cookie) => cookie.split(";")[0]).join("; "))
  return { response, headers, cookieCount: cookies.length }
}

function callerAs(user: { id: string; role: "ADMIN" | "MANAGER" | "VIEWER" }) {
  const factory = createCallerFactory(appRouter)
  return factory({
    user: { id: user.id, name: user.role, email: `${user.id}@test.local`, role: user.role },
  } as unknown as Context)
}

/** Вызов процедур контекстом, собранным из настоящего HTTP-запроса с кукой. */
function callerFromContext(context: Context) {
  const factory = createCallerFactory(appRouter)
  return factory(context)
}

async function createEmployee(name: string, role: "ADMIN" | "MANAGER" | "VIEWER") {
  return makeCaller("ADMIN").users.create({
    name,
    email: `${name}@example.com`,
    password: PASSWORD,
    role,
  })
}

beforeAll(async () => {
  await resetDb()
  // Аудит setActive ссылается на актора внешним ключом; в живой установке
  // сессия всегда указывает на существующего пользователя.
  await seedAuthor()
})

beforeEach(() => {
  resetRateLimits()
})

describe("users.setActive: отключение без потери истории", () => {
  it("доступен только ADMIN", async () => {
    const target = await createEmployee("off-viewer", "VIEWER")
    for (const role of ["MANAGER", "VIEWER"] as const) {
      await expect(
        callerAs({ id: `actor-${role}`, role }).users.setActive({ id: target.id, active: false })
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).disabledAt).toBeNull()
  })

  it("ставит флаг, отзывает живые сессии и оставляет записи CRM", async () => {
    const employee = await createEmployee("off-manager", "MANAGER")
    const stage = await prisma.pipelineStage.create({
      data: { name: "Этап отключения", kind: "OPEN", order: 40, color: "#94a3b8" },
    })
    const deal = await prisma.deal.create({ data: { title: "Сделка отключаемого", stageId: stage.id } })
    const task = await prisma.task.create({ data: { title: "Задача отключаемого", dealId: deal.id } })

    const { headers, cookieCount } = await signIn("off-manager@example.com")
    expect(cookieCount).toBeGreaterThan(0)
    expect(await auth.api.getSession({ headers })).not.toBeNull()
    expect((await prisma.session.count({ where: { userId: employee.id } })).toString()).toBe("1")

    const result = await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    expect(result.disabledAt).toBeInstanceOf(Date)
    expect(result.sessionsRevoked).toBe(1)
    expect(await prisma.session.count({ where: { userId: employee.id } })).toBe(0)

    // «Та же вкладка» — тот же кука, что был жив за секунду до.
    expect(await auth.api.getSession({ headers })).toBeNull()
    const context = await createContext({
      req: new Request("http://localhost:3000/api/trpc/users.me", { headers }),
      info: { calls: [{ path: "users.me", type: "query" }] },
    } as never)
    expect(context.user).toBeNull()
    expect(context.session).toBeNull()

    // История не тронута: удалять записи сотрудника отключение не обязано.
    expect(await prisma.deal.count({ where: { id: deal.id } })).toBe(1)
    expect(await prisma.task.count({ where: { id: task.id } })).toBe(1)
  })

  it("живая строка сессии при выставленном флаге — доступ всё равно теряется", async () => {
    const employee = await createEmployee("ghost-session", "MANAGER")
    const { headers } = await signIn("ghost-session@example.com")
    expect(await auth.api.getSession({ headers })).not.toBeNull()

    // Ровно то состояние, которое слой в createContext обязан выдержать: флаг
    // стоит, а настоящая сессия входа жива (кэш сессий, откат транзакции отзыва,
    // restoration из копии, созданной до отключения). Отзыв здесь не участвует:
    // отказ обязан родиться из `disabledAt`, а не из отсутствующей строки.
    await prisma.user.update({
      where: { id: employee.id },
      data: { disabledAt: new Date() },
    })
    expect(await prisma.session.count({ where: { userId: employee.id } })).toBe(1)
    expect(await auth.api.getSession({ headers })).not.toBeNull()

    const context = await createContext({
      req: new Request("http://localhost:3000/api/trpc/users.me", { headers }),
      info: { calls: [{ path: "users.me", type: "query" }] },
    } as never)
    expect(context.user).toBeNull()
    expect(context.session).toBeNull()

    // Тот же флаг не даёт пройти и процедуре, а не только `users.me`.
    await expect(
      callerFromContext(context).tasks.getAll({})
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("отзыв не дошёл — та же строка сессии вернулась, и вкладка всё равно гаснет", async () => {
    const employee = await createEmployee("revive-session", "MANAGER")
    const { headers } = await signIn("revive-session@example.com")
    const live = await prisma.session.findFirstOrThrow({ where: { userId: employee.id } })

    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    expect(await prisma.session.count({ where: { userId: employee.id } })).toBe(0)

    // Сбой отзыва (или кэш сессий) возвращает ровно ту строку, на которую
    // смотрит настоящий кук входа: сессия снова читается, и отказывает только
    // флаг в `createContext`.
    await prisma.session.create({
      data: {
        id: live.id,
        token: live.token,
        userId: live.userId,
        expiresAt: live.expiresAt,
      },
    })
    expect(await auth.api.getSession({ headers })).not.toBeNull()

    const context = await createContext({
      req: new Request("http://localhost:3000/api/trpc/users.me", { headers }),
      info: { calls: [{ path: "users.me", type: "query" }] },
    } as never)
    expect(context.user).toBeNull()
    expect(context.session).toBeNull()
  })

  it("идемпотентен: повторное отключение и повторное включение не отзывают лишнего", async () => {
    const employee = await createEmployee("twice", "MANAGER")
    const first = await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    const disabledAt = first.disabledAt
    const second = await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    expect(second.sessionsRevoked).toBe(0)
    expect(new Date(second.disabledAt!).getTime()).toBe(new Date(disabledAt!).getTime())

    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: true })
    const third = await makeCaller("ADMIN").users.setActive({ id: employee.id, active: true })
    expect(third.disabledAt).toBeNull()
  })

  it("включение возвращает вход: сотрудник снова получает сессию", async () => {
    const employee = await createEmployee("reopen", "MANAGER")
    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    const blocked = await signIn("reopen@example.com")
    expect(blocked.response.ok).toBe(false)

    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: true })
    const allowed = await signIn("reopen@example.com")
    expect(allowed.response.ok).toBe(true)
    expect(allowed.cookieCount).toBeGreaterThan(0)
    expect(await auth.api.getSession({ headers: allowed.headers })).not.toBeNull()
  })

  it("нельзя отключить самого себя — даже когда есть кому включить обратно", async () => {
    // Второй активный админ нужен специально: без него сработал бы запрет
    // отключения последнего админа, и проверка «собственный аккаунт» осталась бы
    // не проверенной — мутация `if (false)` проходила зелёной.
    await createEmployee("self-keeper", "ADMIN")
    const self = await createEmployee("self-admin", "ADMIN")
    expect(await prisma.user.count({ where: { role: "ADMIN", disabledAt: null } })).toBeGreaterThan(1)
    await expect(
      callerAs({ id: self.id, role: "ADMIN" }).users.setActive({ id: self.id, active: false })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Нельзя отключить собственный аккаунт — попросите другого администратора",
    })
    expect((await prisma.user.findUniqueOrThrow({ where: { id: self.id } })).disabledAt).toBeNull()
  })

  it("нельзя оставить систему без активного администратора", async () => {
    const keeper = await createEmployee("last-admin", "ADMIN")
    // Оставляем ровно одного активного админа явно: иначе запрет зависел бы от
    // того, сколько администраторов наплодили предыдущие проверки файла.
    await prisma.user.updateMany({
      where: { role: "ADMIN", id: { not: keeper.id } },
      data: { disabledAt: new Date() },
    })
    expect(await prisma.user.count({ where: { role: "ADMIN", disabledAt: null } })).toBe(1)

    // Тот же отказ от чужого имени: отключение последнего оставило бы базу без
    // того, кто умеет включать обратно.
    await expect(
      makeCaller("ADMIN").users.setActive({ id: keeper.id, active: false })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "В системе должен остаться хотя бы один активный администратор",
    })
    expect((await prisma.user.findUniqueOrThrow({ where: { id: keeper.id } })).disabledAt).toBeNull()

    // Второй активный админ снимает запрет.
    await createEmployee("second-last-admin", "ADMIN")
    await expect(
      makeCaller("ADMIN").users.setActive({ id: keeper.id, active: false })
    ).resolves.toMatchObject({ sessionsRevoked: 0 })

    // Возвращаем администраторов живыми: последующие проверки считают активных.
    await prisma.user.updateMany({ where: { role: "ADMIN" }, data: { disabledAt: null } })
  })

  it("несуществующий сотрудник — NOT_FOUND", async () => {
    await expect(
      makeCaller("ADMIN").users.setActive({ id: "нет-такого", active: false })
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})

describe("отключённый не получает новой сессии", () => {
  it("вход с верным паролем отказан и объяснен по-русски", async () => {
    const employee = await createEmployee("refused", "MANAGER")
    const before = await signIn("refused@example.com")
    expect(before.response.ok).toBe(true)
    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    await prisma.session.deleteMany({ where: { userId: employee.id } })

    const after = await signIn("refused@example.com")
    expect(after.response.status).toBe(403)
    expect(after.cookieCount).toBe(0)
    const body = await after.response.json()
    expect(body.code).toBe("USER_DISABLED")
    expect(ruAuthError({ code: body.code, status: after.response.status })).toBe(
      DISABLED_ACCOUNT_MESSAGE
    )
    // Отказ не должен оставлять висящую сессию.
    expect(await prisma.session.count({ where: { userId: employee.id } })).toBe(0)
  })

  it("список админа показывает отключённых, справочник исполнителей — нет", async () => {
    const employee = await createEmployee("hidden-assignee", "MANAGER")
    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })

    const list = await makeCaller("ADMIN").users.list()
    const listed = list.find((user) => user.id === employee.id)
    expect(listed?.disabledAt).toBeInstanceOf(Date)

    const directory = await makeCaller("MANAGER").users.assignable()
    expect(directory.items.some((user) => user.id === employee.id)).toBe(false)
    // `total` — сколько активных сотрудников в базе, а не длина страницы: ровно
    // поэтому UI пишет «показаны N из M», а не выдаёт обрезанный список за полный.
    expect(directory.total).toBe(await prisma.user.count({ where: { disabledAt: null } }))
    expect(directory.total).toBe(directory.items.length)
    expect(directory.limit).toBe(200)
    // Справочник не обязан знать больше имени: почты и ролей в нём нет.
    expect(Object.keys(directory.items[0]).sort()).toEqual(["id", "name"])
  })
})

describe("назначение исполнителя (волна F)", () => {
  it("задача хранит исполнителя и отдаёт только имя", async () => {
    const employee = await createEmployee("doer", "MANAGER")
    const manager = makeCaller("MANAGER")
    const task = await manager.tasks.create({ title: "Позвонить", assigneeId: employee.id })
    expect(task.assigneeId).toBe(employee.id)

    const page = await manager.tasks.getAll({})
    const loaded = page.items.find((item) => item.id === task.id)
    expect(loaded?.assignee).toEqual({ id: employee.id, name: "doer" })
    // Тот же ответ не должен нести почту/роль/флаг отключения.
    expect(Object.keys(loaded!.assignee!).sort()).toEqual(["id", "name"])

    // Снятый исполнитель — null, а не ошибка.
    await manager.tasks.update({
      id: task.id,
      expectedUpdatedAt: loaded!.updatedAt,
      assigneeId: null,
    })
    const after = await manager.tasks.getAll({})
    expect(after.items.find((item) => item.id === task.id)?.assigneeId).toBeNull()
  })

  it("отключённого и несуществующего назначить нельзя", async () => {
    const employee = await createEmployee("off-later", "MANAGER")
    const manager = makeCaller("MANAGER")
    const task = await manager.tasks.create({ title: "Проверить договор" })

    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })
    await expect(
      manager.tasks.create({ title: "Новая на отключённого", assigneeId: employee.id })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })

    await expect(
      manager.tasks.update({
        id: task.id,
        expectedUpdatedAt: task.updatedAt,
        assigneeId: employee.id,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(
      manager.tasks.update({
        id: task.id,
        expectedUpdatedAt: task.updatedAt,
        assigneeId: "ghost-user",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId).toBeNull()
  })

  it("исполнитель уже отключённой задачи остаётся видимым, пока задача жива", async () => {
    const employee = await createEmployee("was-doer", "MANAGER")
    const manager = makeCaller("MANAGER")
    const task = await manager.tasks.create({ title: "Счёт на оплату", assigneeId: employee.id })
    await makeCaller("ADMIN").users.setActive({ id: employee.id, active: false })

    const page = await manager.tasks.getAll({})
    expect(page.items.find((item) => item.id === task.id)?.assignee?.name).toBe("was-doer")
  })

  it("выгрузка задач содержит исполнителя — колонки совпадают с экраном", async () => {
    const employee = await createEmployee("csv-doer", "MANAGER")
    const manager = makeCaller("MANAGER")
    const task = await manager.tasks.create({ title: "Выставить счёт", assigneeId: employee.id })

    const file = await manager.tasks.exportCsv({})
    const lines = file.csv.replace(/^\uFEFF/, "").split("\r\n")
    const header = lines[0].split(";")
    expect(header.map((cell) => cell.replace(/^"|"$/g, ""))).toContain("Исполнитель")
    const row = lines.find((line) => line.includes(task.title))
    expect(row).toBeDefined()
    expect(row!.split(";").length).toBe(header.length)
    expect(row).toContain('"csv-doer"')
  })

  it("справочник обрезан потолком, но total говорит правду", async () => {
    // Вставка напрямую, без `users.create`: там каждый пароль хешируется, и
    // проверка потолка превратилась бы в тест скорости argon2.
    const before = await prisma.user.count({ where: { disabledAt: null } })
    const rows = Array.from({ length: 203 }, (_, index) => ({
      id: `mass-${index}`,
      name: `Массовый ${String(index).padStart(3, "0")}`,
      email: `mass-${index}@example.com`,
      emailVerified: true,
      image: null,
      role: "VIEWER" as const,
    }))
    await prisma.user.createMany({ data: rows })

    const directory = await makeCaller("ADMIN").users.assignable()
    expect(directory.items).toHaveLength(200)
    expect(directory.total).toBe(before + 203)
    expect(directory.limit).toBe(200)
  })
})
