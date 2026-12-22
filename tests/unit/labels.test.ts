import { describe, expect, it } from "vitest"
import {
  SOFT_ERROR_BADGE,
  SOFT_SUCCESS_BADGE,
  SOFT_WAIT_BADGE,
  SOFT_WORK_BADGE,
  dealBadge,
  formatCompactMoney,
  formatDate,
  formatMoney,
  invoiceBadge,
  leadBadge,
  leadStatusLabels,
  monthKeyInZone,
  monthStartInZone,
  projectBadge,
  priorityToneClass,
  taskBadge,
} from "@/lib/labels"
import { cn } from "@/lib/utils"

describe("status badge mapping (единый источник)", () => {
  it("deal: WON успех, LOST ошибка, остальное нейтраль", () => {
    expect(dealBadge("WON")).toEqual({ label: "Выиграна", className: SOFT_SUCCESS_BADGE })
    expect(dealBadge("LOST")).toEqual({ label: "Проиграна", className: SOFT_ERROR_BADGE })
    expect(dealBadge("OPEN")).toEqual({ label: "Открыта", className: "" })
    expect(dealBadge("NOPE")).toEqual({ label: "NOPE", className: "" })
  })

  it("invoice: PAID успех, SENT в работе, CANCELLED ошибка", () => {
    expect(invoiceBadge("PAID").className).toBe(SOFT_SUCCESS_BADGE)
    expect(invoiceBadge("SENT")).toEqual({ label: "Выставлен", className: SOFT_WORK_BADGE })
    expect(invoiceBadge("CANCELLED").className).toBe(SOFT_ERROR_BADGE)
    expect(invoiceBadge("DRAFT")).toEqual({ label: "Черновик", className: "" })
  })

  it("project: COMPLETED успех, IN_PROGRESS в работе, REVIEW/ON_HOLD ожидание", () => {
    expect(projectBadge("COMPLETED").className).toBe(SOFT_SUCCESS_BADGE)
    expect(projectBadge("IN_PROGRESS").className).toBe(SOFT_WORK_BADGE)
    expect(projectBadge("REVIEW").className).toBe(SOFT_WAIT_BADGE)
    expect(projectBadge("ON_HOLD").className).toBe(SOFT_WAIT_BADGE)
    expect(projectBadge("CANCELLED").className).toBe(SOFT_ERROR_BADGE)
    expect(projectBadge("PLANNING")).toEqual({ label: "Планирование", className: "" })
  })

  it("task: DONE успех, REVIEW ожидание, неизвестный нейтраль", () => {
    expect(taskBadge("DONE").className).toBe(SOFT_SUCCESS_BADGE)
    expect(taskBadge("IN_PROGRESS").className).toBe(SOFT_WORK_BADGE)
    expect(taskBadge("REVIEW").className).toBe(SOFT_WAIT_BADGE)
    expect(taskBadge("CANCELLED").className).toBe(SOFT_ERROR_BADGE)
    expect(taskBadge("TODO")).toEqual({ label: "К выполнению", className: "" })
  })

  it("lead: CONVERTED успех, QUALIFIED в работе, LOST ошибка, NEW нейтраль", () => {
    expect(leadBadge("CONVERTED")).toEqual({
      label: "Конвертирована",
      className: SOFT_SUCCESS_BADGE,
    })
    expect(leadBadge("QUALIFIED")).toEqual({
      label: "Квалифицирована",
      className: SOFT_WORK_BADGE,
    })
    expect(leadBadge("LOST")).toEqual({ label: "Отклонена", className: SOFT_ERROR_BADGE })
    expect(leadBadge("NEW")).toEqual({ label: "Новая", className: "" })
    expect(leadBadge("NOPE")).toEqual({ label: "NOPE", className: "" })
  })

  it("leadStatusLabels покрывает весь LeadStatus без пропусков", () => {
    const statuses = ["NEW", "QUALIFIED", "CONVERTED", "LOST"] as const
    for (const s of statuses) expect(leadStatusLabels[s]).toBeTruthy()
    expect(Object.keys(leadStatusLabels)).toHaveLength(statuses.length)
  })

  it("priorityToneClass: URGENT destructive, HIGH янтарь, остальное muted", () => {
    expect(priorityToneClass("URGENT")).toBe("text-destructive")
    expect(priorityToneClass("HIGH")).toBe("text-amber-700 dark:text-amber-300")
    expect(priorityToneClass("MEDIUM")).toBe("text-muted-foreground")
    expect(priorityToneClass("LOW")).toBe("text-muted-foreground")
    expect(priorityToneClass("NOPE")).toBe("text-muted-foreground")
  })
})

