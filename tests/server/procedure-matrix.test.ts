import { beforeAll, describe, expect, it } from "vitest"
import { appRouter } from "@/server/routers/_app"
import { makeCaller, resetDb } from "../helpers"

type ProcType = "query" | "mutation" | "subscription"
type Def = { _def?: { type?: ProcType } }

const procs = (appRouter._def as unknown as { procedures: Record<string, Def> }).procedures

/** Плоский список всех процедур роутера: путь + тип. */
const all = Object.entries(procs).map(([path, def]) => ({
  path,
  type: (def?._def?.type ?? "unknown") as ProcType | "unknown",
}))
const mutations = all.filter((p) => p.type === "mutation").map((p) => p.path)
const queries = all.filter((p) => p.type === "query").map((p) => p.path)

/**
 * V39: мастер первого запуска — осознанное исключение из матрицы ролей.
 * `status` обязан отвечать анониму (иначе страница /sign-up не узнает, пуста ли
 * база), `createFirstAdmin` защищён не ролью, а количеством пользователей
 * внутри транзакции. Остальные процедуры — только с сессией.
 */
const ANON_PUBLIC = new Set(["onboarding.status", "onboarding.createFirstAdmin"])
/**
 * Админские чтения: список сотрудников содержит email и роли, журнал действий —
 * след удалений и смен доступа. Это не «чтение CRM» для наблюдателя.
 */
const VIEWER_ADMIN_ONLY_QUERIES = new Set(["users.list", "audit.list"])
/**
 * Личные действия аккаунта (смена своего пароля, завершение чужих сессий).
 * Правило «VIEWER только читает» относится к CRM, а не к собственной учётной
 * записи: иначе наблюдатель не смог бы сменить выданный ему пароль.
 */
const SELF_SERVICE_MUTATIONS = new Set(["users.changePassword", "users.revokeSessions"])

function resolve(caller: unknown, path: string) {
  return path.split(".").reduce<unknown>(
    (acc, seg) => (acc as Record<string, unknown>)?.[seg],
    caller,
  )
}

/** Вызов процедуры от имени роли без аргумента: резолвер не должен ничего сделать. */
async function callAs(role: Parameters<typeof makeCaller>[0], path: string) {
  const caller = makeCaller(role) as Record<string, unknown>
  const fn = resolve(caller, path)
  expect(typeof fn, `${path} не резолвится в клиенте-коллере`).toBe("function")
  try {
    await (fn as (input: unknown) => Promise<unknown>).call(caller, undefined)
    return { ok: true as const }
  } catch (err) {
    const code = (err as { code?: string }).code
    const message = (err as { message?: string }).message ?? ""
    return { ok: false as const, code, message }
  }
}

function forbiddenRoles(role: "ANON" | "VIEWER" | "MANAGER") {
  const expected = role === "ANON" ? "UNAUTHORIZED" : "FORBIDDEN"
  return async (paths: string[]) => {
    const leaked: string[] = []
    const wrongCode: Record<string, string | undefined> = {}
    for (const path of paths) {
      const res = await callAs(role, path)
      if (res.ok) leaked.push(path)
      else if (res.code !== expected) wrongCode[path] = res.code
    }
    return { leaked, wrongCode, expected }
  }
}

beforeAll(async () => {
  await resetDb()
})

