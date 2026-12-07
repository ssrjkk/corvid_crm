// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("@/lib/use-permissions", () => ({
  usePermissions: () => ({ canWrite: true, canDelete: true, role: "ADMIN" }),
}))
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

import DealDetail from "@/app/(dashboard)/deals/[id]/deal-detail"
import CompanyDetail from "@/app/(dashboard)/companies/[id]/company-detail"
import ContactDetail from "@/app/(dashboard)/contacts/[id]/contact-detail"
import type { RouterOutputs } from "@/server/routers/_app"
import { mutation, resetTrpcMock, setMutation, setQuery, utilsMock } from "../helpers/trpc-mock"

type Group = "deals" | "companies" | "contacts"
type RecordDetail = NonNullable<RouterOutputs[Group]["getById"]>
const initialTime = new Date("2026-12-01T10:00:00.000Z")
const emptyPage = { items: [], total: 0, limit: 200, offset: 0 }
const field = {
  id: "field-1", label: "Дополнительное поле", type: "TEXT" as const,
  entityType: "DEAL" as const, options: null, order: 0, createdAt: initialTime, updatedAt: initialTime,
}

function record(group: Group, name: string, updatedAt: Date, customValue: string): RecordDetail {
  const common = { id: "record-1", createdAt: initialTime, updatedAt }
  const values = [{
    id: "value-1", fieldId: field.id, value: customValue, field,
    createdAt: initialTime, updatedAt,
  }]
  if (group === "deals") return {
    ...common, title: name, description: "Описание", value: null, currency: "RUB", tags: null,
    status: "OPEN", stageId: null, stage: null, companyId: null, company: null,
    contactId: null, contact: null, ownerId: null, owner: null, closedAt: null,
    project: null, tasks: [], activities: [],
    customFields: values.map((value) => ({ ...value, dealId: common.id })),
  }
  if (group === "companies") return {
    ...common, name, email: null, phone: null, website: null, address: null, description: "Описание",
    contacts: [], deals: [], activities: [],
    customFields: values.map((value) => ({ ...value, companyId: common.id, field: { ...field, entityType: "COMPANY" as const } })),
  }
  return {
    ...common, firstName: name, lastName: "Фамилия", email: null, phone: null, position: null,
    companyId: null, company: null, deals: [], activities: [],
    customFields: values.map((value) => ({ ...value, contactId: common.id, field: { ...field, entityType: "CONTACT" as const } })),
  }
}

let root: Root
let host: HTMLDivElement

async function renderDetail(group: Group, data: RecordDetail) {
  setQuery(`${group}.getById`, { data })
  await act(async () => {
    root.render(group === "deals" ? <DealDetail dealId={data.id} />
      : group === "companies" ? <CompanyDetail companyId={data.id} />
        : <ContactDetail contactId={data.id} />)
  })
}

function input(id: string): HTMLInputElement {
  const node = document.getElementById(id)
  expect(node, `Нет поля ${id}`).toBeInstanceOf(HTMLInputElement)
  return node as HTMLInputElement
}

function trigger(): HTMLButtonElement {
  const node = host.querySelector<HTMLButtonElement>("[data-slot='sheet-trigger']")
  expect(node).not.toBeNull()
  return node!
}

async function click(node: HTMLElement) {
  await act(async () => { node.click() })
}

async function openEditor() {
  await click(trigger())
  expect(trigger().getAttribute("aria-expanded")).toBe("true")
  expect(document.querySelector("[data-slot='sheet-content'] form")).not.toBeNull()
}

async function setText(id: string, value: string) {
  const node = input(id)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value)
    node.dispatchEvent(new Event("input", { bubbles: true }))
    node.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(node.value).toBe(value)
}

