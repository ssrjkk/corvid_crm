import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { auth, REGISTRATION_CLOSED_CODE, registrationError } from "@/lib/auth"
import { ruAuthError } from "@/lib/auth-errors"
import { prisma } from "@/lib/prisma"

/**
 * Гейт регистрации (#177). До правки два POST /api/auth/sign-up/email подряд на
 * живой прод-сборке с пустой базой создавали двух ADMIN: corvid
 * однопользовательский (ни одна процедура не фильтрует данные по ctx.user),
 * поэтому второй аккаунт = полный доступ к чужим сделкам, счетам и контактам.
 *
 * Что закреплено здесь: чистое решение гейта, обе ветки примонтированного хука
 * на реальной тестовой базе и перевод кода в русский тост. Что better-auth
 * вызывает хук именно на HTTP-запросе — в e2e/crm.spec.ts.
 */

const GATE_USER_ID = "gate-177-user"

type Hook = (user: Record<string, unknown>, context: null) => Promise<unknown>

function beforeHook(): Hook {
  const hook = auth.options.databaseHooks?.user?.create?.before
  expect(hook, "databaseHooks.user.create.before не примонтирован к auth").toBeTypeOf("function")
  return hook as unknown as Hook
}

describe("регистрация закрыта, как только в системе есть владелец", () => {
  // Таблица User чистится на входе и на выходе: тесту нужен детерминированный
  // «пустая база → непустая», и он не должен оставлять следов для других файлов.
  // Это безопасно: тесты не заводят строк User (grep "user.create" по tests/ пуст,
  // helpers.makeCaller подделывает контекст без записи в базе).
  beforeAll(async () => {
    await prisma.user.deleteMany()
  })
  afterAll(async () => {
    await prisma.user.deleteMany()
  })

  it("пока пользователей нет — регистрация разрешена (bootstrap свежей установки)", () => {
    expect(registrationError(0)).toBeNull()
  })

  it("от одного пользователя — отказ FORBIDDEN с кодом гейта", () => {
    for (const count of [1, 2, 10_000]) {
      const error = registrationError(count)
      expect(error, `userCount=${count} должен отклоняться`).not.toBeNull()
      // better-call хранит в .status имя из конструктора; в HTTP-код 403 его
      // превращает сам better-auth — это закреплено ответом сервера в e2e.
      expect(error!.status, `userCount=${count}`).toBe("FORBIDDEN")
      expect((error!.body as { code?: string }).code).toBe(REGISTRATION_CLOSED_CODE)
    }
  })

  it("примонтированный хук: пустая база пропускает, непустая отклоняет", async () => {
    const hook = beforeHook()

    await hook({}, null) // не бросает — первая регистрация возможна

    const created = await prisma.user.create({
      data: {
        id: GATE_USER_ID,
        name: "Владелец",
        email: "gate-177@test.local",
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    })
    // Роль берётся из схемы — на этом default держится утверждение README,
    // что bootstrap-аккаунт становится ADMIN.
    expect(created.role).toBe("ADMIN")

    await expect(hook({}, null)).rejects.toMatchObject({
      status: "FORBIDDEN",
      body: { code: REGISTRATION_CLOSED_CODE },
    })

    await prisma.user.delete({ where: { id: GATE_USER_ID } })
    await hook({}, null) // снова чисто — регистрация открыта
  })

  it("код гейта переведён на русский для тоста", () => {
    expect(ruAuthError({ code: REGISTRATION_CLOSED_CODE, status: 403 })).toBe(
      "Регистрация закрыта: владелец в системе уже есть",
    )
  })
})