describe("Матрица прав на всех процедурах appRouter", () => {
  it("роутер перечислен целиком и непустой", () => {
    // Перепись в логе: видно, что гейт реально видит весь роутер, а не заготовку.
    console.log(
      `[procedure-matrix] процедур=${all.length} queries=${queries.length} mutations=${mutations.length}`,
    )
    expect(all.length, "appRouter._def.procedures пуст — гейт выродился в вакуум").toBeGreaterThan(40)
    expect(queries.length).toBeGreaterThan(10)
    expect(mutations.length).toBeGreaterThan(20)
    expect(all.filter((p) => p.type === "unknown")).toEqual([])
    expect(all.filter((p) => p.type === "subscription").map((p) => p.path)).toEqual([])
  })

  it("без сессии не проходит ни одна процедура, кроме мастера первого запуска", async () => {
    const check = await forbiddenRoles("ANON")(
      all.map((p) => p.path).filter((path) => !ANON_PUBLIC.has(path)),
    )
    expect(check.leaked, `открыты без сессии: ${check.leaked.join(", ")}`).toEqual([])
    expect(check.wrongCode, `отклонены не UNAUTHORIZED: ${JSON.stringify(check.wrongCode)}`).toEqual({})
    // Мастер действительно читает состояние без сессии — исключение не мёртвое.
    expect(await callAs("ANON", "onboarding.status")).toEqual({ ok: true })
  })

  it("VIEWER отклоняется на каждой мутации, но читает всё, кроме списка сотрудников", async () => {
    const roleMutations = mutations.filter(
      (p) => p !== "onboarding.createFirstAdmin" && !SELF_SERVICE_MUTATIONS.has(p),
    )
    const check = await forbiddenRoles("VIEWER")(roleMutations)
    expect(check.leaked, `VIEWER смог записать: ${check.leaked.join(", ")}`).toEqual([])
    expect(check.wrongCode, `VIEWER отклонён не FORBIDDEN: ${JSON.stringify(check.wrongCode)}`).toEqual({})
    for (const path of queries) {
      if (VIEWER_ADMIN_ONLY_QUERIES.has(path)) continue
      const res = await callAs("VIEWER", path)
      if (!res.ok && res.code === "FORBIDDEN") {
        throw new Error(`VIEWER не может читать ${path}: ${res.message}`)
      }
    }
    // Единственное ADMIN-чтение закрыто поимённо, а не «забыли проверить».
    expect(await callAs("VIEWER", "users.list")).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    })
  })

  it("удаление сущности закрыто и для MANAGER на всех роутерах", async () => {
    const destructive = mutations.filter((p) =>
      /(delete|remove|destroy|wipe|purge|clear)/i.test(p.split(".").slice(1).join("")),
    )
    expect(destructive.length, "ни одной delete-подобной мутации не найдено — фильтр сломан").toBeGreaterThan(5)
    const check = await forbiddenRoles("MANAGER")(destructive)
    expect(
      check.leaked,
      `MANAGER смог удалить: ${check.leaked.join(", ")}`,
    ).toEqual([])
    // Отказать именно по правам: BAD_REQUEST означал бы, что мутация прошла
    // валидацию и упала уже внутри резолвера — то есть гейт её не видел.
    expect(
      check.wrongCode,
      `MANAGER на delete отклонён не FORBIDDEN: ${JSON.stringify(check.wrongCode)}`,
    ).toEqual({})
    expect(destructive.sort()).toEqual(
      [
        "activities.delete",
        "companies.delete",
        "contacts.delete",
        "customFields.delete",
        "deals.delete",
        "invoices.delete",
        "pipeline.deleteStage",
        "projects.delete",
        "tasks.delete",
      ].sort(),
      "список delete-процедур изменился — обнови тест и документацию вместе",
    )
  })

  it("админ-контур закрыт от MANAGER поимённо, без сюрпризов", async () => {
    const adminGated: string[] = []
    const unexpected: Record<string, string | undefined> = {}
    const allowed = new Set([
      "BAD_REQUEST",
      "NOT_FOUND",
      "PRECONDITION_FAILED",
      "CONFLICT",
      "INTERNAL_SERVER_ERROR",
    ])
    for (const path of mutations) {
      const res = await callAs("MANAGER", path)
      if (!res.ok && res.code === "FORBIDDEN") adminGated.push(path)
      else if (!res.ok && res.code && !allowed.has(res.code)) unexpected[path] = res.code
    }
    expect(unexpected, `MANAGER отклонён неожиданным кодом: ${JSON.stringify(unexpected)}`).toEqual({})
    expect(adminGated.length, "ни одна процедура не закрыта от MANAGER — adminProcedure не используется").toBeGreaterThan(5)
    expect(adminGated.sort()).toEqual(
      [
        "activities.delete",
        "companies.delete",
        "contacts.delete",
        "customFields.create",
        "customFields.delete",
        "customFields.move",
        "customFields.reorder",
        "customFields.update",
        "deals.delete",
        "invoices.delete",
        "pipeline.createStage",
        "pipeline.deleteStage",
        "pipeline.initDefault",
        "pipeline.reorderStages",
        "pipeline.updateStage",
        "presets.applyPreset",
        "projects.delete",
        "tasks.delete",
        "users.create",
        "users.resetPassword",
        "users.setActive",
        "users.setRole",
      ].sort(),
      "список админ-процедур изменился — правь README и SKILL вместе с тестом",
    )
  })
})