async function save() {
  const form = document.querySelector("[data-slot='sheet-content'] form")
  expect(form).not.toBeNull()
  expect(form!.querySelector<HTMLButtonElement>("button[type='submit']")?.disabled).toBe(false)
  await act(async () => {
    form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  resetTrpcMock()
  toasts.error.mockClear()
  toasts.success.mockClear()
  setQuery("pipeline.getStages", { data: [] })
  setQuery("companies.getAll", { data: emptyPage })
  setQuery("contacts.getAll", { data: emptyPage })
  setQuery("customFields.getAll", { data: { ...emptyPage, items: [field], total: 1 } })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
})

describe("record edit Sheets: captured version and conflict draft", () => {
  it.each([
    { group: "deals", inputId: "edit-title", nameKey: "title", message: "Сделка уже изменена. Откройте её заново и повторите правку." },
    { group: "companies", inputId: "company-name", nameKey: "name", message: "Компания уже изменена. Откройте её заново и повторите правку." },
    { group: "contacts", inputId: "contact-first-name", nameKey: "firstName", message: "Контакт уже изменён. Откройте его заново и повторите правку." },
  ] as const)("$group captures on open, keeps draft/version on conflicts, and remounts on reopen", async ({ group, inputId, nameKey, message }) => {
    await renderDetail(group, record(group, "До открытия", initialTime, "Исходное поле"))
    expect(document.getElementById(inputId)).toBeNull()
    const atOpen = record(group, "Свежая запись перед открытием", new Date(initialTime.getTime() + 1000), "Поле перед открытием")
    await renderDetail(group, atOpen)
    await openEditor()
    expect(input(inputId).value).toBe("Свежая запись перед открытием")
    expect(input("custom-field-1").value).toBe("Поле перед открытием")
    await setText(inputId, "Мой несохранённый черновик")
    await setText("custom-field-1", "Моё значение поля")

    const changed = record(group, "Чужая правка", new Date(atOpen.updatedAt.getTime() + 1), "Чужое поле")
    await renderDetail(group, changed)
    setMutation(`${group}.update`, { error: Object.assign(new Error(message), { code: "CONFLICT" }) })
    await save()
    const draftPayload = {
      id: atOpen.id, expectedUpdatedAt: atOpen.updatedAt, [nameKey]: "Мой несохранённый черновик",
      fields: [{ fieldId: field.id, value: "Моё значение поля" }],
    }
    expect(mutation(`${group}.update`).mutate).toHaveBeenLastCalledWith(expect.objectContaining(draftPayload))
    expect(toasts.error).toHaveBeenCalledWith(message)
    expect(trigger().getAttribute("aria-expanded")).toBe("true")
    expect(input(inputId).value).toBe("Мой несохранённый черновик")
    expect(input("custom-field-1").value).toBe("Моё значение поля")
    expect(utilsMock(`${group}.getById.invalidate`)).not.toHaveBeenCalled()
    expect(utilsMock(`${group}.getAll.invalidate`)).not.toHaveBeenCalled()
    expect(toasts.success).not.toHaveBeenCalled()

    const latest = record(group, "Последняя серверная запись", new Date(changed.updatedAt.getTime() + 1), "Последнее поле")
    await renderDetail(group, latest)
    await save()
    expect(mutation(`${group}.update`).mutate).toHaveBeenCalledTimes(2)
    expect(mutation(`${group}.update`).mutate).toHaveBeenLastCalledWith(expect.objectContaining(draftPayload))
    expect(trigger().getAttribute("aria-expanded")).toBe("true")

    const close = document.querySelector<HTMLButtonElement>("[data-slot='sheet-close']")
    expect(close).not.toBeNull()
    await click(close!)
    expect(document.getElementById(inputId)).toBeNull()
    await openEditor()
    expect(input(inputId).value).toBe("Последняя серверная запись")
    expect(input("custom-field-1").value).toBe("Последнее поле")
    setMutation(`${group}.update`, {})
    await save()
    expect(mutation(`${group}.update`).mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedUpdatedAt: latest.updatedAt, [nameKey]: "Последняя серверная запись",
      fields: [{ fieldId: field.id, value: "Последнее поле" }],
    }))
    expect(utilsMock(`${group}.getById.invalidate`)).toHaveBeenCalledWith({ id: latest.id })
    expect(utilsMock(`${group}.getAll.invalidate`)).toHaveBeenCalledTimes(1)
    expect(toasts.success).toHaveBeenCalledTimes(1)
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
  })
})