describe("formatMoney", () => {
  it("форматирует 0 без значения", () => {
    expect(formatMoney(null)).toMatch(/^0[\s\u00A0]₽$/)
    expect(formatMoney(undefined)).toMatch(/^0[\s\u00A0]₽$/)
    expect(formatMoney(0)).toMatch(/^0[\s\u00A0]₽$/)
  })

  it("форматирует сумму с разделителями", () => {
    expect(formatMoney(125000)).toMatch(/125[\s\u00A0]000\s₽/)
  })

  it("поддерживает дробные суммы и другие валюты", () => {
    expect(formatMoney(99.5, "USD")).toMatch(/99,5 USD/)
  })

  it("принимает строковое значение (как из Decimal)", () => {
    expect(formatMoney("450000")).toMatch(/450[\s\u00A0]000\s₽/)
  })

  it("битые числа (нечисловые строки/Infinity) — прочерк, а не мусор", () => {
    // NaN — falsy и по контракту считается отсутствием значения (как null).
    expect(formatMoney(NaN)).toMatch(/^0[\s\u00A0]₽$/)
    expect(formatMoney(Infinity)).toBe("—")
    expect(formatMoney("мусор")).toBe("—")
  })
})

describe("formatDate", () => {
  it("пустое значение — прочерк", () => {
    expect(formatDate(null)).toBe("—")
    expect(formatDate(undefined)).toBe("—")
  })

  it("форматирует дату в ru-локали dd.mm.yyyy", () => {
    expect(formatDate(new Date("2026-11-06T12:00:00Z"))).toBe("06.11.2026")
  })

  it("принимает строку", () => {
    expect(formatDate("2026-01-15T00:00:00Z")).toBe("15.01.2026")
  })
})

describe("cn", () => {
  it("склеивает классы и игнорирует ложные значения", () => {
    expect(cn("a", false && "b", undefined, "c")).toBe("a c")
  })

  it("поздние классы побеждают по конфликтам (tailwind-merge)", () => {
    expect(cn("px-2", "px-4")).toBe("px-4")
  })
})

describe("monthStartInZone", () => {
  const ZONES = ["UTC", "Europe/Moscow", "America/New_York", "Asia/Kolkata", "Pacific/Kiritimati", "America/Santiago"]

  it("начало месяца принадлежит месяцу, а мгновение до него — предыдущему", () => {
    // Свойство вместо фиксированных дат: оно обязано держаться в любом поясе,
    // включая переходы DST (в Santiago полночь первого числа иногда не существует).
    for (const zone of ZONES) {
      for (const month of ["2026-01", "2026-03", "2026-04", "2026-11", "2027-01"]) {
        const start = monthStartInZone(month, zone)
        expect(start, `${zone} ${month}`).not.toBeNull()
        expect(monthKeyInZone(start!, zone), `${zone} ${month} start`).toBe(month)
        expect(monthKeyInZone(new Date(start!.getTime() - 1), zone), `${zone} ${month} -1ms`).not.toBe(month)
      }
    }
  })

  it("битый ключ и несуществующий пояс не дают даты", () => {
    expect(monthStartInZone("2026-13")).toBeNull()
    expect(monthStartInZone("январь")).toBeNull()
    expect(() => monthStartInZone("2026-01", "Not/AZone")).toThrow()
  })

  it("Новогодняя граница: Москва встречает январь раньше UTC", () => {
    expect(monthStartInZone("2027-01", "Europe/Moscow")!.toISOString()).toBe("2026-12-31T21:00:00.000Z")
    expect(monthStartInZone("2027-01", "UTC")!.toISOString()).toBe("2027-01-01T00:00:00.000Z")
  })
})

describe("formatCompactMoney (компактные тики осей графиков)", () => {
  it("тысячи — «т.», миллионы — «млн», мелкие — как есть", () => {
    expect(formatCompactMoney(0)).toBe("0")
    expect(formatCompactMoney(750)).toBe("750")
    expect(formatCompactMoney(80_000)).toBe("80 т.")
    expect(formatCompactMoney(300_000)).toBe("300 т.")
    expect(formatCompactMoney(1_200_000)).toBe("1,2 млн")
  })
})
